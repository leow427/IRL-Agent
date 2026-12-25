import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { open, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AdminBackupState, BackupError, InvalidStateReason, Run, RunBackupResponse } from "@irl/shared";
import type { TimerId } from "../clock";
import type { ServiceConfig } from "../config";
import type { ServiceContext } from "../context";
import { openReadOnly } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor } from "../records/audit";
import { localDayOf, localMinuteOfDay } from "../scheduler/lab-time";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** PA-323. */
export const BACKUP_FROM_MINUTE = 3 * 60;
export const BACKUP_OVERDUE_MS = 36 * HOUR_MS;
/** An encryption that hangs must not block every later run. The client waits a little longer than this (PA-339). */
export const BACKUP_DEADLINE_MS = 4 * 60_000;
/** What a run gets after its deadline to end by itself. One that does not is given up. */
export const BACKUP_GIVE_UP_MS = 5_000;
/** Each run that never ends holds a copy of the database in memory, and perhaps a thread. */
const MAX_STUCK = 3;
const RUNS_KEPT = 100;

/** The folder in data_dir that holds the plain copy of the database during a run. */
export const BACKUP_WORK_DIR = "backup-work";

/**
 * Names a student ID key in file names. Each backup carries it, so a backup is matched to its key file by name alone,
 * and a machine with another key never replaces that file.
 */
export const keyId = (studentIdKey: Uint8Array): string => createHash("sha256").update(studentIdKey).digest("hex").slice(0, 8);

/** The student ID key, encrypted as the database is. */
export const keysBackupName = (id: string): string => `irl-keys-${id}.age`;

/** The name of a backup made at `ms`, in lab time, with the student ID key `id`. */
export function backupName(ms: number, tz: string, id: string): string {
  const minute = localMinuteOfDay(ms, tz);
  const two = (n: number) => String(n).padStart(2, "0");
  return `irl-backup-${localDayOf(ms, tz)}-${two(Math.floor(minute / 60))}${two(minute % 60)}-${id}.db.age`;
}

/** The day of a backup made with the key `id`, or null for any other name. */
function backupDay(name: string, id: string): string | null {
  const m = /^irl-backup-(\d{4}-\d\d-\d\d)-(?:[01]\d|2[0-3])[0-5]\d-([0-9a-f]{8})\.db\.age$/.exec(name);
  if (!m || m[2] !== id) return null;
  const ms = Date.parse(m[1]!);
  // Date.parse turns February 30 into March.
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(m[1]!) ? m[1]! : null;
}

/** The Monday of a day's ISO week, which names the week across a year's end too. */
function mondayOf(day: string): number {
  const ms = Date.parse(day);
  return ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS;
}

/**
 * PA-324: all but the newest backup of each of the 14 newest days, and of the 8 newest ISO weeks among the older days.
 * Only backups made with the key `id` count: a new machine must not rotate away those of the one it replaces.
 */
export function backupsToDelete(names: readonly string[], id: string): string[] {
  const days = new Set<string>();
  const weeks = new Set<number>();
  return names
    .filter((name) => backupDay(name, id) !== null)
    .sort()
    .reverse()
    .filter((name) => {
      const day = backupDay(name, id)!;
      if (days.has(day)) return true;
      if (days.size < 14) return void days.add(day);
      const week = mondayOf(day);
      if (weeks.has(week) || weeks.size === 8) return true;
      weeks.add(week);
      return false;
    });
}

/** The bytes of age's header, which ends with the line of its MAC, or null when `head` does not start with a whole one. */
function headerLength(head: Buffer): number | null {
  const m = /^age-encryption\.org\/v1\n[^]*?\n--- [^\n]+\n/.exec(head.toString("latin1"));
  return m && m[0].length;
}

/** The size of age's output after its header: a nonce, and the content in chunks of 64 KiB with a tag of 16 bytes each. */
const payloadLength = (plain: number): number => 16 + plain + 16 * Math.max(1, Math.ceil(plain / 65_536));

