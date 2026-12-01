import type { AdmissionRule } from "./types";

/** S-01 and S-07: the holder is admitted, anyone else is refused, and a free machine starts a walk-up turn. */
export const singleHolderWalkUp: AdmissionRule = ({ userId, current }) => {
  if (!current) return { action: "start", kind: "walk_up" };
  if (current.holderUserId === userId) return { action: "admit" };
  return { action: "refuse", code: "machine_busy", reason: "held", freeAt: null, queuePosition: null };
};
