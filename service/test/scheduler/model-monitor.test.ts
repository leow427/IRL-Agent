import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { createLogger } from "../../src/log";
import {
  createEngineProbe,
  createModelMonitor,
  MODEL_DOWN_AFTER_FAILURES,
  MODEL_PROBE_INTERVAL_MS,
  MODEL_PROBE_TIMEOUT_MS,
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
      return new Promise<boolean>(() => {});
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
  expect(await createEngineProbe({ baseUrl: BASE, apiKey: KEY, model: MODEL, fetchImpl: f.fetchImpl })(s)).toBe(true);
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

test("the probe counts the engine as up only when it lists the configured model as loaded or with no status", async () => {
  const run = (reply: () => Response | Promise<Response>) =>
    createEngineProbe({ baseUrl: BASE, apiKey: KEY, model: MODEL, fetchImpl: fakeFetch(reply).fetchImpl })(signal());
  const listing = (...data: unknown[]) => () => Response.json({ object: "list", data });
  expect(await run(listing({ id: MODEL, status: { value: "loaded" } }))).toBe(true);
  expect(await run(listing({ id: MODEL, status: { value: "loading" } }))).toBe(false);
  expect(await run(listing({ id: MODEL, status: { value: "unloaded" } }))).toBe(false);
  expect(await run(listing({ id: MODEL }))).toBe(true);
  expect(await run(listing())).toBe(false);
  expect(await run(listing({ id: "other-model", status: { value: "loaded" } }))).toBe(false);
  expect(await run(listing({ id: "other-model" }))).toBe(false);
  expect(await run(() => Response.json({ data: [{ id: MODEL, status: { value: "loaded" } }] }, { status: 503 }))).toBe(false);
  expect(await run(() => Promise.reject(new TypeError("Unable to connect. Is the computer able to access the url?")))).toBe(false);
  expect(await run(() => new Response("not json", { status: 200 }))).toBe(false);
  expect(await run(() => Response.json({}))).toBe(false);
  expect(await run(() => Response.json({ data: null }))).toBe(false);
});

test("a stop and start during a probe keeps one probe loop", async () => {
  let release!: (up: boolean) => void;
  let calls = 0;
  const slow = createModelMonitor({
    clock,
    ledger,
    probe: () => {
      calls++;
      return new Promise<boolean>((resolve) => (release = resolve));
    },
    log: createLogger(() => {}, clock),
    onChange: () => {},
  });
  slow.start();
  clock.advance(MODEL_PROBE_INTERVAL_MS);
  slow.stop();
  slow.start();
  release(true);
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
      return calls === 2 ? new Promise<boolean>(() => {}) : Promise.resolve(false);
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
