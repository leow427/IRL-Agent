import { expect, test } from "bun:test";
import { ErrorCode, ErrorEnvelope } from "../src/errors";

test("parses the section 7.2 example exactly", () => {
  const e = ErrorEnvelope.parse({ error: { code: "machine_busy",
    message: "The machine is in use until 3:00 PM. You are 1st in line.",
    details: { free_at: "2026-12-01T21:00:00Z", queue_position: 1 } } });
  expect(e.error.details?.queue_position).toBe(1);
});
test("lists exactly the five codes of section 7.2", () => {
  expect(ErrorCode.options).toEqual(["machine_busy", "turn_ended", "model_unavailable", "account_disabled", "client_too_old"]);
  expect(() => ErrorEnvelope.parse({ error: { code: "busy", message: "x" } })).toThrow();
});
test("details is optional and message is required", () => {
  expect(ErrorEnvelope.parse({ error: { code: "turn_ended", message: "x" } }).error.details).toBeUndefined();
  expect(() => ErrorEnvelope.parse({ error: { code: "turn_ended" } })).toThrow();
});
