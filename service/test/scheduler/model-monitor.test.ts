import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { createLogger } from "../../src/log";
import {
  createEngineProbe,
  createEngineWake,
  createModelMonitor,
  MODEL_DOWN_AFTER_FAILURES,
  MODEL_PROBE_INTERVAL_MS,
  MODEL_PROBE_TIMEOUT_MS,
  MODEL_WAKE_MIN_INTERVAL_MS,
  MODEL_WAKE_TIMEOUT_MS,
  type EngineState,
  type ModelMonitor,
} from "../../src/scheduler/model-monitor";
import { createPauseLedger, type PauseLedger } from "../../src/scheduler/pause";
import { FakeClock } from "../support/fake-clock";
import { createFakeProbe, type FakeProbe } from "../support/harness";
import { cleanupTestDbs, openTestDb } from "../support/test-db";
import { flush } from "../support/wait";

let db: Db;
let clock: FakeClock;
let ledger: PauseLedger;
let probe: FakeProbe;
let changes: boolean[];
let logLines: string[];
let monitor: ModelMonitor;

beforeEach(() => {
  db = openTestDb().db;
  clock = new FakeClock();
  ledger = createPauseLedger(db, clock);
  probe = createFakeProbe();
  changes = [];
  logLines = [];
  monitor = createModelMonitor({
    clock,
    ledger,
    probe: probe.probe,
    log: createLogger((l) => logLines.push(l), clock),
    onChange: (available) => changes.push(available),
  });
});
afterEach(() => {
  monitor.stop();
  cleanupTestDbs();
});

const openModelOutage = (d: Db) =>
  d.get<{ started_at: number; ended_at: number | null }>("SELECT started_at, ended_at FROM outages WHERE kind = 'model' AND ended_at IS NULL");

async function tick(): Promise<void> {
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  await flush();
}

test("PA-23 constants", () => {
  expect([MODEL_PROBE_INTERVAL_MS, MODEL_PROBE_TIMEOUT_MS, MODEL_DOWN_AFTER_FAILURES]).toEqual([5_000, 3_000, 2]);
});

test("S-22: two consecutive probe failures open a model outage at the first failure", async () => {
  probe.setUp(false);
  monitor.start();
  await tick();
  expect(ledger.isPaused()).toBe(false);
  expect(monitor.available()).toBe(true);
  const firstFailure = clock.now();
  await tick();
  expect(ledger.isPaused()).toBe(true);
  expect(monitor.available()).toBe(false);
  expect(openModelOutage(db)!.started_at).toBe(firstFailure);
  expect(probe.calls()).toBe(2);
});

test("one success closes the outage", async () => {
  probe.setUp(false);
  monitor.start();
  await tick();
  await tick();
  await tick();
  expect(ledger.isPaused()).toBe(true);
  probe.setUp(true);
  await tick();
  expect(ledger.isPaused()).toBe(false);
  expect(monitor.available()).toBe(true);
  expect(openModelOutage(db)).toBeUndefined();
  expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM outages WHERE ended_at = ?", clock.now())!.n).toBe(1);
});

test("a failure followed by a success opens nothing", async () => {
  monitor.start();
  probe.setUp(false);
  await tick();
  probe.setUp(true);
  await tick();
  probe.setUp(false);
  await tick();
  probe.setUp(true);
  await tick();
  expect(db.all("SELECT * FROM outages")).toEqual([]);
  expect(changes).toEqual([]);
});

test("a hung probe counts as a failure after 3 seconds", async () => {
  const signals: AbortSignal[] = [];
  const hung = createModelMonitor({
    clock,
    ledger,
    probe: (signal) => {
      signals.push(signal);
      return new Promise<EngineState>(() => {});
    },
    log: createLogger(() => {}, clock),
    onChange: (available) => changes.push(available),
  });
  const first = hung.probeOnce();
  const firstAt = clock.now();
  clock.advance(MODEL_PROBE_TIMEOUT_MS - 1);
  await flush();
  expect(signals[0]!.aborted).toBe(false);
  clock.advance(1);
  await first;
  expect(signals[0]!.aborted).toBe(true);
  const second = hung.probeOnce();
  clock.advance(MODEL_PROBE_TIMEOUT_MS);
  await second;
  expect(hung.available()).toBe(false);
  expect(hung.engine()).toBe("unreachable");
  expect(openModelOutage(db)!.started_at).toBe(firstAt);
  expect(changes).toEqual([false]);
});

