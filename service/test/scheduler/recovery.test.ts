import { afterEach, beforeEach, expect, test } from "bun:test";
import { getBooking } from "../../src/scheduler/bookings";
import { listQueue } from "../../src/scheduler/queue";
import { recoverAfterRestart } from "../../src/scheduler/recovery";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);

type Person = ReturnType<SharingTestContext["user"]>;

let t: SharingTestContext;
let a: Person;
let b: Person;
beforeEach(() => {
  t = createSharingTestContext();
  [a, b] = [t.user("Person A"), t.user("Person B")];
});
afterEach(() => t.cleanup());

/** The fields of the one `scheduler.recovered` line the restart logged. */
const report = (x: SharingTestContext) => {
  const lines = x.logLines.filter((l) => l.includes('"event":"scheduler.recovered"'));
  expect(lines).toHaveLength(1);
  const { queueEntriesRemoved, offersCleared, bookingsActivated, bookingsClosed } = JSON.parse(lines[0]!);
  return { queueEntriesRemoved, offersCleared, bookingsActivated, bookingsClosed };
};
const zero = { queueEntriesRemoved: 0, offersCleared: 0, bookingsActivated: 0, bookingsClosed: 0 };

// Each test writes the rows a crash between an engine commit and its listener's write leaves behind, then restarts.
const insertEntry = (userId: number, offeredAt: number | null = null) =>
  t.ctx.db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at, offered_at) VALUES (?, ?, ?, ?)", userId, t.clock.now(), t.clock.now(), offeredAt);
const insertTurn = (userId: number, kind: "walk_up" | "booked", startedAt: number, end?: { at: number; reason: string }) =>
  t.ctx.db.run(
    "INSERT INTO turns (holder_user_id, kind, started_at, last_request_at, ended_at, end_reason) VALUES (?, ?, ?, ?, ?, ?)",
    userId,
    kind,
    startedAt,
    startedAt,
    end?.at ?? null,
    end?.reason ?? null,
  );

/** A booking whose turn started and whose close was lost. Written after the seed's pass, which would repair it (PA-435). */
function seedLeftActive(userId: number, startAt: number, endAt: number) {
  const b = seedBooking(t, userId, startAt, endAt);
  t.ctx.db.run("UPDATE bookings SET state = 'active', started_at = start_at, ended_at = NULL, end_reason = NULL WHERE id = ?", b.id);
  return b;
}

test("a holder still listed in the queue is removed", () => {
  t.engine.admit(a.user.id);
  insertEntry(a.user.id);
  const t2 = t.restart();
  expect(listQueue(t2.ctx.db)).toEqual([]);
  expect(report(t2)).toEqual({ ...zero, queueEntriesRemoved: 1 });
});

test("PA-38: the holder's removed queue entry keeps its join time on the turn", () => {
  const joinedAt = t.clock.now();
  t.engine.admit(a.user.id);
  insertEntry(a.user.id);
  t.clock.advance(5 * MIN);
  const t2 = t.restart();
  expect(t2.ctx.db.get<{ queued_at: number | null }>("SELECT queued_at FROM turns WHERE id = ?", t2.engine.current()!.id)?.queued_at).toBe(joinedAt);
});

test("an offer standing while a turn is open is cleared", () => {
  t.engine.admit(a.user.id);
  insertEntry(b.user.id, t.clock.now());
  const t2 = t.restart();
  expect(listQueue(t2.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: null }]);
  expect(t2.sharing.scheduler.phase()).toBe("walk_up");
  expect(report(t2)).toEqual({ ...zero, offersCleared: 1 });
});

test("an open booked turn marks its booking active", () => {
  const booking = seedBooking(t, a.user.id, at(15), at(17));
  t.clock.advance(MIN);
  // The booked turn committed; its listener's markBookingStarted did not run.
  insertTurn(a.user.id, "booked", at(15, 1));
  const t2 = t.restart({ downMs: 5 * MIN });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "active", started_at: at(15, 1) });
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(report(t2)).toEqual({ ...zero, bookingsActivated: 1 });
});

