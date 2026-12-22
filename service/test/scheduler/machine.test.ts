import { expect, test } from "bun:test";
import {
  currentBooking,
  deadlines,
  expectedFreeAt,
  limitAnchor,
  nextAction,
  nextWake,
  phaseOf,
  reservedBooking,
  type MachineAction,
  type MachineView,
  type ViewBooking,
  type ViewQueueEntry,
  type ViewTurn,
} from "../../src/scheduler/machine";
import { readDurations } from "../../src/scheduler/setting-constraints";
import type { TurnEndReason } from "../../src/scheduler/types";
import { SETTINGS, type Settings } from "../../src/settings";

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 1, 15, 0, 0);
const A = 1;
const B = 2;
const D = readDurations({ get: (key) => SETTINGS[key].default } as Settings);

/** An outage from its start to its end, or still open with null. */
type Outage = [number, number | null];

/** A view at NOW with default durations; `elapsed` and `dueAt` follow the outages as the pause ledger does. */
function view(o: Partial<Omit<MachineView, "paused" | "elapsed" | "dueAt">> & { outages?: Outage[] } = {}): MachineView {
  const { outages = [], ...rest } = o;
  const now = rest.now ?? NOW;
  const paused = outages.some(([, end]) => end === null);
  const elapsed = (from: number) => {
    if (now <= from) return 0;
    const spans = outages
      .map(([s, e]) => [Math.max(s, from), Math.min(e ?? now, now)] as const)
      .filter(([s, e]) => e > s)
      .sort((x, y) => x[0] - y[0]);
    let lost = 0;
    let reached = -Infinity;
    for (const [s, e] of spans) {
      if (e <= reached) continue;
      lost += e - Math.max(s, reached);
      reached = e;
    }
    return now - from - lost;
  };
  const dueAt = (anchor: number, duration: number) => {
    if (paused) return null;
    const done = elapsed(anchor);
    return done >= duration ? now : now + duration - done;
  };
  return { now, paused, elapsed, dueAt, d: D, maintenanceMode: false, blocks: [], turn: null, handover: null, bookings: [], queue: [], ...rest };
}

const entry = (id: number, o: Partial<ViewQueueEntry> = {}): ViewQueueEntry => ({
  id, userId: 100 + id, joinedAt: NOW - MIN, lastContactAt: NOW, offeredAt: null, streaming: false, ...o,
});
const walkUp = (o: Partial<ViewTurn> = {}): ViewTurn => ({
  id: 1, holderUserId: A, kind: "walk_up", startedAt: NOW - 5 * MIN, quietFrom: NOW - MIN, stillHereAt: null, inflight: 0, bookingId: null, ...o,
});
const bookedTurn = (o: Partial<ViewTurn> = {}): ViewTurn => walkUp({ kind: "booked", bookingId: 10, ...o });
const booking = (id: number, ownerUserId: number, startAt: number, endAt: number, o: Partial<ViewBooking> = {}): ViewBooking => ({
  id, ownerUserId, startAt, endAt, state: "scheduled", startedAt: null, ...o,
});
/** Person A's running booking 10, from 13:00 to `endAt`. */
const runningB = (endAt: number) => booking(10, A, NOW - 2 * HOUR, endAt, { state: "active", startedAt: NOW - 2 * HOUR });

test("4.3 Free: a free machine needs no action", () => {
  expect(nextAction(view({}))).toBeNull();
  expect(phaseOf(view({}))).toBe("free");
});

test("4.3 Free to Offered: someone waiting gets an offer", () => {
  expect(nextAction(view({ queue: [entry(1)] }))).toEqual({ type: "make_offer", entryId: 1 });
  // The head of the queue is offered first.
  expect(nextAction(view({ queue: [entry(1), entry(2)] }))).toEqual({ type: "make_offer", entryId: 1 });
  const offered = view({ queue: [entry(1, { offeredAt: NOW })] });
  expect(phaseOf(offered)).toBe("offered");
  expect(nextAction(offered)).toBeNull();
});

test("4.3 Offered: the offer lapses at exactly the claim window", () => {
  const at = (offeredAt: number) => view({ queue: [entry(1, { offeredAt }), entry(2)] });
  expect(nextAction(at(NOW - 2 * MIN + 1))).toBeNull();
  expect(deadlines(at(NOW - 2 * MIN + 1)).offerExpiresAt).toBe(NOW + 1);
  expect(nextAction(at(NOW - 2 * MIN))).toEqual({ type: "offer_lapsed", entryId: 1 });
});

test("4.3 Free to Reserved: a booking start on a free machine reserves it", () => {
  const b = booking(20, B, NOW, NOW + HOUR);
  const v = view({ bookings: [b] });
  expect(phaseOf(v)).toBe("reserved");
  expect(reservedBooking(v)).toEqual(b);
  expect(nextAction(v)).toBeNull();
  expect(deadlines(v).noShowAt).toBe(NOW + 5 * MIN);
  expect(phaseOf(view({ bookings: [booking(20, B, NOW + 1, NOW + HOUR)] }))).toBe("free");
});