test("onChange fires once per transition", async () => {
  monitor.start();
  probe.setUp(false);
  for (let i = 0; i < 4; i++) await tick();
  probe.setUp(true);
  for (let i = 0; i < 3; i++) await tick();
  probe.setUp(false);
  for (let i = 0; i < 3; i++) await tick();
  expect(changes).toEqual([false, true, false]);
});

test("stop ends the probing", async () => {
  monitor.start();
  await tick();
  monitor.stop();
  await tick();
  await tick();
  expect(probe.calls()).toBe(1);
  expect(clock.pendingTimers()).toBe(0);
});

test("one failure on each side of a stop opens nothing", async () => {
  probe.setUp(false);
  monitor.start();
  await tick();
  monitor.stop();
  clock.advance(60 * MODEL_PROBE_INTERVAL_MS);
  monitor.start();
  await tick();
  expect(db.all("SELECT * FROM outages")).toEqual([]);
  expect(changes).toEqual([]);
  const firstFailureAfterRestart = clock.now();
  await tick();
  expect(openModelOutage(db)!.started_at).toBe(firstFailureAfterRestart);
});

type FetchCall = { url: string; init: RequestInit | undefined };
function fakeFetch(reply: () => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return reply();
  }) as typeof fetch;
  return { fetchImpl, calls };
}
const BASE = "http://127.0.0.1:8080";
const KEY = "engine-key-for-probe-test";
const MODEL = "fake-model";
const signal = () => new AbortController().signal;

test("createEngineProbe sends only the engine key to GET /v1/models", async () => {
  const f = fakeFetch(() => Response.json({ data: [{ id: MODEL, status: { value: "loaded" } }] }));
  const s = signal();
  expect(await createEngineProbe({ baseUrl: BASE, apiKey: KEY, model: MODEL, fetchImpl: f.fetchImpl })(s)).toBe("loaded");
  expect(f.calls).toHaveLength(1);
  const { url, init } = f.calls[0]!;
  expect(url).toBe(`${BASE}/v1/models`);
  expect(init?.method).toBe("GET");
  expect(init?.body).toBeUndefined();
  expect(init?.signal).toBe(s);
  expect(init?.redirect).toBe("error");
  const headers = new Headers(init?.headers);
  expect([...headers.keys()]).toEqual(["authorization"]);
  expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
});

test("the probe tells the engine's states apart, and only a listed model that is loaded or has no status is loaded", async () => {
  const run = (reply: () => Response | Promise<Response>) =>
    createEngineProbe({ baseUrl: BASE, apiKey: KEY, model: MODEL, fetchImpl: fakeFetch(reply).fetchImpl })(signal());
  const listing = (...data: unknown[]) => () => Response.json({ object: "list", data });
  expect(await run(listing({ id: MODEL, status: { value: "loaded" } }))).toBe("loaded");
  expect(await run(listing({ id: MODEL }))).toBe("loaded");
  expect(await run(listing(null, { id: "other-model" }, { id: MODEL, status: { value: "loading" } }))).toBe("loading");
  expect(await run(listing({ id: MODEL, status: { value: "unloaded" } }))).toBe("unloaded");
  expect(await run(listing({ id: MODEL, status: { value: "sleeping" } }))).toBe("unloaded");
  expect(await run(listing({ id: MODEL, status: null }))).toBe("unloaded");
  expect(await run(listing())).toBe("unloaded");
  expect(await run(listing({ id: "other-model", status: { value: "loaded" } }))).toBe("unloaded");
  expect(await run(listing({ id: "other-model" }))).toBe("unloaded");
  expect(await run(() => Response.json({ data: [{ id: MODEL, status: { value: "loaded" } }] }, { status: 503 }))).toBe("unreachable");
  expect(await run(() => Promise.reject(new TypeError("Unable to connect. Is the computer able to access the url?")))).toBe("unreachable");
  // An answer that is no model list says nothing about the model.
  expect(await run(() => new Response("not json", { status: 200 }))).toBe("unreachable");
  expect(await run(() => Response.json({}))).toBe("unreachable");
  expect(await run(() => Response.json({ data: null }))).toBe("unreachable");
});

test("the monitor keeps the state of its last probe, null before the first, and only loaded is available", async () => {
  expect(monitor.engine()).toBeNull();
  monitor.start();
  await tick();
  expect(monitor.engine()).toBe("loaded");
  for (const state of ["loading", "unloaded", "unreachable"] as const) {
    probe.setState(state);
    await tick();
    expect(monitor.engine()).toBe(state);
  }
  expect(monitor.available()).toBe(false);
  probe.setUp(true);
  await tick();
  expect([monitor.engine(), monitor.available()]).toEqual(["loaded", true]);
});

