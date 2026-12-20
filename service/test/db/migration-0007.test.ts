import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "../../src/db/migrations";
import { openDb } from "../../src/db/sqlite";
import { TEST_DB } from "../support/test-db";

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  path = join(dir, "test.db");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A database at schema version 6, as Phase 4 Task 1 left it, with the ended turn 1 and the open turn 2. */
function v6(): Database {
  const db = new Database(path, { create: true, strict: true });
  // Each statement is a commit of its own, and none of them has to wait for a slow disk.
  db.run("PRAGMA synchronous = OFF");
  for (const m of MIGRATIONS.slice(0, 6)) db.run(m);
  db.run("PRAGMA user_version = 6");
  db.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'staff', 'active', 0)");
  db.run("INSERT INTO turns (id, holder_user_id, kind, started_at, ended_at) VALUES (1, 1, 'walk_up', 0, 9000), (2, 1, 'walk_up', 9000, NULL)");
  return db;
}

// SQL literals: a null is written as the word.
const addRequest = (db: Database, r: { turn: number | null; project?: number; duration: number | string; busy?: number; outcome?: string }) =>
  db.run(
    `INSERT INTO requests (user_id, turn_id, started_at, duration_ms, stream, outcome, http_status, project_id, busy_ms)
     VALUES (1, ${r.turn}, 0, ${r.duration}, 1, '${r.outcome ?? "ok"}', 200, ${r.project ?? null}, ${r.busy ?? null})`,
  );

test("migration 0007 fills each turn's projects from the request records that exist", () => {
  const old = v6();
  addRequest(old, { turn: 1, project: 1, duration: 1500, busy: 1000 });
  // From before migration 0006: its whole duration stands in for the machine time.
  addRequest(old, { turn: 1, project: 1, duration: 3000 });
  addRequest(old, { turn: 1, duration: 700, busy: 500, outcome: "error" });
  addRequest(old, { turn: 1, project: 1, duration: 50, busy: 40, outcome: "refused" });
  // Never reached the engine: 0 is a machine time, not a missing one.
  addRequest(old, { turn: 2, project: 2, duration: 900, busy: 0, outcome: "cancelled" });
  // No turn, and a turn that retention has already deleted.
  addRequest(old, { turn: null, project: 1, duration: 100, busy: 100 });
  addRequest(old, { turn: 99, project: 1, duration: 100, busy: 100 });
  old.close();

  const db = openDb(path, TEST_DB);
  expect(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(MIGRATIONS.length);
  expect(db.all("SELECT * FROM turn_projects ORDER BY turn_id, project_id")).toEqual([
    { turn_id: 1, project_id: 0, request_count: 1, busy_ms: 500 },
    { turn_id: 1, project_id: 1, request_count: 2, busy_ms: 4000 },
    { turn_id: 2, project_id: 2, request_count: 1, busy_ms: 0 },
  ]);
  db.close();
});

test("migration 0007 that fails while filling leaves version 6, and runs whole at the next start", () => {
  const old = v6();
  // The sum of these two overflows, so the fill throws after the table is created.
  for (let i = 0; i < 2; i++) addRequest(old, { turn: 1, duration: "9223372036854775807" });
  old.close();
  expect(() => openDb(path, TEST_DB)).toThrow("integer overflow");

  const failed = new Database(path, { strict: true });
  failed.run("PRAGMA synchronous = OFF");
  expect(failed.query("PRAGMA user_version").get()).toEqual({ user_version: 6 });
  expect(failed.query("SELECT name FROM sqlite_master WHERE name = 'turn_projects'").get()).toBeNull();
  failed.run("UPDATE requests SET duration_ms = 10");
  failed.close();

  const db = openDb(path, TEST_DB);
  expect(db.all("SELECT * FROM turn_projects")).toEqual([{ turn_id: 1, project_id: 0, request_count: 2, busy_ms: 20 }]);
  db.close();
});
