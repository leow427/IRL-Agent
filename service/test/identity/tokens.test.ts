import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  CODE_ALPHABET,
  DEVICE_KEY_PREFIX,
  generateDeviceKey,
  generateOneTimeCode,
  hashToken,
  normalizeOneTimeCode,
} from "../../src/identity/tokens";

test("a device key is irld_ plus base64url of 32 random bytes", () => {
  expect(DEVICE_KEY_PREFIX).toBe("irld_");
  const key = generateDeviceKey();
  expect(key).toMatch(/^irld_[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(key.slice(5), "base64url").length).toBe(32);
  expect(generateDeviceKey()).not.toBe(key);
});

test("hashToken is SHA-256 hex", () => {
  expect(hashToken("irld_x")).toBe(createHash("sha256").update("irld_x").digest("hex"));
});

test("a one-time code is XXXX-XXXX from the alphabet, and uses every character", () => {
  expect(CODE_ALPHABET).toBe("0123456789ABCDEFGHJKMNPQRSTVWXYZ");
  const seen = new Set<string>();
  for (let i = 0; i < 500; i++) {
    const code = generateOneTimeCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    for (const ch of code.replace("-", "")) seen.add(ch);
  }
  expect(seen.size).toBe(32);
});

test("normalizeOneTimeCode uppercases, drops spaces and hyphens, and maps O, I and L", () => {
  expect(normalizeOneTimeCode("abcd-efgh")).toBe("ABCDEFGH");
  expect(normalizeOneTimeCode(" ab cd efgh ")).toBe("ABCDEFGH");
  expect(normalizeOneTimeCode("oOiI-lL00")).toBe("00111100");
  const code = generateOneTimeCode();
  expect(normalizeOneTimeCode(code)).toBe(code.replace("-", ""));
  expect(normalizeOneTimeCode(code.toLowerCase())).toBe(code.replace("-", ""));
});

test("normalizeOneTimeCode refuses anything that is not 8 alphabet characters", () => {
  for (const bad of ["", "ABCD-EFG", "ABCD-EFGHJ", "ABCD-EFGU", "ABCD_EFGH", "ABCD-ÉFGH", "ABCD.EFGH"]) {
    expect(normalizeOneTimeCode(bad)).toBeNull();
  }
});
