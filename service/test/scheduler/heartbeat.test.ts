import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { createHeartbeat, HEARTBEAT_GAP_MS, HEARTBEAT_INTERVAL_MS, recordRestartGap } from "../../src/scheduler/heartbeat";
import { createPauseLedger } from "../../src/scheduler/pause";
import { FakeClock } from "../support/fake-clock";
import { createSharingTestContext } from "../support/sharing-harness";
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

test("S-22: a gap between two ticks is a service outage, and a late tick or a failed beat is none", () => {
  const ledger = createPauseLedger(db, clock);
  const hb = createHeartbeat(db, clock, ledger);
  hb.start();
  clock.advance(HEARTBEAT_INTERVAL_MS);
  // Late by as much as is allowed.
  clock.jump(HEARTBEAT_GAP_MS);
  clock.advance(0);
  db.exec("CREATE TRIGGER broken BEFORE UPDATE OF heartbeat_at ON scheduler_state BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  clock.advance(10 * MIN);
  db.exec("DROP TRIGGER broken");
  expect(outageRows()).toEqual([]);

  const last = clock.now();
  clock.jump(4 * MIN);
  // A gap whose write fails is recorded by a later tick, and pauses nothing meanwhile.
  db.exec("CREATE TRIGGER broken BEFORE INSERT ON outages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  clock.advance(0);
  expect([outageRows(), ledger.outages(0, Infinity)]).toEqual([[], []]);
  db.exec("DROP TRIGGER broken");
  clock.advance(HEARTBEAT_INTERVAL_MS);
  expect(outageRows()).toEqual([{ kind: "service", started_at: last, ended_at: clock.now() }]);
  expect(ledger.isPaused()).toBe(false);
  // Set back, the clock leaves no gap, and neither does a stop.
  clock.jump(-60 * MIN);
  clock.advance(65 * MIN);
  hb.stop({ graceful: false });
  clock.advance(10 * MIN);
  hb.start();
  clock.advance(MIN);
  expect(outageRows()).toHaveLength(1);
  hb.stop({ graceful: false });
});

test("S-22: time in which the process stood still counts against nobody, whatever runs first afterwards", () => {
  for (const first of ["timer", "request"]) {
    const t = createSharingTestContext({ background: true });
    const [a, b] = [t.user("Person A").user.id, t.user("Person B").user.id];
    t.engine.admit(a);
    t.clock.advance(5 * MIN);
    // Longer than what is left of the 10 quiet minutes.
    t.clock.jump(20 * MIN);
    if (first === "request") expect(t.engine.admit(b)).toMatchObject({ ok: false, reason: "held" });
    t.clock.advance(5 * MIN - 1);
    expect([first, t.engine.current()?.holderUserId]).toEqual([first, a]);
    t.clock.advance(1);
    expect([first, t.engine.current()]).toEqual([first, null]);
    t.cleanup();
  }
});
