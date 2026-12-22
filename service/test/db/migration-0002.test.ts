import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

let db: Db;

beforeEach(() => {
  db = openTestDb().db;
  db.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'staff', 'active', 0)");
});
afterEach(cleanupTestDbs);

type Col = { name: string; type: string; notnull: number; dflt_value: string | null; pk: number };
const columns = (table: string) =>
  db.all<Col>(`PRAGMA table_info(${table})`).map(({ name, type, notnull, dflt_value, pk }) => [name, type, notnull, dflt_value, pk]);

test("migration 0002 creates the sharing tables and turn columns", () => {
  expect(columns("bookings")).toEqual([
    ["id", "INTEGER", 0, null, 1],
    ["owner_user_id", "INTEGER", 1, null, 0],
    ["start_at", "INTEGER", 1, null, 0],
    ["end_at", "INTEGER", 1, null, 0],
    ["state", "TEXT", 1, null, 0],
    ["created_at", "INTEGER", 1, null, 0],
    ["started_at", "INTEGER", 0, null, 0],
    ["ended_at", "INTEGER", 0, null, 0],
    ["end_reason", "TEXT", 0, null, 0],
    ["cancelled_by_user_id", "INTEGER", 0, null, 0],
    // Migration 0005's (records/projects.test.ts).
    ["project_id", "INTEGER", 0, null, 0],
  ]);
  expect(columns("queue_entries")).toEqual([
    ["id", "INTEGER", 0, null, 1],
    ["user_id", "INTEGER", 1, null, 0],
    ["joined_at", "INTEGER", 1, null, 0],
    ["last_contact_at", "INTEGER", 1, null, 0],
    ["offered_at", "INTEGER", 0, null, 0],
  ]);
  expect(columns("maintenance_blocks")).toEqual([
    ["id", "INTEGER", 0, null, 1],
    ["start_at", "INTEGER", 1, null, 0],
    ["end_at", "INTEGER", 1, null, 0],
    ["created_at", "INTEGER", 1, null, 0],
    ["created_by_user_id", "INTEGER", 1, null, 0],
    ["removed_at", "INTEGER", 0, null, 0],
  ]);
  expect(columns("outages")).toEqual([
    ["id", "INTEGER", 0, null, 1],
    ["kind", "TEXT", 1, null, 0],
    ["started_at", "INTEGER", 1, null, 0],
    ["ended_at", "INTEGER", 0, null, 0],
  ]);
  expect(columns("scheduler_state")).toEqual([
    ["id", "INTEGER", 0, null, 1],
    ["heartbeat_at", "INTEGER", 0, null, 0],
    ["maintenance_mode", "INTEGER", 1, "0", 0],
    ["maintenance_changed_at", "INTEGER", 0, null, 0],
  ]);
  expect(columns("turns").slice(-3)).toEqual([
    ["last_reply_end_at", "INTEGER", 0, null, 0],
    ["still_here_at", "INTEGER", 0, null, 0],
    ["queued_at", "INTEGER", 0, null, 0],
  ]);
  const indexes = (table: string) =>
    db.all<{ name: string }>(`PRAGMA index_list(${table})`).filter((i) => !i.name.startsWith("sqlite_autoindex")).map((i) =>
      db.all<{ name: string }>(`PRAGMA index_info(${i.name})`).map((c) => c.name),
    );
  expect(indexes("bookings").sort()).toEqual([["owner_user_id", "start_at"], ["start_at"], ["start_at"]]); // The last one is migration 0012's.
  // Owners and queue members are real accounts.
  expect(() => db.run("INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (99, 1, 2, 'scheduled', 0)")).toThrow();
  expect(() => db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at) VALUES (99, 0, 0)")).toThrow();
});

test("bookings reject end_at <= start_at and unknown states", () => {
  const insert = (start: number, end: number, state: string) =>
    db.run("INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (1, ?, ?, ?, 0)", start, end, state);
  expect(() => insert(10, 10, "scheduled")).toThrow();
  expect(() => insert(10, 20, "pending")).toThrow();
  for (const state of ["scheduled", "active", "completed", "released", "no_show", "cancelled"]) insert(10, 20, state);
  expect(() => db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id) VALUES (5, 5, 0, 1)")).toThrow();
  expect(() => db.run("INSERT INTO outages (kind, started_at) VALUES ('network', 0)")).toThrow();
});

test("scheduler_state holds exactly one row", () => {
  expect(db.all("SELECT * FROM scheduler_state")).toEqual([{ id: 1, heartbeat_at: null, maintenance_mode: 0, maintenance_changed_at: null }]);
  expect(() => db.run("INSERT INTO scheduler_state (id) VALUES (2)")).toThrow();
});

test("one queue entry per person", () => {
  db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at) VALUES (1, 0, 0)");
  expect(() => db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at) VALUES (1, 5, 5)")).toThrow();
});
