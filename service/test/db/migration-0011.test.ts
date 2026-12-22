import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "../../src/db/migrations";
import { openDb } from "../../src/db/sqlite";
import { TEST_DB } from "../support/test-db";

test("migration 0011: every alert stays as it was, one of each kind can be open, and the new kind is accepted", () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  const path = join(dir, "irl.db");
  const old = new Database(path);
  for (const m of MIGRATIONS.slice(0, 10)) old.run(m);
  old.run("PRAGMA user_version = 10");
  old.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 0)");
  old.run("INSERT INTO alerts VALUES (3, 'disk_full', 1, 2, 3, 1, '{\"used_pct\":80}'), (7, 'backup', 4, NULL, NULL, NULL, '{\"error\":\"encrypt_failed\"}')");
  const before = old.query("SELECT * FROM alerts").all();
  old.close();

  const db = openDb(path, TEST_DB);
  expect(db.all("SELECT * FROM alerts")).toEqual(before);
  const add = (kind: string) => db.run("INSERT INTO alerts (kind, raised_at, details) VALUES (?, 5, '{}')", kind);
  expect(add("audit_chain").lastInsertRowid).toBe(8);
  expect(() => add("audit_chain")).toThrow("UNIQUE");
  expect(() => add("other")).toThrow("CHECK");
  db.run("DELETE FROM users WHERE id = 1");
  expect(db.get("SELECT acknowledged_by_user_id AS by FROM alerts WHERE id = 3")).toEqual({ by: null });
  db.close();
  rmSync(dir, { recursive: true });
});
