import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run, RunResult } from "@irl/shared";
import type { HealthDetail } from "../../src/ops/health-detail";
import { decide, FRESH_STATE, listenersOn, readHealth, restartEngine, runWatchdog, type WatchdogState } from "../../src/ops/watchdog";
import { installWatchdogTask, watchdogTaskXml } from "../../src/ops/watchdog-task";
import { system32 } from "../../src/ops/windows";

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 11, 12, 15);
const UP_LONG = 24 * 60 * MINUTE;

const health = (engine: HealthDetail["engine"], o: Partial<HealthDetail> = {}): HealthDetail => ({
  status: "ok",
  now: new Date(T0).toISOString(),
  started_at: new Date(T0).toISOString(),
  model: engine === "loaded" || engine === null ? "available" : "down",
  engine,
  maintenance: false,
  ...o,
});

/** A watchdog that runs each minute. Returns what each run did. */
function simulation(uptimeAtStart = UP_LONG) {
  let minute = 0;
  const sim = {
    state: FRESH_STATE as WatchdogState,
    run(minutes: number, answer: HealthDetail | null | ((minute: number) => HealthDetail | null)): string[] {
      return Array.from({ length: minutes }, () => {
        const r = decide(sim.state, typeof answer === "function" ? answer(minute) : answer, T0 + minute * MINUTE, uptimeAtStart + minute * MINUTE);
        minute++;
        sim.state = r.state;
        return r.action;
      });
    },
  };
  return sim;
}
const nones = (n: number) => Array<string>(n).fill("none");

// decide

test("an engine that stays unloaded or unreachable is restarted on the second run", () => {
  expect(simulation().run(2, health("unloaded"))).toEqual(["none", "restart"]);
  expect(simulation().run(2, (m) => health(m ? "unreachable" : "unloaded"))).toEqual(["none", "restart"]);
});

test("a few seconds between the starts of two runs do not cost another minute", () => {
  const first = decide(FRESH_STATE, health("unloaded"), T0, UP_LONG);
  expect(decide(first.state, health("unloaded"), T0 + MINUTE - 3000, UP_LONG).action).toBe("restart");
});

test("Review Focus 4: the load at boot and the wake's load after a crash are left alone", () => {
  const boot = simulation(0);
  expect(boot.run(5, (m) => health(m < 1 ? "unreachable" : "loading"))).toEqual(nones(5));
  expect(simulation(0).run(10, health("unreachable"))).toEqual(nones(10));
  // Counts from before the boot are cleared.
  const before = { ...FRESH_STATE, seen: "loading" as const, counted_at: T0 - MINUTE, down_ms: 19 * MINUTE, loading_ms: 14 * MINUTE, unready_ms: 1 };
  expect(decide(before, health("loading"), T0, 0).state).toMatchObject({ counted_at: null, down_ms: 0, loading_ms: 0, unready_ms: 0 });
  const crash = simulation();
  crash.run(3, health("loaded"));
  expect(crash.run(5, (m) => health(m < 4 ? "unloaded" : "loading"))).toEqual(nones(5));
  expect(crash.run(1, health("loaded"))).toEqual(["none"]);
  expect(crash.state).toEqual({ ...FRESH_STATE, seen: "loaded" });
});

test("a load is restarted after 15 minutes", () => {
  expect(simulation().run(16, health("loading"))).toEqual([...nones(15), "restart"]);
});

test("Review Focus 4: a load that fails again and again is restarted after 20 minutes", () => {
  expect(simulation().run(21, (m) => health(m % 4 === 3 ? "unloaded" : "loading"))).toEqual([...nones(20), "restart"]);
});

test("a restart is left alone for 10 minutes", () => {
  const sim = simulation();
  expect(sim.run(2, health("unloaded"))[1]).toBe("restart");
  expect(sim.run(10, health("unreachable"))).toEqual(nones(10));
  expect(sim.run(1, health("unreachable"))).toEqual(["restart"]);
  // A clock set back since then does not prolong that time.
  const restarted = decide(simulation().state, health("unloaded"), T0, UP_LONG).state;
  const back = { ...restarted, counted_at: null, restarted_at: T0 + 60 * MINUTE };
  expect(decide(decide(back, health("unloaded"), T0, UP_LONG).state, health("unloaded"), T0 + MINUTE, UP_LONG).action).toBe("restart");
  // Also after the engine has loaded and stopped again in that time.
  sim.run(1, health("loaded"));
  expect(sim.run(8, health("unloaded"))).toEqual(nones(8));
});

