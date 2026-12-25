import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { retryHeld } from "@irl/shared";
import type { Clock } from "./clock";
import { withLock } from "./file-lock";

/** The plugin's state on the laptop (PA-65). The device key is the key `device`. */
export interface ClientStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  /** Stores the value only if the key still holds `expected`, or nothing for undefined, and returns whether it did. */
  compareAndSet(key: string, expected: unknown, value: unknown): Promise<boolean>;
  /** Removes the key only if it still holds `expected`, and returns whether it did. */
  compareAndRemove(key: string, expected: unknown): Promise<boolean>;
}

/**
 * `{dir}/state.json`, mode 0600 in a 0700 folder. Every read goes to the file, so each TUI window's server part sees
 * the others' writes (PA-67). Every write changes one key under `{dir}/state.lock` and replaces the file by a rename.
 */
export function createFileStorage(dir: string, clock: Clock): ClientStorage {
  const file = join(dir, "state.json");
  /** The last write of this instance. Its writes take turns here, so they never wait for each other on the lock file. */
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<Record<string, unknown>> {
    const text = await retryHeld(() => readFile(file, "utf8")).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
    if (text === null) return {};
    // The file is replaced by a rename, so content that is not an object means damage. It reads as empty, and the next
    // write repairs it.
    try {
      const value: unknown = JSON.parse(text);
      return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  function update<T>(change: (state: Record<string, unknown>) => { write: boolean; result: T }): Promise<T> {
    const next = queue.then(() => locked(change));
    queue = next.catch(() => {});
    return next;
  }

  async function locked<T>(change: (state: Record<string, unknown>) => { write: boolean; result: T }): Promise<T> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // mkdir leaves an existing folder's mode alone.
    await chmod(dir, 0o700);
    return withLock(join(dir, "state.lock"), clock, async () => {
      const state = await read();
      const { write, result } = change(state);
      if (write) {
        // A write killed before its rename leaves a temporary file holding the whole state (PA-103).
        for (const name of await readdir(dir)) if (/^state\..+\.tmp$/.test(name)) await unlink(join(dir, name)).catch(() => {});
        const temp = join(dir, `state.${randomUUID()}.tmp`);
        try {
          await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
          await retryHeld(() => rename(temp, file));
        } catch (e) {
          // The temporary file holds the whole state, the device key included.
          await unlink(temp).catch(() => {});
          throw e;
        }
      }
      return result;
    });
  }

  return {
    get: async (key) => (await read())[key],
    set: (key, value) => update((s) => ((s[key] = value), { write: true, result: undefined })),
    remove: (key) => update((s) => (key in s ? (delete s[key], { write: true, result: undefined }) : { write: false, result: undefined })),
    compareAndSet: (key, expected, value) =>
      update((s) => (Bun.deepEquals(s[key], expected, true) ? ((s[key] = value), { write: true, result: true }) : { write: false, result: false })),
    compareAndRemove: (key, expected) =>
      update((s) => (key in s && Bun.deepEquals(s[key], expected, true) ? (delete s[key], { write: true, result: true }) : { write: false, result: false })),
  };
}
