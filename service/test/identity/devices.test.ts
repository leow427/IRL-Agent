import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServiceContext } from "../../src/context";
import { ApiError } from "../../src/errors";
import {
  ackDeviceNotices,
  authenticateDeviceKey,
  DEVICE_IDLE_EXPIRY_MS,
  FIRST_DAY_MS,
  hasFullRights,
  insertDevice,
  listAllDevices,
  listDevicesForUser,
  pendingDeviceNotices,
  removeDevice,
} from "../../src/identity/devices";
import { hashToken } from "../../src/identity/tokens";
import { disableUser, type UserRow } from "../../src/identity/users";
import { listAudit, verifyAuditChain } from "../../src/records/audit";
import type { FakeClock } from "../support/fake-clock";
import { createTestContext, seedDevice, seedUser } from "../support/harness";
import { cleanupTestDbs } from "../support/test-db";

let ctx: ServiceContext;
let clock: FakeClock;
let logLines: string[];
let user: UserRow;
const setup = { kind: "setup" } as const;

beforeEach(() => {
  ({ ctx, clock, logLines } = createTestContext());
  user = seedUser(ctx);
});
afterEach(cleanupTestDbs);

const device = (id: number) => listAllDevices(ctx.db).find((d) => d.id === id)!;

test("the constants are 180 days and 24 hours", () => {
  expect(DEVICE_IDLE_EXPIRY_MS).toBe(180 * 86_400_000);
  expect(FIRST_DAY_MS).toBe(86_400_000);
});

test("stores only the SHA-256 of the key", () => {
  const { key, device: d } = insertDevice(ctx, { userId: user.id, name: "laptop", platform: "macos", withCode: false });
  expect(key).toMatch(/^irld_[A-Za-z0-9_-]{43}$/);
  expect(ctx.db.get<{ key_hash: string }>("SELECT key_hash FROM devices WHERE id = ?", d.id)!.key_hash).toBe(hashToken(key));
  expect(JSON.stringify(d)).not.toContain("hash");
  ctx.db.checkpoint();
  const file = readFileSync(join(ctx.config.data_dir, "test.db"));
  expect(file.includes(Buffer.from(key))).toBe(false);
  expect(file.includes(Buffer.from(key.slice(5)))).toBe(false);
});

test("insertDevice returns the stored row and refuses a disabled or missing account", () => {
  const { device: d } = insertDevice(ctx, { userId: user.id, name: "laptop", platform: "macos", withCode: true });
  expect(d).toEqual({
    id: d.id,
    user_id: user.id,
    name: "laptop",
    platform: "macos",
    enrolled_at: clock.now(),
    last_used_at: clock.now(),
    enrolled_with_code: true,
    limited_until: null,
    notices_seen_at: clock.now(),
  });
  expect(() => insertDevice(ctx, { userId: 999, name: "x", platform: "x", withCode: false })).toThrow(ApiError);
  disableUser(ctx, user.id, setup);
  expect(() => insertDevice(ctx, { userId: user.id, name: "x", platform: "x", withCode: false })).toThrow(ApiError);
});

test("a valid key authenticates and updates last_used_at", () => {
  const { key, device: d } = seedDevice(ctx, user.id);
  clock.advance(60_000);
  const auth = authenticateDeviceKey(ctx, key)!;
  expect(auth.user).toEqual(user);
  expect(auth.device).toEqual({ ...d, last_used_at: clock.now() });
  expect(device(d.id).last_used_at).toBe(clock.now());
});

test("PA-447: last_used_at is written at most once a minute per device, and also after the clock was set back", () => {
  const { key, device: d } = seedDevice(ctx, user.id);
  const start = clock.now();
  const run = spyOn(ctx.db, "run");
  for (let i = 0; i < 180; i++) {
    clock.advance(1000);
    // The caller always gets the time of this use.
    expect(authenticateDeviceKey(ctx, key)!.device.last_used_at).toBe(clock.now());
    expect(clock.now() - device(d.id).last_used_at).toBeLessThan(60_000);
  }
  expect(run).toHaveBeenCalledTimes(3);
  clock.jump(-3_600_000);
  authenticateDeviceKey(ctx, key);
  expect(device(d.id).last_used_at).toBe(start + 180_000 - 3_600_000);
  expect(run).toHaveBeenCalledTimes(4);
  // A removed device is refused at once, also within the minute.
  removeDevice(ctx, d.id, setup);
  expect(authenticateDeviceKey(ctx, key)).toBeNull();
});

