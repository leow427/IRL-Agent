import type { RefusalReason } from "@irl/shared";

export type { RefusalReason };

export type TurnKind = "walk_up" | "booked";

/** `turns.end_reason` has no CHECK constraint. */
export type TurnEndReason =
  | "released"
  | "account_disabled"
  | "queue_turn_over"
  | "walk_up_quiet"
  | "booking_starting"
  | "booking_ended"
  | "booking_ended_continued"
  | "booking_chained"
  | "booking_started_own"
  | "booked_quiet"
  | "booked_quiet_final"
  | "admin_ended"
  | "booking_cancelled"
  | "maintenance";

/** End reasons after which the machine passes on with no handover grace. */
export const NO_HANDOVER_REASONS: ReadonlySet<TurnEndReason> = new Set<TurnEndReason>([
  "booking_ended_continued",
  "booking_chained",
  "booking_started_own",
  "account_disabled",
]);

export interface Turn {
  id: number;
  holderUserId: number;
  kind: TurnKind;
  startedAt: number;
  endedAt: number | null;
  endReason: TurnEndReason | null;
  lastRequestAt: number | null;
}

/** Phase 2 adds fields. `now` is the admission's one reading of the clock: a rule never takes its own. */
export interface AdmissionContext {
  now: number;
  userId: number;
  /** The caller's open turn, or else the one that has been open longest. */
  current: Turn | null;
}

export type AdmissionDecision =
  | { action: "admit" }
  | { action: "start"; kind: TurnKind }
  | { action: "refuse"; code: "machine_busy"; reason: RefusalReason; freeAt: number | null; freeAtMayMove?: boolean; queuePosition: number | null; /** Default: the turn open longest. */ holderUserId?: number | null };

/** Returns a decision, or null to defer to the next rule. */
export type AdmissionRule = (ctx: AdmissionContext) => AdmissionDecision | null;

/**
 * A-2: `holderUserId` holds the seat that the refusal is about, or is null when nobody holds it. `freeAtMayMove` (PA-45) is true when
 * `freeAt` can still change, and absent means false.
 */
export type Admission =
  | { ok: true; turn: Turn; started: boolean }
  | {
      ok: false;
      code: "machine_busy";
      reason: RefusalReason;
      freeAt: number | null;
      freeAtMayMove?: boolean;
      queuePosition: number | null;
      holderUserId: number | null;
    };

export type TurnEvent =
  | { type: "turn_started"; turn: Turn }
  /** A request admitted on a turn already open. */
  | { type: "request_admitted"; turn: Turn }
  | { type: "turn_ended"; turn: Turn }
  | { type: "inflight_drained"; turnId: number; at: number };
