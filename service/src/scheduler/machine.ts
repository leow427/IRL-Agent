import type { Phase } from "@irl/shared";
import type { SharingDurations } from "./setting-constraints";
import type { TurnEndReason, TurnKind } from "./types";

/** The section 4.3 states plus maintenance, as the API reports them. Pure: no I/O and no clock; time comes from the view. */
export type { Phase };

/** `quietFrom` is `max(last_request_at, last_reply_end_at)`. */
export interface ViewTurn {
  id: number;
  holderUserId: number;
  kind: TurnKind;
  startedAt: number;
  quietFrom: number;
  stillHereAt: number | null;
  inflight: number;
  bookingId: number | null;
}

export interface ViewHandover {
  endedTurnId: number;
  holderUserId: number;
  endedAt: number;
  graceUntil: number;
  inflight: number;
}

export interface ViewBooking {
  id: number;
  ownerUserId: number;
  startAt: number;
  endAt: number;
  state: "scheduled" | "active";
  startedAt: number | null;
}

export interface ViewQueueEntry {
  id: number;
  userId: number;
  joinedAt: number;
  lastContactAt: number;
  offeredAt: number | null;
  streaming: boolean;
}

export interface ViewBlock {
  id: number;
  startAt: number;
  endAt: number;
}

/** `queue` in order, `bookings` and `blocks` sorted by `startAt`. */
export interface MachineView {
  now: number;
  paused: boolean;
  elapsed(fromWall: number): number;
  dueAt(anchorWall: number, durationMs: number): number | null;
  d: SharingDurations;
  maintenanceMode: boolean;
  blocks: ViewBlock[];
  turn: ViewTurn | null;
  handover: ViewHandover | null;
  bookings: ViewBooking[];
  queue: ViewQueueEntry[];
}

export type MachineAction =
  | { type: "remove_queue_entry"; entryId: number }
  | { type: "finish_handover"; turnId: number }
  /**
   * `at`, when set, dates the turn's end in the past: when the quiet time ran out or the start or end it reacts to happened,
   * not when the service noticed it. A turn either action starts begins now.
   */
  | { type: "end_turn"; turnId: number; reason: TurnEndReason; at?: number }
  | { type: "continue_as_walk_up"; turnId: number; bookingId: number; at?: number }
  | { type: "start_own_booking"; turnId: number; bookingId: number; at?: number }
  | { type: "close_unstarted_booking"; bookingId: number }
  | { type: "cancel_for_maintenance"; bookingId: number }
  | { type: "withdraw_offer"; entryId: number }
  | { type: "offer_lapsed"; entryId: number }
  | { type: "make_offer"; entryId: number };

/** Someone else's booking, maintenance, or people waiting when a booking ends. */
export type EndKind = "booking" | "maintenance" | "queue";

export interface Deadlines {
  phase: Phase;
  turnHardEnd: number | null;
  limitAt: number | null;
  quietReleaseAt: number | null;
  cardAt: number | null;
  offerExpiresAt: number | null;
  noShowAt: number | null;
  handoverUntil: number | null;
  nextStartAt: number | null;
  /** What starts at `nextStartAt`. A block at the same instant as a booking counts as maintenance. */
  nextStartKind: "booking" | "maintenance" | null;
  /** S-12: what ends the turn at `turnHardEnd`, or null when the holder keeps the machine then. */
  endKind: EndKind | null;
  /** The warnings before `turnHardEnd`, only when the turn really ends then (PA-432). */
  warningsAt: number[];
}