test("4.3 Reserved to Free: no-show at exactly 5 minutes after start", () => {
  const at = (startAt: number) => view({ bookings: [booking(20, B, startAt, startAt + HOUR)] });
  expect(nextAction(at(NOW - 5 * MIN + 1))).toBeNull();
  expect(nextAction(at(NOW - 5 * MIN))).toEqual({ type: "close_unstarted_booking", bookingId: 20 });
});

test("4.3 Booked to Handover: the booking ends with someone next", () => {
  const turn = bookedTurn();
  expect(nextAction(view({ turn, bookings: [runningB(NOW)], queue: [entry(1)] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_ended", at: NOW,
  });
  expect(nextAction(view({ turn, bookings: [runningB(NOW), booking(20, B, NOW, NOW + HOUR)] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_ended", at: NOW,
  });
  // One millisecond before the end nothing happens.
  expect(nextAction(view({ turn, bookings: [runningB(NOW + 1)], queue: [entry(1)] }))).toBeNull();
});

test("4.3 Booked to WalkUp: the booking ends with nothing next and nobody waiting", () => {
  const v = view({ turn: bookedTurn(), bookings: [runningB(NOW)] });
  expect(currentBooking(v)?.id).toBe(10);
  expect(nextAction(v)).toEqual({ type: "continue_as_walk_up", turnId: 1, bookingId: 10, at: NOW });
  // A later booking of another owner is not "next" (PA-33).
  expect(nextAction(view({ turn: bookedTurn(), bookings: [runningB(NOW), booking(20, B, NOW + 15 * MIN, NOW + HOUR)] }))).toEqual({
    type: "continue_as_walk_up", turnId: 1, bookingId: 10, at: NOW,
  });
  // A maintenance block covering the end hands over instead.
  expect(nextAction(view({ turn: bookedTurn(), bookings: [runningB(NOW)], blocks: [{ id: 1, startAt: NOW, endAt: NOW + HOUR }] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_ended", at: NOW,
  });
});

test("4.3 Booked to Free: quiet release at 30 minutes", () => {
  const at = (quietFrom: number) => view({ turn: bookedTurn({ quietFrom }), bookings: [runningB(NOW + HOUR)] });
  expect(nextAction(at(NOW - 30 * MIN + 1))).toBeNull();
  expect(deadlines(at(NOW - 20 * MIN)).quietReleaseAt).toBe(NOW + 10 * MIN);
  expect(nextAction(at(NOW - 30 * MIN))).toEqual({ type: "end_turn", turnId: 1, reason: "booked_quiet", at: NOW });
});

test("still-here moves the release to 60 quiet minutes and a later prompt cancels it", () => {
  const at = (quietFrom: number, stillHereAt: number | null) =>
    view({ turn: bookedTurn({ quietFrom, stillHereAt }), bookings: [runningB(NOW + 2 * HOUR)] });
  // Still here at 26 quiet minutes: nothing at 30, release at exactly 60.
  expect(nextAction(at(NOW - 30 * MIN, NOW - 4 * MIN))).toBeNull();
  expect(deadlines(at(NOW - 30 * MIN, NOW - 4 * MIN)).quietReleaseAt).toBe(NOW + 30 * MIN);
  expect(nextAction(at(NOW - 60 * MIN + 1, NOW - 34 * MIN))).toBeNull();
  expect(nextAction(at(NOW - 60 * MIN, NOW - 34 * MIN))).toEqual({ type: "end_turn", turnId: 1, reason: "booked_quiet_final", at: NOW });
  // A prompt after still-here moved quietFrom past it: back to the 30-minute release.
  expect(nextAction(at(NOW - 30 * MIN, NOW - 30 * MIN - 1))).toEqual({ type: "end_turn", turnId: 1, reason: "booked_quiet", at: NOW });
  // Still-here at the same instant as the last prompt still holds.
  expect(nextAction(at(NOW - 30 * MIN, NOW - 30 * MIN))).toBeNull();
});

test("the card is due at quiet release minus the lead", () => {
  const quietFrom = NOW - 10 * MIN;
  const bookedQuiet = view({ turn: bookedTurn({ quietFrom }), bookings: [runningB(NOW + HOUR)] });
  expect(deadlines(bookedQuiet).cardAt).toBe(quietFrom + 25 * MIN);
  // No second card once still-here holds the booking (PA-36), and none for a walk-up turn.
  expect(deadlines(view({ turn: bookedTurn({ quietFrom, stillHereAt: NOW }), bookings: [runningB(NOW + HOUR)] })).cardAt).toBeNull();
  expect(deadlines(view({ turn: walkUp({ quietFrom }) })).cardAt).toBeNull();
});

test("4.3 WalkUp to Handover: a booking of another owner starts", () => {
  expect(nextAction(view({ turn: walkUp(), bookings: [booking(20, B, NOW + 1, NOW + HOUR)] }))).toBeNull();
  expect(nextAction(view({ turn: walkUp(), bookings: [booking(20, B, NOW, NOW + HOUR)] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_starting", at: NOW,
  });
});

test("PA-32: a walk-up holder's own booking start converts the turn", () => {
  expect(nextAction(view({ turn: walkUp(), bookings: [booking(20, A, NOW, NOW + HOUR)] }))).toEqual({
    type: "start_own_booking", turnId: 1, bookingId: 20, at: NOW,
  });
});

test("PA-32: back-to-back bookings of one owner chain", () => {
  const v = view({ turn: bookedTurn(), bookings: [runningB(NOW), booking(20, A, NOW, NOW + HOUR)], queue: [entry(1)] });
  expect(nextAction(v)).toEqual({ type: "start_own_booking", turnId: 1, bookingId: 20, at: NOW });
});

test("4.3 WalkUp to Handover: the turn ends 15 minutes after the first joiner", () => {
  const at = (joinedAt: number) =>
    view({ turn: walkUp({ startedAt: NOW - HOUR, quietFrom: NOW }), queue: [entry(1, { joinedAt }), entry(2, { joinedAt: joinedAt + MIN })] });
  expect(limitAnchor(at(NOW - 10 * MIN))).toBe(NOW - 10 * MIN);
  expect(deadlines(at(NOW - 10 * MIN)).limitAt).toBe(NOW + 5 * MIN);
  expect(nextAction(at(NOW - 15 * MIN + 1))).toBeNull();
  expect(nextAction(at(NOW - 15 * MIN))).toEqual({ type: "end_turn", turnId: 1, reason: "queue_turn_over", at: NOW });
});

test("the limit anchor is the turn start when the queue was already waiting", () => {
  const v = view({ turn: walkUp({ startedAt: NOW - 5 * MIN, quietFrom: NOW }), queue: [entry(1, { joinedAt: NOW - 20 * MIN })] });
  expect(limitAnchor(v)).toBe(NOW - 5 * MIN);
  expect(deadlines(v).limitAt).toBe(NOW + 10 * MIN);
  expect(nextAction(v)).toBeNull();
});

test("no limit applies while the queue is empty", () => {
  const walkUpAlone = view({ turn: walkUp({ startedAt: NOW - 2 * HOUR }) });
  expect(deadlines(walkUpAlone).limitAt).toBeNull();
  expect(limitAnchor(walkUpAlone)).toBeNull();
  expect(nextAction(walkUpAlone)).toBeNull();
});

test("4.3 WalkUp to Free: quiet lapse at exactly 10 minutes", () => {
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW - 10 * MIN + 1 }) }))).toBeNull();
  expect(deadlines(view({ turn: walkUp({ quietFrom: NOW - 4 * MIN }) })).quietReleaseAt).toBe(NOW + 6 * MIN);
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW - 10 * MIN }) }))).toEqual({ type: "end_turn", turnId: 1, reason: "walk_up_quiet", at: NOW });
});

