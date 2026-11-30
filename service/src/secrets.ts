import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

/** File name of the student ID hash key inside `secrets_dir` (section 8.6). */
export const STUDENT_ID_KEY_FILE = "student-id-key";

/** Writes a new secret file readable only by its owner; never replaces an existing one. */
function createSecretFile(path: string, text: string): "created" | "exists" {
  try {
    // "wx" fails if the file exists, so a second run cannot replace the key.
    writeFileSync(path, text, { flag: "wx", mode: 0o600 });
    return "created";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return "exists";
    throw e;
  }
}

export const createStudentIdKeyFile = (path: string) => createSecretFile(path, randomBytes(32).toString("hex"));

export const createStrataKeyFile = (path: string) => createSecretFile(path, randomBytes(32).toString("base64url"));

// Error messages name the problem, never the file's contents.
export function readStudentIdKey(path: string): Uint8Array {
  const text = readFileSync(path, "utf8").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(text)) throw new Error("student ID key file must hold exactly 32 bytes as 64 hex characters");
  return new Uint8Array(Buffer.from(text, "hex"));
}

export function readStrataApiKey(path: string): string {
  const key = readFileSync(path, "utf8").trim();
  if (!key) throw new Error("Strata API key file is empty");
  return key;
}