export const covers = (w: { startAt: number; endAt: number }, now: number) => w.startAt <= now && now < w.endAt;
export const blockNow = (v: MachineView) => v.blocks.some((b) => covers(b, v.now));
/** Maintenance mode or a block in force. */
export const maintenanceNow = (v: MachineView) => v.maintenanceMode || blockNow(v);
const offeredEntry = (v: MachineView) => v.queue.find((e) => e.offeredAt !== null);
/** Inclusive (PA-29), and never while paused (S-22). */
const due = (v: MachineView, anchor: number, duration: number) => !v.paused && v.elapsed(anchor) >= duration;
export const stillHere = (t: ViewTurn) => t.stillHereAt !== null && t.stillHereAt >= t.quietFrom;
const endTurn = (turnId: number, reason: TurnEndReason): MachineAction => ({ type: "end_turn", turnId, reason });
type Dated = MachineAction & { at: number };
const endTurnAt = (turnId: number, reason: TurnEndReason, at: number): Dated => ({ type: "end_turn", turnId, reason, at });
/**
 * The wall time a timer from `anchor`, already due, ran out: the earliest t with `duration` of active time from `anchor`
 * to t. Active time to now only falls as t grows, so a binary search over whole milliseconds finds it.
 */
const ranOutAt = (v: MachineView, anchor: number, duration: number) => {
  const left = v.elapsed(anchor) - duration;
  let [lo, hi] = [anchor, v.now];
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (v.elapsed(mid) <= left) hi = mid;
    else lo = mid + 1;
  }
  return lo;
};
/**
 * A due quiet end, dated to the moment the quiet timer ran out, pausing with outages (S-22), rather than when the service
 * noticed it: a restart after downtime with no recorded outage, or a late pass, adds no held time (Phase 5 run, F-3).
 */
const quietEnd = (v: MachineView, turn: ViewTurn, reason: TurnEndReason, quietMs: number): Dated | null =>
  turn.inflight === 0 && due(v, turn.quietFrom, quietMs) ? endTurnAt(turn.id, reason, ranOutAt(v, turn.quietFrom, quietMs)) : null;
/** F-3: the earliest dated end happened first; equal instants keep the PA-30 order of the list. */
const earliest = (ends: (Dated | null)[]): Dated | null =>
  ends.reduce<Dated | null>((a, e) => (e !== null && (a === null || e.at < a.at) ? e : a), null);

/** The booking of the current booked turn. */
export function currentBooking(v: MachineView): ViewBooking | null {
  const t = v.turn;
  return t?.kind === "booked" ? (v.bookings.find((b) => b.id === t.bookingId) ?? null) : null;
}

/**
 * What a booked turn meets at its booking's end, or now if the end has passed (S-16, PA-33): a booking of the holder's own
 * that follows directly, what ends the turn, or null when the holder goes on as a walk-up.
 */
function afterBooking(v: MachineView, b: ViewBooking): { own: ViewBooking } | { kind: EndKind } | null {
  const at = Math.max(v.now, b.endAt);
  // Booked next is a booking that starts at this one's end, or another owner's already running after downtime. The owner's
  // own one whose whole window passed during an outage is not chained, and closes by itself (PA-47).
  const next = v.bookings.find(
    (n) =>
      n.state === "scheduled" &&
      (n.ownerUserId === b.ownerUserId ? n.startAt === b.endAt && n.endAt > at : n.startAt === b.endAt || covers(n, at)),
  );
  if (next?.ownerUserId === b.ownerUserId) return { own: next };
  if (v.blocks.some((x) => covers(x, at))) return { kind: "maintenance" };
  if (next) return { kind: "booking" };
  return v.queue.length > 0 ? { kind: "queue" } : null;
}

/** When `b` and the bookings of its owner that follow it without a gap end (PA-32). */
const chainEnd = (v: MachineView, b: ViewBooking) =>
  v.bookings.reduce((end, n) => (n.state === "scheduled" && n.ownerUserId === b.ownerUserId && n.startAt === end ? n.endAt : end), b.endAt);

/** The earliest unstarted booking whose window covers now, while no turn is open (S-04). */
export function reservedBooking(v: MachineView): ViewBooking | null {
  if (v.turn) return null;
  return v.bookings.find((b) => b.state === "scheduled" && covers(b, v.now)) ?? null;
}

