import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { rename, retryHeldSync } from "@irl/shared";

const DAY_MS = 86_400_000;
/** PA-327. */
const COPY_RETENTION_MS = 30 * DAY_MS;
const RESTORE_RETENTION_MS = DAY_MS;

/** A UTC time as it appears in a file name: YYYYMMDDTHHMMSSZ. */
export const toStamp = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;

/** The time of a stamp, or null when it is not one. */
export function parseStamp(s: string): number | null {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(s);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  // Date.parse turns February 30 into March.
  return !Number.isNaN(ms) && toStamp(ms) === s ? ms : null;
}

/** The name of the copy kept before an upgrade. `from` is null on a first install. */
export const preUpgradeName = (from: string | null, to: string, ms: number): string => `irl-${from ?? "none"}-to-${to}-${toStamp(ms)}.db`;

const stampIn = (pattern: RegExp, name: string): number | null => {
  const stamp = pattern.exec(name)?.[1];
  return stamp === undefined ? null : parseStamp(stamp);
};
/** Also of a copy that a killed run left half written. */
const preUpgradeTime = (name: string) => stampIn(/^irl-(?:none|\d+\.\d+\.\d+)-to-\d+\.\d+\.\d+-(\d{8}T\d{6}Z)\.db(?:\.partial)?$/, name);
const replacedTime = (name: string) => stampIn(/^replaced-(\d{8}T\d{6}Z)$/, name);

/** True when the path and every folder above it are real folders, not links or junctions (PA-301). */
export function isRealFolder(dir: string): boolean {
  const full = resolve(dir);
  for (let at = full; ; at = dirname(at)) {
    const s = lstatSync(at, { throwIfNoEntry: false });
    if (!s?.isDirectory() || s.isSymbolicLink()) return false;
    if (dirname(at) === at) break;
  }
  // On Windows, lstat reports a junction to a volume path (\\?\Volume{...}) as an ordinary folder.
  const real = realpathSync.native(full);
  return process.platform === "win32" ? real.toLowerCase() === full.toLowerCase() : real === full;
}

function flush(path: string, flags: "r" | "r+"): void {
  // A virus scanner can hold a new file for a moment.
  const fd = retryHeldSync(() => openSync(path, flags));
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Gives a finished file its name once its content is on the disk, so that a power cut leaves no half of it under that name. */
export function renameFlushed(from: string, to: string): void {
  flush(from, "r+");
  rename(from, to);
  // Windows opens no folder this way. NTFS keeps a journal of its names.
  if (process.platform !== "win32") flush(dirname(to), "r");
}

/**
 * Deletes old copies of the database from admin_dir (PA-327), and the named files from its watchdog folder. Never
 * follows a link, never deletes recursively, and leaves every name it does not recognise. Returns the number of files
 * and folders deleted, and the first error, which does not stop the rest.
 */
export function pruneAdminDir(adminDir: string, now: number, oldLogs: (names: string[]) => string[]): { deleted: number; error?: unknown } {
  let deleted = 0;
  let error: unknown;
  const attempt = (fn: () => void) => {
    try {
      fn();
    } catch (e) {
      error ??= e;
    }
  };
  const names = (dir: string) => (isRealFolder(dir) ? readdirSync(dir) : []);
  const removeFile = (file: string, isOld: (s: { mtimeMs: number; birthtimeMs: number }) => boolean = () => true) =>
    attempt(() => {
      const s = lstatSync(file);
      if (!s.isFile() || s.nlink !== 1 || !isOld(s)) return;
      unlinkSync(file);
      deleted++;
    });
  const isExpired = (at: number | null) => at !== null && now - at > COPY_RETENTION_MS;

  attempt(() => {
    const dir = join(adminDir, "watchdog");
    for (const name of oldLogs(names(dir))) removeFile(join(dir, name));
  });
  attempt(() => {
    const dir = join(adminDir, "pre-upgrade");
    for (const name of names(dir)) if (isExpired(preUpgradeTime(name))) removeFile(join(dir, name));
  });
  attempt(() => {
    const dir = join(adminDir, "restore");
    // A copied file keeps its modification time, so the creation time counts too.
    for (const name of names(dir)) removeFile(join(dir, name), (s) => now - Math.max(s.mtimeMs, s.birthtimeMs) > RESTORE_RETENTION_MS);
  });
  attempt(() => {
    for (const name of names(adminDir)) {
      const dir = join(adminDir, name);
      if (!isExpired(replacedTime(name)) || !isRealFolder(dir)) continue;
      attempt(() => {
        for (const file of readdirSync(dir)) removeFile(join(dir, file));
        if (readdirSync(dir).length > 0) return;
        rmdirSync(dir);
        deleted++;
      });
    }
  });
  return error === undefined ? { deleted } : { deleted, error };
}