test("a stop and start during a probe keeps one probe loop", async () => {
  let release!: (state: EngineState) => void;
  let calls = 0;
  const slow = createModelMonitor({
    clock,
    ledger,
    probe: () => {
      calls++;
      return new Promise<EngineState>((resolve) => (release = resolve));
    },
    log: createLogger(() => {}, clock),
    onChange: () => {},
  });
  slow.start();
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  slow.stop();
  slow.start();
  release("loaded");
  await flush();
  expect(clock.pendingTimers()).toBe(1); // only the restarted loop's next probe
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  expect(calls).toBe(2);
  slow.stop();
});

test("stop aborts a probe in flight and ignores its result", async () => {
  const signals: AbortSignal[] = [];
  let calls = 0;
  const m = createModelMonitor({
    clock,
    ledger,
    probe: (signal) => {
      calls++;
      signals.push(signal);
      // The second probe hangs and ignores its signal; every other one fails.
      return calls === 2 ? new Promise<EngineState>(() => {}) : Promise.resolve("unreachable");
    },
    log: createLogger(() => {}, clock),
    onChange: (available) => changes.push(available),
  });
  m.start();
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  await flush();
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  await flush();
  m.stop();
  await flush();
  expect(signals[1]!.aborted).toBe(true);
  expect(clock.pendingTimers()).toBe(0);
  clock.advance(MODEL_PROBE_INTERVAL_MS * 3);
  await flush();
  expect(calls).toBe(2);
  expect(db.all("SELECT * FROM outages")).toEqual([]);
  expect(changes).toEqual([]);
  expect(m.available()).toBe(true);
  // The aborted probe must not count as a failure: one more failure after a restart opens nothing.
  m.start();
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  await flush();
  expect(calls).toBe(3);
  expect(db.all("SELECT * FROM outages")).toEqual([]);
  expect(changes).toEqual([]);
  m.stop();
});

test("a failed outage insert is retried at the next failure", async () => {
  probe.setUp(false);
  monitor.start();
  await tick();
  const firstFailure = clock.now();
  db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON outages BEGIN SELECT RAISE(ABORT, 'insert failed'); END");
  await tick();
  expect(monitor.available()).toBe(true);
  expect(changes).toEqual([]);
  expect(logLines.some((l) => l.includes('"model.monitor_failed"'))).toBe(true);
  db.exec("DROP TRIGGER fail_insert");
  await tick();
  expect(monitor.available()).toBe(false);
  expect(openModelOutage(db)!.started_at).toBe(firstFailure);
  expect(changes).toEqual([false]);
});

// F-1 (Phase 2 acceptance): Basalt reloads a stopped engine only when a request arrives, so the monitor sends one.
function wakeMonitor(canWake: () => boolean = () => true) {
  const wakes: { signal: AbortSignal; settle: () => void }[] = [];
  const m = createModelMonitor({
    clock,
    ledger,
    probe: probe.probe,
    log: createLogger((l) => logLines.push(l), clock),
    onChange: () => {},
    wake: (s) => new Promise<void>((resolve) => wakes.push({ signal: s, settle: resolve })),
    canWake,
  });
  return { m, wakes };
}

test("F-1 wake constants", () => {
  expect([MODEL_WAKE_MIN_INTERVAL_MS, MODEL_WAKE_TIMEOUT_MS]).toEqual([30_000, 600_000]);
});

test("F-1: the monitor wakes the engine once the model is down, one wake at a time", async () => {
  const { m, wakes } = wakeMonitor();
  probe.setUp(false);
  m.start();
  await tick();
  expect(wakes).toHaveLength(0);
  await tick();
  expect(m.available()).toBe(false);
  expect(wakes).toHaveLength(1);
  expect(logLines.filter((l) => l.includes('"model.wake_sent"'))).toHaveLength(1);
  // Still loading: the first wake is in flight, so no second one however long it takes.
  for (let i = 0; i < 12; i++) await tick();
  expect(wakes).toHaveLength(1);
  wakes[0]!.settle();
  await flush();
  await tick();
  expect(wakes).toHaveLength(2);
  m.stop();
});

