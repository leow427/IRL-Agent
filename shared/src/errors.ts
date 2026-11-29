import { z } from "zod";

/** The error codes of ARCHITECTURE.md section 7.2. */
export const ErrorCode = z.enum(["machine_busy", "turn_ended", "model_unavailable", "account_disabled", "client_too_old"]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** The error envelope of ARCHITECTURE.md section 7.2. */
export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;
