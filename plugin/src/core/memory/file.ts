import { randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { retryHeld } from "@irl/shared";
import type { Clock } from "../clock";
import { withLock } from "../file-lock";
import { emptyNotes, NotesFormatError, parseNotes, serializeNotes, type Notes } from "./notes";

export const UNREADABLE = "The notes file could not be read. Open /memory to see why.";
export const BUSY = "Memory is busy. Try again.";
export const SETTINGS_UNREADABLE = "The memory settings file could not be read. Fix or delete settings.json in the memory folder.";

/**
 * A settings file that does not parse, which only a person's own edit leaves, since every write replaces it whole. It
 * turns memory on for nobody, and no change overwrites it, so no account's switch is lost.
 */
export class SettingsUnreadable extends Error {
  constructor() {
    super(SETTINGS_UNREADABLE);
  }
}

type Settings = { enabled: boolean; revision: number };
type Failure = { error: string };

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

async function readText(path: string): Promise<string | null> {
  return retryHeld(() => readFile(path, "utf8")).catch((e: unknown) => (code(e) === "ENOENT" ? null : Promise.reject(e)));
}

/**
 * One account's notes, `{dataDir}/memory/account-{userId}.md`, mode 0600 in a 0700 folder (PA-91). The on and off
 * switch and the revision of the `/memory` changes are in `memory/settings.json` beside the notes, keyed by account, so
 * every TUI window sees the same notes and switch (PA-67). Every change runs under `memory/notes.lock`: it reads the
 * file again, applies the change, and replaces the file by a rename.
 */
export function createMemoryStore(dataDir: string, userId: number, clock: Clock) {
  const dir = join(dataDir, "memory");
  const file = join(dir, `account-${userId}.md`);
  const settingsFile = join(dir, "settings.json");
  /** This store's changes take turns here, so they never wait for each other on the lock file. */
  let queue: Promise<unknown> = Promise.resolve();

  /** The notes, empty when there is no file. A file that does not parse throws `NotesFormatError`. */
  async function read(): Promise<Notes> {
    const text = await readText(file);
    return text === null ? emptyNotes() : parseNotes(text);
  }

  /** Every account's settings. A read that fails throws, so a switch that cannot be read never counts as on. */
  async function readSettings(): Promise<Record<string, Partial<Settings>>> {
    const text = await readText(settingsFile);
    if (text === null) return {};
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new SettingsUnreadable();
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new SettingsUnreadable();
    return value as Record<string, Partial<Settings>>;
  }

  /** Removes the temporary files a killed write of `prefix` left behind, as they hold notes. */
  async function removeTemps(prefix: string): Promise<void> {
    for (const name of await readdir(dir)) if (name.startsWith(`${prefix}.`) && name.endsWith(".tmp")) await unlink(join(dir, name)).catch(() => {});
  }

  /** Replaces `path` by a rename, after removing what a killed write left. */
  async function write(path: string, prefix: string, text: string): Promise<void> {
    await removeTemps(prefix);
    const temp = join(dir, `${prefix}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, text, { mode: 0o600, flag: "wx" });
      await retryHeld(() => rename(temp, path));
    } catch (e) {
      await unlink(temp).catch(() => {});
      throw e;
    }
  }

  /**
   * Raises this account's revision in `all`, read before the change it records, after `change`, so every window's next
   * request reads the notes again.
   */
  async function revise(all: Record<string, Partial<Settings>>, change: (s: Partial<Settings>) => void = () => {}): Promise<void> {
    const own = typeof all[userId] === "object" && all[userId] !== null ? all[userId]! : {};
    change(own);
    own.revision = (typeof own.revision === "number" ? own.revision : 0) + 1;
    all[userId] = own;
    await write(settingsFile, "settings", JSON.stringify(all));
  }

  /** Runs `fn` under the lock file, after this store's earlier changes. A lock held for 5 seconds refuses with `BUSY`. */
  function locked<T>(fn: () => Promise<T>): Promise<T | Failure> {
    const next = queue.then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // mkdir leaves an existing folder's mode alone.
      await chmod(dir, 0o700);
      try {
        return await withLock(join(dir, "notes.lock"), clock, fn);
      } catch (e) {
        if (e instanceof SettingsUnreadable) return { error: SETTINGS_UNREADABLE };
        if (e instanceof Error && e.message === "busy") return { error: BUSY };
        throw e;
      }
    });
    queue = next.catch(() => {});
    return next;
  }

  return {
    read,
    /**
     * Applies `fn` to the notes as the file holds them now. A file that does not parse is left untouched. `revise` is
     * set by the `/memory` actions, so every session reads the notes again (memory design 5.5). A save by the tool
     * leaves it unset.
     */
    update(fn: (n: Notes) => Notes | Failure, opts: { revise?: boolean } = {}): Promise<{ notes: Notes } | Failure> {
      return locked(async () => {
        let notes: Notes;
        try {
          notes = await read();
        } catch (e) {
          if (e instanceof NotesFormatError) return { error: UNREADABLE };
          throw e;
        }
        const next = fn(notes);
        if ("error" in next) return next;
        // Read first, so a change that could not tell the other windows is not made. The notes are replaced before the
        // revision rises, so no window reads the new revision with the old notes (memory design 5.5).
        const all = opts.revise ? await readSettings() : null;
        await write(file, `account-${userId}`, serializeNotes(next));
        if (all !== null) await revise(all);
        return { notes: next };
      });
    },
    /** Memory is on until the person turns it off. */
    async settings(): Promise<Settings> {
      const own = (await readSettings())[userId];
      return { enabled: own?.enabled !== false, revision: typeof own?.revision === "number" ? own.revision : 0 };
    },
    async setEnabled(on: boolean): Promise<Failure | undefined> {
      const r = await locked(async () => revise(await readSettings(), (s) => void (s.enabled = on)));
      return r === undefined ? undefined : r;
    },
    /** "Forget everything": removes the notes file, even one that does not parse. */
    async forget(): Promise<Failure | undefined> {
      const r = await locked(async () => {
        const all = await readSettings();
        await retryHeld(() => unlink(file)).catch((e: unknown) => (code(e) === "ENOENT" ? undefined : Promise.reject(e)));
        await removeTemps(`account-${userId}`);
        await revise(all);
      });
      return r === undefined ? undefined : r;
    },
  };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;
