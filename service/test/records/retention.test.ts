import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { consumeCode, issueCode } from "../../src/identity/codes";
import { authenticateDeviceKey, DEVICE_IDLE_EXPIRY_MS, pendingDeviceNotices } from "../../src/identity/devices";
import { normalizeOneTimeCode } from "../../src/identity/tokens";
import { disableUser, getUser } from "../../src/identity/users";
import { createViewer, linkWorks, openLink, signedIn, VIEWER_LINK_TTL_MS, VIEWER_SESSION_TTL_MS } from "../../src/identity/viewers";
import { appendAudit, verifyAuditChain } from "../../src/records/audit";
import { localDay, recordRequest, type RequestRecord } from "../../src/records/requests";
import { runRetention, scheduleRetention } from "../../src/records/retention";
import { recordSecurityEvent } from "../../src/records/security-events";
import { insertSample } from "../../src/telemetry/samples";
import { createTestContext, seedDevice, seedUser, TEST_ENGINE_READING } from "../support/harness";

const DAY = 86_400_000;
let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const count = (table: string) => t.ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

const request = (userId: number, startedAt: number): RequestRecord => ({
  userId,
  turnId: null,
  startedAt,
  durationMs: 1000,
  busyMs: 800,
  ttftMs: 100,
  promptTokens: 10,
  completionTokens: 5,
  stream: true,
  outcome: "ok",
  errorCode: null,
  httpStatus: 200,
  clientVersion: "1.0.0",
  projectId: null,
});

const empty = { requests: 0, dailyTotals: 0, dailyProjectTotals: 0, turns: 0, turnProjects: 0, securityEvents: 0, audit: 0, expiredDevices: 0, codes: 0, namesRemoved: 0, bookings: 0, outages: 0, maintenanceBlocks: 0, hardwareSamples: 0, hardwareHours: 0, viewerLinks: 0, viewerSessions: 0, browserCodes: 0, browserSessions: 0, alerts: 0, reports: 0 };

test("deletes request rows after 90 days and keeps daily totals until one year", () => {
  const { id } = seedUser(t.ctx);
  const now = t.clock.now();
  recordRequest(t.ctx, request(id, now - 90 * DAY - 1));
  recordRequest(t.ctx, request(id, now - 90 * DAY));
  recordRequest(t.ctx, request(id, now - 300 * DAY));
  recordRequest(t.ctx, request(id, now - 400 * DAY));
  // Days 300 and 400 back, and the two near day 90 share one day row: three daily rows.
  expect(count("requests")).toBe(4);
  expect(count("daily_totals")).toBe(3);

  const report = runRetention(t.ctx);
  expect(report).toEqual({ ...empty, requests: 3, dailyTotals: 1 });
  expect(t.ctx.db.all<{ started_at: number }>("SELECT started_at FROM requests")).toEqual([{ started_at: now - 90 * DAY }]);
  const days = t.ctx.db.all<{ day: string }>("SELECT day FROM daily_totals ORDER BY day").map((r) => r.day);
  expect(days).not.toContain(localDay(now - 400 * DAY, t.ctx.config.lab_time_zone));
  expect(days).toContain(localDay(now - 300 * DAY, t.ctx.config.lab_time_zone));
});

test("daily totals go by the lab's local day: the day exactly one year back is kept", () => {
  const { id } = seedUser(t.ctx);
  const tz = t.ctx.config.lab_time_zone;
  const now = t.clock.now();
  const cutoffDay = localDay(now - 365 * DAY, tz);
  for (const day of [cutoffDay, localDay(now - 366 * DAY, tz)]) t.ctx.db.run("INSERT INTO daily_totals (day, user_id) VALUES (?, ?)", day, id);
  expect(runRetention(t.ctx).dailyTotals).toBe(1);
  expect(t.ctx.db.all<{ day: string }>("SELECT day FROM daily_totals")).toEqual([{ day: cutoffDay }]);
});

test("retention periods follow the settings", () => {
  const { id } = seedUser(t.ctx);
  recordRequest(t.ctx, request(id, t.clock.now() - 31 * DAY));
  expect(runRetention(t.ctx).requests).toBe(0);
  t.ctx.settings.set("retention.requests_days", 30, { kind: "setup" });
  expect(runRetention(t.ctx).requests).toBe(1);
});