test("a quiet end noticed late is dated to when the paused quiet timer ran out", () => {
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW - 3 * HOUR }) }))).toEqual({ type: "end_turn", turnId: 1, reason: "walk_up_quiet", at: NOW - 3 * HOUR + 10 * MIN });
  const outages: Outage[] = [[NOW - 50 * MIN, NOW - 5 * MIN]];
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW - 54 * MIN }), outages }))).toBeNull();
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW - 60 * MIN }), outages }))).toEqual({ type: "end_turn", turnId: 1, reason: "walk_up_quiet", at: NOW - 50 * MIN });
  // 5 quiet minutes before the outage and 5 after it: the timer paused, so the end is not the last activity plus 10 minutes.
  const crossed: Outage[] = [[NOW - 50 * MIN, NOW - 20 * MIN]];
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW - 55 * MIN }), outages: crossed }))).toEqual({ type: "end_turn", turnId: 1, reason: "walk_up_quiet", at: NOW - 15 * MIN });
  const booked = (stillHereAt: number | null) => view({ turn: bookedTurn({ quietFrom: NOW - 2 * HOUR, stillHereAt }), bookings: [runningB(NOW + HOUR)] });
  expect(nextAction(booked(null))).toEqual({ type: "end_turn", turnId: 1, reason: "booked_quiet", at: NOW - 90 * MIN });
  expect(nextAction(booked(NOW - 2 * HOUR))).toEqual({ type: "end_turn", turnId: 1, reason: "booked_quiet_final", at: NOW - HOUR });
});

