import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { migrate, MIGRATIONS } from "../../src/db/migrations";
import { openBytes } from "../../src/db/sqlite";
import { cleanupTestDbs } from "../support/test-db";

afterEach(cleanupTestDbs);

test("migration 0015: an open turn stays open, others can open beside it, and each person has at most one", () => {
  const old = new Database(":memory:");
  for (const m of MIGRATIONS.slice(0, 14)) old.run(m);
  old.run("PRAGMA user_version = 14");
  old.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 0), (2, 'Person B', 'staff', 'active', 0)");
  const insert = "INSERT INTO turns (holder_user_id, kind, started_at, ended_at) VALUES (?, 'walk_up', ?, ?)";
  old.run(insert, [2, 1, 5]);
  old.run(insert, [1, 5, null]);
  expect(() => old.run(insert, [2, 6, null])).toThrow("UNIQUE");
  // As install-release tries it: on a copy in memory.
  const db = openBytes(old.serialize());
  migrate(db);
  expect(db.all("SELECT holder_user_id, ended_at FROM turns ORDER BY id")).toEqual([{ holder_user_id: 2, ended_at: 5 }, { holder_user_id: 1, ended_at: null }]);
  db.run(insert, 2, 6, null);
  expect(() => db.run(insert, 1, 7, null)).toThrow("UNIQUE");
  db.close();
  old.close();
});
