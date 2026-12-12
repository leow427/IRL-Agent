import { randomUUID } from "node:crypto";
import { readFile, stat, unlink, writeFile } from "node:fs/promises";
import type { Clock } from "./clock";

const RETRY_MS = 50;
const GIVE_UP_MS = 5_000;
const STALE_MS = 10_000;

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
// Windows reports contention on a file being replaced or removed as EPERM or EBUSY, where POSIX says EEXIST or ENOENT.
const contended = (e: unknown) => code(e) === "EPERM" || code(e) === "EBUSY";

/** The lock's content, null when there is no lock, or undefined when it cannot be read right now. */
async function readLock(path: string): Promise<string | null | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if (code(e) === "ENOENT") return null;
    if (contended(e)) return undefined;
    throw e;
  }
}

/** Whether a file's time is more than 10 seconds away from the clock, in either direction. */
async function olderThanStale(path: string, clock: Clock): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info !== null && Math.abs(clock.now() - info.mtimeMs) > STALE_MS;
}

/**
 * A lock is stale when its recorded time is more than 10 seconds away from the injected clock, in either direction, so
 * a time recorded ahead of a clock that was set back also expires. A lock whose time does not parse, such as one whose
 * write did not finish, is judged by its file time in the same way (PA-103).
 */
async function isStale(lockPath: string, held: string, clock: Clock): Promise<boolean> {
  const taken = Number.parseInt(held, 10);
  if (Number.isFinite(taken)) return Math.abs(clock.now() - taken) > STALE_MS;
  return olderThanStale(lockPath, clock);
}

/**
 * Runs fn while holding an exclusive lock file, shared by every process that uses the same path (PA-65, PA-67). The
 * file holds the clock's time when the lock was taken. A held lock is retried every 50 ms for up to 5 seconds, then the
 * call fails with "busy". A stale lock is taken over (PA-103).
 */
export async function withLock<T>(lockPath: string, clock: Clock, fn: () => Promise<T>): Promise<T> {
  const start = clock.now();
  let mine: string;
  for (;;) {
    // The token tells this holder's lock from a later one when it is released.
    mine = `${clock.now()}\n${randomUUID()}`;
    let retryAtOnce = false;
    try {
      await writeFile(lockPath, mine, { flag: "wx", mode: 0o600 });
      break;
    } catch (e) {
      if (code(e) === "EEXIST") {
        const held = await readLock(lockPath);
        // Only a stale lock just removed is tried again without waiting. A fresh lock is never stale, so this cannot spin.
        retryAtOnce = typeof held === "string" && (await isStale(lockPath, held, clock)) && (await takeOver(lockPath, held, clock));
      } else if (!contended(e)) throw e;
    }
    if (clock.now() - start >= GIVE_UP_MS) throw new Error("busy");
    if (!retryAtOnce) await new Promise<void>((resolve) => clock.setTimeout(resolve, RETRY_MS));
  }
  try {
    return await fn();
  } finally {
    if ((await readLock(lockPath)) === mine) await unlink(lockPath).catch(() => {});
  }
}

/**
 * Removes a stale lock (PA-103). Takeovers take turns through an exclusive break file. While holding it, the taker reads
 * the lock again and removes it only if it still holds the stale content read earlier, so a live lock is never touched.
 * A break file more than 10 seconds old, left by a taker that died, is removed. Returns whether to try again at once,
 * or false when another taker holds the break file, so the caller waits.
 */
export async function takeOver(lockPath: string, stale: string, clock: Clock): Promise<boolean> {
  const breakPath = `${lockPath}.break`;
  try {
    await writeFile(breakPath, String(clock.now()), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (code(e) !== "EEXIST" && !contended(e)) throw e;
    if (await olderThanStale(breakPath, clock)) await unlink(breakPath).catch(() => {});
    return false;
  }
  try {
    if ((await readLock(lockPath)) === stale) await unlink(lockPath).catch(() => {});
    return true;
  } finally {
    await unlink(breakPath).catch(() => {});
  }
}