test("F-3: a quiet time that ran out before a booking's end or a start comes first, dated to when it ran out", () => {
  const quiet = (reason: TurnEndReason, at: number): MachineAction => ({ type: "end_turn", turnId: 1, reason, at });
  // The booked turn went quiet at 13:05 and the booking ended at 14:00, both found at 15:00.
  expect(nextAction(view({ turn: bookedTurn({ quietFrom: NOW - 115 * MIN }), bookings: [runningB(NOW - HOUR)] }))).toEqual(quiet("booked_quiet", NOW - 85 * MIN));
  // A walk-up turn quiet from 14:00 before another person's booking or a block started at 14:30.
  const walk = walkUp({ startedAt: NOW - 2 * HOUR, quietFrom: NOW - HOUR });
  expect(nextAction(view({ turn: walk, bookings: [booking(20, B, NOW - 30 * MIN, NOW + HOUR)] }))).toEqual(quiet("walk_up_quiet", NOW - 50 * MIN));
  expect(nextAction(view({ turn: walk, blocks: [{ id: 1, startAt: NOW - 30 * MIN, endAt: NOW + HOUR }] }))).toEqual(quiet("walk_up_quiet", NOW - 50 * MIN));
  // Quiet from 14:25: the start at 14:30 came first.
  const late = walkUp({ startedAt: NOW - 2 * HOUR, quietFrom: NOW - 35 * MIN });
  expect(nextAction(view({ turn: late, bookings: [booking(20, B, NOW - 30 * MIN, NOW + HOUR)] }))).toEqual({ type: "end_turn", turnId: 1, reason: "booking_starting", at: NOW - 30 * MIN });
  expect(nextAction(view({ turn: late, bookings: [booking(20, A, NOW - 30 * MIN, NOW + HOUR)] }))).toEqual({ type: "start_own_booking", turnId: 1, bookingId: 20, at: NOW - 30 * MIN });
  expect(nextAction(view({ turn: late, blocks: [{ id: 1, startAt: NOW - 30 * MIN, endAt: NOW + HOUR }] }))).toEqual({ type: "end_turn", turnId: 1, reason: "maintenance", at: NOW - 30 * MIN });
  // A start before the turn began dates the end to the turn's start, never before it.
  expect(nextAction(view({ turn: walkUp({ quietFrom: NOW }), blocks: [{ id: 1, startAt: NOW - 30 * MIN, endAt: NOW + HOUR }] }))).toEqual({ type: "end_turn", turnId: 1, reason: "maintenance", at: NOW - 5 * MIN });
  // A booking's end with nothing quiet before it is dated to the booking's end.
  expect(nextAction(view({ turn: bookedTurn({ startedAt: NOW - 2 * HOUR, quietFrom: NOW - 70 * MIN }), bookings: [runningB(NOW - HOUR)] }))).toEqual({ type: "continue_as_walk_up", turnId: 1, bookingId: 10, at: NOW - HOUR });
  // The S-08 limit ran out at 14:45, 15 minutes after a join at 14:30; a quiet time that ran out at 14:40 comes first.
  const joined = [entry(1, { joinedAt: NOW - 30 * MIN, streaming: true })];
  expect(nextAction(view({ turn: walkUp({ startedAt: NOW - 2 * HOUR, quietFrom: NOW - 20 * MIN }), queue: joined }))).toEqual({ type: "end_turn", turnId: 1, reason: "queue_turn_over", at: NOW - 15 * MIN });
  expect(nextAction(view({ turn: walkUp({ startedAt: NOW - 2 * HOUR, quietFrom: NOW - 30 * MIN }), queue: joined }))).toEqual(quiet("walk_up_quiet", NOW - 20 * MIN));
  // A reply in flight keeps the turn from going quiet, so the booking's end applies.
  expect(nextAction(view({ turn: bookedTurn({ quietFrom: NOW - 115 * MIN, inflight: 1 }), bookings: [runningB(NOW - HOUR)] }))).toMatchObject({ type: "continue_as_walk_up" });
});

test("PA-24: quiet time does not run while a reply is in flight", () => {
  const walking = view({ turn: walkUp({ quietFrom: NOW - 20 * MIN, inflight: 1 }) });
  expect(nextAction(walking)).toBeNull();
  expect(deadlines(walking).quietReleaseAt).toBeNull();
  const booked = view({ turn: bookedTurn({ quietFrom: NOW - 50 * MIN, inflight: 1 }), bookings: [runningB(NOW + HOUR)] });
  expect(nextAction(booked)).toBeNull();
  expect(deadlines(booked)).toMatchObject({ quietReleaseAt: null, cardAt: null });
});

test("4.3 Handover: it finishes when replies drain or at the grace", () => {
  const at = (inflight: number, graceUntil: number) =>
    view({ handover: { endedTurnId: 5, holderUserId: A, endedAt: graceUntil - 60 * SEC, graceUntil, inflight }, queue: [entry(1)] });
  expect(phaseOf(at(1, NOW + 1))).toBe("handover");
  expect(deadlines(at(1, NOW + 1)).handoverUntil).toBe(NOW + 1);
  expect(nextAction(at(0, NOW + 30 * SEC))).toEqual({ type: "finish_handover", turnId: 5 });
  // While it stands, the queue is not offered.
  expect(nextAction(at(1, NOW + 1))).toBeNull();
  expect(nextAction(at(1, NOW))).toEqual({ type: "finish_handover", turnId: 5 });
});

