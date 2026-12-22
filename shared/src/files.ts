/** Files that take their place whole: the client's installer and the workstation's programs both replace files that may be in use. */
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { retryHeldSync } from "./held-files";

/** A rename that waits for a virus scanner, which holds new files open for a moment on Windows. */
export function rename(from: string, to: string): void {
  retryHeldSync(() => renameSync(from, to));
}

/** The first half of writeWhole, for files that belong together: each is written before the first is renamed. */
export function writeNew(path: string, data: string | Uint8Array, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, data);
  chmodSync(`${path}.new`, mode);
}

/** Writes the whole file under another name first, so that an interruption leaves the old one. */
export function writeWhole(path: string, data: string | Uint8Array): void {
  writeNew(path, data);
  rename(`${path}.new`, path);
}

/** Windows does not delete a program that is running. What stays is removed by the next install. */
export function removeIfFree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {}
}
