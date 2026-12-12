import { expect, test } from "bun:test";
import { ERROR_CODES, ERROR_HTTP_STATUS, ErrorBody, ErrorEnvelope, MACHINE_BUSY_STATUS, type ErrorCode } from "../src/errors";

const SPEC_CODES: ErrorCode[] = ["machine_busy", "turn_ended", "model_unavailable", "account_disabled", "client_too_old"];

test("parses the section 7.2 example exactly", () => {
  const e = ErrorEnvelope.parse({ error: { code: "machine_busy",
    message: "The machine is in use until 3:00 PM. You are 1st in line.",
    details: { free_at: "2026-12-01T21:00:00Z", queue_position: 1 } } });
  expect(e.error.details?.queue_position).toBe(1);
});
test("contains the five codes of section 7.2", () => {
  for (const c of SPEC_CODES) expect(ERROR_CODES).toContain(c);
  expect(() => ErrorEnvelope.parse({ error: { code: "busy", message: "x" } })).toThrow();
});
test("details is optional and message is required", () => {
  expect(ErrorEnvelope.parse({ error: { code: "turn_ended", message: "x" } }).error.details).toBeUndefined();
  expect(() => ErrorEnvelope.parse({ error: { code: "turn_ended" } })).toThrow();
});
test("every code has a status and the spec codes are present", () => {
  for (const c of SPEC_CODES) expect(ERROR_CODES).toContain(c);
  for (const c of ERROR_CODES) expect(ERROR_HTTP_STATUS[c]).toBeGreaterThanOrEqual(400);
});
test("lists the 15 codes of the plan's Error codes table and the 2 of PA-44 with their statuses", () => {
  expect(Object.fromEntries(ERROR_CODES.map((c) => [c, ERROR_HTTP_STATUS[c]]))).toEqual({
    machine_busy: MACHINE_BUSY_STATUS, turn_ended: MACHINE_BUSY_STATUS, model_unavailable: 503,
    account_disabled: 401, client_too_old: 426, invalid_request: 400, request_too_large: 413,
    not_found: 404, forbidden: 403, restricted_device: 403, enrollment_failed: 401,
    enrollment_rate_limited: 429, admin_minimum: 409, student_id_in_use: 409, internal_error: 500,
    booking_refused: 409, invalid_state: 409,
  });
  expect(MACHINE_BUSY_STATUS).toBe(423);
});
test("ErrorEnvelope is ErrorBody", () => {
  expect(ErrorEnvelope).toBe(ErrorBody);
  expect(ErrorBody.parse({ error: { code: "internal_error", message: "x" } }).error.code).toBe("internal_error");
});