test("PA-447: a use that cannot be written does not fail the request, and is logged once until a write works again", () => {
  const { key, device: d } = seedDevice(ctx, user.id);
  const lines = () => logLines.filter((l) => l.includes("devices.last_used_not_recorded"));
  clock.advance(60_000);
  for (const failures of [1, 2]) {
    ctx.db.exec("PRAGMA query_only = ON");
    for (let i = 0; i < 5; i++) expect(authenticateDeviceKey(ctx, key)!.device.id).toBe(d.id);
    ctx.db.exec("PRAGMA query_only = OFF");
    expect(lines()).toHaveLength(failures);
    authenticateDeviceKey(ctx, key);
    expect(device(d.id).last_used_at).toBe(clock.now());
    clock.advance(60_000);
  }
  expect(Object.keys(JSON.parse(lines()[0]!)).sort()).toEqual(["error_name", "event", "level", "ts"]);
});

test("unknown and malformed keys do not authenticate", () => {
  seedDevice(ctx, user.id);
  expect(authenticateDeviceKey(ctx, "irld_" + "A".repeat(43))).toBeNull();
  expect(authenticateDeviceKey(ctx, "")).toBeNull();
});

test("a key unused for 180 days stops working", () => {
  const { key } = seedDevice(ctx, user.id);
  clock.advance(DEVICE_IDLE_EXPIRY_MS - 1);
  expect(authenticateDeviceKey(ctx, key)).not.toBeNull();
  // Use renews it, so the 180 days count from the last use.
  clock.advance(DEVICE_IDLE_EXPIRY_MS - 1);
  expect(authenticateDeviceKey(ctx, key)).not.toBeNull();
  clock.advance(DEVICE_IDLE_EXPIRY_MS);
  expect(authenticateDeviceKey(ctx, key)).toBeNull();
  // A refused attempt does not renew it.
  expect(authenticateDeviceKey(ctx, key)).toBeNull();
});

test("a disabled account's key stops working immediately", () => {
  const { key } = seedDevice(ctx, user.id);
  // Status alone, even if a device row were left behind.
  ctx.db.run("UPDATE users SET status = 'disabled' WHERE id = ?", user.id);
  expect(authenticateDeviceKey(ctx, key)).toBeNull();
  ctx.db.run("UPDATE users SET status = 'active' WHERE id = ?", user.id);
  expect(authenticateDeviceKey(ctx, key)).not.toBeNull();
  disableUser(ctx, user.id, setup);
  expect(authenticateDeviceKey(ctx, key)).toBeNull();
});

test("first-day limits apply only without a code on an account with another device", () => {
  const first = seedDevice(ctx, user.id).device;
  expect(first.limited_until).toBeNull();
  clock.advance(1000);
  const second = seedDevice(ctx, user.id).device;
  expect(second.limited_until).toBe(clock.now() + FIRST_DAY_MS);
  const third = seedDevice(ctx, user.id, { withCode: true }).device;
  expect(third.limited_until).toBeNull();
  expect(third.enrolled_with_code).toBe(true);
});

test("an expired device does not count as another device", () => {
  seedDevice(ctx, user.id);
  clock.advance(DEVICE_IDLE_EXPIRY_MS);
  expect(seedDevice(ctx, user.id).device.limited_until).toBeNull();
  // Another account's device does not count either.
  const other = seedUser(ctx, { studentId: "0000001" });
  expect(seedDevice(ctx, other.id).device.limited_until).toBeNull();
});

test("hasFullRights is false until limited_until and true from then on", () => {
  seedDevice(ctx, user.id);
  const limited = seedDevice(ctx, user.id).device;
  expect(hasFullRights(limited, clock.now())).toBe(false);
  expect(hasFullRights(limited, limited.limited_until! - 1)).toBe(false);
  expect(hasFullRights(limited, limited.limited_until!)).toBe(true);
  expect(hasFullRights(seedDevice(ctx, user.id, { withCode: true }).device, clock.now())).toBe(true);
});

test("removing one device leaves the others working", () => {
  const a = seedDevice(ctx, user.id);
  const b = seedDevice(ctx, user.id);
  const actor = { kind: "user", userId: user.id, deviceId: b.device.id } as const;
  expect(removeDevice(ctx, a.device.id, actor)).toBe(true);
  expect(authenticateDeviceKey(ctx, a.key)).toBeNull();
  expect(authenticateDeviceKey(ctx, b.key)).not.toBeNull();
  expect(listDevicesForUser(ctx.db, user.id).map((d) => d.id)).toEqual([b.device.id]);
  const e = listAudit(ctx.db, { limit: 100 }).at(-1)!;
  expect([e.action, e.actor_user_id, e.actor_device_id, e.target_kind, e.target_id, e.details]).toEqual([
    "device.removed",
    user.id,
    b.device.id,
    "device",
    String(a.device.id),
    { user_id: user.id },
  ]);
  expect(verifyAuditChain(ctx.db).ok).toBe(true);
  // Removing it again finds nothing and audits nothing.
  const count = listAudit(ctx.db, { limit: 100 }).length;
  expect(removeDevice(ctx, a.device.id, actor)).toBe(false);
  expect(listAudit(ctx.db, { limit: 100 })).toHaveLength(count);
});

