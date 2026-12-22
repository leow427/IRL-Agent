import { afterEach, expect, test } from "bun:test";
import { MIGRATIONS, migrate } from "../../src/db/migrations";
import type { Db } from "../../src/db/sqlite";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

afterEach(cleanupTestDbs);

/** A new role and a new column of the viewers: both need a new table in place of one that others reference. */
const REBUILD = `
CREATE TABLE users_new (
  id INTEGER PRIMARY KEY, display_name TEXT NOT NULL, student_id_hash TEXT UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('staff','admin','manager')),
  status TEXT NOT NULL CHECK (status IN ('active','disabled')),
  require_code INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, disabled_at INTEGER, name_removed_at INTEGER, first_enrolled_at INTEGER
);
INSERT INTO users_new SELECT * FROM users;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE TABLE viewers_new (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL CHECK (name <> ''), created_at INTEGER NOT NULL, last_visit_at INTEGER);
INSERT INTO viewers_new SELECT * FROM viewers;
DROP TABLE viewers;
ALTER TABLE viewers_new RENAME TO viewers;
`;
const TABLES = ["users", "devices", "enrollment_codes", "turns", "bookings", "profiles", "viewers", "viewer_links", "viewer_sessions"];

function filled(): Db {
  const { db } = openTestDb();
  db.exec(`
    INSERT INTO users (id, display_name, student_id_hash, role, status, created_at) VALUES (1, 'Person A', 'a', 'admin', 'active', 0), (2, 'Person B', 'b', 'staff', 'active', 0);
    INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at) VALUES (1, 'k1', 'laptop', 'macos', 0, 0, 1, 0), (2, 'k2', 'laptop', 'windows', 0, 0, 0, 0);
    INSERT INTO enrollment_codes (user_id, code_hash, issued_at, expires_at, issued_by_kind) VALUES (1, 'c', 0, 1, 'setup');
    INSERT INTO turns (holder_user_id, kind, started_at, ended_at) VALUES (1, 'walk_up', 0, 9), (2, 'walk_up', 9, NULL);
    INSERT INTO viewers (id, name, created_at) VALUES (1, 'Manager A', 0);
    INSERT INTO viewer_links (viewer_id, token_hash, expires_at) VALUES (1, 'l', 1);
    INSERT INTO viewer_sessions (token_hash, viewer_id, last_visit_at) VALUES ('s1', 1, 0), ('s2', 1, 0);
  `);
  return db;
}
const rows = (db: Db) => TABLES.map((t) => db.all(`SELECT * FROM ${t}`));
const version = (db: Db) => db.get<{ user_version: number }>("PRAGMA user_version")!.user_version;
/** Whether the database refuses a row that refers to nobody. */
const enforced = (db: Db) => {
  expect(db.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
  expect(() => db.run("INSERT INTO viewer_sessions (token_hash, viewer_id, last_visit_at) VALUES ('x', 99, 0)")).toThrow("FOREIGN KEY");
};

test("a migration can rebuild tables that others reference, and every row stays", () => {
  const db = filled();
  const before = rows(db);
  migrate(db, [...MIGRATIONS, REBUILD]);
  expect(version(db)).toBe(MIGRATIONS.length + 1);
  expect(rows(db)).toEqual(before);
  expect(db.run("UPDATE users SET role = 'manager' WHERE id = 2").changes).toBe(1);
  enforced(db);
  // The references lead to the new tables.
  db.run("DELETE FROM viewers WHERE id = 1");
  expect(db.all("SELECT * FROM viewer_sessions")).toEqual([]);
});

test("a migration that breaks a reference is undone, after those before it are kept", () => {
  const db = filled();
  const before = rows(db);
  expect(() => migrate(db, [...MIGRATIONS, REBUILD, "CREATE TABLE extra (id INTEGER); DELETE FROM viewers;"])).toThrow(
    `database migration ${MIGRATIONS.length + 2} leaves 3 rows without the row they refer to, the first in viewer_`,
  );
  expect(version(db)).toBe(MIGRATIONS.length + 1);
  expect(rows(db)).toEqual(before);
  expect(db.get("SELECT 1 FROM sqlite_schema WHERE name = 'extra'")).toBeUndefined();
  enforced(db);
});

test("foreign keys are on again after a migration that fails by itself", () => {
  const db = filled();
  expect(() => migrate(db, [...MIGRATIONS, "SELECT * FROM missing"])).toThrow("no such table");
  expect(version(db)).toBe(MIGRATIONS.length);
  enforced(db);
});