test("deletes problem reports after 90 days, open ones too, and follows the setting", () => {
  const { id } = seedUser(t.ctx);
  const add = (age: number) => t.ctx.db.run("INSERT INTO reports (user_id, created_at, text, details) VALUES (?, ?, 'x', '')", id, t.clock.now() - age);
  for (const age of [90 * DAY + 1, 90 * DAY, 10 * DAY]) add(age);
  expect(runRetention(t.ctx).reports).toBe(1);
  t.ctx.settings.set("retention.reports_days", 30, { kind: "setup" });
  expect(runRetention(t.ctx).reports).toBe(1);
  expect(count("reports")).toBe(1);
});

test("deletes ended turns after one year and never the open turn", () => {
  const holder = seedUser(t.ctx);
  // The open turn started two years before the job runs.
  const admitted = t.ctx.turns.admit(holder.id);
  if (!admitted.ok) throw new Error("not admitted");
  // A reply in flight keeps the S-11 quiet lapse (Phase 2) from ending the turn (PA-24).
  t.ctx.turns.trackInflight(admitted.turn.id, () => {});
  t.clock.advance(730 * DAY);
  const now = t.clock.now();
  const insertEnded = (ended: number) =>
    t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason) VALUES (?, 'walk_up', ?, ?, 'released')", holder.id, ended - 1000, ended);
  insertEnded(now - 365 * DAY - 1);
  const boundary = insertEnded(now - 365 * DAY).lastInsertRowid;

  expect(runRetention(t.ctx).turns).toBe(1);
  expect(t.ctx.db.all<{ id: number }>("SELECT id FROM turns ORDER BY id")).toEqual([{ id: admitted.turn.id }, { id: boundary }]);
  // The engine's in-memory view is untouched and the holder carries on.
  expect(t.ctx.turns.current()?.id).toBe(admitted.turn.id);
  const again = t.ctx.turns.admit(holder.id);
  expect(again.ok && again.turn.id === admitted.turn.id && !again.started).toBe(true);
});

test("a turn's projects outlive its requests and go with the turn", () => {
  const { id } = seedUser(t.ctx);
  const admit = () => {
    const a = t.ctx.turns.admit(id);
    if (!a.ok) throw new Error("not admitted");
    return a.turn.id;
  };
  const old = admit();
  recordRequest(t.ctx, { ...request(id, t.clock.now()), turnId: old, projectId: 1 });
  recordRequest(t.ctx, { ...request(id, t.clock.now()), turnId: old });
  t.ctx.turns.release(id);
  t.clock.advance(91 * DAY);
  expect(runRetention(t.ctx)).toMatchObject({ requests: 2, turns: 0, turnProjects: 0 });
  expect(count("turn_projects")).toBe(2);

  t.clock.advance(275 * DAY);
  const recent = admit();
  recordRequest(t.ctx, { ...request(id, t.clock.now()), turnId: recent });
  expect(runRetention(t.ctx)).toMatchObject({ turns: 1, turnProjects: 2 });
  expect(t.ctx.db.all("SELECT turn_id FROM turn_projects")).toEqual([{ turn_id: recent }]);
});

test("deletes security events after 30 days", () => {
  recordSecurityEvent(t.ctx.db, t.ctx.clock, "enroll_no_match", null);
  t.clock.advance(30 * DAY);
  recordSecurityEvent(t.ctx.db, t.ctx.clock, "enroll_no_match", null);
  t.clock.advance(1);
  expect(runRetention(t.ctx).securityEvents).toBe(1);
  expect(count("security_events")).toBe(1);
});

test("prunes the audit log after two years with a verifiable checkpoint", () => {
  appendAudit(t.ctx.db, t.ctx.clock, { actor: { kind: "system" }, action: "setting.changed" });
  appendAudit(t.ctx.db, t.ctx.clock, { actor: { kind: "system" }, action: "setting.changed" });
  t.clock.advance(730 * DAY);
  const kept = appendAudit(t.ctx.db, t.ctx.clock, { actor: { kind: "system" }, action: "setting.changed" });
  t.clock.advance(1);

  expect(runRetention(t.ctx).audit).toBe(2);
  const rows = t.ctx.db.all<{ id: number; action: string }>("SELECT id, action FROM audit_log ORDER BY id");
  expect(rows.map((r) => r.action)).toEqual(["setting.changed", "audit.checkpoint"]);
  expect(rows[0]!.id).toBe(kept.id);
  expect(verifyAuditChain(t.ctx.db)).toEqual({ ok: true, checked: 2 });
  // Nothing old remains, so a second run adds no checkpoint.
  expect(runRetention(t.ctx).audit).toBe(0);
  expect(count("audit_log")).toBe(2);
});

