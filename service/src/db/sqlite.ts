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
  checkpoint(): void;
  close(): void;
}

export function openDb(path: string): Db {
  const sqlite = new Database(path, { create: true, strict: true });
  const db: Db = {
    run(sql, ...params) {
      const r = sqlite.query(sql).run(...params);
      return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
    },
    get: <T>(sql: string, ...params: SqlValue[]) => (sqlite.query(sql).get(...params) as T | null) ?? undefined,
    all: <T>(sql: string, ...params: SqlValue[]) => sqlite.query(sql).all(...params) as T[],
    exec: (sql) => void sqlite.run(sql),
    // BEGIN IMMEDIATE: a deferred read-then-write fails with SQLITE_BUSY_SNAPSHOT, which busy_timeout cannot retry.
    transaction: (fn) => sqlite.transaction(fn).immediate(),
    checkpoint() {
      // A blocked checkpoint reports busy instead of raising, leaving data in the -wal file.
      const r = db.get<{ busy: number; log: number; checkpointed: number }>("PRAGMA wal_checkpoint(TRUNCATE)")!;
      if (r.busy !== 0 || r.checkpointed !== r.log) throw new Error("WAL checkpoint incomplete");
    },
    close: () => sqlite.close(),
  };
  try {
    // busy_timeout first, so a concurrent opener waits instead of failing while the file switches to WAL.
    db.exec("PRAGMA busy_timeout = 5000");
    const mode = db.get<{ journal_mode: string }>("PRAGMA journal_mode = WAL")?.journal_mode;
    if (mode !== "wal") throw new Error(`database could not switch to WAL (journal_mode is ${mode})`);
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
