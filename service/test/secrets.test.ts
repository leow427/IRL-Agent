import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStrataKeyFile, createStudentIdKeyFile, readStrataApiKey, readStudentIdKey } from "../src/secrets";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "irl-secrets-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("key files are never overwritten", () => {
  const sid = join(dir, "sid");
  const strata = join(dir, "strata");
  expect(createStudentIdKeyFile(sid)).toBe("created");
  expect(createStrataKeyFile(strata)).toBe("created");
  const before = [readFileSync(sid), readFileSync(strata)];
  expect(createStudentIdKeyFile(sid)).toBe("exists");
  expect(createStrataKeyFile(strata)).toBe("exists");
  expect([readFileSync(sid), readFileSync(strata)]).toEqual(before);
});

test("the student ID key file holds 32 random bytes as 64 hex characters, readable only by its owner", () => {
  const a = join(dir, "a");
  const b = join(dir, "b");
  createStudentIdKeyFile(a);
  createStudentIdKeyFile(b);
  expect(readFileSync(a, "utf8")).toMatch(/^[0-9a-f]{64}$/);
  const key = readStudentIdKey(a);
  expect(key).toBeInstanceOf(Uint8Array);
  expect(key.length).toBe(32);
  expect(Buffer.from(key).toString("hex")).toBe(readFileSync(a, "utf8"));
  expect(readStudentIdKey(b)).not.toEqual(key);
  if (process.platform !== "win32") expect(statSync(a).mode & 0o777).toBe(0o600);
});

test("readStudentIdKey throws unless the file holds exactly 32 bytes, without quoting the file", () => {
  const p = join(dir, "k");
  for (const bad of ["", "ab".repeat(31), "ab".repeat(33), "zz".repeat(32), "MARKER-k9"]) {
    writeFileSync(p, bad);
    let err: unknown;
    try {
      readStudentIdKey(p);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    if (bad) expect((err as Error).message).not.toContain(bad);
  }
  // A trailing newline from an editor is tolerated.
  writeFileSync(p, "ab".repeat(32) + "\n");
  expect(readStudentIdKey(p).length).toBe(32);
  expect(() => readStudentIdKey(join(dir, "missing"))).toThrow();
});

test("the Strata key file holds base64url of 32 random bytes, read back trimmed", () => {
  const p = join(dir, "strata");
  createStrataKeyFile(p);
  const text = readFileSync(p, "utf8");
  expect(text).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(Buffer.from(text, "base64url").length).toBe(32);
  expect(readStrataApiKey(p)).toBe(text);
  if (process.platform !== "win32") expect(statSync(p).mode & 0o777).toBe(0o600);
  writeFileSync(p, "  some-key\r\n");
  expect(readStrataApiKey(p)).toBe("some-key");
  writeFileSync(p, " \n");
  expect(() => readStrataApiKey(p)).toThrow();
});
