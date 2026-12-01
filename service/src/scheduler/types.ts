export type TurnKind = "walk_up" | "booked";

/** Phase 2 adds reasons; `turns.end_reason` has no CHECK constraint. */
export type TurnEndReason = "released" | "account_disabled";

export interface Turn {
  id: number;
  holderUserId: number;
  kind: TurnKind;
  startedAt: number;
  endedAt: number | null;
  endReason: TurnEndReason | null;
  lastRequestAt: number | null;
}

/** Phase 2 adds fields. */
export interface AdmissionContext {
  now: number;
  userId: number;
  current: Turn | null;
}

/** A-2. Phase 1 uses only "held". */
export type RefusalReason = "held" | "handover" | "reserved" | "offered" | "maintenance";

export type AdmissionDecision =
  | { action: "admit" }
  | { action: "start"; kind: TurnKind }
  | { action: "refuse"; code: "machine_busy"; reason: RefusalReason; freeAt: number | null; queuePosition: number | null };

/** Returns a decision, or null to defer to the next rule. */
export type AdmissionRule = (ctx: AdmissionContext) => AdmissionDecision | null;

/** A-2: `holderUserId` is the current holder, or null when nobody holds the machine. */
export type Admission =
  | { ok: true; turn: Turn; started: boolean }
  | { ok: false; code: "machine_busy"; reason: RefusalReason; freeAt: number | null; queuePosition: number | null; holderUserId: number | null };

export type TurnEvent =
  | { type: "turn_started"; turn: Turn }
  | { type: "turn_ended"; turn: Turn }
  | { type: "inflight_drained"; turnId: number; at: number };
