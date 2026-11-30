import { createHash } from "node:crypto";

/** PA-09. */
export const DEVICE_KEY_PREFIX = "irld_";

export const generateDeviceKey = (): string => DEVICE_KEY_PREFIX + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Crockford base32 (PA-10). */
export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 8 characters of 5 bits, shown as XXXX-XXXX. */
export function generateOneTimeCode(): string {
  // 256 is a multiple of 32, so masking keeps every character equally likely.
  const chars = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => CODE_ALPHABET[b & 31]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{8}$`);

export function normalizeOneTimeCode(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return CODE_PATTERN.test(s) ? s : null;
}