test("deletes devices unused for 180 days and expired or used codes", () => {
  const person = seedUser(t.ctx);
  const idle = seedDevice(t.ctx, person.id, { withCode: true, name: "Idle laptop" });
  const active = seedDevice(t.ctx, person.id, { withCode: true, name: "Active laptop" });
  const used = issueCode(t.ctx, person.id, { kind: "setup", userId: null }, { kind: "setup" });
  expect(consumeCode(t.ctx, person.id, normalizeOneTimeCode(used.code)!)).toBe(true);
  const expired = issueCode(t.ctx, person.id, { kind: "setup", userId: null }, { kind: "setup" });
  t.clock.advance(DEVICE_IDLE_EXPIRY_MS - 1);
  expect(authenticateDeviceKey(t.ctx, active.key)).not.toBeNull();
  // A third device whose notice is still pending on the idle one.
  const fresh = seedDevice(t.ctx, person.id, { withCode: true, name: "New laptop" });
  const unexpired = issueCode(t.ctx, person.id, { kind: "setup", userId: null }, { kind: "setup" });
  t.clock.advance(1);

  // Exactly at the idle expiry the key no longer works, so the row goes.
  expect(authenticateDeviceKey(t.ctx, idle.key)).toBeNull();
  const report = runRetention(t.ctx);
  expect(report.expiredDevices).toBe(1);
  expect(report.codes).toBe(2);
  expect(t.ctx.db.all<{ id: number }>("SELECT id FROM devices ORDER BY id").map((r) => r.id)).toEqual([active.device.id, fresh.device.id]);
  expect(t.ctx.db.all<{ expires_at: number }>("SELECT expires_at FROM enrollment_codes")).toEqual([{ expires_at: unexpired.expiresAt }]);
  expect(expired.expiresAt).toBeLessThan(t.clock.now());
  // The remaining devices still work, and the active one still sees its notice for the new device.
  expect(pendingDeviceNotices(t.ctx.db, active.device).map((d) => d.id)).toEqual([fresh.device.id]);
  expect(authenticateDeviceKey(t.ctx, fresh.key)).not.toBeNull();
});

test("a code is deleted at its expires_at", () => {
  const person = seedUser(t.ctx);
  const code = issueCode(t.ctx, person.id, { kind: "setup", userId: null }, { kind: "setup" });
  t.clock.advance(code.expiresAt - t.clock.now() - 1);
  expect(runRetention(t.ctx).codes).toBe(0);
  t.clock.advance(1);
  expect(runRetention(t.ctx).codes).toBe(1);
});

test("expired links and browser sessions are deleted", () => {
  const add = () => createViewer(t.ctx, "Person A", { kind: "setup" });
  const idle = openLink(t.ctx, add().token, null)!;
  t.clock.advance(1);
  const kept = openLink(t.ctx, add().token, null)!;
  t.clock.advance(VIEWER_SESSION_TTL_MS - VIEWER_LINK_TTL_MS - 1);
  add();
  t.clock.advance(1);
  const unused = add();
  t.clock.advance(VIEWER_LINK_TTL_MS - 1);
  expect(runRetention(t.ctx)).toMatchObject({ viewerLinks: 1, viewerSessions: 1 });
  expect([count("viewer_links"), count("viewer_sessions"), count("viewers")]).toEqual([1, 1, 4]);
  expect(linkWorks(t.ctx, unused.token)).toBe(true);
  expect([idle, kept].map((s) => signedIn(t.ctx, s))).toEqual([false, true]);
});

test("replaces a disabled account's name one year after disabling", () => {
  const gone = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const stays = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  disableUser(t.ctx, gone.id, { kind: "setup" });
  const disabledAt = t.clock.now();
  t.clock.advance(365 * DAY - 1);
  expect(runRetention(t.ctx).namesRemoved).toBe(0);
  t.clock.advance(1);

  expect(runRetention(t.ctx).namesRemoved).toBe(1);
  const row = t.ctx.db.get<{ display_name: string; name_removed_at: number; disabled_at: number }>(
    "SELECT display_name, name_removed_at, disabled_at FROM users WHERE id = ?",
    gone.id,
  );
  expect(row).toEqual({ display_name: "Removed account", name_removed_at: t.clock.now(), disabled_at: disabledAt });
  expect(getUser(t.ctx.db, stays.id)!.display_name).toBe("Person B");
  // Done once: a later run leaves name_removed_at alone.
  t.clock.advance(DAY);
  expect(runRetention(t.ctx).namesRemoved).toBe(0);
  expect(t.ctx.db.get<{ name_removed_at: number }>("SELECT name_removed_at FROM users WHERE id = ?", gone.id)!.name_removed_at).toBe(row!.name_removed_at);
});