test("it gives up once after 3 restarts, and starts again when the engine has loaded or maintenance has begun", () => {
  for (const end of [health("loaded"), health("unloaded", { maintenance: true })]) {
    const sim = simulation();
    expect(sim.run(100, health("unloaded")).filter((a) => a !== "none")).toEqual(["restart", "restart", "restart", "give_up"]);
    sim.run(1, end);
    expect(sim.state).toMatchObject({ gave_up: false, restarts: 0, down_ms: 0 });
    expect(sim.run(2, health("unloaded"))).toEqual(["none", "restart"]);
  }
});

test("maintenance prevents a restart and resets every count except the time of the last restart", () => {
  const sim = simulation();
  sim.run(2, health("unloaded"));
  const restarted_at = sim.state.restarted_at;
  expect(restarted_at).not.toBeNull();
  expect(sim.run(60, health("unreachable", { maintenance: true }))).toEqual(nones(60));
  expect(sim.state).toEqual({ ...FRESH_STATE, seen: "maintenance", restarted_at });
});

test("a service restart during an outage keeps the 20 minutes and the given-up state", () => {
  const sim = simulation();
  sim.run(19, (m) => health(m % 4 === 3 ? "unloaded" : "loading"));
  const { down_ms } = sim.state;
  expect(down_ms).toBe(18 * MINUTE);
  // `model` is available here although Basalt is down.
  expect(sim.run(2, (m) => (m === 19 ? null : health(null)))).toEqual(nones(2));
  expect(sim.run(1, health("loading", { model: "available" }))).toEqual(["none"]);
  expect(sim.state.down_ms).toBe(down_ms);
  expect(sim.run(2, health("loading"))).toEqual(["none", "restart"]);

  const tired = simulation();
  tired.run(100, health("unloaded"));
  tired.run(1, health(null));
  expect(tired.run(30, health("unloaded", { model: "available" }))).toEqual(nones(30));
  expect(tired.state.gave_up).toBe(true);
});

test("a service that does not answer causes no restart, and unobserved time counts for nothing", () => {
  expect(simulation().run(60, null)).toEqual(nones(60));
  const first = decide(FRESH_STATE, health("loading"), T0, UP_LONG);
  for (const later of [T0 + 60 * MINUTE, T0 - 60 * MINUTE]) {
    const r = decide(first.state, health("loading"), later, UP_LONG);
    expect([r.action, r.state.down_ms]).toEqual(["none", 0]);
  }
});

// readHealth

test("only a valid 200 answer of the health port counts", async () => {
  const good = health("loaded");
  let reply: () => Response | Promise<Response> = () => Response.json(good);
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (new URL(req.url).pathname === "/health/detail" ? reply() : Response.json(good)) });
  const port = server.port!;
  try {
    expect(await readHealth(port)).toEqual(good);
    const bad: (() => Response)[] = [
      () => Response.json({ status: "down" }, { status: 503 }),
      () => Response.json({ ...good, engine: "other" }),
      () => Response.json({ ...good, extra: 1 }),
      () => new Response("not json"),
      () => Response.redirect(`http://127.0.0.1:${port}/elsewhere`, 302),
      () => new Response(JSON.stringify(good) + " ".repeat(5000)),
    ];
    for (const make of bad) {
      reply = make;
      expect(await readHealth(port)).toBeNull();
    }
    // Headers at once, and a body that never ends.
    reply = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("{")) }));
    expect(await readHealth(port, 100)).toBeNull();
  } finally {
    server.stop(true);
  }
  expect(await readHealth(port)).toBeNull();
});

// The restart

