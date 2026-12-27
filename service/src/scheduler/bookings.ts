import type { BookingState } from "@irl/shared";
import { sharingOf, type ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { getProject } from "../records/projects";
import { formatDay, formatDuration, formatLocalTime, isOnStep, localDayOf, localDaySpans, localMidnight, nextDay } from "./lab-time";
import { nextAction } from "./machine";
import type { PauseLedger } from "./pause";
import { layOut } from "./seats";
import { readDurations, type SharingDurations } from "./setting-constraints";
import type { Turn, TurnEndReason } from "./types";

export type { BookingState };

export interface BookingRow {
  id: number;
  owner_user_id: number;
  start_at: number;
  end_at: number;
  state: BookingState;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  end_reason: string | null;
  cancelled_by_user_id: number | null;
  /** The declared project (section 11.4), active when the booking was made. */
  project_id: number | null;
}

/** Maintenance and a disabled account cancel bookings by themselves. */
export type BookingCanceller = { kind: "owner" | "admin"; userId: number };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** How long after its end the view still reads an unstarted booking; startup repair closes older ones (PA-47). */
export const BOOKING_LOOKBACK_MS = DAY;
const iso = (ms: number) => new Date(ms).toISOString();

const refuse = (reason: string, message: string, extra: Record<string, unknown> = {}) => new ApiError("booking_refused", message, { reason, ...extra });

export const getBooking = (db: Db, id: number): BookingRow | null => db.get<BookingRow>("SELECT * FROM bookings WHERE id = ?", id) ?? null;

/** Current and upcoming bookings that overlap [from, to), for everyone (S-19, PA-48). */
export const listCalendar = (db: Db, from: number, to: number): Array<BookingRow & { owner_display_name: string }> =>
  db.all(
    `SELECT b.*, u.display_name AS owner_display_name FROM bookings b JOIN users u ON u.id = b.owner_user_id
     WHERE b.state IN ('scheduled', 'active') AND b.start_at < ? AND b.end_at > ? ORDER BY b.start_at, b.id`,
    to,
    from,
  );

/** Newest first; a negative limit means all. */
export const listOwnBookings = (db: Db, ownerId: number, limit: number): BookingRow[] =>
  db.all<BookingRow>("SELECT * FROM bookings WHERE owner_user_id = ? ORDER BY start_at DESC, id DESC LIMIT ?", ownerId, limit);

export function markBookingStarted(db: Db, id: number, at: number): void {
  db.run("UPDATE bookings SET state = 'active', started_at = ? WHERE id = ?", at, id);
}

export function finishBooking(db: Db, id: number, state: Exclude<BookingState, "scheduled" | "active">, at: number, reason: string, byUserId: number | null = null): void {
  // Never before the time its turn started, even when the clock was set back meanwhile.
  db.run("UPDATE bookings SET state = ?1, ended_at = MAX(?2, COALESCE(started_at, ?2)), end_reason = ?3, cancelled_by_user_id = ?4 WHERE id = ?5", state, at, reason, byUserId, id);
}

/**
 * A booked turn's booking: the holder's live booking whose window holds the turn's start (plan, data model). An ended
 * one (released, no-show, cancelled) can overlap a later booking of the same owner, so it is skipped.
 */
export const bookedTurnBookingId = (db: Db, t: Pick<Turn, "kind" | "holderUserId" | "startedAt">): number | null =>
  t.kind !== "booked"
    ? null
    : (db.get<{ id: number }>(
        "SELECT id FROM bookings WHERE owner_user_id = ? AND start_at <= ? AND end_at > ? AND state IN ('scheduled', 'active')",
        t.holderUserId,
        t.startedAt,
        t.startedAt,
      )?.id ?? null);

/**
 * S-05, S-09, S-16, PA-32, PA-42, OQ-2: what the end of a booked turn makes of its booking. Returns false for
 * booking_cancelled and account_disabled, whose canceller sets the state, and for reasons that never end a booked turn.
 */
export function finishBookingForTurnEnd(db: Db, b: BookingRow, reason: TurnEndReason, turnEndedAt: number): boolean {
  // Never after the booking's end, however late the turn ended (a restart after a long outage).
  const endedAt = Math.min(turnEndedAt, b.end_at);
  if (reason === "booking_ended" || reason === "booking_ended_continued" || reason === "booking_chained") {
    finishBooking(db, b.id, "completed", b.end_at, reason);
  } else if (reason === "released") {
    finishBooking(db, b.id, "released", endedAt, "early_end");
  } else if (reason === "booked_quiet" || reason === "booked_quiet_final" || reason === "admin_ended") {
    finishBooking(db, b.id, "released", endedAt, reason);
  } else if (reason === "maintenance") {
    // OQ-2: the switch cancels the interrupted booking; the time held stays charged (PA-25) and it is no no-show.
    finishBooking(db, b.id, "cancelled", endedAt, "maintenance");
  } else {
    return false;
  }
  return true;
}

/**
 * OQ-2: an unstarted booking cancelled because the switch is on, at its start or when the switch went on during its
 * reserved window (PA-25), and never after its end.
 */
export function cancelUnstartedForMaintenance(db: Db, b: BookingRow, now: number): void {
  const switchedAt = db.get<{ at: number | null }>("SELECT maintenance_changed_at AS at FROM scheduler_state WHERE id = 1")?.at ?? now;
  finishBooking(db, b.id, "cancelled", Math.min(now, b.end_at, Math.max(b.start_at, switchedAt)), "maintenance");
}

/**
 * S-04, PA-47, PA-433: closes a booking that nobody started. Lost to an outage, when it left the owner less than the no-show
 * time before the booking's end, it is cancelled as at its start, so nothing is charged or counted. Else it is a no-show.
 */
export function closeUnstarted(db: Db, ledger: PauseLedger, noShowMs: number, b: BookingRow, now: number): void {
  const end = Math.min(now, b.end_at);
  if (ledger.activeElapsed(b.start_at, end) < Math.min(noShowMs, b.end_at - b.start_at)) finishBooking(db, b.id, "cancelled", b.start_at, "outage");
  else finishBooking(db, b.id, "no_show", end, "no_show");
}

/** The time the booking held or holds the machine (PA-25, PA-55); null when it never held it. */
export function heldWindow(b: BookingRow): { start: number; end: number } | null {
  if (b.state === "scheduled" || b.state === "active" || b.state === "completed") return { start: b.start_at, end: b.end_at };
  return b.ended_at !== null && b.ended_at > b.start_at ? { start: b.start_at, end: Math.min(b.ended_at, b.end_at) } : null;
}

/** The held time on each local day, less outages inside it (S-15, S-23). */
export function chargedByDay(b: BookingRow, ledger: PauseLedger, tz: string): Map<string, number> {
  const w = heldWindow(b);
  return new Map(w ? localDaySpans(w.start, w.end, tz).map((s) => [s.day, s.end - s.start - ledger.overlap(s.start, s.end)]) : []);
}

/** The owner's charged time on each of the given local days (S-02). */
export function chargedForOwner(ctx: ServiceContext, ownerId: number, days: string[], excludeBookingId?: number): Map<string, number> {
  const result = new Map(days.map((d) => [d, 0]));
  if (days.length === 0) return result;
  const tz = ctx.config.lab_time_zone;
  const sorted = [...days].sort();
  const from = localMidnight(sorted[0]!, tz);
  const to = localMidnight(nextDay(sorted.at(-1)!), tz);
  const { ledger } = sharingOf(ctx);
  const rows = ctx.db.all<BookingRow>(
    "SELECT * FROM bookings WHERE owner_user_id = ? AND start_at < ? AND end_at > ? AND id IS NOT ?",
    ownerId,
    to,
    from,
    excludeBookingId ?? null,
  );
  for (const b of rows) {
    for (const [day, ms] of chargedByDay(b, ledger, tz)) if (result.has(day)) result.set(day, result.get(day)! + ms);
  }
  return result;
}

function checkStep(ctx: ServiceContext, d: SharingDurations, ...times: number[]) {
  if (times.some((ms) => !isOnStep(ms, ctx.config.lab_time_zone, d.stepMinutes))) {
    throw refuse("step", `Bookings start and end on ${d.stepMinutes}-minute steps of the lab's clock.`);
  }
}

function checkHorizon(d: SharingDurations, now: number, end: number) {
  if (end > now + d.horizonMs) throw refuse("horizon", `A booking must end within ${d.horizonMs / DAY} days.`);
}

/** Each refusal over the calendar or the cap ends by saying what became of the request. */
const NOT_BOOKED = " Nothing was booked.";
const NOT_EXTENDED = " Your booking was not extended.";

/**
 * The first live booking that ends after `from` and at whose start, or at `from`, `seats` or more bookings run at once. The
 * most at once are always at the start of one of them.
 */
export function fullAt<B extends { start_at: number; end_at: number }>(bookings: B[], from: number, seats: number): B | undefined {
  return bookings.find((b) => {
    const at = Math.max(from, b.start_at);
    return bookings.filter((o) => o.start_at <= at && at < o.end_at).length >= seats;
  });
}

/**
 * S-02: a seat must be free of bookings for the whole time, and a person's own bookings never overlap. Half-open intervals,
 * so a booking may meet another exactly. Ended bookings no longer hold their time.
 */
function checkFree(ctx: ServiceContext, ownerId: number, from: number, to: number, outcome: string) {
  const others = ctx.db.all<{ owner_user_id: number; start_at: number; end_at: number }>(
    "SELECT owner_user_id, start_at, end_at FROM bookings WHERE state IN ('scheduled', 'active') AND start_at < ? AND end_at > ? ORDER BY start_at",
    to,
    from,
  );
  const seats = ctx.settings.get("machine.capacity");
  const own = seats > 1 ? others.find((b) => b.owner_user_id === ownerId) : undefined;
  const other = own ?? fullAt(others, from, seats);
  if (!other) return;
  const why = own ? "That time overlaps a booking of yours." : seats > 1 ? "Every seat is booked for part of that time." : "That time overlaps another booking.";
  throw refuse("conflict", why + outcome, { conflict_with: { start_at: iso(other.start_at), end_at: iso(other.end_at) } });
}

/**
 * S-21: refuses a capacity below the most bookings that overlap from now on, because each promises its owner a seat, and one
 * that would end a turn at once, for a booking or an offer that waits for its person.
 */
export function checkCapacity(ctx: ServiceContext, capacity: number): void {
  const { scheduler } = sharingOf(ctx);
  // What is due without the change comes first (A-4).
  scheduler.reconcile();
  const now = ctx.clock.now();
  const live = ctx.db.all<{ start_at: number; end_at: number }>("SELECT start_at, end_at FROM bookings WHERE state IN ('scheduled', 'active') AND end_at > ? ORDER BY start_at", now);
  const full = fullAt(live, now, capacity + 1);
  if (!full) {
    // As if no outage paused the timers, because the turn would otherwise end when it is over.
    if (!layOut({ ...scheduler.lab(now), capacity }).some((v) => nextAction({ ...v, paused: false })?.type === "end_turn")) return;
    throw new ApiError("invalid_request", "This would end the turn of someone who is working, because a booking or an offer waits for its person. Try again in a few minutes.", { reason: "turn_would_end" });
  }
  const at = Math.max(now, full.start_at);
  const tz = ctx.config.lab_time_zone;
  throw new ApiError(
    "invalid_request",
    `More than ${capacity} ${capacity === 1 ? "person has" : "people have"} booked ${formatDay(localDayOf(at, tz), tz)} at ${formatLocalTime(at, tz)}. Cancel bookings there first, or wait until they are over.`,
    { reason: "bookings_overlap", at: iso(at) },
  );
}

/** OQ-2, PA-41: an unremoved maintenance block holds its time; a booking may meet it exactly. */
function checkBlocks(db: Db, from: number, to: number, outcome: string) {
  const block = db.get<{ start_at: number; end_at: number }>(
    "SELECT start_at, end_at FROM maintenance_blocks WHERE removed_at IS NULL AND start_at < ? AND end_at > ? ORDER BY start_at LIMIT 1",
    to,
    from,
  );
  if (block) throw refuse("maintenance", `That time overlaps maintenance.${outcome}`, { conflict_with: { start_at: iso(block.start_at), end_at: iso(block.end_at) } });
}

/** Time against the cap, which is at most a day. Rounded down, so that no one is promised a minute they do not have. */
const hoursText = (ms: number) => (ms === DAY ? "24 hours" : formatDuration(Math.floor(ms / MIN) * MIN));

/** Each local day the added time [from, to) touches must stay within the cap. */
function checkCap(ctx: ServiceContext, d: SharingDurations, ownerId: number, from: number, to: number, outcome: string) {
  const tz = ctx.config.lab_time_zone;
  const spans = localDaySpans(from, to, tz);
  const charged = chargedForOwner(ctx, ownerId, spans.map((s) => s.day));
  for (const s of spans) {
    const used = charged.get(s.day)!;
    const requested = s.end - s.start;
    if (used + requested > d.dailyCapMs) {
      const left = used < d.dailyCapMs ? hoursText(d.dailyCapMs - used) : "no time";
      throw refuse("cap", `You can book ${hoursText(d.dailyCapMs)} a day, and you have ${left} left on ${formatDay(s.day, tz)}.${outcome}`, {
        day: s.day,
        charged_ms: used,
        requested_ms: requested,
        cap_ms: d.dailyCapMs,
      });
    }
  }
}

/** Validates in the plan's order and inserts in one transaction, so two calls cannot both pass the overlap check. */
export function createBooking(ctx: ServiceContext, ownerId: number, input: { startAt: number; endAt: number; projectId?: number }): BookingRow {
  const { scheduler } = sharingOf(ctx);
  // Transitions already due apply first (A-4).
  scheduler.reconcile();
  const { startAt, endAt } = input;
  const projectId = input.projectId ?? null;
  const row = ctx.db.transaction(() => {
    if (projectId !== null && getProject(ctx.db, projectId)?.active !== 1) throw new ApiError("invalid_request", "Unknown project.");
    const now = ctx.clock.now();
    const d = readDurations(ctx.settings);
    if (endAt <= startAt) throw refuse("invalid_range", "The end must be after the start.");
    checkStep(ctx, d, startAt, endAt);
    if (startAt < now + d.leadMs) throw refuse("lead_time", `A booking must start at least ${d.leadMs / MIN} minutes from now.`);
    checkHorizon(d, now, endAt);
    checkFree(ctx, ownerId, startAt, endAt, NOT_BOOKED);
    checkBlocks(ctx.db, startAt, endAt, NOT_BOOKED);
    checkCap(ctx, d, ownerId, startAt, endAt, NOT_BOOKED);
    return ctx.db.get<BookingRow>(
      "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at, project_id) VALUES (?, ?, ?, 'scheduled', ?, ?) RETURNING *",
      ownerId,
      startAt,
      endAt,
      now,
      projectId,
    )!;
  });
  scheduler.reconcile({ changed: true });
  return row;
}

/** S-06: only the time after the booking is checked; the queue does not limit it (D-34). */
export function extendBooking(ctx: ServiceContext, ownerId: number, bookingId: number, newEndAt: number): BookingRow {
  const { scheduler } = sharingOf(ctx);
  scheduler.reconcile();
  const row = ctx.db.transaction(() => {
    const now = ctx.clock.now();
    const d = readDurations(ctx.settings);
    const b = getBooking(ctx.db, bookingId);
    if (!b || b.owner_user_id !== ownerId) throw new ApiError("not_found", "Booking not found.");
    if (b.state !== "scheduled" && b.state !== "active") throw refuse("not_extendable", "This booking can no longer be extended.");
    if (newEndAt <= b.end_at) throw refuse("invalid_range", "The end must be after the start.");
    checkStep(ctx, d, newEndAt);
    checkHorizon(d, now, newEndAt);
    checkFree(ctx, ownerId, b.end_at, newEndAt, NOT_EXTENDED);
    checkBlocks(ctx.db, b.end_at, newEndAt, NOT_EXTENDED);
    checkCap(ctx, d, ownerId, b.end_at, newEndAt, NOT_EXTENDED);
    return ctx.db.get<BookingRow>("UPDATE bookings SET end_at = ? WHERE id = ? RETURNING *", newEndAt, bookingId)!;
  });
  scheduler.reconcile({ changed: true });
  return row;
}
