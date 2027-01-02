import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPathFromArgs, startService } from "../src/main";
import { HealthDetail } from "../src/ops/health-detail";
import { BOOKING_SITE_KEY_FILE, createBookingSiteKeyFile, createEngineKeyFile, createStudentIdKeyFile, readBookingSiteKey, STUDENT_ID_KEY_FILE } from "../src/secrets";
import * as sqlite from "../src/db/sqlite";
import { MIGRATIONS } from "../src/db/migrations";
import { openDb, type Db } from "../src/db/sqlite";
import { MODEL_PROBE_INTERVAL_MS } from "../src/scheduler/model-monitor";
import { HARDWARE_SAMPLE_INTERVAL_MS } from "../src/telemetry/index";
import { FakeClock } from "./support/fake-clock";
import { createFakeProbe, createFakeEngineStatus } from "./support/harness";
import { TEST_DB } from "./support/test-db";
import { flush, until } from "./support/wait";

// A fake model probe, so no test reaches the real engine on the workstation.
const start = (configPath: string) => startService(configPath, { probe: createFakeProbe().probe });

let dir = "";
let stop = () => {};
afterEach(() => {
  stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function writeConfig(): string {
  dir = mkdtempSync(join(tmpdir(), "irl-main-"));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({
    listen: { host: "127.0.0.1", port: 0, health_port: 0 }, data_dir: dir, secrets_dir: dir, lab_time_zone: "America/Chicago",
    engine: { api_key_file: join(dir, "engine.key"), upstream_model: "fake" },
    model: { context_tokens: 1000, max_output_tokens: 100 },
  }));
  return configPath;
}

/** What `init` leaves: both keys and an empty database. */
function setUp(): string {
  const configPath = writeConfig();
  createStudentIdKeyFile(join(dir, STUDENT_ID_KEY_FILE));
  createEngineKeyFile(join(dir, "engine.key"));
  openDb(join(dir, "irl.db"), TEST_DB).close();
  return configPath;
}

test("startService refuses to start without the student ID key file and opens no database", async () => {
  const configPath = writeConfig();
  await expect(start(configPath)).rejects.toThrow(STUDENT_ID_KEY_FILE);
  expect(await Bun.file(join(dir, "irl.db")).exists()).toBe(false);
});

test("startService refuses to start without the engine key file and opens no database", async () => {
  const configPath = writeConfig();
  createStudentIdKeyFile(join(dir, STUDENT_ID_KEY_FILE));
  await expect(start(configPath)).rejects.toThrow();
  expect(await Bun.file(join(dir, "irl.db")).exists()).toBe(false);
});

test("with a booking site in the configuration the service needs its key, calls the site with it, and stops calling", async () => {
  const configPath = setUp();
  const calls: Array<{ path: string; key: string | null; signal: AbortSignal }> = [];
  const site = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (calls.push({ path: new URL(req.url).pathname, key: req.headers.get("authorization"), signal: req.signal }), new Promise<Response>(() => {})),
  });
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")), booking_site_url: `http://127.0.0.1:${site.port}/book` }));
  await expect(start(configPath)).rejects.toThrow(BOOKING_SITE_KEY_FILE);
  const keyFile = join(dir, BOOKING_SITE_KEY_FILE);
  createBookingSiteKeyFile(keyFile);
  const service = await start(configPath);
  await until(() => calls.length === 1);
  expect(calls[0]).toMatchObject({ path: "/book/workstation", key: `Bearer ${readBookingSiteKey(keyFile)}` });
  service.stop();
  await until(() => calls[0]!.signal.aborted);
  await site.stop(true);
});

test("with an address for messages in the configuration the service says there that it has started, and sends the open reports", async () => {
  const configPath = setUp();
  const messages: string[] = [];
  const receiver = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (req) => (messages.push(`${new URL(req.url).pathname} ${((await req.json()) as { message: string }).message}`), Response.json({ ok: true })) });
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")), notify_url: `http://127.0.0.1:${receiver.port}/topic` }));
  const db = new Database(join(dir, "irl.db"));
  db.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'staff', 'active', 0)");
  db.run("INSERT INTO reports (user_id, created_at, text, details) VALUES (1, ?, 'How do I book?', 'Linux')", [Date.now()]);
  db.close();
  stop = (await start(configPath)).stop;
  await until(() => messages.length === 2);
  expect(messages.sort()).toEqual(["/topic How do I book?\n\nLinux\n\nTo see who sent it, type /admin in IRL Agent and press p.", "/topic IRL Agent has started on the workstation."]);
  await receiver.stop(true);
});

