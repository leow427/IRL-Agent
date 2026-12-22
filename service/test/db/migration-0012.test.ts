import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { openTestDb, cleanupTestDbs } from "../support/test-db";
import { migrate, MIGRATIONS } from "../../src/db/migrations";
import { openBytes } from "../../src/db/sqlite";

afterEach(cleanupTestDbs);

test("migration 0012: the rows of a database from before it stay as they were", () => {
  const old = new Database(":memory:");
  for (const m of MIGRATIONS.slice(0, 11)) old.run(m);
  old.run("PRAGMA user_version = 11");
  old.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 0)");
  old.run("INSERT INTO turns (holder_user_id, kind, started_at, ended_at) VALUES (1, 'walk_up', 1, 2), (1, 'walk_up', 3, NULL)");
  old.run("INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (1, 1, 2, 'scheduled', 0), (1, 1, 2, 'completed', 0)");
  const rows = (db: { all(sql: string): unknown[] }) => ["turns", "bookings"].map((table) => db.all(`SELECT * FROM ${table}`));
  const before = rows({ all: (sql) => old.query(sql).all() });
  // As install-release tries it: on a copy in memory.
  const db = openBytes(old.serialize());
  migrate(db);
  expect(rows(db)).toEqual(before);
  db.close();
  old.close();
});

test("the status and the scheduler's view read their rows through the indexes, without a sort", () => {
  const { db } = openTestDb();
  const plan = (sql: string, ...params: number[]) => db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params).map((r) => r.detail).join("; ");
  expect(plan("SELECT kind, ended_at, end_reason FROM turns WHERE holder_user_id = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC, id DESC LIMIT 1", 1)).toBe(
    "SEARCH turns USING INDEX turns_holder_ended_at (holder_user_id=? AND ended_at>?)",
  );
  expect(plan("SELECT id FROM bookings WHERE state IN ('scheduled', 'active') AND (end_at > ? OR id = ?) ORDER BY start_at, id", 1, 1)).toBe(
    "SCAN bookings USING INDEX bookings_live_start_at",
  );
});
