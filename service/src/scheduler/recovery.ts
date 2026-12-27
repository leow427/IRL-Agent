import { sharingOf, type ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { BOOKING_LOOKBACK_MS, bookedTurnBookingId, cancelUnstartedForMaintenance, closeUnstarted, finishBooking, finishBookingForTurnEnd, markBookingStarted, type BookingRow } from "./bookings";
import { getMaintenanceMode } from "./maintenance";
import { deleteQueueEntry } from "./queue";
import { readDurations } from "./setting-constraints";
import type { TurnEngine } from "./turns";
import type { Turn, TurnEndReason } from "./types";

export interface RecoveryReport {
  queueEntriesRemoved: number;
  offersCleared: number;
  bookingsActivated: number;
  bookingsClosed: number;
}

/**
 * Several writes follow a turn engine commit in a second transaction (the scheduler's turn listeners), so a crash or a
 * failed write between the two leaves rows that disagree with `turns`, the open ones. This puts them right, at startup and
 * on the next pass (PA-435). Idempotent, and it never closes the booking of an open turn.
 */
export function repairTurnRows(db: Db, turns: Turn[], capacity: number): RecoveryReport {
  return db.transaction(() => {
    let queueEntriesRemoved = 0;
    let bookingsActivated = 0;
    const openBookingIds = new Set<number>();
    for (const turn of turns) {
      // (1) PA-38: starting a turn leaves the queue, and the wait is kept on the turn.
      const entry = deleteQueueEntry(db, turn.holderUserId);
      if (entry) db.run("UPDATE turns SET queued_at = ? WHERE id = ?", entry.joined_at, turn.id);
      if (entry) queueEntriesRemoved++;
      // (2) S-14: the booked turn started its booking.
      const bookingId = bookedTurnBookingId(db, turn);
      if (bookingId === null) continue;
      openBookingIds.add(bookingId);
      if (db.get("SELECT 1 FROM bookings WHERE id = ? AND state = 'scheduled'", bookingId)) {
        markBookingStarted(db, bookingId, turn.startedAt);
        bookingsActivated++;
      }
    }
    // (3) An offer stands only while a seat has no turn. The pass withdraws the ones too many of the rest.
    const offersCleared = turns.length >= capacity ? db.run("UPDATE queue_entries SET offered_at = NULL WHERE offered_at IS NOT NULL").changes : 0;
    // (4) An active booking with no open booked turn: closed as the latest booked turn of its owner that started inside
    // its window ended it.
    let bookingsClosed = 0;
    const active = db.all<BookingRow>("SELECT * FROM bookings WHERE state = 'active'").filter((b) => !openBookingIds.has(b.id));
    for (const b of active) {
      const last = db.get<{ end_reason: TurnEndReason; ended_at: number }>(
        `SELECT end_reason, ended_at FROM turns WHERE holder_user_id = ? AND kind = 'booked' AND started_at >= ? AND started_at < ?
         AND ended_at IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 1`,
        b.owner_user_id,
        b.start_at,
        b.end_at,
      );
      if (!last || !finishBookingForTurnEnd(db, b, last.end_reason, last.ended_at)) finishBooking(db, b.id, "completed", b.end_at, "booking_ended");
      bookingsClosed++;
    }
    return { queueEntriesRemoved, offersCleared, bookingsActivated, bookingsClosed };
  });
}

/** Startup repair, before the first reconcile. Idempotent. */
export function recoverAfterRestart(ctx: ServiceContext, engine: TurnEngine): RecoveryReport {
  const { db, clock } = ctx;
  const now = clock.now();
  const report = db.transaction((): RecoveryReport => {
    const repaired = repairTurnRows(db, engine.open(), ctx.settings.get("machine.capacity"));
    // (5) Owner decisions, PA-47 and OQ-2: the view reads only bookings that ended within BOOKING_LOOKBACK_MS, so an
    // unstarted booking that ended before that, during a long downtime, is closed here: cancelled for maintenance while
    // the switch is on, else as `closeUnstarted` does.
    // shortcut: this and the first pass's view read the clock separately, so a booking ending exactly a day before, in
    // the few milliseconds between, stays scheduled until the next restart; harmless (its charge is the same), fix by
    // passing one start time to both if it ever matters.
    const maintenance = getMaintenanceMode(db);
    const stale = db.all<BookingRow>("SELECT * FROM bookings WHERE state = 'scheduled' AND end_at <= ?", now - BOOKING_LOOKBACK_MS);
    for (const b of stale) {
      if (maintenance) cancelUnstartedForMaintenance(db, b, now);
      else closeUnstarted(db, sharingOf(ctx).ledger, readDurations(ctx.settings).noShowMs, b, now);
    }
    return { ...repaired, bookingsClosed: repaired.bookingsClosed + stale.length };
  });
  ctx.log.info("scheduler.recovered", { ...report });
  return report;
}
