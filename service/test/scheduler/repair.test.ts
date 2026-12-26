import { afterEach, beforeEach, expect, test } from "bun:test";
import { createBooking, getBooking } from "../../src/scheduler/bookings";
import { listQueue } from "../../src/scheduler/queue";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

const MIN = 60_000;
let t: SharingTestContext;
let a: number;
let b: number;
let start: number;
beforeEach(() => {
  t = createSharingTestContext();
  a = t.user("Person A").user.id;
  b = t.user("Person B").user.id;
  start = t.clock.now();
});
afterEach(() => {
  t.cleanup();
  cleanupTestDbs();
});
/** Runs `fn` while every write to `table` fails, as on a full disk. */
function failing(table: "bookings" | "queue_entries", op: "UPDATE" | "DELETE", fn: () => void) {
  t.ctx.db.run(`CREATE TRIGGER broken BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  try {
    fn();
  } catch {
  } finally {
    t.ctx.db.run("DROP TRIGGER broken");
  }
}
const s = () => t.sharing.scheduler;

test("PA-435: a booking whose close failed is closed on the next pass, as its turn ended, and frees its time", () => {
  const mine = seedBooking(t, a, start, start + 120 * MIN);
  t.engine.admit(a);
  t.clock.advance(10 * MIN);
  failing("bookings", "UPDATE", () => t.engine.release(a));
  expect(t.engine.current()).toBeNull();
  expect(getBooking(t.ctx.db, mine.id)!.state).toBe("active");
  t.clock.advance(5000);
  let changed = 0;
  s().subscribe((e) => void (e.type === "changed" && changed++));
  s().reconcile();
  const closed = getBooking(t.ctx.db, mine.id)!;
  expect(closed).toMatchObject({ state: "released", end_reason: "early_end", ended_at: start + 10 * MIN });
  expect(changed).toBe(1);
  s().reconcile();
  expect([getBooking(t.ctx.db, mine.id)!, changed]).toEqual([closed, 1]);
  expect(createBooking(t.ctx, b, { startAt: start + 60 * MIN, endAt: start + 75 * MIN }).state).toBe("scheduled");
});

test("PA-435: the repair closes only the booking left behind, not the one that runs", () => {
  const first = seedBooking(t, a, start, start + 15 * MIN);
  const second = seedBooking(t, a, start + 15 * MIN, start + 60 * MIN);
  t.engine.admit(a);
  failing("bookings", "UPDATE", () => t.clock.advance(15 * MIN));
  t.engine.admit(a);
  t.clock.advance(MIN);
  s().reconcile();
  expect(getBooking(t.ctx.db, first.id)).toMatchObject({ state: "completed", ended_at: start + 15 * MIN });
  expect(getBooking(t.ctx.db, second.id)!.state).toBe("active");
  expect(t.engine.current()?.kind).toBe("booked");
});

test("PA-435: a start whose second write failed is completed on the next pass", () => {
  s().setStreaming(b, true);
  t.engine.admit(a);
  s().joinQueue(b);
  t.engine.release(a);
  failing("queue_entries", "DELETE", () => t.engine.admit(b));
  expect([t.engine.current()?.holderUserId, listQueue(t.ctx.db).length]).toEqual([b, 1]);
  s().reconcile();
  expect(listQueue(t.ctx.db)).toEqual([]);
  t.engine.release(b);
  const mine = seedBooking(t, a, t.clock.now(), t.clock.now() + 60 * MIN);
  failing("bookings", "UPDATE", () => t.engine.admit(a));
  expect(getBooking(t.ctx.db, mine.id)!.state).toBe("scheduled");
  s().reconcile();
  expect(getBooking(t.ctx.db, mine.id)).toMatchObject({ state: "active", started_at: t.clock.now() });
});

test("a reply whose end cannot be written counts as over, and the quiet clock runs from its end", () => {
  const turn = t.engine.admit(a);
  if (!turn.ok) throw new Error("not admitted");
  const finish = t.startReply(turn.turn.id);
  t.clock.advance(9 * MIN);
  t.ctx.db.exec("CREATE TRIGGER broken BEFORE UPDATE OF last_reply_end_at ON turns BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  expect(finish).not.toThrow();
  t.ctx.db.exec("DROP TRIGGER broken");
  expect(t.engine.inflight(turn.turn.id)).toBe(0);
  expect(t.logLines.map((l) => JSON.parse(l)).filter((l) => l.level === "error")).toEqual([
    { ts: expect.any(String), level: "error", event: "scheduler.turn_write_failed", error_name: "SQLiteError" },
  ]);
  expect(s().deadlines().quietReleaseAt).toBe(start + 19 * MIN);
  t.clock.advance(10 * MIN - 1);
  expect(t.engine.current()).not.toBeNull();
  t.clock.advance(1);
  expect(t.engine.current()).toBeNull();
});

test("a turn's end is told and its grace runs out although no write of its booking works", () => {
  const mine = seedBooking(t, a, start, start + 120 * MIN);
  const r = t.engine.admit(a);
  if (!r.ok) throw new Error("not admitted");
  t.startReply(r.turn.id);
  t.ctx.db.exec("CREATE TRIGGER broken BEFORE UPDATE ON bookings BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  expect(t.engine.release(a)).toMatchObject({ endReason: "released" });
  expect(t.events(a).at(-1)).toEqual({ type: "turn_ended", turn_id: r.turn.id, reason: "released", grace_until: new Date(start + MIN).toISOString() });
  t.clock.advance(MIN - 1);
  expect([s().phase(), t.abortedReplies()]).toEqual(["handover", 0]);
  t.clock.advance(1);
  expect([s().phase() === "handover", t.abortedReplies()]).toEqual([false, 1]);
  t.ctx.db.exec("DROP TRIGGER broken");
  s().reconcile();
  expect(getBooking(t.ctx.db, mine.id)).toMatchObject({ state: "released", end_reason: "early_end", ended_at: start });
});

test("the grace runs out although a person who lost contact cannot be taken out of the queue", () => {
  const r = t.engine.admit(a);
  if (!r.ok) throw new Error("not admitted");
  t.startReply(r.turn.id);
  s().joinQueue(b);
  t.clock.advance(90_000);
  t.engine.release(a);
  t.ctx.db.exec("CREATE TRIGGER broken BEFORE DELETE ON queue_entries BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  t.clock.advance(MIN - 1);
  expect([s().phase(), t.abortedReplies()]).toEqual(["handover", 0]);
  t.clock.advance(1);
  // The pass after the next heartbeat.
  expect(() => s().reconcile()).toThrow("disk full");
  expect([s().phase(), t.abortedReplies()]).toEqual(["free", 1]);
  t.ctx.db.exec("DROP TRIGGER broken");
  s().reconcile();
  expect(listQueue(t.ctx.db)).toEqual([]);
});

test("S-13: at the end of the grace each turn's replies are cut, although another's abort throws", () => {
  seedBooking(t, a, start, start + 15 * MIN);
  const first = t.engine.admit(a);
  if (!first.ok) throw new Error("not admitted");
  t.startReply(first.turn.id);
  t.clock.advance(15 * MIN);
  const second = t.engine.current()!;
  expect(second.kind).toBe("walk_up");
  t.engine.trackInflight(second.id, () => {
    throw new Error("abort failed");
  });
  t.engine.release(a);
  t.clock.advance(MIN);
  expect([t.abortedReplies(), t.engine.inflight(first.turn.id), s().phase()]).toEqual([1, 0, "free"]);
});
