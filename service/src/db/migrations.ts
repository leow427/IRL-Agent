import type { Db } from "./sqlite";

// Forward-only: append new migrations, never edit a released one.
export const MIGRATIONS: readonly string[] = [
  `
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  display_name TEXT NOT NULL,
  student_id_hash TEXT UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('staff','admin')),
  status TEXT NOT NULL CHECK (status IN ('active','disabled')),
  require_code INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  disabled_at INTEGER,
  name_removed_at INTEGER
);
CREATE TABLE enrollment_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  code_hash TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  issued_by_kind TEXT NOT NULL CHECK (issued_by_kind IN ('self','admin','setup')),
  issued_by_user_id INTEGER
);
CREATE TABLE devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  key_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  enrolled_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  enrolled_with_code INTEGER NOT NULL,
  limited_until INTEGER,
  notices_seen_at INTEGER NOT NULL
);
CREATE TABLE turns (
  id INTEGER PRIMARY KEY,
  holder_user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('walk_up','booked')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,
  last_request_at INTEGER
);
CREATE UNIQUE INDEX turns_one_open ON turns (ended_at IS NULL) WHERE ended_at IS NULL;
CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  turn_id INTEGER,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  ttft_ms INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  stream INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('ok','error','cancelled','refused')),
  error_code TEXT,
  http_status INTEGER NOT NULL,
  client_version TEXT
);
CREATE TABLE daily_totals (
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  refused_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  busy_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id)
);
CREATE TABLE security_events (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  user_id INTEGER,
  details TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX security_events_type_at ON security_events (type, at);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user','setup','system')),
  actor_user_id INTEGER,
  actor_device_id INTEGER,
  action TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  details TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE
);
CREATE INDEX audit_log_action_at ON audit_log (action, at);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by_user_id INTEGER
);
`,
  // 0002: the sharing rules (Phase 2).
  `
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  owner_user_id INTEGER NOT NULL REFERENCES users(id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('scheduled','active','completed','released','no_show','cancelled')),
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  end_reason TEXT,
  cancelled_by_user_id INTEGER,
  CHECK (end_at > start_at)
);
CREATE INDEX bookings_start_at ON bookings (start_at);
CREATE INDEX bookings_owner_start_at ON bookings (owner_user_id, start_at);
CREATE TABLE queue_entries (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
  joined_at INTEGER NOT NULL,
  last_contact_at INTEGER NOT NULL,
  offered_at INTEGER
);
CREATE TABLE maintenance_blocks (
  id INTEGER PRIMARY KEY,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  created_by_user_id INTEGER NOT NULL,
  removed_at INTEGER,
  CHECK (end_at > start_at)
);
CREATE TABLE outages (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('service','model')),
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE scheduler_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  heartbeat_at INTEGER,
  maintenance_mode INTEGER NOT NULL DEFAULT 0,
  maintenance_changed_at INTEGER
);
INSERT INTO scheduler_state (id) VALUES (1);
ALTER TABLE turns ADD COLUMN last_reply_end_at INTEGER;
ALTER TABLE turns ADD COLUMN still_here_at INTEGER;
ALTER TABLE turns ADD COLUMN queued_at INTEGER;
`,
  // 0003: an account's first enrollment (PA-78), backfilled from its devices and its device.enrolled audit rows.
  `
ALTER TABLE users ADD COLUMN first_enrolled_at INTEGER;
UPDATE users SET first_enrolled_at = e.at
FROM (
  SELECT user_id, MIN(at) AS at FROM (
    SELECT user_id, enrolled_at AS at FROM devices
    UNION ALL
    SELECT actor_user_id, at FROM audit_log WHERE action = 'device.enrolled' AND actor_user_id IS NOT NULL
  ) GROUP BY user_id
) AS e
WHERE e.user_id = users.id;
`,
  // 0004: profile files (PA-81). updated_by_device_id is the device of an own edit. Device ids are never reused (AUTOINCREMENT).
  `
CREATE TABLE profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by_kind TEXT NOT NULL CHECK (updated_by_kind IN ('self','admin')),
  updated_by_device_id INTEGER
);
`,
  // 0005: projects (PA-83), the declared project of requests and bookings, and per-project daily totals.
  `
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
ALTER TABLE requests ADD COLUMN project_id INTEGER;
ALTER TABLE bookings ADD COLUMN project_id INTEGER;
CREATE TABLE daily_project_totals (
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  busy_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, project_id)
);
`,
  // 0006: machine time per request (PA-205), and hardware readings as numbers only (PA-202, PA-204).
  // at is epoch milliseconds, and hour is that of its UTC hour's start.
  `
ALTER TABLE requests ADD COLUMN busy_ms INTEGER;
CREATE INDEX requests_started_at ON requests (started_at);
CREATE TABLE hardware_samples (
  at INTEGER PRIMARY KEY,
  gpu_util_pct REAL, vram_used_mib REAL, vram_total_mib REAL, gpu_temp_c REAL, gpu_power_w REAL
);
CREATE TABLE hardware_hourly (
  hour INTEGER PRIMARY KEY,
  samples INTEGER NOT NULL,
  gpu_util_avg REAL, gpu_util_max REAL, vram_used_avg REAL, vram_used_max REAL, vram_total_mib REAL,
  gpu_temp_avg REAL, gpu_temp_max REAL, gpu_power_avg REAL, gpu_power_max REAL
);
`,
  // 0007: the projects of each turn (PA-227), kept as long as the turn and filled from the request records that exist.
  // project_id 0 is requests without a project: NULLs in a primary key never conflict, so their rows would not merge.
  // A request from before 0006 has no machine time, so its whole duration stands in for it.
  `
CREATE TABLE turn_projects (
  turn_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  request_count INTEGER NOT NULL,
  busy_ms INTEGER NOT NULL,
  PRIMARY KEY (turn_id, project_id)
);
INSERT INTO turn_projects (turn_id, project_id, request_count, busy_ms)
  SELECT turn_id, COALESCE(project_id, 0), COUNT(*), SUM(COALESCE(busy_ms, duration_ms))
  FROM requests WHERE outcome <> 'refused' AND turn_id IN (SELECT id FROM turns)
  GROUP BY turn_id, COALESCE(project_id, 0);
`,
  // 0008: the viewers of the web dashboard (D-58), each with at most one unused link, and their browser sessions.
  // Links and sessions are stored as hashes only. AUTOINCREMENT never reuses an id, so the audit log stays unambiguous.
  `
CREATE TABLE viewers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_visit_at INTEGER
);
CREATE TABLE viewer_links (
  viewer_id INTEGER PRIMARY KEY REFERENCES viewers(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE viewer_sessions (
  token_hash TEXT PRIMARY KEY,
  viewer_id INTEGER NOT NULL REFERENCES viewers(id) ON DELETE CASCADE,
  last_visit_at INTEGER NOT NULL
);
`,
  // 0009: the runs of the nightly backup (PA-322). `file` is a name, never a path.
  `
CREATE TABLE backup_runs (
  id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  file TEXT,
  bytes INTEGER,
  error TEXT CHECK (error IN ('snapshot_failed', 'check_failed', 'destination_unavailable', 'encrypt_failed'))
);
`,
  // 0010: the service's alerts (PA-328), with at most one open alert of each kind. `details` holds numbers and codes only.
  `
CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('model_down', 'backup', 'disk_full', 'enroll_failures')),
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  acknowledged_at INTEGER,
  acknowledged_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  details TEXT NOT NULL
);
CREATE UNIQUE INDEX alerts_open_kind ON alerts(kind) WHERE cleared_at IS NULL;
`,
  // 0011: the alert about a broken audit chain (PA-418). SQLite changes a CHECK only with a new table.
  `
CREATE TABLE alerts_new (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('model_down', 'backup', 'disk_full', 'enroll_failures', 'audit_chain')),
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  acknowledged_at INTEGER,
  acknowledged_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  details TEXT NOT NULL
);
INSERT INTO alerts_new SELECT * FROM alerts;
DROP TABLE alerts;
ALTER TABLE alerts_new RENAME TO alerts;
CREATE UNIQUE INDEX alerts_open_kind ON alerts(kind) WHERE cleared_at IS NULL;
`,
  // 0012: a person's last turn and the live bookings, which every status and every pass of the scheduler read (PA-453).
  `
CREATE INDEX turns_holder_ended_at ON turns (holder_user_id, ended_at);
CREATE INDEX bookings_live_start_at ON bookings (start_at) WHERE state IN ('scheduled', 'active');
`,
  // 0013: sign-in to the booking site (D-62). A browser belongs to the device whose code signed it in, and goes with it.
  `
CREATE TABLE browser_codes (
  device_id INTEGER PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE browser_sessions (
  token_hash TEXT PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX browser_sessions_device_id ON browser_sessions (device_id);
`,
  // 0014: sign-in to the booking site with a student ID (D-63). Such a browser belongs to the account and to no device.
  `
CREATE TABLE browser_sessions_new (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
  last_used_at INTEGER NOT NULL
);
INSERT INTO browser_sessions_new SELECT s.token_hash, d.user_id, s.device_id, s.last_used_at FROM browser_sessions s JOIN devices d ON d.id = s.device_id;
DROP TABLE browser_sessions;
ALTER TABLE browser_sessions_new RENAME TO browser_sessions;
CREATE INDEX browser_sessions_user_id ON browser_sessions (user_id);
CREATE INDEX browser_sessions_device_id ON browser_sessions (device_id);
`,
  // 0015: several people hold the machine at once (S-21), each with at most one open turn.
  `
DROP INDEX turns_one_open;
CREATE UNIQUE INDEX turns_one_open_each ON turns (holder_user_id) WHERE ended_at IS NULL;
`,
  // 0016: problem reports (D-66) and their alert. AUTOINCREMENT, so the number of a deleted report never names another one.
  `
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  details TEXT NOT NULL,
  done_at INTEGER,
  forwarded_at INTEGER
);
CREATE INDEX reports_user_id ON reports (user_id, created_at);
CREATE TABLE alerts_new (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('model_down', 'backup', 'disk_full', 'enroll_failures', 'audit_chain', 'report')),
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  acknowledged_at INTEGER,
  acknowledged_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  details TEXT NOT NULL
);
INSERT INTO alerts_new SELECT * FROM alerts;
DROP TABLE alerts;
ALTER TABLE alerts_new RENAME TO alerts;
CREATE UNIQUE INDEX alerts_open_kind ON alerts(kind) WHERE cleared_at IS NULL;
`,
];

/**
 * Applies the missing migrations, each in a transaction of its own. Foreign keys are off meanwhile, so a migration can
 * rebuild a table that others reference: with them on, dropping the old table deletes the rows that refer to it, or fails.
 * SQLite ignores the switch inside a transaction, so this must not be called in one. `migrations` is for tests.
 */
export function migrate(db: Db, migrations: readonly string[] = MIGRATIONS): void {
  const version = db.get<{ user_version: number }>("PRAGMA user_version")!.user_version;
  if (version > migrations.length) throw new Error(`database schema version ${version} is newer than this service (${migrations.length})`);
  if (version === migrations.length) return;
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    for (let v = version; v < migrations.length; v++) {
      db.transaction(() => {
        // Another process may have applied this step while we waited for the write lock.
        if (db.get<{ user_version: number }>("PRAGMA user_version")!.user_version > v) return;
        db.exec(migrations[v]!);
        const broken = db.all<{ table: string; parent: string }>("PRAGMA foreign_key_check");
        if (broken.length > 0) throw new Error(`database migration ${v + 1} leaves ${broken.length} rows without the row they refer to, the first in ${broken[0]!.table} (to ${broken[0]!.parent})`);
        db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
