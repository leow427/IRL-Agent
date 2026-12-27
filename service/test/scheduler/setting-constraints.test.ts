import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Db } from "../../src/db/sqlite";
import { ApiError } from "../../src/errors";
import { listAudit } from "../../src/records/audit";
import { readDurations, withSettingConstraints } from "../../src/scheduler/setting-constraints";
import { createSettings, type SettingKey, type Settings } from "../../src/settings";
import { FakeClock } from "../support/fake-clock";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const admin = { kind: "user", userId: 4, deviceId: 9 } as const;

let db: Db;
let settings: Settings;
let changed: SettingKey[];

beforeEach(() => {
  db = openTestDb().db;
  changed = [];
  settings = withSettingConstraints(createSettings(db, new FakeClock()), (key) => changed.push(key));
});
afterEach(cleanupTestDbs);

/** The ApiError a call throws, or undefined. */
const errorOf = (fn: () => unknown): ApiError | undefined => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  return undefined;
};
const refusedBy = (key: SettingKey, value: unknown) => errorOf(() => settings.set(key, value, admin))?.details?.constraint;

test("D-30: every timer and cap in section 4.4 is a setting with the spec's default", () => {
  expect(readDurations(settings)).toEqual({
    dailyCapMs: 300 * MIN, horizonMs: 7 * DAY, noShowMs: 5 * MIN,
    quietReleaseMs: 30 * MIN, quietHoldMs: 60 * MIN, stillThereLeadMs: 5 * MIN, stepMinutes: 15, leadMs: 30 * MIN,
    queueTurnMs: 15 * MIN, walkUpQuietMs: 10 * MIN, bookingWarningsMs: [5 * MIN, 1 * MIN], handoverGraceMs: 60_000,
    claimMs: 2 * MIN, contactTimeoutMs: 2 * MIN,
  });
  expect(settings.get("retention.bookings_days")).toBe(365);
  // Changed values flow through.
  settings.set("walk_up.booking_warning_minutes", [10], admin);
  settings.set("booking.horizon_days", 14, admin);
  expect(readDurations(settings)).toMatchObject({ bookingWarningsMs: [10 * MIN], horizonMs: 14 * DAY });
});

test("S-21: the capacity is 1 unless an admin sets 1 to 4", () => {
  expect(settings.get("machine.capacity")).toBe(1);
  for (const bad of [0, 5, 1.5, "2", null]) expect(errorOf(() => settings.set("machine.capacity", bad, admin))?.code).toBe("invalid_request");
  expect(settings.get("machine.capacity")).toBe(1);
  for (const ok of [4, 1]) expect(settings.set("machine.capacity", ok, admin)).toBe(ok);
});

test("booking warnings are at most three whole minutes from 1 to 60, strictly descending", () => {
  for (const ok of [[], [60], [5, 1], [30, 10, 1]]) expect(settings.set("walk_up.booking_warning_minutes", ok, admin)).toEqual(ok);
  for (const bad of [[1, 5], [5, 5], [61], [0], [1.5], [4, 3, 2, 1], 5])
    expect(errorOf(() => settings.set("walk_up.booking_warning_minutes", bad, admin))?.code).toBe("invalid_request");
});

test("constraints refuse a card lead at or beyond the quiet release", () => {
  expect(refusedBy("booking.still_there_lead_minutes", 30)).toBe("still_there_lead_before_quiet_release");
  expect(refusedBy("booking.quiet_release_minutes", 5)).toBe("still_there_lead_before_quiet_release");
  expect(settings.set("booking.still_there_lead_minutes", 29, admin)).toBe(29);
});

test("constraints refuse a hold shorter than the quiet release", () => {
  expect(refusedBy("booking.quiet_hold_minutes", 29)).toBe("quiet_release_within_hold");
  expect(refusedBy("booking.quiet_release_minutes", 61)).toBe("quiet_release_within_hold");
  expect(settings.set("booking.quiet_hold_minutes", 30, admin)).toBe(30);
});

test("constraints refuse a handover grace as long as the no-show window", () => {
  expect(refusedBy("turn.handover_grace_seconds", 300)).toBe("handover_grace_within_no_show");
  settings.set("turn.handover_grace_seconds", 120, admin);
  expect(refusedBy("booking.no_show_minutes", 2)).toBe("handover_grace_within_no_show");
  expect(settings.set("turn.handover_grace_seconds", 299, admin)).toBe(299);
});

test("constraints refuse a step that does not divide a day or the cap", () => {
  expect(refusedBy("booking.step_minutes", 7)).toBe("step_divides_day");
  // The default cap is 300 minutes.
  expect(refusedBy("booking.step_minutes", 120)).toBe("step_divides_cap");
  expect(refusedBy("booking.step_minutes", 45)).toBe("step_divides_cap");
  expect(settings.set("booking.step_minutes", 60, admin)).toBe(60);
  expect(refusedBy("booking.daily_cap_minutes", 330)).toBe("step_divides_cap");
  expect(settings.set("booking.daily_cap_minutes", 360, admin)).toBe(360);
  expect(settings.set("booking.step_minutes", 45, admin)).toBe(45);
});

test("a refused combination stores nothing and writes no audit entry", () => {
  const err = errorOf(() => settings.set("booking.still_there_lead_minutes", 30, admin));
  expect(err?.code).toBe("invalid_request");
  expect(err?.publicMessage).toBe("That combination of settings is not allowed.");
  expect(db.all("SELECT * FROM settings")).toEqual([]);
  expect(listAudit(db, { limit: 10 })).toEqual([]);
  expect(changed).toEqual([]);
  // An invalid value is still refused by the schema, with nothing stored.
  expect(errorOf(() => settings.set("booking.step_minutes", "x", admin))?.details).toEqual({ key: "booking.step_minutes" });
  expect(errorOf(() => settings.set("nope" as SettingKey, 1, admin))?.code).toBe("not_found");
  expect(db.all("SELECT * FROM settings")).toEqual([]);
});

test("an accepted change is audited once and calls onChange with the key", () => {
  expect(settings.set("booking.quiet_release_minutes", 40, admin)).toBe(40);
  expect(settings.get("booking.quiet_release_minutes")).toBe(40);
  const audit = listAudit(db, { limit: 10 });
  expect(audit.map((a) => [a.action, a.target_id, a.details])).toEqual([["setting.changed", "booking.quiet_release_minutes", { old: "30", new: "40" }]]);
  expect(changed).toEqual(["booking.quiet_release_minutes"]);
  // Keys outside the sharing rules pass through the same way.
  settings.set("enroll.window_minutes", 20, admin);
  expect(changed).toEqual(["booking.quiet_release_minutes", "enroll.window_minutes"]);
});
