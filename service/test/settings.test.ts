import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../src/db/sqlite";
import { ApiError } from "../src/errors";
import { listAudit, verifyAuditChain } from "../src/records/audit";
import { createSettings, NOTICE_DEFAULT, SETTINGS, USAGE_RULES_DEFAULT, type SettingKey, type Settings } from "../src/settings";
import { FakeClock } from "./support/fake-clock";
import { createTestContext } from "./support/harness";
import { cleanupTestDbs, openTestDb } from "./support/test-db";

let db: Db;
let clock: FakeClock;
let settings: Settings;

beforeEach(() => {
  db = openTestDb().db;
  clock = new FakeClock();
  settings = createSettings(db, clock);
});
afterEach(cleanupTestDbs);

const admin = { kind: "user", userId: 4, deviceId: 9 } as const;

test("get returns the default when unset", () => {
  expect(settings.get("enroll.window_minutes")).toBe(15);
  expect(settings.get("client.min_version")).toBeNull();
});

test("the registry holds the Phase 1 to Phase 4 keys and defaults", () => {
  expect(Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v.default]))).toEqual({
    "enroll.window_minutes": 15,
    "enroll.id_max_failures": 5,
    "enroll.service_max_failures": 50,
    "gateway.max_body_bytes": 16777216,
    // PA-06 as amended: the longest silence once the engine has sent its first byte, and the longest wait for that byte.
    "gateway.stall_timeout_seconds": 60,
    "gateway.first_byte_timeout_seconds": 300,
    "client.min_version": null,
    "retention.requests_days": 90,
    "retention.daily_totals_days": 365,
    "retention.turns_days": 365,
    "retention.security_events_days": 30,
    "retention.audit_days": 730,
    "retention.disabled_name_days": 365,
    // Phase 2, section 4.4 (D-30) and PA-49.
    "booking.daily_cap_minutes": 300,
    "booking.horizon_days": 7,
    "booking.no_show_minutes": 5,
    "booking.quiet_release_minutes": 30,
    "booking.quiet_hold_minutes": 60,
    "booking.still_there_lead_minutes": 5,
    "booking.step_minutes": 15,
    "booking.lead_minutes": 30,
    "walk_up.queue_turn_minutes": 15,
    "walk_up.quiet_minutes": 10,
    "walk_up.booking_warning_minutes": [5, 1],
    "turn.handover_grace_seconds": 60,
    "queue.claim_minutes": 2,
    "queue.contact_timeout_minutes": 2,
    "machine.capacity": 1,
    "retention.bookings_days": 365,
    // Phase 3: PA-79 and PA-80.
    "client.recommended_version": null,
    "notice.recorded_text": NOTICE_DEFAULT,
    "notice.usage_rules_text": USAGE_RULES_DEFAULT,
    // Phase 4: PA-204.
    "retention.hardware_fine_days": 2,
    "retention.hardware_hourly_days": 365,
    // PA-232.
    "dashboard.price_per_million_tokens": null,
    "dashboard.price_per_kwh": null,
    // D-66.
    "support.contact": null,
    "retention.reports_days": 90,
  });
  // Every default passes its own schema.
  for (const s of Object.values(SETTINGS)) expect(s.schema.safeParse(s.default).success).toBe(true);
});

test("set validates, stores and writes setting.changed with old and new values", () => {
  clock.advance(1000);
  expect(settings.set("enroll.window_minutes", 20, admin)).toBe(20);
  expect(settings.get("enroll.window_minutes")).toBe(20);
  expect(db.get("SELECT * FROM settings")).toEqual({
    key: "enroll.window_minutes",
    value: "20",
    updated_at: clock.now(),
    updated_by_user_id: 4,
  });
  settings.set("enroll.window_minutes", 30, { kind: "system" });
  expect(db.get<{ updated_by_user_id: number | null }>("SELECT updated_by_user_id FROM settings")!.updated_by_user_id).toBeNull();

  const audit = listAudit(db, { limit: 10 });
  expect(audit.map((e) => [e.action, e.actor_kind, e.actor_user_id, e.actor_device_id, e.target_kind, e.target_id, e.details])).toEqual([
    ["setting.changed", "user", 4, 9, "setting", "enroll.window_minutes", { old: "15", new: "20" }],
    ["setting.changed", "system", null, null, "setting", "enroll.window_minutes", { old: "20", new: "30" }],
  ]);
  expect(verifyAuditChain(db).ok).toBe(true);
});

