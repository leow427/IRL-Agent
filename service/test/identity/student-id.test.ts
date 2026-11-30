import { expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { hashStudentId, normalizeStudentId, STUDENT_ID_PATTERN } from "../../src/identity/student-id";

test("hash is keyed HMAC-SHA256, not a plain digest", () => {
  const key = new Uint8Array(32).fill(7);
  const h = hashStudentId(key, "0000000");
  expect(h).toBe(createHmac("sha256", key).update("0000000").digest("hex"));
  expect(h).not.toBe(createHash("sha256").update("0000000").digest("hex"));
  expect(hashStudentId(new Uint8Array(32).fill(8), "0000000")).not.toBe(h);
  expect(h).toMatch(/^[0-9a-f]{64}$/);
});

test("normalizes surrounding whitespace and rejects other formats", () => {
  expect(normalizeStudentId(" 0000000\n")).toBe("0000000");
  expect(normalizeStudentId("\t0000001 ")).toBe("0000001");
  expect(normalizeStudentId("00 00000")).toBeNull();
  expect(normalizeStudentId("abc1234")).toBeNull();
  expect(normalizeStudentId("")).toBeNull();
  expect(normalizeStudentId("0000-000")).toBeNull();
  expect(normalizeStudentId("０００００００")).toBeNull(); // full-width digits
});

test("a student ID is 5 to 12 digits", () => {
  expect(STUDENT_ID_PATTERN.source).toBe("^[0-9]{5,12}$");
  expect(normalizeStudentId("0".repeat(4))).toBeNull();
  expect(normalizeStudentId("0".repeat(5))).toBe("00000");
  expect(normalizeStudentId("0".repeat(12))).toBe("000000000000");
  expect(normalizeStudentId("0".repeat(13))).toBeNull();
});
