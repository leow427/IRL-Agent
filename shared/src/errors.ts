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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Placeholder until test V-05 settles the status for machine_busy (section 7.2). */
export const MACHINE_BUSY_STATUS = 409;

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
};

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