test("startService refuses to start without a database, or with an empty one, and creates nothing", async () => {
  const configPath = setUp();
  const file = join(dir, "irl.db");
  rmSync(file);
  // A restore that stopped halfway can leave the newest changes behind.
  writeFileSync(`${file}-wal`, "changes");
  await expect(start(configPath)).rejects.toThrow(/irl\.db is missing or empty\. Either data_dir names the wrong folder, or a restore stopped halfway\..*irl-setup restore.*new installation.*irl-setup init/);
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, "");
  await expect(start(configPath)).rejects.toThrow("is missing or empty");
  expect(statSync(file).size).toBe(0);
  expect(readFileSync(`${file}-wal`, "utf8")).toBe("changes");
}, 30_000);

test("startService refuses a database without a table, and migrates one of an earlier release", async () => {
  const configPath = setUp();
  const file = join(dir, "irl.db");
  rmSync(file);
  const raw = new Database(file);
  raw.run("PRAGMA journal_mode = WAL");
  raw.close();
  expect(statSync(file).size).toBeGreaterThan(0);
  await expect(start(configPath)).rejects.toThrow("is missing or empty");
  rmSync(file);
  const old = new Database(file);
  for (const sql of MIGRATIONS.slice(0, 5)) old.run(sql);
  old.run("PRAGMA user_version = 5");
  old.close();
  stop = (await start(configPath)).stop;
  const db = sqlite.openReadOnly(file);
  expect(db.get("PRAGMA user_version")).toEqual({ user_version: MIGRATIONS.length });
  db.close();
}, 30_000);

test("the service program writes to its log why it does not start, and ends with an error", async () => {
  const configPath = setUp();
  rmSync(join(dir, "irl.db"));
  const child = Bun.spawn([process.execPath, "--no-install", join(import.meta.dir, "../src/main.ts"), "--config", configPath], { stdout: "pipe", stderr: "ignore" });
  const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(code).toBe(1);
  expect(JSON.parse(out)).toMatchObject({ level: "error", event: "service.start_failed", message: expect.stringContaining("is missing or empty") });
});

test("startService serves /healthz on loopback from the configured data dir", async () => {
  const configPath = setUp();
  const serve = spyOn(Bun, "serve");
  try {
    const svc = await start(configPath);
    stop = svc.stop;
    // idleTimeout 0: Bun's default closes a connection after 10 s with no bytes, cutting a long prompt.
    const opts = serve.mock.calls[0]![0] as { idleTimeout?: number; development?: boolean; error?: unknown };
    expect(opts).toMatchObject({ idleTimeout: 0, development: false });
    expect(typeof opts.error).toBe("function");
    expect(svc.port).toBeGreaterThan(0);
    expect(svc.hostname).toBe("127.0.0.1");
    const res = await fetch(`http://127.0.0.1:${svc.port}/healthz`);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(await Bun.file(join(dir, "irl.db")).exists()).toBe(true);
  } finally {
    serve.mockRestore();
  }
});

test("startService opens its database with synchronous FULL", async () => {
  const configPath = setUp();
  const opened = spyOn(sqlite, "openDb");
  try {
    const svc = await start(configPath);
    stop = svc.stop;
    const db = opened.mock.results[0]!.value as Db;
    expect(db.get<{ synchronous: number }>("PRAGMA synchronous")!.synchronous).toBe(2);
  } finally {
    opened.mockRestore();
  }
});

test("configPathFromArgs reads --config and refuses anything else", () => {
  expect(configPathFromArgs(["--config", "<data-dir>/config.json"])).toBe("<data-dir>/config.json");
  expect(configPathFromArgs(["--config=x.json"])).toBe("x.json");
  expect(configPathFromArgs([])).toBeUndefined();
  expect(configPathFromArgs(["x.json"])).toBeUndefined();
  expect(configPathFromArgs(["--config", "x.json", "--other"])).toBeUndefined();
});