// The mapping of the running code (Task 7): a turn ended after its booking's end closes the booking at its end.
test.each([
  ["booked_quiet", at(15, 40), { state: "released", end_reason: "booked_quiet", ended_at: at(15, 40) }],
  ["released", at(15, 40), { state: "released", end_reason: "early_end", ended_at: at(15, 40) }],
  ["admin_ended", at(15, 40), { state: "released", end_reason: "admin_ended", ended_at: at(15, 40) }],
  ["maintenance", at(15, 40), { state: "cancelled", end_reason: "maintenance", ended_at: at(15, 40) }],
  ["booking_ended", at(17, 30), { state: "completed", end_reason: "booking_ended", ended_at: at(17) }],
  ["booking_chained", at(17), { state: "completed", end_reason: "booking_chained", ended_at: at(17) }],
] as const)("an active booking whose turn ended %s is closed with the turn's end reason", (reason, endedAt, expected) => {
  const booking = seedLeftActive(a.user.id, at(15), at(17));
  insertTurn(a.user.id, "booked", at(15), { at: endedAt, reason });
  const t2 = t.restart({ downMs: 3 * HOUR });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject(expected);
  expect(report(t2)).toEqual({ ...zero, bookingsClosed: 1 });
});

test("the last of the owner's booked turns inside the window gives the end reason", () => {
  const booking = seedLeftActive(a.user.id, at(15), at(17));
  // A booked turn before the window, and two inside it.
  insertTurn(a.user.id, "booked", at(13), { at: at(14), reason: "booking_ended" });
  insertTurn(a.user.id, "booked", at(15), { at: at(15, 20), reason: "booked_quiet" });
  insertTurn(a.user.id, "booked", at(15, 30), { at: at(15, 50), reason: "released" });
  // A later booked turn, of a booking that starts at this one's end: outside the window.
  insertTurn(a.user.id, "booked", at(17), { at: at(17, 30), reason: "booked_quiet" });
  const t2 = t.restart({ downMs: 3 * HOUR });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "released", end_reason: "early_end", ended_at: at(15, 50) });
});

test("an active booking with no booked turn in its window is completed at its end", () => {
  const booking = seedLeftActive(a.user.id, at(13), at(14));
  // A's booked turn of an earlier booking, before this window.
  insertTurn(a.user.id, "booked", at(12), { at: at(12, 30), reason: "released" });
  const t2 = t.restart();
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "completed", end_reason: "booking_ended", ended_at: at(14) });
  expect(report(t2)).toEqual({ ...zero, bookingsClosed: 1 });
});

test("PA-47: a scheduled booking that ended more than a day before startup is closed as lost to the outage (PA-433)", () => {
  const old = seedBooking(t, a.user.id, at(15), at(16));
  const recent = seedBooking(t, b.user.id, at(16, 30), at(17));
  // Ends exactly one day before startup: the view no longer reads it.
  const edge = seedBooking(t, b.user.id, at(16), at(16, 30));
  // Down from 15:00 to 16:30 the next day: the view reads bookings that ended in the last day only.
  t.sharing.heartbeat.beat();
  const t2 = t.restart({ downMs: DAY + 90 * MIN });
  expect(getBooking(t2.ctx.db, old.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(15) });
  // Ended less than a day before: the first pass closes it, as it would without a restart.
  expect(getBooking(t2.ctx.db, recent.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16, 30) });
  expect(getBooking(t2.ctx.db, edge.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
  expect(report(t2)).toEqual({ ...zero, bookingsClosed: 2 });
});

test("OQ-2 at startup: with the maintenance switch on, a booking that ended more than a day before startup is cancelled for maintenance", () => {
  t.sharing.scheduler.setMaintenanceMode(true, { kind: "setup" });
  const booking = seedBooking(t, a.user.id, at(15, 30), at(16, 30));
  t.sharing.heartbeat.beat();
  const t2 = t.restart({ downMs: 2 * DAY });
  // As the running code cancels a booking that would start while the switch is on: at its start, nothing charged.
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(15, 30) });
  expect(report(t2)).toEqual({ ...zero, bookingsClosed: 1 });
});

test("repair is idempotent", () => {
  const booking = seedBooking(t, a.user.id, at(15), at(17));
  const old = seedBooking(t, b.user.id, at(10) - 2 * DAY, at(11) - 2 * DAY);
  const ended = seedLeftActive(b.user.id, at(13), at(14));
  insertTurn(a.user.id, "booked", at(15));
  insertEntry(a.user.id);
  insertEntry(b.user.id, at(15));
  const t2 = t.restart();
  expect(report(t2)).toEqual({ queueEntriesRemoved: 1, offersCleared: 1, bookingsActivated: 1, bookingsClosed: 2 });
  expect(recoverAfterRestart(t2.ctx, t2.engine)).toEqual(zero);
  expect(getBooking(t2.ctx.db, booking.id)?.state).toBe("active");
  expect(getBooking(t2.ctx.db, old.id)?.state).toBe("no_show");
  expect(getBooking(t2.ctx.db, ended.id)?.state).toBe("completed");
});