/** PA-53: the later of the walk-up turn's start and the earliest join, only while someone waits. */
export function limitAnchor(v: MachineView): number | null {
  if (v.turn?.kind !== "walk_up" || v.queue.length === 0) return null;
  return Math.max(v.turn.startedAt, Math.min(...v.queue.map((e) => e.joinedAt)));
}

/**
 * When maintenance is expected to end: null while the switch is on or no block covers now, else the end of the covering
 * block extended through back-to-back blocks. One pass suffices because blocks are sorted by start.
 */
export function maintenanceEnd(v: MachineView): number | null {
  if (v.maintenanceMode) return null;
  let end = v.now;
  for (const b of v.blocks) if (b.startAt <= end && b.endAt > end) end = b.endAt;
  return end > v.now ? end : null;
}

export function phaseOf(v: MachineView): Phase {
  if (v.handover) return "handover";
  if (v.turn) return v.turn.kind;
  if (maintenanceNow(v)) return "maintenance";
  if (reservedBooking(v)) return "reserved";
  if (offeredEntry(v)) return "offered";
  return "free";
}

/** Nobody holds, waits for, is offered or has reserved the machine, and no outage pauses the timers (PA-431). */
export const idle = (v: MachineView) => phaseOf(v) === "free" && v.queue.length === 0 && !v.paused;

/** Whether a failed second write left rows that disagree with the open turn, or with there being none (PA-435). */
export const rowsDisagree = (v: MachineView): boolean =>
  v.bookings.some((b) => b.state === "active" && b.id !== v.turn?.bookingId) ||
  (v.turn !== null && (currentBooking(v)?.state === "scheduled" || v.queue.some((q) => q.userId === v.turn!.holderUserId || q.offeredAt !== null)));

/**
 * PA-45: when the current hold is expected to end, and whether that time can move. A booking can be extended (S-06) and
 * the S-08 limit pauses with outages (S-22); a booking or block start, the grace and a block's end do not move.
 * The holder's own bookings that follow without a gap belong to the hold (PA-434).
 */
export function expectedFreeAt(v: MachineView): { at: number | null; mayMove: boolean } {
  switch (phaseOf(v)) {
    case "booked": {
      const b = currentBooking(v);
      return { at: b && chainEnd(v, b), mayMove: true };
    }
    case "reserved":
      return { at: reservedBooking(v)!.endAt, mayMove: true };
    case "walk_up": {
      const { limitAt, turnHardEnd } = deadlines(v);
      const limitFirst = limitAt !== null && (turnHardEnd === null || limitAt < turnHardEnd);
      const at = limitFirst ? limitAt : turnHardEnd;
      const own = v.bookings.find((b) => b.state === "scheduled" && b.ownerUserId === v.turn!.holderUserId && b.endAt > v.now);
      if (own && at !== null && own.startAt <= at) return { at: chainEnd(v, own), mayMove: true };
      return { at, mayMove: limitFirst };
    }
    case "handover":
      return { at: v.handover!.graceUntil, mayMove: false };
    case "maintenance":
      return { at: maintenanceEnd(v), mayMove: false };
    default:
      return { at: null, mayMove: false };
  }
}

/**
 * PA-511: the `expectedFreeAt` that this person is told. For one who waits for the seat, it is when the seat can be theirs:
 * after the bookings of others that cover the end of the hold or follow without a gap, up to a booking of their own.
 * With one seat the texts put this time beside the holder's name, so it stays the end of the holder's own hold.
 */
export function freeAtFor(seats: MachineView[], v: MachineView, userId: number): { at: number | null; mayMove: boolean } {
  let { at, mayMove } = expectedFreeAt(v);
  if (seats.length === 1 || at === null || ["maintenance", "handover"].includes(phaseOf(v)) || !v.queue.some((e) => e.userId === userId)) return { at, mayMove };
  for (const b of v.bookings) {
    if (b.state !== "scheduled" || b.startAt > at) continue;
    if (b.ownerUserId === userId) break;
    if (b.endAt > at) [at, mayMove] = [b.endAt, true];
  }
  return { at, mayMove };
}

