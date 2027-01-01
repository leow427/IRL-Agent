import { readdirSync, readFileSync, statSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { migrate, MIGRATIONS } from "../../src/db/migrations";
import { openDb, type SqlValue } from "../../src/db/sqlite";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

afterEach(cleanupTestDbs);

test("openDb enables WAL and foreign keys and applies migrations", () => {
  const { db, cleanup } = openTestDb();
  expect(db.get<{ journal_mode: string }>("PRAGMA journal_mode")!.journal_mode).toBe("wal");
  expect(db.get<{ foreign_keys: number }>("PRAGMA foreign_keys")!.foreign_keys).toBe(1);
  expect(db.get<{ timeout: number }>("PRAGMA busy_timeout")!.timeout).toBe(5000);
  expect(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(MIGRATIONS.length);
  cleanup();
});

test("openDb sets synchronous FULL, and a test database runs at NORMAL", () => {
  const { db, path, cleanup } = openTestDb();
  expect(db.get<{ synchronous: number }>("PRAGMA synchronous")!.synchronous).toBe(1);
  db.close();
  const prod = openDb(path);
  expect(prod.get<{ synchronous: number }>("PRAGMA synchronous")!.synchronous).toBe(2);
  prod.close();
  cleanup();
});

test("migration 0001 creates every Phase 1 table", () => {
  const { db, cleanup } = openTestDb();
  const names = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name);
  // Migration 0002's tables are checked in migration-0002.test.ts, 0004's in profiles.test.ts, and 0005's in projects.test.ts.
  const phase2 = ["bookings", "maintenance_blocks", "outages", "queue_entries", "scheduler_state"];
  const phase3 = ["daily_project_totals", "profiles", "projects"];
  const phase4 = ["hardware_hourly", "hardware_samples", "turn_projects", "viewer_links", "viewer_sessions", "viewers"];
  const phase5 = ["alerts", "backup_runs"];
  const bookingSite = ["browser_codes", "browser_sessions"];
  const problemReports = ["reports"];
  expect(names.filter((n) => !phase2.includes(n) && !phase3.includes(n) && !phase4.includes(n) && !phase5.includes(n) && !bookingSite.includes(n) && !problemReports.includes(n))).toEqual(["audit_log", "daily_totals", "devices", "enrollment_codes", "requests", "security_events", "settings", "sqlite_sequence", "turns", "users"]);
  expect(names.filter((n) => phase2.includes(n))).toEqual(phase2);
  expect(names.filter((n) => phase3.includes(n))).toEqual(phase3);
  expect(names.filter((n) => phase4.includes(n))).toEqual(phase4);
  expect(names.filter((n) => bookingSite.includes(n))).toEqual(bookingSite);
  cleanup();
});

test("migrate is idempotent and the schema survives reopening", () => {
  const { db, path, cleanup } = openTestDb();
  db.run("INSERT INTO settings (key, value, updated_at) VALUES ('k', '1', 0)");
  migrate(db);
  expect(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(MIGRATIONS.length);
  db.close();
  const again = openDb(path);
  expect(again.get<{ value: string }>("SELECT value FROM settings WHERE key = 'k'")!.value).toBe("1");
  again.close();
  cleanup();
});

test("run returns changes and lastInsertRowid, and params bind", () => {
  const { db, cleanup } = openTestDb();
  const r = db.run("INSERT INTO users (display_name, role, status, created_at) VALUES (?, 'staff', 'active', ?)", "A", 5);
  expect(r).toEqual({ changes: 1, lastInsertRowid: 1 });
  expect(db.all<{ display_name: string }>("SELECT display_name FROM users WHERE created_at = ?", 5)).toEqual([{ display_name: "A" }]);
  expect(db.get("SELECT * FROM users WHERE id = ?", 99)).toBeUndefined();
  cleanup();
});

test("transaction commits its result and rolls back on throw", () => {
  const { db, cleanup } = openTestDb();
  expect(db.transaction(() => db.run("INSERT INTO settings (key, value, updated_at) VALUES ('a', '1', 0)").changes)).toBe(1);
  expect(() =>
    db.transaction(() => {
      db.run("INSERT INTO settings (key, value, updated_at) VALUES ('b', '1', 0)");
      throw new Error("boom");
    }),
  ).toThrow("boom");
  expect(db.all<{ key: string }>("SELECT key FROM settings")).toEqual([{ key: "a" }]);
  cleanup();
});

test("foreign keys are enforced", () => {
  const { db, cleanup } = openTestDb();
  expect(() => db.run("INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at) VALUES (42, 'h', 'n', 'p', 0, 0, 0, 0)")).toThrow();
  cleanup();
});

test("turns_one_open_each rejects a second open turn of the same person", () => {
  const { db, cleanup } = openTestDb();
  db.run("INSERT INTO users (display_name, role, status, created_at) VALUES ('A', 'staff', 'active', 0)");
  const turn = "INSERT INTO turns (holder_user_id, kind, started_at, ended_at) VALUES (1, 'walk_up', 0, ?)";
  db.run(turn, 10);
  db.run(turn, 20);
  db.run(turn, null);
  expect(() => db.run(turn, null)).toThrow();
  cleanup();
});

test("audit_log rejects UPDATE", () => {
  const { db, cleanup } = openTestDb();
  db.run("INSERT INTO audit_log (at, actor_kind, action, prev_hash, hash) VALUES (0, 'setup', 'x', '0', 'h1')");
  expect(() => db.run("UPDATE audit_log SET action = 'y'")).toThrow();
  expect(db.get<{ action: string }>("SELECT action FROM audit_log")!.action).toBe("x");
  cleanup();
});

test("CHECK constraints refuse unknown enum values", () => {
  const { db, cleanup } = openTestDb();
  expect(() => db.run("INSERT INTO users (display_name, role, status, created_at) VALUES ('A', 'root', 'active', 0)")).toThrow();
  expect(() => db.run("INSERT INTO audit_log (at, actor_kind, action, prev_hash, hash) VALUES (0, 'device', 'x', '0', 'h')")).toThrow();
  cleanup();
});

test("checkpoint moves committed data into the main file and empties the WAL", () => {
  const { db, path, cleanup } = openTestDb();
  const marker = "checkpoint-marker-7f3a";
  db.run("INSERT INTO settings (key, value, updated_at) VALUES (?, '1', 0)", marker);
  expect(readFileSync(path).includes(marker)).toBe(false);
  db.checkpoint();
  expect(readFileSync(path).includes(marker)).toBe(true);
  expect(statSync(path + "-wal").size).toBe(0);
  cleanup();
});

test("checkpoint throws when another connection blocks it", () => {
  const { db, path, cleanup } = openTestDb();
  db.exec("PRAGMA busy_timeout = 0");
  db.run("INSERT INTO settings (key, value, updated_at) VALUES ('a', '1', 0)");
  const other = openDb(path);
  other.transaction(() => {
    other.get("SELECT * FROM settings");
    expect(() => db.checkpoint()).toThrow();
  });
  other.close();
  cleanup();
});

test("transaction takes the write lock at BEGIN", () => {
  const { db, path, cleanup } = openTestDb();
  const other = openDb(path);
  other.exec("PRAGMA busy_timeout = 0");
  db.transaction(() => {
    db.get("SELECT * FROM settings");
    expect(() => other.run("INSERT INTO settings (key, value, updated_at) VALUES ('b', '1', 0)")).toThrow();
  });
  other.close();
  cleanup();
});

test("nested transactions roll back the inner part only", () => {
  const { db, cleanup } = openTestDb();
  db.transaction(() => {
    db.run("INSERT INTO settings (key, value, updated_at) VALUES ('outer', '1', 0)");
    expect(() =>
      db.transaction(() => {
        db.run("INSERT INTO settings (key, value, updated_at) VALUES ('inner', '1', 0)");
        throw new Error("inner");
      }),
    ).toThrow("inner");
  });
  expect(db.all<{ key: string }>("SELECT key FROM settings")).toEqual([{ key: "outer" }]);
  cleanup();
});

test("afterCommit runs at once outside a transaction, and after the outermost commit inside one", () => {
  const { db, cleanup } = openTestDb();
  const ran: string[] = [];
  db.afterCommit(() => ran.push("now"));
  expect(ran).toEqual(["now"]);
  db.transaction(() => {
    db.afterCommit(() => ran.push("outer"));
    db.transaction(() => db.afterCommit(() => ran.push("inner")));
    expect(ran).toEqual(["now"]);
  });
  expect(ran).toEqual(["now", "outer", "inner"]);
  cleanup();
});

test("afterCommit callbacks of a rolled-back transaction or savepoint never run", () => {
  const { db, cleanup } = openTestDb();
  const ran: string[] = [];
  expect(() =>
    db.transaction(() => {
      db.afterCommit(() => ran.push("outer"));
      throw new Error("boom");
    }),
  ).toThrow("boom");
  db.transaction(() => {
    db.afterCommit(() => ran.push("kept"));
    expect(() =>
      db.transaction(() => {
        db.afterCommit(() => ran.push("inner"));
        throw new Error("inner");
      }),
    ).toThrow("inner");
  });
  expect(ran).toEqual(["kept"]);
  // A later transaction does not run leftovers.
  db.transaction(() => {});
  expect(ran).toEqual(["kept"]);
  cleanup();
});

test("a throwing afterCommit callback does not stop later ones, and its error reaches the caller after the commit", () => {
  const { db, cleanup } = openTestDb();
  const ran: string[] = [];
  expect(() =>
    db.transaction(() => {
      db.run("INSERT INTO settings (key, value, updated_at) VALUES ('a', '1', 0)");
      db.afterCommit(() => {
        throw new Error("first");
      });
      db.afterCommit(() => {
        throw new Error("second");
      });
      db.afterCommit(() => ran.push("later"));
    }),
  ).toThrow("first");
  expect(ran).toEqual(["later"]);
  expect(db.all<{ key: string }>("SELECT key FROM settings")).toEqual([{ key: "a" }]);
  cleanup();
});

test("migrate refuses a database newer than this service", () => {
  const { db, cleanup } = openTestDb();
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  expect(() => migrate(db)).toThrow("newer");
  cleanup();
});

test("openDb refuses a database that cannot use WAL", () => {
  expect(() => openDb(":memory:")).toThrow("WAL");
});

test("openDb waits for a lock held by another process while switching to WAL", async () => {
  const { dir } = openTestDb();
  const path = `${dir}/fresh.db`;
  const holder = Bun.spawn(
    ["bun", "-e", `const { Database } = require("bun:sqlite"); const d = new Database(process.argv[1]); d.run("BEGIN EXCLUSIVE"); d.run("CREATE TABLE x (a)"); console.log("locked"); Bun.sleepSync(300); d.run("COMMIT"); d.close();`, path],
    { stdout: "pipe" },
  );
  try {
    const reader = holder.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("locked");
    const db = openDb(path);
    expect(db.get<{ journal_mode: string }>("PRAGMA journal_mode")!.journal_mode).toBe("wal");
    db.close();
  } finally {
    expect(await holder.exited).toBe(0);
  }
});

// Expected columns from the plan's Data model: name, type, notnull, default, pk position.
const I = "INTEGER", T = "TEXT";
type Col = [string, string, number, string | null, number];
const id: Col = ["id", I, 0, null, 1];
const SCHEMA: Record<string, Col[]> = {
  // The last column is migration 0003's (migration-0003.test.ts).
  users: [id, ["display_name", T, 1, null, 0], ["student_id_hash", T, 0, null, 0], ["role", T, 1, null, 0], ["status", T, 1, null, 0], ["require_code", I, 1, "0", 0], ["created_at", I, 1, null, 0], ["disabled_at", I, 0, null, 0], ["name_removed_at", I, 0, null, 0], ["first_enrolled_at", I, 0, null, 0]],
  enrollment_codes: [id, ["user_id", I, 1, null, 0], ["code_hash", T, 1, null, 0], ["issued_at", I, 1, null, 0], ["expires_at", I, 1, null, 0], ["used_at", I, 0, null, 0], ["issued_by_kind", T, 1, null, 0], ["issued_by_user_id", I, 0, null, 0]],
  devices: [id, ["user_id", I, 1, null, 0], ["key_hash", T, 1, null, 0], ["name", T, 1, null, 0], ["platform", T, 1, null, 0], ["enrolled_at", I, 1, null, 0], ["last_used_at", I, 1, null, 0], ["enrolled_with_code", I, 1, null, 0], ["limited_until", I, 0, null, 0], ["notices_seen_at", I, 1, null, 0]],
  // The last three columns are migration 0002's (migration-0002.test.ts).
  turns: [id, ["holder_user_id", I, 1, null, 0], ["kind", T, 1, null, 0], ["started_at", I, 1, null, 0], ["ended_at", I, 0, null, 0], ["end_reason", T, 0, null, 0], ["last_request_at", I, 0, null, 0], ["last_reply_end_at", I, 0, null, 0], ["still_here_at", I, 0, null, 0], ["queued_at", I, 0, null, 0]],
  // The last two columns are migration 0005's (records/projects.test.ts) and 0006's (migration-0006.test.ts).
  requests: [id, ["user_id", I, 1, null, 0], ["turn_id", I, 0, null, 0], ["started_at", I, 1, null, 0], ["duration_ms", I, 1, null, 0], ["ttft_ms", I, 0, null, 0], ["prompt_tokens", I, 0, null, 0], ["completion_tokens", I, 0, null, 0], ["stream", I, 1, null, 0], ["outcome", T, 1, null, 0], ["error_code", T, 0, null, 0], ["http_status", I, 1, null, 0], ["client_version", T, 0, null, 0], ["project_id", I, 0, null, 0], ["busy_ms", I, 0, null, 0]],
  daily_totals: [["day", T, 1, null, 1], ["user_id", I, 1, null, 2], ...["request_count", "refused_count", "error_count", "prompt_tokens", "completion_tokens", "busy_ms"].map((c): Col => [c, I, 1, "0", 0])],
  security_events: [id, ["at", I, 1, null, 0], ["type", T, 1, null, 0], ["user_id", I, 0, null, 0], ["details", T, 1, "'{}'", 0]],
  audit_log: [id, ["at", I, 1, null, 0], ["actor_kind", T, 1, null, 0], ["actor_user_id", I, 0, null, 0], ["actor_device_id", I, 0, null, 0], ["action", T, 1, null, 0], ["target_kind", T, 0, null, 0], ["target_id", T, 0, null, 0], ["details", T, 1, "'{}'", 0], ["prev_hash", T, 1, null, 0], ["hash", T, 1, null, 0]],
  // SQLite reports notnull 0 for a TEXT PRIMARY KEY.
  settings: [["key", T, 0, null, 1], ["value", T, 1, null, 0], ["updated_at", I, 1, null, 0], ["updated_by_user_id", I, 0, null, 0]],
};

test("migration 0001 columns match the Data model", () => {
  const { db } = openTestDb();
  for (const [table, cols] of Object.entries(SCHEMA)) {
    const actual = db.all<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(`PRAGMA table_info(${table})`);
    expect([table, actual.map((c) => [c.name, c.type, c.notnull, c.dflt_value, c.pk])]).toEqual([table, cols]);
  }
});

test("migration 0001 unique indexes and foreign keys match the Data model", () => {
  const { db } = openTestDb();
  const uniques: Record<string, string[]> = {};
  const fks: string[] = [];
  for (const table of Object.keys(SCHEMA)) {
    for (const ix of db.all<{ name: string; unique: number; origin: string; partial: number }>(`PRAGMA index_list(${table})`)) {
      if (!ix.unique) continue;
      const cols = db.all<{ name: string | null }>(`PRAGMA index_info(${ix.name})`).map((c) => c.name ?? "<expr>");
      (uniques[table] ??= []).push(`${ix.origin}${ix.partial ? " partial" : ""}: ${cols.join(",")}`);
    }
    for (const fk of db.all<{ from: string; table: string; to: string }>(`PRAGMA foreign_key_list(${table})`)) fks.push(`${table}.${fk.from} -> ${fk.table}.${fk.to}`);
  }
  for (const list of Object.values(uniques)) list.sort();
  expect(uniques).toEqual({
    users: ["u: student_id_hash"],
    devices: ["u: key_hash"],
    turns: ["c partial: holder_user_id"],
    daily_totals: ["pk: day,user_id"],
    audit_log: ["u: hash"],
    settings: ["pk: key"],
  });
  expect(db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'turns_one_open_each'")!.sql).toBe(
    "CREATE UNIQUE INDEX turns_one_open_each ON turns (holder_user_id) WHERE ended_at IS NULL",
  );
  expect(fks.sort()).toEqual(["devices.user_id -> users.id", "enrollment_codes.user_id -> users.id", "turns.holder_user_id -> users.id"]);
});

test("migration 0001 indexes the enrollment rate-limit counts", () => {
  const { db } = openTestDb();
  const sql = (name: string) => db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = ?", name)?.sql;
  expect(sql("security_events_type_at")).toBe("CREATE INDEX security_events_type_at ON security_events (type, at)");
  expect(sql("audit_log_action_at")).toBe("CREATE INDEX audit_log_action_at ON audit_log (action, at)");
  const plan = (q: string) => db.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${q}`).map((r) => r.detail).join("; ");
  expect(plan("SELECT COUNT(*), MIN(at) FROM security_events WHERE type IN ('a', 'b') AND at >= 0")).toContain("USING COVERING INDEX security_events_type_at");
  expect(plan("SELECT COUNT(*), MIN(at) FROM audit_log WHERE action = 'device.enrolled' AND at >= 0")).toContain("USING COVERING INDEX audit_log_action_at");
});

test("every enum column has its CHECK", () => {
  const { db } = openTestDb();
  db.run("INSERT INTO users (display_name, role, status, created_at) VALUES ('A', 'staff', 'active', 0)");
  const cases: [string, string, string[]][] = [
    ["INSERT INTO users (display_name, role, status, created_at) VALUES ('B', ?, 'active', 0)", "x", ["staff", "admin"]],
    ["INSERT INTO users (display_name, role, status, created_at) VALUES ('B', 'staff', ?, 0)", "x", ["active", "disabled"]],
    ["INSERT INTO enrollment_codes (user_id, code_hash, issued_at, expires_at, issued_by_kind) VALUES (1, 'c', 0, 1, ?)", "x", ["self", "admin", "setup"]],
    ["INSERT INTO turns (holder_user_id, kind, started_at, ended_at) VALUES (1, ?, 0, 1)", "x", ["walk_up", "booked"]],
    ["INSERT INTO requests (user_id, started_at, duration_ms, stream, outcome, http_status) VALUES (1, 0, 0, 0, ?, 200)", "x", ["ok", "error", "cancelled", "refused"]],
    ["INSERT INTO audit_log (at, actor_kind, action, prev_hash, hash) VALUES (0, ?, 'a', '0', lower(hex(randomblob(8))))", "x", ["user", "setup", "system"]],
  ];
  for (const [sql, bad, good] of cases) {
    for (const v of good) db.run(sql, v);
    expect(() => db.run(sql, bad)).toThrow("CHECK");
  }
});

test("migrate rechecks the version inside its transaction", () => {
  const { db } = openTestDb();
  let first = true;
  const stale = {
    ...db,
    get<T>(sql: string, ...params: SqlValue[]): T | undefined {
      if (first && sql === "PRAGMA user_version") {
        first = false;
        return { user_version: 0 } as T;
      }
      return db.get<T>(sql, ...params);
    },
  };
  expect(() => migrate(stale)).not.toThrow();
  expect(first).toBe(false);
});

test("a failed migration leaves nothing behind", () => {
  const { db } = openTestDb();
  db.exec("DROP TABLE users");
  db.exec("PRAGMA user_version = 0");
  expect(() => migrate(db)).toThrow("already exists");
  expect(db.get("SELECT name FROM sqlite_master WHERE name = 'users'")).toBeUndefined();
  expect(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(0);
});

test("deleted rows leave no bytes in the file after a checkpoint", () => {
  const { db, path } = openTestDb();
  expect(db.get<{ secure_delete: number }>("PRAGMA secure_delete")!.secure_delete).toBe(1);
  const marker = "deleted-marker-4c1e";
  db.run("INSERT INTO settings (key, value, updated_at) VALUES ('keep', '1', 0)");
  db.run("INSERT INTO settings (key, value, updated_at) VALUES (?, '1', 0)", marker);
  db.checkpoint();
  expect(readFileSync(path).includes(marker)).toBe(true);
  db.run("DELETE FROM settings WHERE key = ?", marker);
  db.checkpoint();
  expect(readFileSync(path).includes(marker)).toBe(false);
});

// Counts this process's open file descriptors; /dev/fd does not exist on Windows.
test.skipIf(process.platform === "win32")("openDb closes its connection when it throws after opening", () => {
  const { db, path } = openTestDb();
  db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
  db.close();
  const before = readdirSync("/dev/fd").length;
  expect(() => openDb(path)).toThrow("newer");
  expect(readdirSync("/dev/fd").length).toBe(before);
});