test("S-22: paused timers do not fire and their deadlines are null", () => {
  const outages: Outage[] = [[NOW - 30 * SEC, null]];
  // Walk-up quiet.
  const quiet = view({ outages, turn: walkUp({ quietFrom: NOW - 20 * MIN }) });
  expect(nextAction(quiet)).toBeNull();
  expect(deadlines(quiet).quietReleaseAt).toBeNull();
  // Queue limit.
  const limit = view({ outages, turn: walkUp({ startedAt: NOW - HOUR, quietFrom: NOW }), queue: [entry(1, { joinedAt: NOW - 20 * MIN, streaming: true })] });
  expect(nextAction(limit)).toBeNull();
  expect(deadlines(limit).limitAt).toBeNull();
  // No-show.
  const noShow = view({ outages, bookings: [booking(20, B, NOW - 10 * MIN, NOW + HOUR)] });
  expect(nextAction(noShow)).toBeNull();
  expect(deadlines(noShow).noShowAt).toBeNull();
  // Claim window.
  const claim = view({ outages, queue: [entry(1, { offeredAt: NOW - 10 * MIN, streaming: true })] });
  expect(nextAction(claim)).toBeNull();
  expect(deadlines(claim).offerExpiresAt).toBeNull();
  // Contact timeout.
  const contact = view({ outages, turn: walkUp({ quietFrom: NOW }), queue: [entry(1, { lastContactAt: NOW - 10 * MIN })] });
  expect(nextAction(contact)).toBeNull();
  expect(nextWake(contact)).toBeNull();
  // Booked quiet release and card.
  const booked = view({ outages, turn: bookedTurn({ quietFrom: NOW - 40 * MIN }), bookings: [runningB(NOW + HOUR)] });
  expect(nextAction(booked)).toBeNull();
  expect(deadlines(booked)).toMatchObject({ quietReleaseAt: null, cardAt: null });
  // A closed outage extends the timer by its length.
  const extended = view({ outages: [[NOW - 5 * MIN, NOW - 2 * MIN]], turn: walkUp({ quietFrom: NOW - 12 * MIN }) });
  expect(nextAction(extended)).toBeNull();
  expect(deadlines(extended).quietReleaseAt).toBe(NOW + MIN);
});