test("startService runs retention at startup and stop() cancels the daily run", async () => {
  const configPath = setUp();
  const logged = spyOn(console, "log").mockImplementation(() => {});
  const setTimer = spyOn(globalThis, "setTimeout");
  const clearTimer = spyOn(globalThis, "clearTimeout");
  try {
    const svc = await start(configPath);
    stop = svc.stop;
    const events = logged.mock.calls.map((c) => JSON.parse(String(c[0])).event);
    expect(events).toContain("retention.ran");
    const daily = setTimer.mock.results.find((_, i) => setTimer.mock.calls[i]![1] === 86_400_000);
    expect(daily).toBeDefined();
    svc.stop();
    stop = () => {};
    // systemClock passes the timer's numeric id.
    expect(clearTimer.mock.calls.map((c) => Number(c[0]))).toContain(Number(daily!.value));
  } finally {
    logged.mockRestore();
    setTimer.mockRestore();
    clearTimer.mockRestore();
  }
});

test("startService with an injected probe and no status reader never reads the real engine status", async () => {
  const configPath = setUp();
  const logged = spyOn(console, "log").mockImplementation(() => {});
  const fetched = spyOn(globalThis, "fetch");
  try {
    const clock = new FakeClock();
    const svc = await startService(configPath, { clock, probe: createFakeProbe().probe });
    stop = svc.stop;
    await flush();
    clock.advance(HARDWARE_SAMPLE_INTERVAL_MS);
    await flush();
    expect(fetched).not.toHaveBeenCalled();
    const events = logged.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.event.startsWith("telemetry."));
    expect(events).toEqual([expect.objectContaining({ level: "warn", event: "telemetry.read_failed" })]);
  } finally {
    fetched.mockRestore();
    logged.mockRestore();
  }
});

test("startService samples the injected status reader in the background until it stops", async () => {
  const configPath = setUp();
  const logged = spyOn(console, "log").mockImplementation(() => {});
  try {
    const clock = new FakeClock();
    const status = createFakeEngineStatus();
    const svc = await startService(configPath, { clock, probe: createFakeProbe().probe, readStatus: status.read });
    stop = svc.stop;
    await flush();
    clock.advance(HARDWARE_SAMPLE_INTERVAL_MS);
    await flush();
    expect(status.reads()).toBe(2);
    // A read under way when the service stops must not touch the closed database.
    clock.advance(HARDWARE_SAMPLE_INTERVAL_MS);
    svc.stop();
    stop = () => {};
    await flush();
    clock.advance(HARDWARE_SAMPLE_INTERVAL_MS);
    expect(status.reads()).toBe(3);
    expect(logged.mock.calls.map((c) => JSON.parse(String(c[0])).event).filter((e) => e.startsWith("telemetry."))).toEqual([]);
    const db = openDb(join(dir, "irl.db"));
    try {
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM hardware_samples")!.n).toBe(2);
    } finally {
      db.close();
    }
  } finally {
    logged.mockRestore();
  }
});

test("startService starts sharing in the background and its stop writes a final heartbeat", async () => {
  const configPath = setUp();
  const logged = spyOn(console, "log").mockImplementation(() => {});
  try {
    const clock = new FakeClock();
    const probe = createFakeProbe();
    const svc = await startService(configPath, { clock, probe: probe.probe });
    stop = svc.stop;
    clock.advance(MODEL_PROBE_INTERVAL_MS);
    await flush();
    expect(probe.calls()).toBe(1);
    // Off the heartbeat's grid, so only the graceful stop can write this time.
    clock.advance(1);
    svc.stop();
    stop = () => {};
    const db = openDb(join(dir, "irl.db"));
    try {
      expect(db.get<{ heartbeat_at: number }>("SELECT heartbeat_at FROM scheduler_state WHERE id = 1")!.heartbeat_at).toBe(clock.now());
    } finally {
      db.close();
    }
  } finally {
    logged.mockRestore();
  }
});