test("logs one retention.ran line with the report and nothing else", () => {
  const { id } = seedUser(t.ctx, { displayName: "Person A" });
  recordRequest(t.ctx, request(id, t.clock.now() - 91 * DAY));
  t.logLines.length = 0;
  const report = runRetention(t.ctx);
  expect(t.logLines).toHaveLength(1);
  const { ts, level, event, ...fields } = JSON.parse(t.logLines[0]!);
  expect({ level, event }).toEqual({ level: "info", event: "retention.ran" });
  expect(typeof ts).toBe("string");
  expect(fields).toEqual({ ...report });
  expect(report.requests).toBe(1);
});

test("11.2: fine hardware samples go after 2 days and hourly rows after 365, after the rollup", () => {
  const now = t.clock.now();
  const HOUR = 3_600_000;
  const ats = (table: string, column: string) => t.ctx.db.all<{ at: number }>(`SELECT ${column} AS at FROM ${table} ORDER BY 1`).map((r) => r.at);
  t.ctx.db.run("INSERT INTO hardware_hourly (hour, samples) VALUES (?, 1), (?, 1)", now - 365 * DAY - HOUR, now - 365 * DAY);
  // The service was down since 3 days ago, so no hour of these has its hourly row yet.
  for (const at of [now - 3 * DAY, now - 3 * DAY + 1000, now - 2 * DAY - 1, now - 2 * DAY, now]) insertSample(t.ctx.db, at, TEST_ENGINE_READING);
  expect(runRetention(t.ctx)).toEqual({ ...empty, hardwareSamples: 3, hardwareHours: 1 });
  expect(ats("hardware_samples", "at")).toEqual([now - 2 * DAY, now]);
  // The hour under way has no row yet.
  expect(ats("hardware_hourly", "hour")).toEqual([now - 365 * DAY, now - 3 * DAY, now - 2 * DAY - HOUR, now - 2 * DAY]);
  expect(t.ctx.db.get<{ samples: number }>("SELECT samples FROM hardware_hourly WHERE hour = ?", now - 3 * DAY)!.samples).toBe(2);

  t.ctx.settings.set("retention.hardware_fine_days", 1, { kind: "setup" });
  t.ctx.settings.set("retention.hardware_hourly_days", 2, { kind: "setup" });
  expect(runRetention(t.ctx)).toEqual({ ...empty, hardwareSamples: 1, hardwareHours: 3 });
});

test("ends with a TRUNCATE checkpoint, so the WAL file is empty afterwards", () => {
  const { id } = seedUser(t.ctx);
  recordRequest(t.ctx, request(id, t.clock.now() - 91 * DAY));
  const wal = join(t.ctx.config.data_dir, "test.db-wal");
  expect(statSync(wal).size).toBeGreaterThan(0);
  expect(runRetention(t.ctx).requests).toBe(1);
  expect(statSync(wal).size).toBe(0);
});

test("an incomplete checkpoint is logged as a warning and the deletions stay", () => {
  const { id } = seedUser(t.ctx);
  recordRequest(t.ctx, request(id, t.clock.now() - 91 * DAY));
  const checkpoint = spyOn(t.ctx.db, "checkpoint").mockImplementation(() => {
    throw new Error("WAL checkpoint incomplete");
  });
  t.logLines.length = 0;
  expect(runRetention(t.ctx).requests).toBe(1);
  expect(checkpoint).toHaveBeenCalledTimes(1);
  expect(count("requests")).toBe(0);
  expect(t.logLines.map((l) => [JSON.parse(l).level, JSON.parse(l).event])).toEqual([
    ["warn", "retention.checkpoint_incomplete"],
    ["info", "retention.ran"],
  ]);
});

const events = () => t.logLines.map((l) => JSON.parse(l).event as string);

test("scheduleRetention runs at start and every 24 hours on the fake clock", () => {
  t.logLines.length = 0;
  const cancel = scheduleRetention(t.ctx);
  expect(events()).toEqual(["retention.ran"]);
  t.clock.advance(DAY - 1);
  expect(events()).toEqual(["retention.ran"]);
  t.clock.advance(1);
  expect(events()).toEqual(["retention.ran", "retention.ran"]);
  t.clock.advance(DAY);
  expect(events()).toHaveLength(3);
  cancel();
  expect(t.clock.pendingTimers()).toBe(0);
  t.clock.advance(3 * DAY);
  expect(events()).toHaveLength(3);
});