test("removeDevice with an owner removes only that account's device", () => {
  const other = seedUser(ctx, { studentId: "0000001", displayName: "Other Person" });
  const theirs = seedDevice(ctx, other.id);
  const count = listAudit(ctx.db, { limit: 100 }).length;
  expect(removeDevice(ctx, theirs.device.id, { kind: "user", userId: user.id, deviceId: null }, user.id)).toBe(false);
  expect(authenticateDeviceKey(ctx, theirs.key)!.user.id).toBe(other.id);
  expect(listAudit(ctx.db, { limit: 100 })).toHaveLength(count);
  expect(removeDevice(ctx, theirs.device.id, { kind: "user", userId: other.id, deviceId: null }, other.id)).toBe(true);
});

test("device lists carry no hash, and the admin list names the account", () => {
  const other = seedUser(ctx, { studentId: "0000001", displayName: "Other Person" });
  // Two devices first, so device ids and account ids differ.
  const a = seedDevice(ctx, user.id, { name: "mine" }).device;
  const a2 = seedDevice(ctx, user.id, { name: "mine too" }).device;
  const b = seedDevice(ctx, other.id, { name: "theirs" }).device;
  expect(listDevicesForUser(ctx.db, user.id)).toEqual([a, a2]);
  expect(listAllDevices(ctx.db)).toEqual([
    { ...a, user_display_name: "Test Person" },
    { ...a2, user_display_name: "Test Person" },
    { ...b, user_display_name: "Other Person" },
  ]);
  expect(JSON.stringify(listAllDevices(ctx.db))).not.toContain("hash");
});

test("notices list other devices enrolled after this one and clear on ack", () => {
  const a = seedDevice(ctx, user.id).device;
  const other = seedUser(ctx, { studentId: "0000001" });
  clock.advance(1000);
  const b = seedDevice(ctx, user.id, { name: "new one" }).device;
  seedDevice(ctx, other.id);
  expect(pendingDeviceNotices(ctx.db, device(a.id))).toEqual([b]);
  // The new device has no notice of itself or of older devices.
  expect(pendingDeviceNotices(ctx.db, device(b.id))).toEqual([]);
  clock.advance(1000);
  const c = seedDevice(ctx, user.id).device;
  expect(pendingDeviceNotices(ctx.db, device(a.id))).toEqual([b, c]);
  ackDeviceNotices(ctx.db, a.id, b.enrolled_at);
  expect(pendingDeviceNotices(ctx.db, device(a.id))).toEqual([c]);
  ackDeviceNotices(ctx.db, a.id, c.enrolled_at);
  expect(pendingDeviceNotices(ctx.db, device(a.id))).toEqual([]);
  // An older ack never brings notices back.
  ackDeviceNotices(ctx.db, a.id, 0);
  expect(device(a.id).notices_seen_at).toBe(c.enrolled_at);
  expect(pendingDeviceNotices(ctx.db, device(a.id))).toEqual([]);
  expect(() => ackDeviceNotices(ctx.db, a.id, Number.NaN)).toThrow();
  expect(device(a.id).notices_seen_at).toBe(c.enrolled_at);
});

test("an ack later than every enrolled device does not hide later enrollments", () => {
  const a = seedDevice(ctx, user.id).device;
  clock.advance(1000);
  const b = seedDevice(ctx, user.id).device;
  // A laptop whose clock runs fast acks ten minutes ahead.
  ackDeviceNotices(ctx.db, a.id, clock.now() + 600_000);
  expect(device(a.id).notices_seen_at).toBe(b.enrolled_at);
  clock.advance(1000);
  const c = seedDevice(ctx, user.id).device;
  expect(pendingDeviceNotices(ctx.db, device(a.id))).toEqual([c]);
  // With no other device, an ack leaves the value as it was.
  const other = seedUser(ctx, { studentId: "0000001" });
  const lone = seedDevice(ctx, other.id).device;
  ackDeviceNotices(ctx.db, lone.id, 253402300799000);
  expect(device(lone.id).notices_seen_at).toBe(lone.notices_seen_at);
});

test("device ids are never reused", () => {
  const a = seedDevice(ctx, user.id).device;
  const b = seedDevice(ctx, user.id).device;
  expect([a.id, b.id]).toEqual([1, 2]);
  removeDevice(ctx, b.id, setup);
  expect(seedDevice(ctx, user.id).device.id).toBe(3);
});