test("client.min_version accepts a version or null", () => {
  expect(settings.set("client.min_version", "1.2.3", admin)).toBe("1.2.3");
  expect(settings.get("client.min_version")).toBe("1.2.3");
  expect(settings.set("client.min_version", null, admin)).toBeNull();
  expect(settings.get("client.min_version")).toBeNull();
  expect(listAudit(db, { limit: 10 }).map((e) => e.details)).toEqual([
    { old: "null", new: '"1.2.3"' },
    { old: '"1.2.3"', new: "null" },
  ]);
});

test("a price takes decimals and null, and no text", () => {
  for (const key of ["dashboard.price_per_million_tokens", "dashboard.price_per_kwh"] as const) {
    expect(settings.set(key, 0.145, admin)).toBe(0.145);
    expect(settings.get(key)).toBe(0.145);
    expect(() => settings.set(key, "0.145", admin)).toThrow(ApiError);
    expect(settings.set(key, null, admin)).toBeNull();
    expect(settings.get(key)).toBeNull();
  }
});

test("set with an invalid value throws ApiError invalid_request and stores nothing", () => {
  for (const [key, value] of [
    ["enroll.window_minutes", -1],
    ["enroll.window_minutes", 0],
    ["enroll.window_minutes", 1.5],
    ["enroll.window_minutes", "15"],
    ["enroll.window_minutes", null],
    ["enroll.window_minutes", undefined],
    ["enroll.window_minutes", 1441],
    ["enroll.id_max_failures", 1001],
    ["enroll.service_max_failures", 10001],
    ["gateway.max_body_bytes", 0],
    ["gateway.max_body_bytes", 65535],
    ["gateway.max_body_bytes", 67108865],
    ["gateway.stall_timeout_seconds", 3601],
    ["gateway.stall_timeout_seconds", 2_147_484],
    ["gateway.first_byte_timeout_seconds", 0],
    ["gateway.first_byte_timeout_seconds", 3601],
    ["retention.requests_days", 3651],
    ["retention.audit_days", -730],
    // Floors at the section 11.2 periods: retention can be lengthened, never shortened.
    ["retention.audit_days", 729],
    ["retention.security_events_days", 29],
    ["client.min_version", "latest"],
    ["client.min_version", "v1.2.3"],
    ["client.min_version", "1.2.3-beta"],
    ["client.min_version", undefined],
    ["client.min_version", 1],
  ] as const) {
    let err: unknown;
    try {
      settings.set(key, value, admin);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("invalid_request");
    // The message never echoes the submitted value.
    expect((err as ApiError).publicMessage).not.toContain(String(value));
  }
  expect(db.all("SELECT * FROM settings")).toEqual([]);
  expect(listAudit(db, { limit: 10 })).toEqual([]);
  expect(settings.get("enroll.window_minutes")).toBe(15);
});

test("all returns every key with stored values over defaults", () => {
  settings.set("retention.requests_days", 30, admin);
  const all = settings.all();
  expect(Object.keys(all).sort()).toEqual(Object.keys(SETTINGS).sort());
  expect(all["retention.requests_days"]).toBe(30);
  expect(all["enroll.window_minutes"]).toBe(15);
});

test("values persist across a new Settings on the same database", () => {
  settings.set("gateway.stall_timeout_seconds", 120, admin);
  expect(createSettings(db, clock).get("gateway.stall_timeout_seconds")).toBe(120);
});

test("the test context carries settings", () => {
  const { ctx, cleanup } = createTestContext();
  expect(ctx.settings.get("enroll.id_max_failures")).toBe(5);
  cleanup();
});

test("the retention floors and the range ends are accepted", () => {
  expect(settings.set("retention.audit_days", 730, admin)).toBe(730);
  expect(settings.set("retention.security_events_days", 30, admin)).toBe(30);
  expect(settings.set("gateway.stall_timeout_seconds", 3600, admin)).toBe(3600);
  expect(settings.set("enroll.window_minutes", 1440, admin)).toBe(1440);
});

test("an unknown key is not_found and stores nothing", () => {
  for (const key of ["__proto__", "constructor", "toString", "foo"]) {
    let err: unknown;
    try {
      settings.set(key as SettingKey, 1, admin);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("not_found");
  }
  expect(db.all("SELECT * FROM settings")).toEqual([]);
  expect(listAudit(db, { limit: 10 })).toEqual([]);
});

test("a failed audit write rolls back the stored value", () => {
  db.exec("CREATE TRIGGER audit_fail BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'audit down'); END");
  expect(() => settings.set("enroll.window_minutes", 20, admin)).toThrow("audit down");
  db.exec("DROP TRIGGER audit_fail");
  expect(db.all("SELECT * FROM settings")).toEqual([]);
  expect(settings.get("enroll.window_minutes")).toBe(15);
});

// Hand-written on purpose: the test must not read the ranges back from the schemas.
const RANGES: Array<[SettingKey, number, number]> = [
  ["enroll.window_minutes", 1, 1440],
  ["enroll.id_max_failures", 1, 1000],
  ["enroll.service_max_failures", 1, 10000],
  ["retention.hardware_fine_days", 1, 30],
  ["retention.hardware_hourly_days", 1, 3650],
  ["gateway.max_body_bytes", 65536, 67108864],
  ["gateway.stall_timeout_seconds", 1, 3600],
  ["gateway.first_byte_timeout_seconds", 1, 3600],
  ["retention.requests_days", 1, 3650],
  ["retention.daily_totals_days", 1, 3650],
  ["retention.turns_days", 1, 3650],
  ["retention.reports_days", 1, 3650],
  ["retention.security_events_days", 30, 3650],
  ["retention.audit_days", 730, 3650],
  ["retention.disabled_name_days", 1, 3650],
  ["booking.daily_cap_minutes", 15, 1440],
  ["booking.horizon_days", 1, 60],
  ["booking.no_show_minutes", 1, 60],
  ["booking.quiet_release_minutes", 1, 1440],
  ["booking.quiet_hold_minutes", 1, 1440],
  ["booking.still_there_lead_minutes", 1, 1440],
  ["booking.step_minutes", 1, 1440],
  ["booking.lead_minutes", 0, 1440],
  ["walk_up.queue_turn_minutes", 1, 1440],
  ["walk_up.quiet_minutes", 1, 1440],
  ["turn.handover_grace_seconds", 1, 3600],
  ["queue.claim_minutes", 1, 60],
  ["queue.contact_timeout_minutes", 1, 60],
  ["retention.bookings_days", 1, 3650],
  ["dashboard.price_per_million_tokens", 0, 1000],
  ["dashboard.price_per_kwh", 0, 10],
  ["machine.capacity", 1, 4],
];

// Not ranges: an array (setting-constraints.test.ts), versions (client-versions.test.ts), texts (notice.test.ts) and the contact (below).
const NOT_RANGES = ["client.min_version", "client.recommended_version", "notice.recorded_text", "notice.usage_rules_text", "support.contact", "walk_up.booking_warning_minutes"];

test("every numeric key has a range table entry", () => {
  expect(RANGES.map(([k]) => k as string).sort()).toEqual(Object.keys(SETTINGS).filter((k) => !NOT_RANGES.includes(k)).sort());
});

for (const [key, min, max] of RANGES) {
  test(`${key} accepts ${min} to ${max} and refuses one past each end`, () => {
    for (const bad of [min - 1, max + 1]) {
      let err: unknown;
      try {
        settings.set(key, bad, admin);
      } catch (e) {
        err = e;
      }
      expect((err as ApiError).code).toBe("invalid_request");
    }
    expect(settings.set(key, min, admin)).toBe(min);
    expect(settings.set(key, max, admin)).toBe(max);
  });
}

test("a corrupt or out-of-range stored value reads as the default and set repairs it", () => {
  const put = (key: string, value: string) => db.run("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)", key, value);
  put("client.min_version", "not json");
  put("enroll.window_minutes", '"x"');
  put("retention.audit_days", "1");
  put("gateway.stall_timeout_seconds", "null");
  expect(settings.get("client.min_version")).toBeNull();
  expect(settings.get("enroll.window_minutes")).toBe(15);
  expect(settings.get("retention.audit_days")).toBe(730);
  expect(settings.get("gateway.stall_timeout_seconds")).toBe(60);
  const all = settings.all();
  expect([all["client.min_version"], all["enroll.window_minutes"], all["retention.audit_days"]]).toEqual([null, 15, 730]);

  expect(settings.set("client.min_version", "1.0.0", admin)).toBe("1.0.0");
  expect(settings.get("client.min_version")).toBe("1.0.0");
  expect(settings.set("retention.audit_days", 800, admin)).toBe(800);
  expect(listAudit(db, { limit: 10 }).map((e) => [e.target_id, e.details])).toEqual([
    ["client.min_version", { old: "null", new: '"1.0.0"' }],
    ["retention.audit_days", { old: "730", new: "800" }],
  ]);
});

test("the contact is one line of at most 200 characters or null", () => {
  for (const ok of ["Person C, front desk", "x".repeat(200), null]) expect(settings.set("support.contact", ok, admin)).toBe(ok);
  for (const bad of ["", "x".repeat(201), "two\nlines", "\u001b[31m", 5]) expect(() => settings.set("support.contact", bad, admin)).toThrow();
});

test("the default notice names admins and the lab's managers", () => {
  expect(NOTICE_DEFAULT).toBe(
    "IRL Agent records when you use the lab's model, for how long, and for which project. Admins and the lab's managers can see this. Admins can also see your other usage records. The service also stores your profile file, which admins can read and edit, and the problem reports and questions you send with /report or irl report, which admins can read. They can also reach an admin by email, without your name, through the company Formspree. The IRL service never stores your prompts, replies or code. Work you send to another model goes to that provider and is handled under its terms. The agent can search the web and open pages without asking you, and what it looks up goes to outside companies. Type /records to see everything the service holds about you.",
  );
});

test("a setting saved with its default follows the default again, and the change is audited", () => {
  const rows = () => db.all("SELECT * FROM settings");
  for (const [key, value] of [["notice.recorded_text", "Another text."], ["walk_up.booking_warning_minutes", [10, 5, 1]], ["client.min_version", "1.2.3"]] as const) {
    settings.set(key, value, admin);
    expect(rows()).toHaveLength(1);
    // A later release may bring another default, which only a setting without a row follows.
    expect(settings.set(key, SETTINGS[key].default, admin)).toEqual(SETTINGS[key].default);
    expect(rows()).toEqual([]);
  }
  expect(listAudit(db, { limit: 10 }).map((e) => e.details)).toEqual([
    { old: `${NOTICE_DEFAULT.length} characters`, new: "13 characters" },
    { old: "13 characters", new: `${NOTICE_DEFAULT.length} characters` },
    { old: "[5,1]", new: "[10,5,1]" },
    { old: "[10,5,1]", new: "[5,1]" },
    { old: "null", new: '"1.2.3"' },
    { old: '"1.2.3"', new: "null" },
  ]);
});
