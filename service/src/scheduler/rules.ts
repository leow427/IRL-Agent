import { currentBooking, deadlines, maintenanceEnd, phaseOf, reservedBooking, type MachineView } from "./machine";
import type { Scheduler } from "./scheduler";
import type { AdmissionRule } from "./types";

/** The caller's 1-based place in the queue, or null (PA-45). */
const queuePosition = (v: MachineView, userId: number) => {
  const i = v.queue.findIndex((e) => e.userId === userId);
  return i === -1 ? null : i + 1;
};

/** The Phase 2 admission rules, ahead of Phase 1's singleHolderWalkUp. */
export function createSharingRules(s: Scheduler): AdmissionRule[] {
  // S-13: nobody is admitted while replies of an ended turn finish.
  const handoverRule: AdmissionRule = ({ userId }) => {
    const v = s.view();
    if (phaseOf(v) !== "handover") return null;
    return { action: "refuse", code: "machine_busy", reason: "handover", freeAt: null, queuePosition: queuePosition(v, userId) };
  };

  const heldRule: AdmissionRule = ({ userId }) => {
    const v = s.view();
    const phase = phaseOf(v);
    if (phase !== "walk_up" && phase !== "booked") return null;
    if (v.turn!.holderUserId === userId) return { action: "admit" };
    // S-03: a booked turn holds until its booking ends, which an extension can move (S-06).
    if (phase === "booked") {
      const freeAt = currentBooking(v)?.endAt ?? null;
      return { action: "refuse", code: "machine_busy", reason: "held", freeAt, freeAtMayMove: true, queuePosition: queuePosition(v, userId) };
    }
    const { limitAt, turnHardEnd } = deadlines(v);
    // The S-08 limit pauses with outages (S-22), so it may move; a booking or block start does not.
    const limitFirst = limitAt !== null && (turnHardEnd === null || limitAt < turnHardEnd);
    return {
      action: "refuse",
      code: "machine_busy",
      reason: "held",
      freeAt: limitFirst ? limitAt : turnHardEnd,
      ...(limitFirst && { freeAtMayMove: true }),
      queuePosition: queuePosition(v, userId),
    };
  };

  // S-18: only the offered person may start, and starts a walk-up turn.
  const offeredRule: AdmissionRule = ({ userId }) => {
    const v = s.view();
    if (phaseOf(v) !== "offered") return null;
    if (v.queue.find((e) => e.offeredAt !== null)!.userId === userId) return { action: "start", kind: "walk_up" };
    return { action: "refuse", code: "machine_busy", reason: "offered", freeAt: null, queuePosition: queuePosition(v, userId) };
  };

  // S-04, S-14: the reserved window waits for the booking's owner, whose request starts the booked turn.
  const reservedRule: AdmissionRule = ({ userId }) => {
    const v = s.view();
    if (phaseOf(v) !== "reserved") return null;
    const r = reservedBooking(v)!;
    if (r.ownerUserId === userId) return { action: "start", kind: "booked" };
    return { action: "refuse", code: "machine_busy", reason: "reserved", freeAt: r.endAt, freeAtMayMove: true, queuePosition: queuePosition(v, userId) };
  };

  // Section 4.3: nobody starts a turn while the switch is on or a block covers now.
  const maintenanceRule: AdmissionRule = ({ userId }) => {
    const v = s.view();
    if (phaseOf(v) !== "maintenance") return null;
    return { action: "refuse", code: "machine_busy", reason: "maintenance", freeAt: maintenanceEnd(v), queuePosition: queuePosition(v, userId) };
  };

  return [handoverRule, heldRule, maintenanceRule, offeredRule, reservedRule];
}