test("scheduleRetention survives a failed run and tries again the next day", () => {
  const transaction = spyOn(t.ctx.db, "transaction").mockImplementationOnce(() => {
    throw new Error("disk I/O error");
  });
  t.logLines.length = 0;
  const cancel = scheduleRetention(t.ctx);
  expect(t.logLines.map((l) => JSON.parse(l))).toEqual([expect.objectContaining({ level: "error", event: "retention.failed", error_name: "Error" })]);
  expect(JSON.stringify(t.logLines)).not.toContain("disk I/O error");
  transaction.mockRestore();
  t.clock.advance(DAY);
  expect(events()).toEqual(["retention.failed", "retention.ran"]);
  cancel();
});

test("the audit period follows retention.audit_days and keeps an entry 729 days old", () => {
  const old = appendAudit(t.ctx.db, t.ctx.clock, { actor: { kind: "system" }, action: "setting.changed" });
  t.clock.advance(DAY);
  const recent = appendAudit(t.ctx.db, t.ctx.clock, { actor: { kind: "system" }, action: "setting.changed" });
  t.clock.advance(729 * DAY + 1);
  t.ctx.settings.set("retention.audit_days", 1000, { kind: "setup" });
  expect(runRetention(t.ctx).audit).toBe(0);
  t.ctx.settings.set("retention.audit_days", 730, { kind: "setup" });

  expect(runRetention(t.ctx).audit).toBe(1);
  const ids = t.ctx.db.all<{ id: number }>("SELECT id FROM audit_log ORDER BY id").map((r) => r.id);
  expect(ids).not.toContain(old.id);
  expect(ids[0]).toBe(recent.id);
  expect(verifyAuditChain(t.ctx.db).ok).toBe(true);
});

test("the daily totals cutoff is the lab-local day of the instant one year back, not the UTC day", () => {
  const { id } = seedUser(t.ctx);
  // 2026-12-02T03:30Z is the evening of 2026-12-01 in Chicago; 365 days back is 2025-12-01 21:30 there (2025-12-02 in UTC).
  t.clock.advance(12.5 * 3_600_000);
  for (const day of ["2025-12-01", "2025-11-30"]) t.ctx.db.run("INSERT INTO daily_totals (day, user_id) VALUES (?, ?)", day, id);
  expect(runRetention(t.ctx).dailyTotals).toBe(1);
  expect(t.ctx.db.all<{ day: string }>("SELECT day FROM daily_totals")).toEqual([{ day: "2025-12-01" }]);
});

test("a used code is deleted at once, before it expires", () => {
  const person = seedUser(t.ctx);
  const used = issueCode(t.ctx, person.id, { kind: "setup", userId: null }, { kind: "setup" });
  expect(consumeCode(t.ctx, person.id, normalizeOneTimeCode(used.code)!)).toBe(true);
  t.clock.advance(60_000);
  expect(runRetention(t.ctx).codes).toBe(1);
  expect(count("enrollment_codes")).toBe(0);
});

// Each rule's row is 45 days old: kept under a 60-day setting, removed under a 30-day one.
test.each([
  {
    key: "retention.turns_days" as const,
    field: "turns" as const,
    seed: (userId: number) =>
      t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason) VALUES (?, 'walk_up', ?, ?, 'released')", userId, t.clock.now() - 1000, t.clock.now()),
  },
  { key: "retention.security_events_days" as const, field: "securityEvents" as const, seed: () => recordSecurityEvent(t.ctx.db, t.ctx.clock, "enroll_no_match", null) },
  {
    key: "retention.daily_totals_days" as const,
    field: "dailyTotals" as const,
    seed: (userId: number) => t.ctx.db.run("INSERT INTO daily_totals (day, user_id) VALUES (?, ?)", localDay(t.clock.now(), t.ctx.config.lab_time_zone), userId),
  },
  { key: "retention.disabled_name_days" as const, field: "namesRemoved" as const, seed: (userId: number) => disableUser(t.ctx, userId, { kind: "setup" }) },
])("$key sets the period for $field", ({ key, field, seed }) => {
  const { id } = seedUser(t.ctx);
  seed(id);
  t.clock.advance(45 * DAY);
  t.ctx.settings.set(key, 60, { kind: "setup" });
  expect(runRetention(t.ctx)[field]).toBe(0);
  t.ctx.settings.set(key, 30, { kind: "setup" });
  expect(runRetention(t.ctx)[field]).toBe(1);
});
