import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { migrate, MIGRATIONS } from "../../src/db/migrations";
import { openBytes } from "../../src/db/sqlite";
import { cleanupTestDbs } from "../support/test-db";

afterEach(cleanupTestDbs);

test("migration 0014: a browser that is signed in stays so, for the person of its laptop, and still goes with it", () => {
  const old = new Database(":memory:");
  for (const m of MIGRATIONS.slice(0, 13)) old.run(m);
  old.run("PRAGMA user_version = 13");
  old.run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (1, 'Person A', 'admin', 'active', 0), (2, 'Person B', 'staff', 'active', 0)");
  old.run("INSERT INTO devices (id, user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at) VALUES (7, 2, 'h', 'laptop', 'windows', 1, 1, 0, 1)");
  old.run("INSERT INTO browser_sessions VALUES ('HASH', 7, 5)");
  // As install-release tries it: on a copy in memory.
  const db = openBytes(old.serialize());
  migrate(db);
  expect(db.all("SELECT token_hash, user_id, device_id, last_used_at FROM browser_sessions")).toEqual([{ token_hash: "HASH", user_id: 2, device_id: 7, last_used_at: 5 }]);
  db.run("DELETE FROM devices WHERE id = 7");
  expect(db.all("SELECT * FROM browser_sessions")).toEqual([]);
  db.close();
  old.close();
});
