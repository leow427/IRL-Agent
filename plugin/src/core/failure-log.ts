import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clock } from "./clock";

export const FAILURE_LOG_LIMIT = 64 * 1024;
/** The same failure of the same operation is written once in this time, so a night offline does not push out the rest. */
export const FAILURE_REPEAT_MS = 600_000;

export interface FailureLog {
  /** The lines recorded so far, null without any. */
  read(): Promise<string | null>;
  /** `operation` and `code` are the client's own words: never content, a key, a name or an address. */
  record(operation: string, code: string): void;
  /** Settles when the lines recorded so far are written or dropped. */
  settled(): Promise<void>;
}

/**
 * `{dir}/failures.log` (PA-408): one line per failed contact with the service, so that an admin can see what went wrong
 * on a laptop. Every window and folder appends to it. A failure to write is dropped.
 */
export function createFailureLog(dir: string, clock: Clock): FailureLog {
  const file = join(dir, "failures.log");
  const written = new Map<string, number>();
  let queue: Promise<void> = Promise.resolve();

  async function append(line: string): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const size = await stat(file).then((s) => s.size, () => 0);
    if (size + line.length <= FAILURE_LOG_LIMIT) return appendFile(file, line, { mode: 0o600 });
    // shortcut: no lock, so a line another window appends during this rewrite can be lost; use withLock if that matters.
    const newest = (await readFile(file, "utf8")).slice(-FAILURE_LOG_LIMIT / 2);
    await writeFile(file, newest.slice(newest.indexOf("\n") + 1) + line, { mode: 0o600 });
  }

  return {
    record(operation, code) {
      const what = `${operation} ${code}`;
      const now = clock.now();
      if (Math.abs(now - (written.get(what) ?? -Infinity)) < FAILURE_REPEAT_MS) return;
      written.set(what, now);
      queue = queue.then(() => append(`${new Date(now).toISOString()} ${what}\n`)).catch(() => {});
    },
    read: () => queue.then(() => readFile(file, "utf8")).catch(() => null),
    settled: () => queue,
  };
}