test("F-1: wakes are at least MODEL_WAKE_MIN_INTERVAL_MS apart", async () => {
  const { m, wakes } = wakeMonitor();
  probe.setUp(false);
  m.start();
  await tick();
  await tick();
  expect(wakes).toHaveLength(1);
  wakes[0]!.settle();
  await flush();
  const ticksInInterval = MODEL_WAKE_MIN_INTERVAL_MS / MODEL_PROBE_INTERVAL_MS - 1;
  for (let i = 0; i < ticksInInterval; i++) await tick();
  expect(wakes).toHaveLength(1);
  await tick();
  expect(wakes).toHaveLength(2);
  m.stop();
});

test("F-1: wakes go on at their interval after the clock was set back", async () => {
  const { m, wakes } = wakeMonitor();
  probe.setUp(false);
  m.start();
  await tick();
  await tick();
  wakes[0]!.settle();
  await flush();
  clock.jump(-3_600_000);
  // The timers of the fake clock follow the wall time, so the probe is run by hand.
  await m.probeOnce();
  expect(wakes).toHaveLength(2);
  wakes[1]!.settle();
  await flush();
  clock.jump(MODEL_WAKE_MIN_INTERVAL_MS - 1);
  await m.probeOnce();
  expect(wakes).toHaveLength(2);
  clock.jump(1);
  await m.probeOnce();
  expect(wakes).toHaveLength(3);
  m.stop();
});

test("F-1: no wake while the model is up or while canWake is false", async () => {
  let allowed = false;
  const { m, wakes } = wakeMonitor(() => allowed);
  m.start();
  for (let i = 0; i < 3; i++) await tick();
  expect(wakes).toHaveLength(0);
  probe.setUp(false);
  for (let i = 0; i < 4; i++) await tick();
  expect(m.available()).toBe(false);
  expect(wakes).toHaveLength(0);
  allowed = true;
  await tick();
  expect(wakes).toHaveLength(1);
  m.stop();
});

test("F-1: a wake is aborted after MODEL_WAKE_TIMEOUT_MS and by stop", async () => {
  const { m, wakes } = wakeMonitor();
  probe.setUp(false);
  m.start();
  await tick();
  await tick();
  expect(wakes[0]!.signal.aborted).toBe(false);
  clock.advance(MODEL_WAKE_TIMEOUT_MS);
  await flush();
  expect(wakes[0]!.signal.aborted).toBe(true);
  await tick();
  expect(wakes).toHaveLength(2);
  m.stop();
  expect(wakes[1]!.signal.aborted).toBe(true);
});

test("F-1: a wake that throws is ignored and retried later", async () => {
  let calls = 0;
  const m = createModelMonitor({
    clock,
    ledger,
    probe: probe.probe,
    log: createLogger((l) => logLines.push(l), clock),
    onChange: () => {},
    wake: () => {
      calls++;
      return Promise.reject(new TypeError("connection refused"));
    },
  });
  probe.setUp(false);
  m.start();
  await tick();
  await tick();
  expect(calls).toBe(1);
  for (let i = 0; i < MODEL_WAKE_MIN_INTERVAL_MS / MODEL_PROBE_INTERVAL_MS; i++) await tick();
  expect(calls).toBe(2);
  expect(logLines.some((l) => l.includes('"model.monitor_failed"'))).toBe(false);
  m.stop();
});

test("createEngineWake sends a one-token chat request with only the engine key and never throws", async () => {
  const f = fakeFetch(() => Response.json({ choices: [{ finish_reason: "length" }] }));
  const s = signal();
  await createEngineWake({ baseUrl: BASE, apiKey: KEY, model: MODEL, fetchImpl: f.fetchImpl })(s);
  expect(f.calls).toHaveLength(1);
  const { url, init } = f.calls[0]!;
  expect(url).toBe(`${BASE}/v1/chat/completions`);
  expect(init?.method).toBe("POST");
  expect(init?.signal).toBe(s);
  expect(init?.redirect).toBe("error");
  const headers = new Headers(init?.headers);
  expect([...headers.keys()].sort()).toEqual(["authorization", "content-type"]);
  expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
  const body = JSON.parse(String(init?.body));
  expect(body.model).toBe(MODEL);
  expect(body.max_tokens).toBe(1);
  expect(body.stream).toBe(false);
  const failing = fakeFetch(() => Promise.reject(new TypeError("Unable to connect.")));
  await createEngineWake({ baseUrl: BASE, apiKey: KEY, model: MODEL, fetchImpl: failing.fetchImpl })(signal());
});