test("S-22: booking start and end still act while paused", () => {
  const outages: Outage[] = [[NOW - HOUR, null]];
  const start = view({ outages, bookings: [booking(20, B, NOW, NOW + HOUR)] });
  expect(phaseOf(start)).toBe("reserved");
  expect(nextAction(view({ outages, turn: walkUp(), bookings: [booking(20, B, NOW, NOW + HOUR)] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_starting", at: NOW,
  });
  expect(nextAction(view({ outages, turn: bookedTurn(), bookings: [runningB(NOW)], queue: [entry(1)] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_ended", at: NOW,
  });
  expect(nextAction(view({ outages, turn: bookedTurn(), bookings: [runningB(NOW)] }))).toEqual({
    type: "continue_as_walk_up", turnId: 1, bookingId: 10, at: NOW,
  });
  // The booking's end stays on the wall clock.
  expect(nextWake(start)).toBe(NOW + HOUR);
});

test("S-18: an entry without a stream loses contact at exactly 2 minutes", () => {
  const at = (lastContactAt: number, streaming = false) =>
    view({ turn: walkUp({ quietFrom: NOW }), queue: [entry(1, { streaming: true, lastContactAt: NOW - HOUR }), entry(2, { lastContactAt, streaming })] });
  expect(nextAction(at(NOW - 2 * MIN + 1))).toBeNull();
  expect(nextAction(at(NOW - 2 * MIN))).toEqual({ type: "remove_queue_entry", entryId: 2 });
  // A streaming entry never loses contact; the next lost one is removed instead.
  expect(nextAction(at(NOW - 2 * MIN, true))).toBeNull();
  expect(nextAction(view({ queue: [entry(1, { streaming: true, lastContactAt: NOW - HOUR }), entry(2, { lastContactAt: NOW - 3 * MIN }), entry(3, { lastContactAt: NOW - 5 * MIN })] }))).toEqual({
    type: "remove_queue_entry", entryId: 2,
  });
});

test("PA-34: an offer is withdrawn when a booking start arrives", () => {
  const v = view({ bookings: [booking(20, B, NOW, NOW + HOUR)], queue: [entry(1, { offeredAt: NOW - MIN })] });
  expect(phaseOf(v)).toBe("reserved");
  expect(nextAction(v)).toEqual({ type: "withdraw_offer", entryId: 1 });
  // Without an offer the queue waits behind the reservation.
  expect(nextAction(view({ bookings: [booking(20, B, NOW, NOW + HOUR)], queue: [entry(1)] }))).toBeNull();
});

test("4.3 maintenance: the switch or a block ends the turn and withdraws offers", () => {
  const block = { id: 1, startAt: NOW, endAt: NOW + HOUR };
  const maint = { type: "end_turn", turnId: 1, reason: "maintenance" } as const;
  expect(nextAction(view({ maintenanceMode: true, turn: walkUp() }))).toEqual(maint);
  expect(nextAction(view({ maintenanceMode: true, turn: bookedTurn(), bookings: [runningB(NOW + HOUR)] }))).toEqual(maint);
  expect(nextAction(view({ blocks: [block], turn: walkUp() }))).toEqual({ ...maint, at: NOW });
  expect(nextAction(view({ blocks: [{ ...block, startAt: NOW + 1 }], turn: walkUp() }))).toBeNull();
  expect(nextAction(view({ blocks: [{ ...block, endAt: NOW }] }))).toBeNull();
  const offered = [entry(1, { offeredAt: NOW })];
  expect(nextAction(view({ maintenanceMode: true, queue: offered }))).toEqual({ type: "withdraw_offer", entryId: 1 });
  expect(nextAction(view({ blocks: [block], queue: offered }))).toEqual({ type: "withdraw_offer", entryId: 1 });
  // No offer is made while it lasts.
  const waiting = view({ blocks: [block], queue: [entry(1)] });
  expect(nextAction(waiting)).toBeNull();
  expect(phaseOf(waiting)).toBe("maintenance");
  expect(phaseOf(view({ maintenanceMode: true }))).toBe("maintenance");
});

test("OQ-2: a booking reserved or starting while the switch is on is cancelled for maintenance, never closed as a no-show", () => {
  const on = (b: ViewBooking) => nextAction(view({ maintenanceMode: true, bookings: [b] }));
  const cancel = { type: "cancel_for_maintenance", bookingId: 20 } as const;
  expect(on(booking(20, B, NOW - MIN, NOW + HOUR))).toEqual(cancel);
  expect(on(booking(20, B, NOW, NOW + HOUR))).toEqual(cancel);
  expect(on(booking(20, B, NOW + 1, NOW + HOUR))).toBeNull();
  // Past its no-show window, or past its whole window: still cancelled, not closed.
  expect(on(booking(20, B, NOW - 10 * MIN, NOW + HOUR))).toEqual(cancel);
  expect(on(booking(20, B, NOW - 2 * HOUR, NOW - HOUR))).toEqual(cancel);
});

test("PA-47: a booking whose whole window passed unstarted is closed", () => {
  expect(nextAction(view({ bookings: [booking(20, B, NOW - 2 * HOUR, NOW - HOUR)] }))).toEqual({ type: "close_unstarted_booking", bookingId: 20 });
  expect(nextAction(view({ bookings: [booking(20, B, NOW - 15 * MIN, NOW)] }))).toEqual({ type: "close_unstarted_booking", bookingId: 20 });
  // Even while paused, and while a block covers now.
  expect(nextAction(view({ outages: [[NOW - 3 * HOUR, null]], blocks: [{ id: 1, startAt: NOW - MIN, endAt: NOW + HOUR }], bookings: [booking(20, B, NOW - 2 * HOUR, NOW - HOUR)] }))).toEqual({
    type: "close_unstarted_booking", bookingId: 20,
  });
  // The no-show deadline never passes the booking's end.
  expect(deadlines(view({ bookings: [booking(20, B, NOW - MIN, NOW + 2 * MIN)] })).noShowAt).toBe(NOW + 2 * MIN);
});

test("PA-30: simultaneous due transitions follow the priority order", () => {
  const turn = walkUp({ startedAt: NOW - HOUR, quietFrom: NOW - 10 * MIN });
  const lost = entry(1, { joinedAt: NOW - 15 * MIN, lastContactAt: NOW - 2 * MIN });
  expect(nextAction(view({ turn, queue: [lost] }))).toEqual({ type: "remove_queue_entry", entryId: 1 });
  expect(nextAction(view({ turn, queue: [] }))).toEqual({ type: "end_turn", turnId: 1, reason: "walk_up_quiet", at: NOW });
  // With the entry still in contact, the limit comes before quiet.
  expect(nextAction(view({ turn, queue: [{ ...lost, streaming: true }] }))).toEqual({ type: "end_turn", turnId: 1, reason: "queue_turn_over", at: NOW });
  // Maintenance comes before a booking start, and a booking start before the limit.
  expect(nextAction(view({ turn, maintenanceMode: true, bookings: [booking(20, B, NOW, NOW + HOUR)] }))).toEqual({ type: "end_turn", turnId: 1, reason: "maintenance" });
  expect(nextAction(view({ turn, queue: [{ ...lost, streaming: true }], bookings: [booking(20, B, NOW, NOW + HOUR)] }))).toEqual({
    type: "end_turn", turnId: 1, reason: "booking_starting", at: NOW,
  });
  // Contact removal comes before the handover.
  expect(nextAction(view({
    handover: { endedTurnId: 5, holderUserId: A, endedAt: NOW - 30 * SEC, graceUntil: NOW + 30 * SEC, inflight: 1 },
    queue: [entry(1, { lastContactAt: NOW - 3 * MIN })],
  }))).toEqual({ type: "remove_queue_entry", entryId: 1 });
  // A booking's end comes before a quiet release due at the same instant.
  expect(nextAction(view({ turn: bookedTurn({ quietFrom: NOW - 30 * MIN }), bookings: [runningB(NOW)] }))).toEqual({
    type: "continue_as_walk_up", turnId: 1, bookingId: 10, at: NOW,
  });
  // Unstarted bookings come before offers.
  expect(nextAction(view({ bookings: [booking(20, B, NOW - 2 * HOUR, NOW - HOUR)], queue: [entry(2)] }))).toEqual({ type: "close_unstarted_booking", bookingId: 20 });
});

test("S-12: warnings fall 5 and 1 minutes before the next start of another owner's booking or a block", () => {
  const at = (bookings: ViewBooking[], blocks: MachineView["blocks"] = []) => deadlines(view({ turn: walkUp({ quietFrom: NOW }), bookings, blocks }));
  expect(at([booking(20, B, NOW + 10 * MIN, NOW + HOUR)])).toMatchObject({
    nextStartAt: NOW + 10 * MIN, nextStartKind: "booking", turnHardEnd: NOW + 10 * MIN, warningsAt: [NOW + 5 * MIN, NOW + 9 * MIN],
  });
  // Every configured warning is listed, past ones included (owner decision); nextWake still waits only for future ones.
  expect(at([booking(20, B, NOW + 5 * MIN, NOW + HOUR)]).warningsAt).toEqual([NOW, NOW + 4 * MIN]);
  expect(nextWake(view({ turn: walkUp({ quietFrom: NOW }), bookings: [booking(20, B, NOW + 5 * MIN, NOW + HOUR)] }))).toBe(NOW + 4 * MIN);
  expect(nextWake(view({ turn: walkUp({ quietFrom: NOW }), bookings: [booking(20, B, NOW + 30 * SEC, NOW + HOUR)] }))).toBe(NOW + 30 * SEC);
  // The holder's own booking gives no warning (PA-32).
  expect(at([booking(20, A, NOW + 10 * MIN, NOW + HOUR)])).toMatchObject({ nextStartAt: null, nextStartKind: null, turnHardEnd: null, warningsAt: [] });
  // A block, and the earlier of a block and a booking.
  expect(at([], [{ id: 1, startAt: NOW + 10 * MIN, endAt: NOW + HOUR }]).warningsAt).toEqual([NOW + 5 * MIN, NOW + 9 * MIN]);
  expect(at([booking(20, B, NOW + 30 * MIN, NOW + HOUR)], [{ id: 1, startAt: NOW + 20 * MIN, endAt: NOW + HOUR }])).toMatchObject({
    nextStartAt: NOW + 20 * MIN, nextStartKind: "maintenance",
  });
  // A block and a booking at the same instant count as maintenance.
  expect(at([booking(20, B, NOW + 20 * MIN, NOW + HOUR)], [{ id: 1, startAt: NOW + 20 * MIN, endAt: NOW + HOUR }]).nextStartKind).toBe("maintenance");
});

test("PA-432: a booked turn has warnings only when it really ends with its booking", () => {
  const end = NOW + HOUR;
  const at = (o: Partial<MachineView>) => {
    const { bookings = [], ...rest } = o;
    const { endKind, warningsAt, turnHardEnd } = deadlines(view({ turn: bookedTurn(), ...rest, bookings: [runningB(end), ...bookings] }));
    expect(turnHardEnd).toBe(end);
    expect(warningsAt).toEqual(endKind === null ? [] : [end - 5 * MIN, end - MIN]);
    return endKind;
  };
  const block = { id: 1, startAt: end, endAt: end + HOUR };
  expect(at({})).toBeNull();
  expect(at({ bookings: [booking(20, B, end + MIN, end + HOUR)] })).toBeNull();
  expect(at({ bookings: [booking(20, B, end, end + HOUR)], queue: [entry(1)] })).toBe("booking");
  expect(at({ queue: [entry(1)] })).toBe("queue");
  expect(at({ blocks: [block], queue: [entry(1)] })).toBe("maintenance");
  expect(at({ bookings: [booking(20, A, end, end + HOUR)], queue: [entry(1)] })).toBeNull();
});

test("PA-434: the machine is in use until the last of the holder's bookings that follow without a gap", () => {
  const until = (o: Parameters<typeof view>[0]) => expectedFreeAt(view(o));
  const own = [booking(20, A, NOW + 5 * MIN, NOW + HOUR), booking(21, A, NOW + HOUR, NOW + 2 * HOUR), booking(22, A, NOW + 3 * HOUR, NOW + 4 * HOUR)];
  // A walk-up turn with 10 of its 15 minutes left, whose holder's booking starts in 5.
  const turn = walkUp({ startedAt: NOW - 5 * MIN });
  const queue = [entry(1, { joinedAt: NOW - 10 * MIN })];
  expect(until({ turn, queue, bookings: own })).toEqual({ at: NOW + 2 * HOUR, mayMove: true });
  expect(until({ turn, queue, bookings: own.slice(1) })).toEqual({ at: NOW + 10 * MIN, mayMove: true });
  expect(until({ turn, bookings: [own[0]!, booking(30, B, NOW + 90 * MIN, NOW + 2 * HOUR)] })).toEqual({ at: NOW + HOUR, mayMove: true });
  expect(until({ turn, bookings: [booking(30, B, NOW + MIN, NOW + 5 * MIN), own[0]!] })).toEqual({ at: NOW + MIN, mayMove: false });
  // Back-to-back bookings of the holder, and one of someone else in between.
  expect(until({ turn: bookedTurn(), bookings: [runningB(NOW + 5 * MIN), ...own] })).toEqual({ at: NOW + 2 * HOUR, mayMove: true });
  expect(until({ turn: bookedTurn(), bookings: [runningB(NOW + 5 * MIN), booking(30, B, NOW + 5 * MIN, NOW + HOUR), own[1]!] })).toEqual({ at: NOW + 5 * MIN, mayMove: true });
});

test("S-12: a walk-up turn that starts 3 minutes before another person's booking lists both warnings", () => {
  const v = view({ turn: walkUp({ startedAt: NOW, quietFrom: NOW }), bookings: [booking(20, B, NOW + 3 * MIN, NOW + HOUR)] });
  expect(deadlines(v).warningsAt).toEqual([NOW - 2 * MIN, NOW + 2 * MIN]);
  expect(nextWake(v)).toBe(NOW + 2 * MIN);
});

test("nextWake is the earliest pending deadline and null when nothing is pending", () => {
  expect(nextWake(view({}))).toBeNull();
  expect(nextWake(view({ turn: walkUp({ quietFrom: NOW - MIN }) }))).toBe(NOW + 9 * MIN);
  // A warning comes first.
  expect(nextWake(view({ turn: walkUp({ quietFrom: NOW - MIN }), bookings: [booking(20, B, NOW + 7 * MIN, NOW + HOUR)] }))).toBe(NOW + 2 * MIN);
  // A queue contact deadline.
  expect(nextWake(view({ turn: walkUp({ quietFrom: NOW - MIN }), queue: [entry(1, { lastContactAt: NOW - MIN })] }))).toBe(NOW + MIN);
  // A booking end before the card.
  expect(nextWake(view({ turn: bookedTurn({ quietFrom: NOW }), bookings: [runningB(NOW + 20 * MIN)] }))).toBe(NOW + 20 * MIN);
  // The handover grace.
  expect(nextWake(view({ handover: { endedTurnId: 5, holderUserId: A, endedAt: NOW, graceUntil: NOW + 60 * SEC, inflight: 1 } }))).toBe(NOW + 60 * SEC);
  // While paused only wall-time deadlines remain.
  const paused: Outage[] = [[NOW - MIN, null]];
  expect(nextWake(view({ outages: paused, turn: walkUp({ quietFrom: NOW - MIN }) }))).toBeNull();
  expect(nextWake(view({ outages: paused, turn: walkUp({ quietFrom: NOW - MIN }), bookings: [booking(20, B, NOW + HOUR, NOW + 2 * HOUR)] }))).toBe(NOW + 55 * MIN);
  // The queue limit, the card, the claim window and the no-show, each the earliest.
  expect(nextWake(view({ turn: walkUp({ startedAt: NOW - HOUR, quietFrom: NOW }), queue: [entry(1, { joinedAt: NOW - 10 * MIN, streaming: true })] }))).toBe(NOW + 5 * MIN);
  expect(nextWake(view({ turn: bookedTurn({ quietFrom: NOW - 20 * MIN }), bookings: [runningB(NOW + HOUR)] }))).toBe(NOW + 5 * MIN);
  expect(nextWake(view({ queue: [entry(1, { offeredAt: NOW - MIN, streaming: true })] }))).toBe(NOW + MIN);
  expect(nextWake(view({ bookings: [booking(20, B, NOW - 2 * MIN, NOW + HOUR)] }))).toBe(NOW + 3 * MIN);
  // A block's end.
  expect(nextWake(view({ blocks: [{ id: 1, startAt: NOW - MIN, endAt: NOW + 30 * MIN }] }))).toBe(NOW + 30 * MIN);
});