/** PA-47: while a turn is open, a booking whose whole window passed unstarted (after downtime) closes at once. */
const closePassed = (v: MachineView): MachineAction | null => {
  const passed = v.bookings.find((b) => b.state === "scheduled" && b.endAt <= v.now);
  return passed ? { type: "close_unstarted_booking", bookingId: passed.id } : null;
};

/** The first due transition in the PA-30 priority order, or null. Of a turn's due ends, the earliest dated one wins (F-3). */
export function nextAction(v: MachineView): MachineAction | null {
  const { d, turn, now } = v;

  // First, because it needs no write: a queue entry that cannot be removed does not extend the grace (PA-466).
  const h = v.handover;
  if (h && (h.inflight === 0 || now >= h.graceUntil)) return { type: "finish_handover", turnId: h.endedTurnId };

  const lost = v.queue.find((e) => !e.streaming && due(v, e.lastContactAt, d.contactTimeoutMs));
  if (lost) return { type: "remove_queue_entry", entryId: lost.id };
  if (h) return null;

  if (turn?.kind === "walk_up") {
    if (v.maintenanceMode) return endTurn(turn.id, "maintenance");
    // A block or booking start and the S-08 limit are dated when they happened, like the quiet end.
    const block = v.blocks.find((b) => covers(b, now));
    const starting = v.bookings.find((b) => b.state === "scheduled" && covers(b, now));
    let bookingEnd: Dated | null = null;
    if (starting) {
      const at = Math.max(turn.startedAt, starting.startAt);
      bookingEnd = starting.ownerUserId === turn.holderUserId
        ? { type: "start_own_booking", turnId: turn.id, bookingId: starting.id, at }
        : endTurnAt(turn.id, "booking_starting", at);
    }
    const anchor = limitAnchor(v);
    const end = earliest([
      block ? endTurnAt(turn.id, "maintenance", Math.max(turn.startedAt, block.startAt)) : null,
      bookingEnd,
      anchor !== null && due(v, anchor, d.queueTurnMs) ? endTurnAt(turn.id, "queue_turn_over", ranOutAt(v, anchor, d.queueTurnMs)) : null,
      quietEnd(v, turn, "walk_up_quiet", d.walkUpQuietMs),
    ]);
    return end ?? closePassed(v);
  }

  if (turn) {
    if (v.maintenanceMode) return endTurn(turn.id, "maintenance");
    const b = currentBooking(v);
    const hold = stillHere(turn);
    const quiet = quietEnd(v, turn, hold ? "booked_quiet_final" : "booked_quiet", hold ? d.quietHoldMs : d.quietReleaseMs);
    if (b && now >= b.endAt) {
      const at = Math.max(turn.startedAt, b.endAt);
      const after = afterBooking(v, b);
      const ended: Dated =
        after === null
          ? { type: "continue_as_walk_up", turnId: turn.id, bookingId: b.id, at }
          : "own" in after
            ? { type: "start_own_booking", turnId: turn.id, bookingId: after.own.id, at }
            : endTurnAt(turn.id, "booking_ended", at);
      return earliest([ended, quiet]);
    }
    return quiet ?? closePassed(v);
  }

  // No turn. OQ-2: while the switch is on, an unstarted booking is cancelled, never closed as a no-show.
  const unstarted = v.maintenanceMode
    ? v.bookings.find((b) => b.state === "scheduled" && b.startAt <= now)
    : v.bookings.find((b) => b.state === "scheduled" && b.endAt <= now);
  if (unstarted) {
    return { type: v.maintenanceMode ? "cancel_for_maintenance" : "close_unstarted_booking", bookingId: unstarted.id };
  }
  const offer = offeredEntry(v);
  const withdraw: MachineAction | null = offer ? { type: "withdraw_offer", entryId: offer.id } : null;
  if (maintenanceNow(v)) return withdraw;
  const r = reservedBooking(v);
  if (r) return due(v, r.startAt, d.noShowMs) ? { type: "close_unstarted_booking", bookingId: r.id } : withdraw;
  if (offer) return due(v, offer.offeredAt!, d.claimMs) ? { type: "offer_lapsed", entryId: offer.id } : null;
  const head = v.queue[0];
  return head ? { type: "make_offer", entryId: head.id } : null;
}

