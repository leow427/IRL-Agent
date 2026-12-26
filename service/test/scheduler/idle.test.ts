import { afterEach, beforeEach, expect, test } from "bun:test";
import { buildStatus } from "../../src/scheduler/status";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

const MIN = 60_000;
let t: SharingTestContext;
let a: number;
let b: number;
beforeEach(() => {
  t = createSharingTestContext();
  a = t.user("Person A").user.id;
  b = t.user("Person B").user.id;
});
afterEach(() => {
  t.cleanup();
  cleanupTestDbs();
});
const s = () => t.sharing.scheduler;
const may = () => buildStatus(t.ctx, a).machine.agents_may_resume;
const admin = () => ({ kind: "user" as const, userId: b, deviceId: 1 });
/** Checks that the 5 minutes start now. */
const startsNow = () => {
  expect(may()).toBe(false);
  t.clock.advance(5 * MIN - 1);
  expect(may()).toBe(false);
  t.clock.advance(1);
  expect(may()).toBe(true);
};

test("PA-431: agents may resume once the machine has been free for 5 minutes, and open clients are told once", () => {
  t.engine.admit(b);
  t.clock.advance(MIN);
  t.engine.release(b);
  let changed = 0;
  s().subscribe((e) => void (e.type === "changed" && changed++));
  startsNow();
  expect(changed).toBe(1);
  t.clock.advance(60 * MIN);
  expect([may(), changed]).toEqual([true, 1]);
});

test("PA-431: a turn, a place in the queue and an offer each start the 5 minutes again", () => {
  t.clock.advance(4 * MIN);
  t.engine.admit(b);
  expect(may()).toBe(false);
  t.engine.release(b);
  startsNow();
  s().joinQueue(b);
  expect(may()).toBe(false);
  s().leaveQueue(b);
  startsNow();
});

test("PA-431: a reply still running after a turn keeps the machine from counting as free", () => {
  const r = t.engine.admit(b);
  const done = t.startReply(r.ok ? r.turn.id : 0);
  t.engine.release(b);
  t.clock.advance(30_000);
  expect(may()).toBe(false);
  done();
  startsNow();
});

test("PA-431: a reserved booking keeps agents paused, and one about to start does not", () => {
  seedBooking(t, b, t.clock.now() + 6 * MIN, t.clock.now() + 60 * MIN);
  startsNow();
  t.clock.advance(MIN);
  expect([s().phase(), may()]).toEqual(["reserved", false]);
  t.clock.advance(5 * MIN);
  expect(s().phase()).toBe("free");
  startsNow();
});

test("PA-431: a booking that starts within the 5 minutes is ready exactly at its start", () => {
  const at = t.clock.now() + 3 * MIN;
  const booking = seedBooking(t, a, at, at + 60 * MIN);
  const ready: number[] = [];
  s().subscribe((e) => void (e.type === "notify" && e.event.type === "booking_ready" && e.event.booking_id === booking.id && ready.push(t.clock.now())));
  t.clock.advance(10 * MIN);
  expect(ready).toEqual([at]);
});

test("PA-431: maintenance and an outage keep agents paused, and the 5 minutes start after them", () => {
  s().setMaintenanceMode(true, admin());
  t.clock.advance(10 * MIN);
  expect(may()).toBe(false);
  s().setMaintenanceMode(false, admin());
  startsNow();
  t.sharing.ledger.open("model", t.clock.now());
  s().reconcile({ changed: true });
  t.clock.advance(10 * MIN);
  expect(may()).toBe(false);
  t.sharing.ledger.close("model", t.clock.now());
  s().reconcile({ changed: true });
  startsNow();
});

test("PA-431: a restart starts the 5 minutes again", () => {
  t.clock.advance(4 * MIN);
  t.sharing.heartbeat.beat();
  t = t.restart({ downMs: 30 * MIN });
  startsNow();
});

test("PA-431: a gap of a process that goes on starts the 5 minutes again, as a restart does", () => {
  t.cleanup();
  t = createSharingTestContext({ background: true });
  t.clock.advance(MIN);
  t.clock.jump(10 * MIN);
  t.clock.advance(0);
  expect(t.sharing.scheduler.agentsMayResume()).toBe(false);
  t.clock.advance(5 * MIN);
  expect(t.sharing.scheduler.agentsMayResume()).toBe(true);
});
