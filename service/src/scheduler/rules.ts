import { freeAtFor, phaseOf, reservedBooking } from "./machine";
import type { Scheduler } from "./scheduler";
import { seatFor } from "./seats";
import type { AdmissionRule, RefusalReason } from "./types";

/** The admission rules of the sharing, which decide on the person's seat (PA-501). A refusal is about that seat. */
export function createSharingRules(s: Scheduler): AdmissionRule[] {
  return [
    ({ now, userId }) => {
      const seats = s.seats(now);
      const v = seatFor(seats, userId);
      const refuse = (reason: RefusalReason, freeAt: number | null, mayMove = false) =>
        ({ action: "refuse", code: "machine_busy", reason, freeAt, ...(mayMove && { freeAtMayMove: true }), queuePosition: s.queuePosition(userId), holderUserId: v.turn?.holderUserId ?? null }) as const;
      const { at, mayMove } = freeAtFor(seats, v, userId);
      switch (phaseOf(v)) {
        // S-07.
        case "free":
          return { action: "start", kind: "walk_up" };
        // S-13: nobody is admitted while replies of an ended turn finish, which hold its seat. Owner decision: free_at is the
        // grace's end, as in the status.
        case "handover":
          return refuse("handover", at);
        // S-03: a booked turn holds until its booking ends; a walk-up turn until its S-08 limit or the next start.
        case "walk_up":
        case "booked":
          return v.turn!.holderUserId === userId ? { action: "admit" } : refuse("held", at, mayMove);
        // Section 4.3: nobody starts a turn while the switch is on or a block covers now.
        case "maintenance":
          return refuse("maintenance", at);
        // S-18: only the offered person may start, and starts a walk-up turn.
        case "offered":
          return v.queue.find((e) => e.offeredAt !== null)!.userId === userId ? { action: "start", kind: "walk_up" } : refuse("offered", null);
        // S-04, S-14: the reserved window waits for the booking's owner, whose request starts the booked turn.
        case "reserved":
          return reservedBooking(v)!.ownerUserId === userId ? { action: "start", kind: "booked" } : refuse("reserved", at, mayMove);
      }
    },
  ];
}
