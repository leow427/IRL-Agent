// The only file that imports bun:sqlite (Node.js fallback, ARCHITECTURE.md section 14).
import { Database } from "bun:sqlite";
import { migrate } from "./migrations";

export type SqlValue = string | number | null | Uint8Array;

export interface Db {
  run(sql: string, ...params: SqlValue[]): { changes: number; lastInsertRowid: number };
  get<T>(sql: string, ...params: SqlValue[]): T | undefined;
  all<T>(sql: string, ...params: SqlValue[]): T[];
  exec(sql: string): void;
  transaction<T>(fn: () => T): T;
  /** Runs fn once the outermost transaction commits, or at once outside one. Dropped if its transaction or savepoint rolls back. */
  afterCommit(fn: () => void): void;
  checkpoint(): void;
  close(): void;
}

/**
 * Tests only. `synchronous: "NORMAL"` skips the disk flush at each commit (WAL still flushes at checkpoints), in place
 * of the FULL that production sets. Production never passes it.
 */
export interface OpenDbTestOptions {
  synchronous: "NORMAL";
}

/**
 * Opens a database file for reading, without migrating it. Its schema is not trusted: another account may have written
 * the file.
 */
export function openReadOnly(path: string): Pick<Db, "get" | "all" | "close"> {
  const sqlite = new Database(path, { readonly: true, strict: true });
  try {
    sqlite.run("PRAGMA trusted_schema = OFF");
  } catch (e) {
    sqlite.close();
    throw e;
  }
  return {
    get: <T>(sql: string, ...params: SqlValue[]) => (sqlite.query(sql).get(...params) as T | null) ?? undefined,
    all: <T>(sql: string, ...params: SqlValue[]) => sqlite.query(sql).all(...params) as T[],
    close: () => sqlite.close(),
  };
}

/**
 * A database in memory, made from the bytes of a file, which are changed. Its schema is not trusted, and SQLite writes
 * no file for it, not even a temporary one. Deleted content is overwritten, so it is not in `bytes()` either.
 * shortcut: SQLite ends such a database at 1 GiB, use a file once a database comes near that.
 */
export function openBytes(bytes: Uint8Array): Db & { bytes(): Uint8Array } {
  // The mark of a database in use. Write-ahead logging does not exist in memory, and the file alone has no log to lose.
  bytes.fill(1, 18, 20);
  const sqlite = Database.deserialize(bytes);
  try {
    sqlite.run("PRAGMA trusted_schema = OFF");
    sqlite.run("PRAGMA secure_delete = ON");
    sqlite.run("PRAGMA temp_store = MEMORY");
  } catch (e) {
    sqlite.close();
    throw e;
  }
  return { ...wrap(sqlite), bytes: () => sqlite.serialize() };
}

function wrap(sqlite: Database): Db {
  let depth = 0;
  let pending: Array<() => void> = [];
  const db: Db = {
    run(sql, ...params) {
      const r = sqlite.query(sql).run(...params);
      return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
    },
    get: <T>(sql: string, ...params: SqlValue[]) => (sqlite.query(sql).get(...params) as T | null) ?? undefined,
    all: <T>(sql: string, ...params: SqlValue[]) => sqlite.query(sql).all(...params) as T[],
    exec: (sql) => void sqlite.run(sql),
    // BEGIN IMMEDIATE: a deferred read-then-write fails with SQLITE_BUSY_SNAPSHOT, which busy_timeout cannot retry.
    // Nested calls become savepoints.
    transaction(fn) {
      const mark = pending.length;
      depth++;
      let result;
      try {
        result = sqlite.transaction(fn).immediate();
      } catch (e) {
        pending.length = mark;
        throw e;
      } finally {
        depth--;
      }
      if (depth === 0) {
        const run = pending;
        pending = [];
        // Every callback runs even if one throws; the first error reaches the caller, after the commit.
        let failed = false;
        let first: unknown;
        for (const f of run) {
          try {
            f();
          } catch (e) {
            if (!failed) [failed, first] = [true, e];
          }
        }
        if (failed) throw first;
      }
      return result;
    },
    afterCommit(fn) {
      if (depth === 0) fn();
      else pending.push(fn);
    },
    checkpoint() {
      // A blocked checkpoint reports busy instead of raising, leaving data in the -wal file.
      const r = db.get<{ busy: number; log: number; checkpointed: number }>("PRAGMA wal_checkpoint(TRUNCATE)")!;
      if (r.busy !== 0 || r.checkpointed !== r.log) throw new Error("WAL checkpoint incomplete");
    },
    close: () => sqlite.close(),
  };
  return db;
}

/**
 * Opens a database and migrates it. `accept` gets the schema of the file before that, and throws to refuse it. With
 * `accept`, a missing file is an error and is not created.
 */
export function openDb(path: string, testOnly?: OpenDbTestOptions, accept?: (schema: number) => void): Db {
  const sqlite = new Database(path, { readwrite: true, create: !accept, strict: true });
  const db = wrap(sqlite);
  try {
    // busy_timeout first, so a concurrent opener waits instead of failing while the file switches to WAL.
    db.exec("PRAGMA busy_timeout = 5000");
    accept?.(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version);
    const mode = db.get<{ journal_mode: string }>("PRAGMA journal_mode = WAL")?.journal_mode;
    if (mode !== "wal") throw new Error(`database could not switch to WAL (journal_mode is ${mode})`);
    // FULL on every platform, so a committed row survives a power cut. The macOS system SQLite would default WAL to NORMAL.
    const sync = testOnly?.synchronous ?? "FULL";
    db.exec(`PRAGMA synchronous = ${sync}`);
    const level = db.get<{ synchronous: number }>("PRAGMA synchronous")?.synchronous;
    if (level !== { NORMAL: 1, FULL: 2 }[sync]) throw new Error(`database could not set synchronous = ${sync} (it is ${level})`);
    db.exec("PRAGMA foreign_keys = ON");
    // Overwrite deleted content so it does not linger on disk (SQLite's default is off).
    db.exec("PRAGMA secure_delete = ON");
    migrate(db);
  } catch (e) {
    sqlite.close();
    throw e;
  }
  return db;
}