test("startService serves the detailed health check on a loopback port of its own until it stops", async () => {
  const configPath = setUp();
  const logged = spyOn(console, "log").mockImplementation(() => {});
  const serve = spyOn(Bun, "serve");
  try {
    const svc = await start(configPath);
    stop = svc.stop;
    expect(serve.mock.calls.map((c) => (c[0] as { hostname?: string }).hostname)).toEqual(["127.0.0.1", "127.0.0.1"]);
    expect(svc.healthPort).not.toBe(svc.port);
    const detail = `http://127.0.0.1:${svc.healthPort}/health/detail`;
    const res = await fetch(detail);
    expect(res.status).toBe(200);
    expect(HealthDetail.parse(await res.json())).toMatchObject({ status: "ok", engine: null });
    expect((await fetch(`http://127.0.0.1:${svc.healthPort}/healthz`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${svc.port}/health/detail`)).status).toBe(404);
    svc.stop();
    stop = () => {};
    await expect(fetch(detail)).rejects.toThrow();
  } finally {
    serve.mockRestore();
    logged.mockRestore();
  }
});

test("startService runs the nightly backup with the configured tool, and stop() ends one that is under way", async () => {
  const configPath = setUp();
  // The configuration refuses a short name such as RUNNER~1.
  const destination = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-destination-")));
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  writeFileSync(configPath, JSON.stringify({ ...config, backup: { destination_dir: destination, recipients: ["age1pq1qqqq"], age_path: "C:\\irl\\age.exe" } }));
  const logged = spyOn(console, "log").mockImplementation(() => {});
  const signals: AbortSignal[] = [];
  try {
    // 9:00 AM in the lab.
    const clock = new FakeClock();
    const svc = await startService(configPath, {
      clock,
      probe: createFakeProbe().probe,
      run: (_cmd, _args, o) => new Promise((resolve) => (signals.push(o!.signal!), o!.signal!.addEventListener("abort", () => resolve({ status: 1, stdout: "", stderr: "" })))),
    });
    stop = svc.stop;
    await until(() => signals.length === 1);
    expect(signals[0]!.aborted).toBe(false);
    svc.stop();
    stop = () => {};
    expect(signals.map((s) => s.aborted)).toEqual([true]);
    await until(() => clock.pendingTimers() === 0);
    await flush();
    expect(logged.mock.calls.map((c) => JSON.parse(String(c[0])).event)).not.toContain("backup.not_recorded");
  } finally {
    logged.mockRestore();
    rmSync(destination, { recursive: true, force: true });
  }
});

test("startService checks the alerts at the start, and stop() ends the checks", async () => {
  const configPath = setUp();
  const logged = spyOn(console, "log").mockImplementation(() => {});
  const run = async () => ({ status: 0, stdout: "", stderr: "" });
  let reads = 0;
  try {
    const clock = new FakeClock();
    const svc = await startService(configPath, { clock, probe: createFakeProbe().probe, run, readDisk: async () => (reads++, { blocks: 10, bavail: 1 }) });
    stop = svc.stop;
    await flush();
    const raised = logged.mock.calls.map((c) => JSON.parse(String(c[0]))).filter((l) => l.event === "alert.raised");
    expect(raised).toEqual([expect.objectContaining({ kind: "disk_full", text: "The disk is 90 percent full." })]);
    clock.advance(60_000);
    expect(reads).toBe(2);
    svc.stop();
    stop = () => {};
    await flush();
    clock.advance(60_000);
    expect(reads).toBe(2);
    expect(logged.mock.calls.map((c) => JSON.parse(String(c[0])).event)).not.toContain("alert.check_failed");
  } finally {
    logged.mockRestore();
  }
});

test("a health port in use ends the start, and closes the main listener and the database", async () => {
  const configPath = setUp();
  const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("taken") });
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  writeFileSync(configPath, JSON.stringify({ ...config, listen: { host: "localhost", port: 0, health_port: taken.port } }));
  const serve = spyOn(Bun, "serve");
  const opened = spyOn(sqlite, "openDb");
  // So a start that wrongly succeeds is still stopped.
  const starting = start(configPath).then((svc) => void (stop = svc.stop));
  try {
    await expect(starting).rejects.toThrow();
    expect(serve.mock.calls[1]![0]).toMatchObject({ hostname: "127.0.0.1", port: taken.port });
    const main = serve.mock.results[0]!.value as Bun.Server<undefined>;
    await expect(fetch(`http://localhost:${main.port}/healthz`)).rejects.toThrow();
    expect(() => (opened.mock.results[0]!.value as Db).get("SELECT 1")).toThrow();
  } finally {
    serve.mockRestore();
    opened.mockRestore();
    taken.stop(true);
  }
});
