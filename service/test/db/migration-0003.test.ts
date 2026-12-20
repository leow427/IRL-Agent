import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "../../src/db/migrations";
import { openDb } from "../../src/db/sqlite";
import { TEST_DB } from "../support/test-db";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("migration 0003 adds first_enrolled_at and backfills it from devices and the audit log", () => {
  dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  const path = join(dir, "test.db");
  // A database at schema version 2, as Phase 2 left it.
  const v2 = new Database(path, { create: true, strict: true });
  // Each statement is a commit of its own, and none of them has to wait for a slow disk.
  v2.run("PRAGMA synchronous = OFF");
  v2.run(MIGRATIONS[0]!);
  v2.run(MIGRATIONS[1]!);
  v2.run("PRAGMA user_version = 2");
  for (const id of [1, 2, 3]) v2.run(`INSERT INTO users (id, display_name, role, status, created_at) VALUES (${id}, 'Person ${id}', 'staff', 'active', 0)`);
  const device = (userId: number, enrolledAt: number) =>
    v2.run(
      `INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at)
       VALUES (${userId}, 'hash-${userId}-${enrolledAt}', 'laptop', 'macos', ${enrolledAt}, ${enrolledAt}, 0, ${enrolledAt})`,
    );
  const enrolledAudit = (userId: number, at: number) =>
    v2.run(
      `INSERT INTO audit_log (at, actor_kind, actor_user_id, action, prev_hash, hash) VALUES (${at}, 'user', ${userId}, 'device.enrolled', 'p', 'h-${userId}-${at}')`,
    );
  // Account 1: its earliest source is a device at t1 with no audit row, and a later device has an audit row.
  device(1, 1_000);
  device(1, 5_000);
  enrolledAudit(1, 5_000);
  // Account 2: its only device was removed, so only its audit row is left.
  enrolledAudit(2, 2_000);
  // Account 3 has neither. Another action by account 3 does not count.
  v2.run("INSERT INTO audit_log (at, actor_kind, actor_user_id, action, prev_hash, hash) VALUES (500, 'user', 3, 'device.removed', 'p', 'h-3')");
  v2.close();

  const db = openDb(path, TEST_DB);
  expect(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(MIGRATIONS.length);
  expect(db.all("SELECT id, first_enrolled_at FROM users ORDER BY id")).toEqual([
    { id: 1, first_enrolled_at: 1_000 },
    { id: 2, first_enrolled_at: 2_000 },
    { id: 3, first_enrolled_at: null },
  ]);
  db.close();
});
