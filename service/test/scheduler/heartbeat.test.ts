import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { createHeartbeat, HEARTBEAT_INTERVAL_MS, recordRestartGap } from "../../src/scheduler/heartbeat";
import { createPauseLedger } from "../../src/scheduler/pause";
import { FakeClock } from "../support/fake-clock";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

const MIN = 60_000;
let db: Db;
let clock: FakeClock;

beforeEach(() => {
  db = openTestDb().db;
  clock = new FakeClock();
});
afterEach(cleanupTestDbs);

const heartbeatAt = () => db.get<{ heartbeat_at: number | null }>("SELECT heartbeat_at FROM scheduler_state")!.heartbeat_at;
const outageRows = () =>
  db.all<{ kind: string; started_at: number; ended_at: number | null }>("SELECT kind, started_at, ended_at FROM outages ORDER BY id");

test("writes heartbeat_at every 5 seconds", () => {
  expect(HEARTBEAT_INTERVAL_MS).toBe(5_000);
  const hb = createHeartbeat(db, clock);
  let ticks = 0;
  hb.start(() => ticks++);
  clock.advance(15_000);
  expect(heartbeatAt()).toBe(clock.now());
  expect(ticks).toBe(3);
  clock.advance(4_999);
  expect(heartbeatAt()).toBe(clock.now() - 4_999);
  hb.stop({ graceful: false });
});

test("S-22: a restart records a service outage from the last heartbeat to startup", () => {
  const hb = createHeartbeat(db, clock);
  hb.beat();
  const beatAt = clock.now();
  clock.advance(20 * MIN);
  expect(recordRestartGap(db, clock, createPauseLedger(db, clock))).toEqual({ downMs: 20 * MIN });
  expect(outageRows()).toEqual([{ kind: "service", started_at: beatAt, ended_at: clock.now() }]);
});

test("an open model outage is closed at the last heartbeat on restart", () => {
  const ledger = createPauseLedger(db, clock);
  ledger.open("model", clock.now());
  clock.advance(MIN);
  createHeartbeat(db, clock).beat();
  const beatAt = clock.now();
  clock.advance(10 * MIN);
  const restarted = createPauseLedger(db, clock);
  expect(recordRestartGap(db, clock, restarted)).toEqual({ downMs: 10 * MIN });
  expect(outageRows()).toEqual([
    { kind: "model", started_at: beatAt - MIN, ended_at: beatAt },
    { kind: "service", started_at: beatAt, ended_at: clock.now() },
  ]);
  expect(restarted.isPaused()).toBe(false);
  expect(restarted.overlap(beatAt - MIN, clock.now())).toBe(11 * MIN);
});

test("a fresh database records no outage", () => {
  expect(recordRestartGap(db, clock, createPauseLedger(db, clock))).toEqual({ downMs: 0 });
  expect(outageRows()).toEqual([]);
});

test("a heartbeat later than now (clock moved back) records no outage and does not throw", () => {
  createPauseLedger(db, clock).open("model", clock.now() + 30_000);
  db.run("UPDATE scheduler_state SET heartbeat_at = ?", clock.now() + 60_000);
  const restarted = createPauseLedger(db, clock);
  expect(recordRestartGap(db, clock, restarted)).toEqual({ downMs: 0 });
  // No service outage; the model outage left open is closed, clamped to its start.
  expect(outageRows()).toEqual([{ kind: "model", started_at: clock.now() + 30_000, ended_at: clock.now() + 30_000 }]);
  expect(restarted.isPaused()).toBe(false);
});

test("a graceful stop writes a final heartbeat and a crash stop does not", () => {
  const hb = createHeartbeat(db, clock);
  hb.start();
  clock.advance(HEARTBEAT_INTERVAL_MS + 1_000);
  hb.stop({ graceful: false });
  const last = heartbeatAt();
  expect(last).toBe(clock.now() - 1_000);
  clock.advance(HEARTBEAT_INTERVAL_MS * 3);
  expect(heartbeatAt()).toBe(last);
  expect(clock.pendingTimers()).toBe(0);

  hb.start();
  clock.advance(1_000);
  hb.stop({ graceful: true });
  expect(heartbeatAt()).toBe(clock.now());
  expect(clock.pendingTimers()).toBe(0);
});

test("a throwing onTick or a failed beat does not escape the timer or stop the heartbeat", () => {
  const hb = createHeartbeat(db, clock);
  hb.start(() => {
    throw new Error("tick failed");
  });
  expect(() => clock.advance(15_000)).not.toThrow();
  expect(heartbeatAt()).toBe(clock.now());

  // The next beat's write fails once; the one after still lands.
  db.exec(
    `CREATE TRIGGER fail_once BEFORE UPDATE OF heartbeat_at ON scheduler_state WHEN NEW.heartbeat_at = ${clock.now() + HEARTBEAT_INTERVAL_MS} BEGIN SELECT RAISE(ABORT, 'beat failed'); END`,
  );
  const before = heartbeatAt();
  expect(() => clock.advance(HEARTBEAT_INTERVAL_MS)).not.toThrow();
  expect(heartbeatAt()).toBe(before);
  clock.advance(HEARTBEAT_INTERVAL_MS);
  expect(heartbeatAt()).toBe(clock.now());
  hb.stop({ graceful: false });
});
