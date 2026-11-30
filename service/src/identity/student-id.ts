import { createHmac } from "node:crypto";

/** PA-08. */
export const STUDENT_ID_PATTERN = /^[0-9]{5,12}$/;

export function normalizeStudentId(raw: string): string | null {
  const s = raw.trim();
  return STUDENT_ID_PATTERN.test(s) ? s : null;
}

/** Keyed so the database alone does not reveal IDs (section 5.2). */
export const hashStudentId = (key: Uint8Array, normalized: string): string => createHmac("sha256", key).update(normalized).digest("hex");
