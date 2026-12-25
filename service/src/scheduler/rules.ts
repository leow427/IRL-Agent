import { expectedFreeAt, phaseOf, reservedBooking, type MachineView } from "./machine";
import type { Scheduler } from "./scheduler";
import type { AdmissionRule } from "./types";

/** The caller's 1-based place in the queue, or null (PA-45). */
const queuePosition = (v: MachineView, userId: number) => {
  const i = v.queue.findIndex((e) => e.userId === userId);
  return i === -1 ? null : i + 1;
};

/** The Phase 2 admission rules, ahead of Phase 1's singleHolderWalkUp. */
export function createSharingRules(s: Scheduler): AdmissionRule[] {
  // S-13: nobody is admitted while replies of an ended turn finish. Owner decision: free_at is the grace's end, as in the status.
  const handoverRule: AdmissionRule = ({ now, userId }) => {
    const v = s.view(now);
    if (phaseOf(v) !== "handover") return null;
    return { action: "refuse", code: "machine_busy", reason: "handover", freeAt: expectedFreeAt(v).at, queuePosition: queuePosition(v, userId) };
  };

  const heldRule: AdmissionRule = ({ now, userId }) => {
    const v = s.view(now);
    const phase = phaseOf(v);
    if (phase !== "walk_up" && phase !== "booked") return null;
    if (v.turn!.holderUserId === userId) return { action: "admit" };
    // S-03: a booked turn holds until its booking ends; a walk-up turn until its S-08 limit or the next start.
    const { at, mayMove } = expectedFreeAt(v);
    return { action: "refuse", code: "machine_busy", reason: "held", freeAt: at, ...(mayMove && { freeAtMayMove: true }), queuePosition: queuePosition(v, userId) };
  };

  // S-18: only the offered person may start, and starts a walk-up turn.
  const offeredRule: AdmissionRule = ({ now, userId }) => {
    const v = s.view(now);
    if (phaseOf(v) !== "offered") return null;
    if (v.queue.find((e) => e.offeredAt !== null)!.userId === userId) return { action: "start", kind: "walk_up" };
    return { action: "refuse", code: "machine_busy", reason: "offered", freeAt: null, queuePosition: queuePosition(v, userId) };
  };

  // S-04, S-14: the reserved window waits for the booking's owner, whose request starts the booked turn.
  const reservedRule: AdmissionRule = ({ now, userId }) => {
    const v = s.view(now);
    if (phaseOf(v) !== "reserved") return null;
    if (reservedBooking(v)!.ownerUserId === userId) return { action: "start", kind: "booked" };
    const { at, mayMove } = expectedFreeAt(v);
    return { action: "refuse", code: "machine_busy", reason: "reserved", freeAt: at, freeAtMayMove: mayMove, queuePosition: queuePosition(v, userId) };
  };

  // Section 4.3: nobody starts a turn while the switch is on or a block covers now.
  const maintenanceRule: AdmissionRule = ({ now, userId }) => {
    const v = s.view(now);
    if (phaseOf(v) !== "maintenance") return null;
    return { action: "refuse", code: "machine_busy", reason: "maintenance", freeAt: expectedFreeAt(v).at, queuePosition: queuePosition(v, userId) };
  };

  return [handoverRule, heldRule, maintenanceRule, offeredRule, reservedRule];
}