const NETSTAT = `
Aktive Verbindungen

  Proto  Lokale Adresse         Remoteadresse          Status           PID
  TCP    0.0.0.0:135            0.0.0.0:0              ABH\u00d6REN         900
  TCP    127.0.0.1:8080         0.0.0.0:0              ABH\u00d6REN         4321
  TCP    0.0.0.0:8080           0.0.0.0:0              ABH\u00d6REN         4322
  TCP    127.0.0.1:8080         127.0.0.1:50123        HERGESTELLT     4323
  TCP    127.0.0.1:50123        127.0.0.1:8080         HERGESTELLT     4324
  TCP    127.0.0.1:18080        0.0.0.0:0              ABH\u00d6REN         4325
  TCP    192.0.2.1:8080         0.0.0.0:0              ABH\u00d6REN         4326
`.replaceAll("\n", "\r\n");

const OK: RunResult = { status: 0, stdout: "", stderr: "" };
/** Records each command, with the program's name in place of its path. */
function fakeRun(answer: (line: string, nth: number) => Partial<RunResult> = () => ({})) {
  const lines: string[] = [];
  const run: Run = async (cmd, args) => {
    const name = cmd.split("\\").at(-1)!;
    expect(cmd).toBe(system32(name));
    const line = [name, ...args].join(" ");
    lines.push(line);
    return { ...OK, ...answer(line, lines.filter((l) => l === line).length) };
  };
  return { run, lines };
}
const ENGINE = { task: "Engine & task", image: "basalt.exe", port: 8080 };
const NETSTAT_LINE = "netstat.exe -ano -p TCP";

test("listeners are found by their addresses, whatever the language of the state", () => {
  expect(listenersOn(NETSTAT, 8080)).toEqual([4321, 4322]);
  expect(listenersOn(NETSTAT.replaceAll("ABH\u00d6REN", "EN ESCUCHA"), 8080)).toEqual([4321, 4322]);
  expect(listenersOn(NETSTAT, 80)).toEqual([]);
});

test("the restart stops the task, the image and the listeners, waits for the port and starts the task", async () => {
  // 128 and 1 are what taskkill and schtasks return when there is nothing to stop.
  const { run, lines } = fakeRun((line, nth) => (line === NETSTAT_LINE ? { stdout: nth < 3 ? NETSTAT : "" } : line.startsWith("taskkill") ? { status: 128 } : line.includes("/End") ? { status: 1 } : {}));
  const slept: number[] = [];
  expect(await restartEngine(run, ENGINE, async (ms) => slept.push(ms))).toBeNull();
  expect(lines).toEqual([
    "schtasks.exe /End /TN Engine & task",
    "taskkill.exe /F /T /IM basalt.exe",
    NETSTAT_LINE,
    "taskkill.exe /F /T /PID 4321",
    "taskkill.exe /F /T /PID 4322",
    NETSTAT_LINE,
    NETSTAT_LINE,
    "schtasks.exe /Run /TN Engine & task",
  ]);
  expect(slept).toEqual([1000]);
});

test("a port still held after 30 seconds, or a netstat that fails, stops the restart before the task starts", async () => {
  for (const [answer, reason] of [[{ stdout: NETSTAT.replace("4321", "4") }, "port_held"], [{ status: 1 }, "netstat_failed"]] as const) {
    const { run, lines } = fakeRun((line) => (line === NETSTAT_LINE ? answer : {}));
    let slept = 0;
    expect(await restartEngine(run, ENGINE, async (ms) => (slept += ms))).toBe(reason);
    expect(slept).toBe(30_000);
    expect(lines.some((l) => l.includes("/Run"))).toBe(false);
    // Windows' own process is never ended.
    expect(lines).not.toContain("taskkill.exe /F /T /PID 4");
  }
});

// A whole run

let root = "";
let admin = "";
let configPath = "";
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-watchdog-")));
  admin = join(root, "admin");
  for (const d of ["admin", "config", "data"]) mkdirSync(join(root, d));
  configPath = writeConfig("config");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function writeConfig(folder: string, over: Record<string, unknown> = {}): string {
  const file = join(root, folder, "service.config.json");
  const config = {
    admin_dir: admin,
    data_dir: join(root, "data"),
    secrets_dir: join(root, "secrets"),
    lab_time_zone: "America/Chicago",
    engine: { api_key_file: join(root, "secrets", "engine.key"), upstream_model: "fake-model" },
    model: { context_tokens: 32768, max_output_tokens: 4096 },
    watchdog: { engine_task_name: "Engine & task" },
    ...over,
  };
  writeFileSync(file, JSON.stringify(config));
  return file;
}

