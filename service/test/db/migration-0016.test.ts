import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS } from "../../src/db/migrations";
import { openDb } from "../../src/db/sqlite";
import { TEST_DB } from "../support/test-db";

test("migration 0016: every alert stays as it was, one of each kind can be open, the kind report is accepted, and there are no reports", () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-test-"));
  const path = join(dir, "irl.db");
  const old = new Database(path);
  for (const m of MIGRATIONS.slice(0, 15)) old.run(m);
  old.run("PRAGMA user_version = 15");
  old.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 0)");
  old.run("INSERT INTO alerts VALUES (3, 'disk_full', 1, 2, 3, 1, '{\"used_pct\":80}'), (7, 'audit_chain', 4, NULL, NULL, NULL, '{\"entries\":[5]}')");
  const before = old.query("SELECT * FROM alerts").all();
  old.close();

  const db = openDb(path, TEST_DB);
  expect(db.all("SELECT * FROM alerts")).toEqual(before);
  const add = (kind: string) => db.run("INSERT INTO alerts (kind, raised_at, details) VALUES (?, 5, '{}')", kind);
  expect(add("report").lastInsertRowid).toBe(8);
  expect(() => add("report")).toThrow("UNIQUE");
  expect(() => add("other")).toThrow("CHECK");
  expect(db.all("SELECT * FROM reports")).toEqual([]);
  db.close();
  rmSync(dir, { recursive: true });
});