export interface Backups {
  state(): AdminBackupState;
  /** Deletes a plain copy that a crash left, then runs a backup when one is due, now and every hour. */
  start(): void;
  /** Ends the schedule and a running encryption. Nothing touches the database afterwards. */
  stop(): void;
  /** Runs a backup for an admin. Throws invalid_state `backup_not_set_up` or `backup_running`. */
  request(by: AuditActor): Promise<RunBackupResponse>;
}

/** What `write` tells while it works, for a run that is given up: what a failure now is called, and the result once there is one. */
type Progress = { error: BackupError; result: WriteResult | null };
type WriteResult = { ok: true; file: string; bytes: number } | { ok: false; error: BackupError; cause: string };

type RunRow = { id: number; started_at: number; finished_at: number; file: string | null; error: BackupError | null };

export function installBackups(ctx: ServiceContext, o: { run: Run }): Backups {
  const { db, clock, log, config } = ctx;
  const tz = config.lab_time_zone;
  const work = join(config.data_dir, BACKUP_WORK_DIR);
  const id = keyId(ctx.studentIdKey);
  const installedAt = clock.now();
  let running: AbortController | null = null;
  /** Runs that were given up and have not ended, and how many were given up in all. */
  let stuck = 0;
  let givenUp = 0;
  let stopped = false;
  let timer: number | null = null;

  // An error's message can hold a path, so only its code or name is logged.
  const causeOf = (e: unknown) => String((e as NodeJS.ErrnoException)?.code ?? (e instanceof Error ? e.name : typeof e));
  const row = (where: string, ...params: number[]) => db.get<RunRow>(`SELECT id, started_at, finished_at, file, error FROM backup_runs WHERE ${where} LIMIT 1`, ...params);
  const lastOk = () => row("ok = 1 ORDER BY id DESC");
  /** The first failure after the last success. */
  const firstFailure = () => row("ok = 0 AND id > ? ORDER BY id", lastOk()?.id ?? 0);

  /** Never throws, so it cannot hide the result of a run. The hourly check tries again. */
  function clearWork(): void {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch (e) {
      log.error("backup.work_copy_not_deleted", { cause: causeOf(e) });
    }
  }

  /**
   * The database as one checked file's bytes. The plain file is gone when this returns or throws, and nothing here
   * waits, so only a crash in between can leave it.
   * shortcut: holds the whole database in memory, stream the file once it reaches a GiB.
   */
  function snapshot(step: (code: BackupError) => void): Uint8Array {
    try {
      step("snapshot_failed");
      clearWork();
      mkdirSync(work, { mode: 0o700 });
      const file = join(work, "irl.db");
      // The copy carries the key's id too, so a restore can refuse another key whatever the file is called by then.
      db.exec(`PRAGMA application_id = ${parseInt(id, 16) | 0}`);
      db.run("VACUUM INTO ?", file);
      step("check_failed");
      const copy = openReadOnly(file);
      try {
        const schema = (from: Pick<typeof copy, "get">) => from.get<{ user_version: number }>("PRAGMA user_version")!.user_version;
        if (copy.get<{ integrity_check: string }>("PRAGMA integrity_check")?.integrity_check !== "ok" || schema(copy) !== schema(db)) throw new Error("bad copy");
      } finally {
        copy.close();
      }
      return readFileSync(file);
    } finally {
      clearWork();
    }
  }

  /** Writes `plain` encrypted to `file` and returns its size. `plain` goes through stdin, so it needs no file. */
  async function encrypt(backup: NonNullable<ServiceConfig["backup"]>, plain: Uint8Array, file: string, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    const r = await o.run(backup.age_path, ["-e", ...backup.recipients.flatMap((key) => ["-r", key]), "-o", file], { stdin: plain, signal });
    if (signal.aborted || r.status !== 0) throw Object.assign(new Error("age failed"), { code: signal.aborted ? "aborted" : `exit_${r.status}` });
    const handle = await open(file, "r+");
    try {
      // Far more than the header of four post-quantum recipients.
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(65_536), 0, 65_536, 0);
      const header = headerLength(buffer.subarray(0, bytesRead));
      const { size } = await handle.stat();
      // Windows can report a failure as 0 (Run), so the size shows whether the file is whole.
      if (header === null || size !== header + payloadLength(plain.length)) throw new Error("not a whole age file");
      // Before the rename, so a power cut leaves no incomplete file under a final name.
      await handle.sync();
      return size;
    } finally {
      await handle.close();
    }
  }

  // Every call on the destination is asynchronous: it may be a network share, and an unreachable one answers late.
  const deletePartials = async (dir: string, signal: AbortSignal) => {
    for (const name of await readdir(dir)) {
      // A run that was given up must not delete the files of the next one.
      signal.throwIfAborted();
      // Windows does not delete a file that a stuck program holds. Only one under a name of this run matters (see write).
      if (/^irl-(?:backup|keys)-.*\.partial$/.test(name)) await unlink(join(dir, name)).catch(() => {});
    }
  };

  async function write(backup: NonNullable<ServiceConfig["backup"]>, name: string, signal: AbortSignal, at: Progress): Promise<WriteResult> {
    const dir = backup.destination_dir;
    const final = join(dir, name);
    const keys = join(dir, keysBackupName(id));
    // A run that was given up may still write to its files, so no later run uses their names.
    const partial = givenUp ? `.${givenUp}.partial` : ".partial";
    try {
      await deletePartials(dir, signal);
      // Found here, an unwritable folder is not mistaken for a failing age, and a file that is still there is not written to.
      for (const file of [final, keys]) {
        await writeFile(file + partial, "", { flag: "wx" });
        await unlink(file + partial);
      }
      // The database is closed once the service stopped.
      signal.throwIfAborted();
      const plain = snapshot((code) => void (at.error = code));
      at.error = "encrypt_failed";
      const bytes = await encrypt(backup, plain, final + partial, signal);
      await encrypt(backup, Buffer.from(Buffer.from(ctx.studentIdKey).toString("hex")), keys + partial, signal);
      at.error = "destination_unavailable";
      signal.throwIfAborted();
      await rename(keys + partial, keys);
      await rename(final + partial, final);
      return { ok: true, file: name, bytes };
    } catch (e) {
      // Only its own. What cannot be deleted now is deleted by the next run.
      for (const file of [final, keys]) await unlink(file + partial).catch(() => {});
      return { ok: false, error: at.error, cause: causeOf(e) };
    }
  }

  async function rotate(dir: string, justWritten: string, signal: AbortSignal): Promise<void> {
    try {
      // In the hour a clock repeats, the newest file does not have the newest name.
      for (const name of backupsToDelete(await readdir(dir), id)) {
        // Late, it could delete one made by hand since.
        signal.throwIfAborted();
        if (name !== justWritten) await unlink(join(dir, name));
      }
    } catch (e) {
      log.error("backup.rotation_failed", { cause: causeOf(e) });
    }
  }

  async function runOnce(backup: NonNullable<ServiceConfig["backup"]>, nightly = false): Promise<RunBackupResponse> {
    const mine = (running = new AbortController());
    const startedAt = clock.now();
    const at: Progress = { error: "destination_unavailable", result: null };
    const work = async () => {
      const r = (at.result = await write(backup, backupName(startedAt, tz, id), mine.signal, at));
      // PA-420: one made by hand, perhaps after an accident, must not take the place of the last good one.
      if (r.ok && nightly) await rotate(backup.destination_dir, r.file, mine.signal);
      return r;
    };
    const deadline = clock.setTimeout(() => mine.abort(), BACKUP_DEADLINE_MS);
    let late: TimerId | null = null;
    try {
      const working = work();
      // Not only the signal: neither a call on the destination nor a program that is stuck has to end with it.
      const r = await Promise.race([
        working,
        new Promise<WriteResult>((done) => {
          late = clock.setTimeout(() => {
            givenUp++;
            stuck++;
            const ended = () => void stuck--;
            working.then(ended, ended);
            done(at.result ?? { ok: false, error: at.error, cause: "never_ended" });
          }, BACKUP_DEADLINE_MS + BACKUP_GIVE_UP_MS);
        }),
      ]);
      if (!r.ok) log.error("backup.failed", { error: r.error, cause: r.cause });
      if (!stopped) {
        db.transaction(() => {
          const id = db.run(
            "INSERT INTO backup_runs (started_at, finished_at, ok, file, bytes, error) VALUES (?, ?, ?, ?, ?, ?)",
            startedAt,
            clock.now(),
            r.ok ? 1 : 0,
            r.ok ? r.file : null,
            r.ok ? r.bytes : null,
            r.ok ? null : r.error,
          ).lastInsertRowid;
          // However long backups have been failing, the last good one and the first failure are still known.
          db.run("DELETE FROM backup_runs WHERE id <= ? AND id NOT IN (?, ?)", id - RUNS_KEPT, lastOk()?.id ?? 0, firstFailure()?.id ?? 0);
        });
        if (r.ok) log.info("backup.written", { file: r.file, bytes: r.bytes });
      }
      return r.ok ? { ok: true, file: r.file } : { ok: false, error: r.error };
    } finally {
      clock.clearTimeout(deadline);
      if (late !== null) clock.clearTimeout(late);
      running = null;
    }
  }

  /** PA-323: once per lab day after 3:00 AM. One made earlier in the day, by an admin, does not count. */
  function due(): boolean {
    const isAfterStart = (ms: number) => localMinuteOfDay(ms, tz) >= BACKUP_FROM_MINUTE;
    const now = clock.now();
    const last = lastOk()?.started_at;
    return isAfterStart(now) && !(last !== undefined && isAfterStart(last) && localDayOf(last, tz) === localDayOf(now, tz));
  }

  const isBusy = () => running !== null || stuck >= MAX_STUCK;

  function tick(): void {
    timer = clock.setTimeout(tick, HOUR_MS);
    if (isBusy()) return;
    clearWork();
    try {
      if (config.backup && due()) runOnce(config.backup, true).catch((e) => log.error("backup.not_recorded", { cause: causeOf(e) }));
    } catch (e) {
      log.error("backup.not_started", { cause: causeOf(e) });
    }
  }

  const backups: Backups = {
    state() {
      if (!config.backup) return { state: "not_set_up" };
      const iso = (ms: number) => new Date(ms).toISOString();
      const ok = lastOk();
      const failure = firstFailure();
      const last_ok_at = ok ? iso(ok.finished_at) : null;
      if (failure) return { state: "failing", since: iso(failure.started_at), error: row("1 ORDER BY id DESC")!.error!, last_ok_at };
      const overdueAt = (ok?.finished_at ?? installedAt) + BACKUP_OVERDUE_MS;
      // A run that ends within minutes is about to say how it went.
      if (!running && clock.now() >= overdueAt) return { state: "failing", since: iso(overdueAt), error: "overdue", last_ok_at };
      return ok ? { state: "ok", at: iso(ok.finished_at), file: ok.file! } : { state: "pending" };
    },
    start: tick,
    stop() {
      stopped = true;
      if (timer !== null) clock.clearTimeout(timer);
      running?.abort();
    },
    async request(by) {
      const refuse = (message: string, reason: InvalidStateReason) => new ApiError("invalid_state", message, { reason });
      if (!config.backup) throw refuse("Backups are not set up yet.", "backup_not_set_up");
      if (isBusy()) throw refuse("A backup is already running.", "backup_running");
      appendAudit(db, clock, { actor: by, action: "backup.requested" });
      return runOnce(config.backup);
    },
  };
  ctx.backups = backups;
  return backups;
}
