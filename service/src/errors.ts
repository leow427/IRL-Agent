import type { ErrorCode } from "@irl/shared";

/** An error whose code and message are safe to return to the client. */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly publicMessage: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(publicMessage);
    this.name = "ApiError";
  }
}
