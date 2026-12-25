import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run, RunResult } from "@irl/shared";
import { type HealthDetail, WATCHDOG_HEADER } from "../../src/ops/health-detail";
import { answers, decide, decideService, type EngineState, FRESH_SERVICE, FRESH_STATE, listenersOn, readHealth, restartEngine, runWatchdog, type ServiceLook } from "../../src/ops/watchdog";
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
    state: FRESH_STATE as EngineState,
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

test("PA-414: after giving up, a restart follows every 2 hours without end, and a load in progress is let through", () => {
  const sim = simulation();
  sim.run(35, health("unloaded"));
  expect(sim.state).toMatchObject({ gave_up: true, restarts: 3 });
  const week = sim.run(7 * 24 * 60, health("unreachable"));
  const at = week.flatMap((a, i) => (a === "none" ? [] : [i]));
  expect(new Set(week)).toEqual(new Set(["none", "restart"]));
  // 2 hours, and the minute that confirms the fault.
  for (const [i, m] of at.entries()) if (i) expect(m - at[i - 1]!).toBe(121);
  expect(at).toHaveLength(83);
  expect(sim.state).toMatchObject({ gave_up: true, restarts: 3 + at.length });
  // When the 2 hours end while the model loads, the load gets its usual 15 minutes.
  const { restarted_at } = sim.state;
  let s: EngineState = { ...sim.state, seen: "unloaded", counted_at: null, down_ms: 0, loading_ms: 0, unready_ms: 0 };
  const actions: string[] = Array.from({ length: 16 }, (_, i) => {
    const r = decide(s, health("loading"), restarted_at! + (120 + i) * MINUTE, UP_LONG);
    s = r.state;
    return r.action;
  });
  expect(actions).toEqual([...nones(15), "restart"]);
  expect(decide(s, health("loaded"), restarted_at! + 200 * MINUTE, UP_LONG).state).toMatchObject({ gave_up: false, restarts: 0 });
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
function fakeRun(answer: (line: string, nth: number) => Partial<RunResult> = () => ({}), signals = false) {
  const lines: string[] = [];
  const run: Run = async (cmd, args, o) => {
    if (signals) expect(o?.signal).toBeInstanceOf(AbortSignal);
    const name = cmd.split("\\").at(-1)!;
    expect(cmd).toBe(system32(name === "powershell.exe" ? `WindowsPowerShell\\v1.0\\${name}` : name));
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

const QUERY_LINE = "schtasks.exe /Query /TN Engine & task /XML";

test("a task that Windows does not know, or cannot start, leaves Basalt running", async () => {
  const settings = (inner: string) => `<?xml version="1.0" encoding="UTF-16"?><Task><Triggers><BootTrigger><Enabled>false</Enabled></BootTrigger></Triggers><Settings>\r\n${inner}\r\n</Settings></Task>`;
  const refused: Partial<RunResult>[] = [{ status: 1 }, { stdout: settings("<Enabled>false</Enabled>") }, { stdout: settings("<AllowStartOnDemand>false</AllowStartOnDemand>") }, { stdout: settings("<Enabled>false</Enabled>").split("").join("\0") }];
  for (const answer of refused) {
    const { run, lines } = fakeRun((line) => (line === QUERY_LINE ? answer : {}));
    expect(await restartEngine(run, ENGINE, async () => {})).toBe("task_unusable");
    expect(lines).toEqual([QUERY_LINE]);
  }
  // A trigger that is off does not matter.
  const { run, lines } = fakeRun((line) => (line === QUERY_LINE ? { stdout: settings("<Enabled>true</Enabled>") } : {}));
  expect(await restartEngine(run, ENGINE, async () => {})).toBeNull();
  expect(lines.at(-1)).toBe("schtasks.exe /Run /TN Engine & task");
});

test("the restart stops the task, the image and the listeners, waits for the port and starts the task", async () => {
  // 128 and 1 are what taskkill and schtasks return when there is nothing to stop.
  const { run, lines } = fakeRun((line, nth) => (line === NETSTAT_LINE ? { stdout: nth < 3 ? NETSTAT : "" } : line.startsWith("taskkill") ? { status: 128 } : line.includes("/End") ? { status: 1 } : {}));
  const slept: number[] = [];
  expect(await restartEngine(run, ENGINE, async (ms) => slept.push(ms))).toBeNull();
  expect(lines).toEqual([
    QUERY_LINE,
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
  const clock = { uptime: UP_LONG };
  const once = async (path = configPath) => {
    const code = await runWatchdog(path, { run, now: () => now, uptimeMs: () => clock.uptime, sleep: async (ms) => slept.push(ms), readHealth: async () => (typeof answer === "function" ? answer() : answer), answers: async () => true, error: (m) => errors.push(m) });
    now += MINUTE;
    clock.uptime += MINUTE;
    return code;
  };
  return { once, errors, clock };
}

test("runs keep their state, log each transition and action once, and write to the Event Log", async () => {
  const { run, lines } = fakeRun(undefined, true);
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
  // Hundreds of files that are flushed, on a loaded Windows runner.
}, 60_000);

test("a log that cannot be written does not stop the restarts", async () => {
  mkdirSync(join(watchdogDir(), "watchdog.20261212.log"), { recursive: true });
  const { run, lines } = fakeRun();
  const w = runner(run, health("unloaded"));
  for (let i = 0; i < 100; i++) expect(await w.once()).toBe(0);
  expect(lines.filter((l) => l.includes("/Run"))).toHaveLength(3);
  expect(lines.flatMap((l) => /\/ID (\d+)/.exec(l)?.[1] ?? [])).toEqual(["300", "300", "300", "301"]);
  // Hundreds of files that are flushed, on a loaded Windows runner.
}, 60_000);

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

test("PA-414: failed restarts are event 302 three times, and only in the log after giving up", async () => {
  const { run, lines } = fakeRun((line) => ({ status: line === QUERY_LINE ? 1 : 0 }));
  const w = runner(run, health("unloaded"));
  for (let i = 0; i < 5 * 60; i++) await w.once();
  expect(lines.flatMap((l) => /\/ID (\d+)/.exec(l)?.[1] ?? [])).toEqual(["302", "302", "302", "301"]);
  expect(logged().filter((l) => l.event === "watchdog.restart_failed").map((l) => l.restart)).toEqual([1, 2, 3, 4, 5]);
  expect(lines.some((l) => l.startsWith("taskkill"))).toBe(false);
  // Hundreds of files that are flushed, on a loaded Windows runner.
}, 60_000);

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
  expect(JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8"))).toEqual({ ...FRESH_STATE, seen: "loaded", uptime_ms: UP_LONG, service: { ...FRESH_SERVICE, answered: true } });
  expect(readdirSync(watchdogDir()).sort()).toEqual(["state.json", "watchdog.20261128.log", "watchdog.20261212.log"]);
});

test("a state file that cannot be read during a hang does not switch the hang watch off, unless no release ever came up", async () => {
  const record = (release: string | null) => writeFileSync(join(root, "config", "folders.json"), JSON.stringify({ service_started: true, folders: {}, trusted: null, release, previous: null }));
  for (const [release, bad, expected] of [["0.5.0", "", RESTARTED], ["0.5.0", '{"seen":"loaded","later":1}', RESTARTED], [null, "", []]] as const) {
    rmSync(watchdogDir(), { recursive: true, force: true });
    record(release);
    const lab = serviceLab();
    await lab.answered();
    await lab.minutes(2);
    writeFileSync(join(watchdogDir(), "state.json"), bad);
    await lab.minutes(6);
    expect(lab.acts()).toEqual([...expected]);
  }
  // Without a file, no run has seen it answer: a watchdog that cannot reach it would restart a working service.
  rmSync(watchdogDir(), { recursive: true, force: true });
  record("0.5.0");
  const lab = serviceLab();
  await lab.minutes(20);
  expect(lab.acts()).toEqual([]);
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

test("PA-414: hours of failure keep the log short, and a restart of Windows brings the quick attempts back", async () => {
  const { run, lines } = fakeRun();
  let minute = 0;
  // A load that starts and fails again and again.
  const w = runner(run, () => health(minute % 4 === 3 ? "unloaded" : "loading"));
  const runs = async (n: number) => {
    for (let i = 0; i < n; i++, minute++) await w.once();
  };
  const events = () => lines.flatMap((l) => /\/ID (\d+)/.exec(l)?.[1] ?? []);
  await runs(150);
  expect(events()).toEqual(["300", "300", "300", "301"]);
  const before = logged().length;
  await runs(7 * 60);
  // Three attempts of two lines each, and no line for the states in between.
  expect(logged().length - before).toBe(6);
  expect(events()).toHaveLength(4);
  expect(JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8"))).toMatchObject({ gave_up: true });

  w.clock.uptime = 30_000;
  await runs(1);
  expect(JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8"))).toMatchObject({ gave_up: false, restarts: 0, service: { answered: true } });
  await runs(40);
  expect(events().slice(4)).toEqual(["300"]);
  // Hundreds of runs with real files, on a loaded Windows runner.
}, 60_000);

// The control service

const PID = 4321;
/** Runs decideService each minute. */
function serviceSim(state = { ...FRESH_SERVICE, answered: true }, uptime = UP_LONG) {
  let last: number | null = null;
  const sim = {
    state,
    skip: (minutes: number) => void (uptime += minutes * MINUTE),
    run: (minutes: number, look: ServiceLook): string[] =>
      Array.from({ length: minutes }, () => {
        const r = decideService(sim.state, look, uptime, last);
        last = uptime;
        uptime += MINUTE;
        sim.state = r.state;
        return r.action;
      }),
  };
  return sim;
}

test("PA-415: a service that listens and does not answer for 5 minutes is restarted, 3 times and then every 2 hours", () => {
  expect(serviceSim().run(6, PID)).toEqual([...nones(5), "restart"]);
  const sim = serviceSim();
  const at = sim.run(258, PID).flatMap((a, i) => (a === "none" ? [] : [`${a} ${i}`]));
  expect(at).toEqual(["restart 5", "restart 11", "restart 17", "give_up 23", "restart 137", "restart 257"]);
  // An answer soon after a restart does not bring the quick attempts back. An hour does.
  sim.run(5, "answers");
  expect(sim.state).toMatchObject({ gave_up: true, pid: null, silent_ms: 0 });
  sim.run(180, "answers");
  expect(sim.state).toEqual({ ...FRESH_SERVICE, answered: true });
});

test("PA-415: nothing else counts as a hang", () => {
  // Nothing listens: stopped, migrating at its start, or refusing to start.
  expect(serviceSim().run(600, null)).toEqual(nones(600));
  // One answer in 5 minutes, or another process.
  const slow = serviceSim();
  for (let i = 0; i < 20; i++) expect([...slow.run(5, PID), ...slow.run(1, "answers")]).toEqual(nones(6));
  const crashing = serviceSim();
  for (let i = 0; i < 20; i++) expect(crashing.run(5, PID + i)).toEqual(nones(5));
  // A service that never answered this watchdog, and the first 10 minutes of Windows.
  expect(serviceSim(FRESH_SERVICE).run(60, PID)).toEqual(nones(60));
  expect(serviceSim(undefined, 0).run(15, PID)).toEqual(nones(15));
  // A watchdog that did not run, such as during sleep.
  const late = serviceSim();
  late.run(5, PID);
  late.skip(60);
  expect(late.run(6, PID)).toEqual([...nones(5), "restart"]);
  // Two watchdogs at once count the time once.
  let s = { ...FRESH_SERVICE, answered: true };
  for (let i = 0; i < 9; i++) s = decideService(s, PID, UP_LONG + i * 30_000, i ? UP_LONG + (i - 1) * 30_000 : null).state;
  expect(s.silent_ms).toBe(4 * MINUTE);
});

/** Windows with a control service that can hang. */
function serviceLab() {
  const w = {
    status: 4,
    start: 2,
    listens: true,
    hung: true,
    pid: PID,
    refuses: [] as string[],
    slept: 0,
    /** Whether each restart is followed by the next hang. */
    hangsAgain: false,
    /** What netstat gives in place of the listener. */
    netstat: null as Partial<RunResult> | null,
    /** Whether the main listener still replies. */
    mainReplies: false,
    /** Runs each time PowerShell asks for the state. */
    onQuery: () => {},
    /** The clock on the wall, which can be set. */
    wall: T0,
    uptime: UP_LONG,
    onStop: () => void (w.status = 1),
  };
  const { run, lines } = fakeRun((line) => {
    if (line === NETSTAT_LINE && w.netstat) return w.netstat;
    if (line === NETSTAT_LINE) return { stdout: w.listens && w.status === 4 ? `  TCP    127.0.0.1:8788         0.0.0.0:0              ABH\u00d6REN         ${w.pid}\r\n` : "" };
    if (line.startsWith("powershell.exe")) w.onQuery();
    if (line.startsWith("powershell.exe")) return { stdout: `${w.status}\r\n${w.start}\r\nend\r\n` };
    if (w.refuses.some((r) => line.includes(r))) return { status: 1053 & 255 };
    if (line === "sc.exe stop irl-agent") w.onStop();
    if (line === "sc.exe start irl-agent") Object.assign(w, { status: 4, hung: w.hangsAgain, pid: w.pid + 1 });
    return {};
  }, true);
  const asked = new Set<string>();
  const minutes = async (n: number) => {
    for (let i = 0; i < n; i++) {
      const isUp = () => w.status === 4 && w.listens && !w.hung;
      const deps = {
        run,
        now: () => w.wall,
        uptimeMs: () => w.uptime,
        sleep: async (ms: number) => void (w.slept += ms),
        readHealth: async () => (isUp() ? health("loaded") : null),
        answers: async (...a: unknown[]) => (asked.add(a.join()), isUp() || (w.mainReplies && String(a[0]).includes(":8787/"))),
        error: () => {},
      };
      expect(await runWatchdog(configPath, deps)).toBe(0);
      w.wall += MINUTE;
      w.uptime += MINUTE;
    }
  };
  /** The commands that change something, without the text of an event. */
  const acts = () => lines.splice(0).filter((l) => !l.startsWith("netstat") && !l.startsWith("powershell")).map((l) => /\/ID \d+/.exec(l)?.[0] ?? l);
  const answered = async () => {
    w.hung = false;
    await minutes(1);
    w.hung = true;
  };
  return { w, lines, asked, minutes, acts, answered };
}
const RESTARTED = ["sc.exe stop irl-agent", "sc.exe start irl-agent", "/ID 303"];
const savedService = () => JSON.parse(readFileSync(join(watchdogDir(), "state.json"), "utf8")).service;

test("PA-415: a hung service is restarted after a second look, and whatever the clock says", async () => {
  const lab = serviceLab();
  await lab.answered();
  await lab.minutes(3);
  lab.w.wall -= 5 * 60 * MINUTE;
  await lab.minutes(2);
  expect(lab.acts()).toEqual([]);
  lab.w.wall += 24 * 60 * MINUTE;
  await lab.minutes(1);
  expect(lab.lines.filter((l) => l.startsWith("powershell"))[0]).toEndWith("$s = Get-Service -Name $env:IRL_SERVICE; [int]$s.Status; [int]$s.StartType; 'end'");
  expect(lab.acts()).toEqual(RESTARTED);
  expect(lab.w.slept).toBe(10_000);
  expect([...lab.asked].sort()).toEqual(["http://127.0.0.1:8787/healthz", "http://127.0.0.1:8788/"]);
  await lab.minutes(30);
  expect(lab.acts()).toEqual([]);
  expect(savedService()).toMatchObject({ restarts: 1, start_due: "no" });
  expect(logged().filter((l) => l.event.startsWith("watchdog.service")).map((l) => l.event)).toEqual(["watchdog.service_restarting", "watchdog.service_restarted"]);
});

test("PA-415: a service that is not running, or does not start automatically, is left alone and named once in the log", async () => {
  for (const [status, start] of [[4, 4], [4, 3], [3, 2], [2, 2]] as const) {
    rmSync(watchdogDir(), { recursive: true, force: true });
    const lab = serviceLab();
    await lab.answered();
    await lab.minutes(5);
    // The listener is still there, as while the service stops.
    const listens = `  TCP    127.0.0.1:8788         0.0.0.0:0   X   ${PID}\r\n`;
    const { run, lines } = fakeRun((line) => (line === NETSTAT_LINE ? { stdout: listens } : line.startsWith("powershell") ? { stdout: `${status}\r\n${start}\r\nend` } : {}));
    for (let i = 0; i < 20; i++) {
      await runWatchdog(configPath, { run, now: () => lab.w.wall, uptimeMs: () => lab.w.uptime, sleep: async () => {}, readHealth: async () => null, answers: async () => false, error: () => {} });
      lab.w.uptime += MINUTE;
    }
    expect(lines.filter((l) => !/^(netstat|powershell)/.test(l))).toEqual([]);
    expect(savedService().restarts).toBe(0);
    expect(logged().filter((l) => l.event === "watchdog.service_left_alone")).toHaveLength(1);
  }
  // Hundreds of files that are flushed, on a loaded Windows runner.
}, 60_000);

test("PA-415: a service that refuses to start, or migrates for long, is never touched", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.listens = false;
  // Windows reports it as running for a moment, or all the time.
  for (let i = 0; i < 120; i++) {
    lab.w.status = i % 3 ? 4 : 1;
    await lab.minutes(1);
  }
  expect(lab.acts()).toEqual([]);
  // Hundreds of files that are flushed, on a loaded Windows runner.
}, 60_000);

test("PA-415: a restart that is cut short is finished by the next run, and a service that a person disabled is not started", async () => {
  for (const [start, expected] of [[2, ["sc.exe start irl-agent", "/ID 303"]], [4, []]] as const) {
    rmSync(watchdogDir(), { recursive: true, force: true });
    const lab = serviceLab();
    await lab.answered();
    lab.w.onStop = () => {
      lab.w.status = 1;
      throw new Error("cut short");
    };
    await lab.minutes(5);
    await expect(lab.minutes(1)).rejects.toThrow("cut short");
    expect(savedService()).toMatchObject({ start_due: "yes", restarts: 1 });
    lab.acts();
    lab.w.start = start;
    await lab.minutes(3);
    expect(lab.acts()).toEqual([...expected]);
    expect(savedService().start_due).toBe("no");
    // A later stop by a person stays.
    lab.w.status = 1;
    await lab.minutes(3);
    expect(lab.acts()).toEqual([]);
  }
});

test("PA-415: a start that Windows refuses is reported once and tried again every minute", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.refuses = ["sc.exe start"];
  await lab.minutes(6);
  expect(lab.acts()).toEqual(["sc.exe stop irl-agent", "sc.exe start irl-agent", "/ID 304"]);
  await lab.minutes(3);
  expect(lab.acts()).toEqual(Array(3).fill("sc.exe start irl-agent"));
  lab.w.refuses = [];
  await lab.minutes(3);
  expect(lab.acts()).toEqual(["sc.exe start irl-agent", "/ID 303"]);
});

test("PA-415: a service that does not stop is reported, and started once it has stopped", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.onStop = () => void (lab.w.status = 3);
  await lab.minutes(6);
  expect(lab.acts()).toEqual(["sc.exe stop irl-agent", "/ID 304"]);
  await lab.minutes(5);
  expect(lab.acts()).toEqual([]);
  lab.w.status = 1;
  await lab.minutes(2);
  expect(lab.acts()).toEqual(["sc.exe start irl-agent", "/ID 303"]);
});

test("PA-415: install-release that disables the service during a restart keeps it stopped", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.onStop = () => void Object.assign(lab.w, { status: 1, start: 4 });
  await lab.minutes(10);
  expect(lab.acts()).toEqual(["sc.exe stop irl-agent"]);
});

test("PA-415: a reply of either listener, an unreadable list of listeners, and two listeners are no hang", async () => {
  const two = [PID, PID + 1].map((pid, i) => `  TCP    ${i ? "0.0.0.0" : "127.0.0.1"}:8788         0.0.0.0:0   X   ${pid}\r\n`).join("");
  const one = two.split("\r\n")[0]!;
  for (const o of [{ mainReplies: true }, { netstat: { status: 1, stdout: one } }, { netstat: { stdout: two } }]) {
    rmSync(watchdogDir(), { recursive: true, force: true });
    const lab = serviceLab();
    await lab.answered();
    Object.assign(lab.w, o);
    await lab.minutes(20);
    expect(lab.acts()).toEqual([]);
  }
});

test("PA-415: a service that takes 16 seconds to stop is still started", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.onStop = () => {
    lab.w.status = 3;
    let looks = 0;
    lab.w.onQuery = () => void (++looks === 16 && (lab.w.status = 1));
  };
  await lab.minutes(6);
  expect(lab.acts()).toEqual(RESTARTED);
});

test("PA-415: a start that Windows refuses because the service already runs is no failure", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.refuses = ["sc.exe start"];
  // Windows was faster: stopped at the first look, and running at the next.
  lab.w.onStop = () => {
    lab.w.status = 1;
    let looks = 0;
    lab.w.onQuery = () => void (++looks === 2 && Object.assign(lab.w, { status: 4, hung: false }));
  };
  await lab.minutes(6);
  expect(lab.acts()).toEqual(RESTARTED);
});

test("PA-415: a hang from the start of Windows on is restarted after 15 minutes", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.uptime = 0;
  await lab.minutes(15);
  expect(lab.acts()).toEqual([]);
  await lab.minutes(1);
  expect(lab.acts()).toEqual(RESTARTED);
});

test("PA-415: a service that hangs after every restart gets 3 events, one that says so, and then silent attempts", async () => {
  const lab = serviceLab();
  await lab.answered();
  lab.w.hangsAgain = true;
  await lab.minutes(5 * 60);
  const acts = lab.acts();
  expect(acts.filter((l) => l.startsWith("/ID"))).toEqual(["/ID 303", "/ID 303", "/ID 303", "/ID 305"]);
  expect(acts.filter((l) => l === "sc.exe start irl-agent")).toHaveLength(5);
  // Hundreds of files that are flushed, on a loaded Windows runner.
}, 60_000);

test("PA-416: a state that cannot be written stops the run before the service hears of it", async () => {
  mkdirSync(join(watchdogDir(), "state.json"), { recursive: true });
  const { run, lines } = fakeRun();
  let asked = 0;
  await expect(runner(run, () => (asked++, health("loaded"))).once()).rejects.toThrow();
  expect([asked, lines]).toEqual([0, []]);
});

test("PA-415: any reply counts as an answer, and silence does not", async () => {
  let reply: () => Response | Promise<Response> = () => new Response("", { status: 503 });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => reply() });
  const url = `http://127.0.0.1:${server.port}/`;
  try {
    expect(await answers(url)).toBe(true);
    reply = () => new Promise(() => {});
    expect(await answers(url, 100)).toBe(false);
  } finally {
    server.stop(true);
  }
  expect(await answers(url)).toBe(false);
});

test("PA-416: the program names itself to the service, and keeps its state", async () => {
  const seen: (string | null)[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (seen.push(req.headers.get(WATCHDOG_HEADER)), Response.json(health("loaded"))) });
  try {
    const path = writeConfig("config", { listen: { health_port: server.port } });
    const program = Bun.spawn([process.execPath, "--no-install", join(import.meta.dir, "../../src/cli/watchdog.ts"), "--config", path], { stdout: "pipe", stderr: "pipe" });
    expect(await program.exited, await new Response(program.stderr).text()).toBe(0);
  } finally {
    server.stop(true);
  }
  expect(seen).toEqual(["1"]);
  expect(savedService()).toEqual({ ...FRESH_SERVICE, answered: true });
}, 60_000);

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