const watchdogDir = () => join(admin, "watchdog");
const logged = () =>
  readdirSync(watchdogDir())
    .filter((n) => n.endsWith(".log"))
    .sort()
    .flatMap((n) => readFileSync(join(watchdogDir(), n), "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l));

function runner(run: Run, answer: HealthDetail | null | (() => HealthDetail | null), slept: number[] = []) {
  const errors: string[] = [];
  let now = T0;
  const once = async (path = configPath) => {
    const code = await runWatchdog(path, { run, now: () => now, uptimeMs: () => UP_LONG, sleep: async (ms) => slept.push(ms), readHealth: async () => (typeof answer === "function" ? answer() : answer), error: (m) => errors.push(m) });
    now += MINUTE;
    return code;
  };
  return { once, errors };
}

test("runs keep their state, log each transition and action once, and write to the Event Log", async () => {
  const { run, lines } = fakeRun();
  const w = runner(run, health("unloaded"));
  for (let i = 0; i < 100; i++) expect(await w.once()).toBe(0);
  expect(logged().map((l) => l.event)).toEqual([
    "watchdog.state",
    ...Array(3).fill(["watchdog.restarting", "watchdog.restarted"]).flat(),
    "watchdog.gave_up",
  ]);
  const events = lines.filter((l) => l.startsWith("eventcreate.exe"));
  expect(events.map((l) => /\/ID (\d+)/.exec(l)![1])).toEqual(["300", "300", "300", "301"]);
  expect(events[0]).toBe("eventcreate.exe /L APPLICATION /SO IRL Agent /ID 300 /T WARNING /D The watchdog restarted Basalt because the model was not available.");
  expect(readdirSync(watchdogDir()).sort()).toEqual(["state.json", "watchdog.20261212.log"]);
});

test("a log that cannot be written does not stop the restarts", async () => {
  mkdirSync(join(watchdogDir(), "watchdog.20261212.log"), { recursive: true });
  const { run, lines } = fakeRun();
  const w = runner(run, health("unloaded"));
  for (let i = 0; i < 100; i++) expect(await w.once()).toBe(0);
  expect(lines.filter((l) => l.includes("/Run"))).toHaveLength(3);
  expect(lines.flatMap((l) => /\/ID (\d+)/.exec(l)?.[1] ?? [])).toEqual(["300", "300", "300", "301"]);
});

test("Review Focus 4: a restart needs a second look, so two slow probes do not restart a healthy engine", async () => {
  for (const second of [health("loaded"), health("loading"), health(null), null]) {
    rmSync(watchdogDir(), { recursive: true, force: true });
    const { run, lines } = fakeRun();
    const slept: number[] = [];
    const answers = [health("unreachable"), health("unreachable"), second];
    const w = runner(run, () => answers.shift()!, slept);
    await w.once();
    expect(slept).toEqual([]);
    await w.once();
    expect(slept).toEqual([10_000]);
    expect(lines).toEqual([]);
    expect(JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8"))).toMatchObject({ seen: second === null ? "no_answer" : (second.engine ?? "starting"), restarts: 0, restarted_at: null });
  }
});

test("a failed restart is event 302, and an Event Log that refuses is logged", async () => {
  const { run, lines } = fakeRun((line) => ({ status: line.includes("/Run") || line.startsWith("eventcreate") ? 1 : 0 }));
  const w = runner(run, health("unloaded"));
  await w.once();
  await w.once();
  expect(lines.filter((l) => l.startsWith("eventcreate")).map((l) => l.includes("/ID 302 /T ERROR"))).toEqual([true]);
  expect(logged().slice(-2)).toEqual([
    expect.objectContaining({ event: "watchdog.restart_failed", reason: "task_not_started" }),
    expect.objectContaining({ event: "watchdog.event_failed", id: 302 }),
  ]);
});

test("the state is saved before the restart, so a run that is cut short is not repeated", async () => {
  const w = runner(async () => Promise.reject(new Error("cut short")), health("unloaded"));
  await w.once();
  await expect(w.once()).rejects.toThrow("cut short");
  expect(JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8"))).toMatchObject({ restarts: 1, restarted_at: T0 + MINUTE });
});

test("a malformed state file starts fresh, and old logs of the watchdog are deleted", async () => {
  mkdirSync(watchdogDir());
  writeFileSync(join(watchdogDir(), "state.json"), '{"restarts":"many"}');
  writeFileSync(join(watchdogDir(), "state.json.tmp"), "left over");
  for (const day of ["20261127", "20261128"]) writeFileSync(join(watchdogDir(), `watchdog.${day}.log`), "{}\n");
  expect(await runner(fakeRun().run, health("loaded")).once()).toBe(0);
  expect(JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8"))).toEqual({ ...FRESH_STATE, seen: "loaded" });
  expect(readdirSync(watchdogDir()).sort()).toEqual(["state.json", "watchdog.20261128.log", "watchdog.20261212.log"]);
});

test("Review Focus 1: a refused configuration exits with 2, runs nothing and writes nothing", async () => {
  const { run, lines } = fakeRun();
  const w = runner(run, health("unloaded"));
  symlinkSync(join(root, "data"), join(root, "link"), "junction");
  writeFileSync(join(root, "file"), "");
  // In the data folder, plainly and through a link, then without each needed key, then with a folder that is missing or a link.
  expect(await w.once(writeConfig("data"))).toBe(2);
  expect(await w.once(join(root, "link", "service.config.json"))).toBe(2);
  expect(await w.once(join(root, "config", "missing.json"))).toBe(2);
  for (const over of [{ watchdog: undefined }, { admin_dir: undefined }, { admin_dir: join(root, "missing") }, { admin_dir: join(root, "link") }]) expect(await w.once(writeConfig("config", over))).toBe(2);
  expect(w.errors).toHaveLength(7);
  expect(lines).toEqual([]);
  expect(readdirSync(admin)).toEqual([]);
  expect(existsSync(join(root, "data", "watchdog"))).toBe(false);
});

test("a watchdog folder that is a link is refused, and its target stays untouched", async () => {
  symlinkSync(join(root, "data"), watchdogDir(), "junction");
  expect(await runner(fakeRun().run, health("unloaded")).once()).toBe(2);
  expect(readdirSync(join(root, "data"))).toEqual([]);
});

// The scheduled task

test("the task runs as SYSTEM at boot and every minute, one at a time, with escaped paths", () => {
  const xml = watchdogTaskXml("C:\\Program Files\\R&D\\irl-watchdog.exe", "C:\\a b\\service.config.json");
  for (const part of [
    "<UserId>S-1-5-18</UserId>",
    "<BootTrigger>",
    "<Interval>PT1M</Interval>",
    "<StartBoundary>2026-01-01T00:00:00Z</StartBoundary>",
    "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "<ExecutionTimeLimit>PT5M</ExecutionTimeLimit>",
    "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>",
    "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>",
    "<Command>C:\\Program Files\\R&amp;D\\irl-watchdog.exe</Command>",
    "<Arguments>--config &quot;C:\\a b\\service.config.json&quot;</Arguments>",
  ])
    expect(xml).toContain(part);
});

test("installing writes the file as UTF-16 LE with a byte order mark and registers it, again if need be", async () => {
  const { run, lines } = fakeRun();
  const o = { program: "C:\\p\\irl-watchdog.exe", configPath: "C:\\c\\service.config.json", adminDir: admin };
  await installWatchdogTask(run, o);
  await installWatchdogTask(run, o);
  const file = join(watchdogDir(), "task.xml");
  const bytes = readFileSync(file);
  expect([...bytes.subarray(0, 4)]).toEqual([0xff, 0xfe, 0x3c, 0]);
  expect(bytes.subarray(2).toString("utf16le")).toBe(watchdogTaskXml(o.program, o.configPath));
  expect(lines[1]).toBe(`schtasks.exe /Create /F /TN IRL Agent watchdog /XML ${file}`);
  await expect(installWatchdogTask(fakeRun(() => ({ status: 1 })).run, o)).rejects.toThrow("could not be installed");
});