/** Pausable deadlines come from `v.dueAt`, so each is null while paused (S-22). */
export function deadlines(v: MachineView): Deadlines {
  const { d, turn, now } = v;
  const walkUp = turn?.kind === "walk_up" ? turn : null;
  const blockStarts = v.blocks.map((b) => b.startAt).filter((t) => t > now);
  const bookingStarts = v.bookings.filter((b) => b.ownerUserId !== walkUp?.holderUserId).map((b) => b.startAt).filter((t) => t > now);
  const nextStartAt = blockStarts.length + bookingStarts.length > 0 ? Math.min(...blockStarts, ...bookingStarts) : null;
  const nextStartKind = nextStartAt === null ? null : blockStarts.includes(nextStartAt) ? "maintenance" : "booking";

  const b = currentBooking(v);
  const after = b && afterBooking(v, b);
  const endKind = walkUp ? nextStartKind : after && "kind" in after ? after.kind : null;
  const turnHardEnd = walkUp ? nextStartAt : (b?.endAt ?? null);

  const quietMs = !turn || turn.inflight > 0 ? null
    : turn.kind === "walk_up" ? d.walkUpQuietMs
    : stillHere(turn) ? d.quietHoldMs : d.quietReleaseMs;
  const anchor = limitAnchor(v);
  const offer = offeredEntry(v);
  const r = reservedBooking(v);
  const noShow = r ? v.dueAt(r.startAt, d.noShowMs) : null;
  const card = turn?.kind === "booked" && turn.inflight === 0 && !stillHere(turn);

  return {
    phase: phaseOf(v),
    turnHardEnd,
    limitAt: anchor === null ? null : v.dueAt(anchor, d.queueTurnMs),
    quietReleaseAt: turn && quietMs !== null ? v.dueAt(turn.quietFrom, quietMs) : null,
    cardAt: card ? v.dueAt(turn.quietFrom, d.quietReleaseMs - d.stillThereLeadMs) : null,
    offerExpiresAt: offer ? v.dueAt(offer.offeredAt!, d.claimMs) : null,
    noShowAt: r && noShow !== null ? Math.min(noShow, r.endAt) : null,
    handoverUntil: v.handover?.graceUntil ?? null,
    nextStartAt,
    nextStartKind,
    endKind,
    // Past warnings stay listed (owner decision), so a turn that starts inside a warning window still gets them.
    warningsAt: endKind !== null && turnHardEnd !== null ? d.bookingWarningsMs.map((w) => turnHardEnd - w) : [],
  };
}

/** The earliest deadline strictly after now; one already due is acted on by `nextAction`, not waited for. */
export function nextWake(v: MachineView): number | null {
  const dl = deadlines(v);
  const times = [
    dl.turnHardEnd, dl.limitAt, dl.quietReleaseAt, dl.cardAt, dl.offerExpiresAt, dl.noShowAt, dl.handoverUntil, dl.nextStartAt,
    ...dl.warningsAt,
    ...v.queue.filter((e) => !e.streaming).map((e) => v.dueAt(e.lastContactAt, v.d.contactTimeoutMs)),
    ...v.bookings.flatMap((b) => [b.startAt, b.endAt]),
    ...v.blocks.flatMap((b) => [b.startAt, b.endAt]),
  ].filter((t): t is number => t !== null && t > v.now);
  return times.length > 0 ? Math.min(...times) : null;
}
