import { z } from "zod";

/** API error codes: the five of ARCHITECTURE.md section 7.2 first, then the plan's additions (PA-01). */
export const ERROR_CODES = [
  "machine_busy",
  "turn_ended",
  "model_unavailable",
  "account_disabled",
  "client_too_old",
  "invalid_request",
  "request_too_large",
  "not_found",
  "forbidden",
  "restricted_device",
  "enrollment_failed",
  "enrollment_rate_limited",
  "admin_minimum",
  "student_id_in_use",
  "internal_error",
  "booking_refused",
  "invalid_state",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** PA-62. Settled by V-05 on 2026-12-11: OpenCode retries 409 and does not retry 423. */
export const MACHINE_BUSY_STATUS = 423;

export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  machine_busy: MACHINE_BUSY_STATUS,
  turn_ended: MACHINE_BUSY_STATUS,
  model_unavailable: 503,
  account_disabled: 401,
  client_too_old: 426,
  invalid_request: 400,
  request_too_large: 413,
  not_found: 404,
  forbidden: 403,
  restricted_device: 403,
  enrollment_failed: 401,
  enrollment_rate_limited: 429,
  admin_minimum: 409,
  student_id_in_use: 409,
  internal_error: 500,
  booking_refused: 409,
  invalid_state: 409,
};

/** Why a model request was refused with machine_busy (A-2, PA-45). Phase 1 uses only "held". */
export type RefusalReason = "held" | "handover" | "reserved" | "offered" | "maintenance";

/** `details.reason` of booking_refused (PA-44). */
export type BookingRefusalReason = "step" | "lead_time" | "horizon" | "conflict" | "maintenance" | "cap" | "not_extendable" | "invalid_range";

/** `details.reason` of invalid_state (PA-44). */
export type InvalidStateReason = "holder" | "not_reserved" | "no_card" | "turn_not_current" | "handover" | "maintenance" | "not_cancellable" | "profile_changed" | "backup_running" | "backup_not_set_up" | "too_many_reports";

/** The error envelope of ARCHITECTURE.md section 7.2. */
export const ErrorBody = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Phase 0 name, kept for the bench. */
export const ErrorEnvelope = ErrorBody;
export type ErrorEnvelope = ErrorBody;
