import { afterEach, beforeEach, expect, test } from "bun:test";
import { CodeResponse, DeviceListResponse, DeviceNoticesResponse, MeResponse, RequireCodeResponse } from "@irl/shared";
import { FIRST_DAY_MS } from "../../src/identity/devices";
import { getUser } from "../../src/identity/users";
import { listAudit } from "../../src/records/audit";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

/** An account with a trusted device (enrolled with a code) and a second device enrolled without one, under first-day limits. */
function accountWithLimitedDevice() {
  const user = seedUser(t.ctx);
  const trusted = seedDevice(t.ctx, user.id, { withCode: true, name: "Old laptop" });
  t.clock.advance(1000);
  const limited = seedDevice(t.ctx, user.id, { name: "New laptop" });
  expect(limited.device.limited_until).not.toBeNull();
  return { user, trusted, limited };
}

test("me returns the account and the calling device", async () => {
  const user = seedUser(t.ctx, { displayName: "Ada" });
  seedDevice(t.ctx, user.id, { withCode: true, name: "First laptop" });
  const { key, device } = seedDevice(t.ctx, user.id, { withCode: true, name: "Second laptop" });
  const res = await call(t.app, "GET", "/api/client/me", { key });
  expect(res.status).toBe(200);
  const body = MeResponse.parse(await res.json());
  expect(body.user).toEqual({ id: user.id, display_name: "Ada", role: "staff", require_code: { enabled: false, enforced_by_role: false } });
  expect(body.device.id).toBe(device.id);
  expect(body.device.name).toBe("Second laptop");
});

test("devices lists only the account's devices and marks the current one, with no hashes", async () => {
  const { trusted, limited } = accountWithLimitedDevice();
  const other = seedUser(t.ctx, { studentId: "0000001" });
  seedDevice(t.ctx, other.id);
  const res = await call(t.app, "GET", "/api/client/devices", { key: limited.key });
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toContain("hash");
  const body = DeviceListResponse.parse(JSON.parse(text));
  expect(body.devices.map((d) => [d.id, d.current])).toEqual([
    [trusted.device.id, false],
    [limited.device.id, true],
  ]);
});

test("a limited device cannot remove devices, change require-code, issue a code, or sign browsers out", async () => {
  const { user, trusted, limited } = accountWithLimitedDevice();
  const attempts = [
    await call(t.app, "DELETE", `/api/client/devices/${trusted.device.id}`, { key: limited.key }),
    await call(t.app, "PUT", "/api/client/require-code", { key: limited.key, body: { enabled: true } }),
    await call(t.app, "POST", "/api/client/codes", { key: limited.key }),
    await call(t.app, "POST", "/api/client/browsers/code", { key: limited.key }),
    await call(t.app, "DELETE", "/api/client/browsers", { key: limited.key }),
  ];
  for (const res of attempts) {
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("restricted_device");
  }
  // Nothing changed: the trusted device still works and no code was issued.
  expect((await call(t.app, "GET", "/api/client/me", { key: trusted.key })).status).toBe(200);
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM enrollment_codes")!.n).toBe(0);
  expect(getUser(t.ctx.db, user.id)!.require_code).toBe(false);
});

test("after 24 hours the same device has full rights", async () => {
  const { trusted, limited } = accountWithLimitedDevice();
  t.clock.advance(FIRST_DAY_MS);
  const code = await call(t.app, "POST", "/api/client/codes", { key: limited.key });
  expect(code.status).toBe(200);
  const issued = CodeResponse.parse(await code.json());
  expect(issued.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  expect(Date.parse(issued.expires_at)).toBe(t.clock.now() + 600_000);
  const rc = await call(t.app, "PUT", "/api/client/require-code", { key: limited.key, body: { enabled: true } });
  expect(rc.status).toBe(200);
  expect(RequireCodeResponse.parse(await rc.json())).toEqual({ require_code: { enabled: true, enforced_by_role: false } });
  const del = await call(t.app, "DELETE", `/api/client/devices/${trusted.device.id}`, { key: limited.key });
  expect(del.status).toBe(204);
  expect((await call(t.app, "GET", "/api/client/me", { key: trusted.key })).status).toBe(401);
});

test("self-service changes are audited with the calling device as actor", async () => {
  const user = seedUser(t.ctx);
  const { key, device } = seedDevice(t.ctx, user.id);
  const second = seedDevice(t.ctx, user.id, { withCode: true });
  const before = listAudit(t.ctx.db, { limit: 1000 }).length;
  await call(t.app, "POST", "/api/client/codes", { key });
  await call(t.app, "PUT", "/api/client/require-code", { key, body: { enabled: true } });
  await call(t.app, "DELETE", `/api/client/devices/${second.device.id}`, { key });
  const entries = listAudit(t.ctx.db, { limit: 1000 }).slice(before);
  expect(entries.map((e) => [e.action, e.actor_user_id, e.actor_device_id])).toEqual([
    ["code.issued", user.id, device.id],
    ["require_code.changed", user.id, device.id],
    ["device.removed", user.id, device.id],
  ]);
  expect(entries[0]!.details).toEqual({ issued_by_kind: "self" });
});

test("a device of another account is not_found on delete, as are unknown and malformed ids", async () => {
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  const other = seedUser(t.ctx, { studentId: "0000001" });
  const theirs = seedDevice(t.ctx, other.id);
  for (const id of [String(theirs.device.id), "999", "abc", "1.5", "-1", "99999999999999999999"]) {
    const res = await call(t.app, "DELETE", `/api/client/devices/${id}`, { key });
    expect(res.status).toBe(404);
    expect(await errorCode(res)).toBe("not_found");
  }
  expect((await call(t.app, "GET", "/api/client/me", { key: theirs.key })).status).toBe(200);
});

test("a device can remove itself", async () => {
  const user = seedUser(t.ctx);
  const { key, device } = seedDevice(t.ctx, user.id);
  expect((await call(t.app, "DELETE", `/api/client/devices/${device.id}`, { key })).status).toBe(204);
  expect((await call(t.app, "GET", "/api/client/me", { key })).status).toBe(401);
});

test("an ack clears notices only through the given time", async () => {
  const user = seedUser(t.ctx);
  const first = seedDevice(t.ctx, user.id, { withCode: true });
  t.clock.advance(1000);
  const older = seedDevice(t.ctx, user.id, { withCode: true, name: "Older" });
  t.clock.advance(1000);
  const newer = seedDevice(t.ctx, user.id, { withCode: true, name: "Newer" });
  const ack = await call(t.app, "POST", "/api/client/device-notices/ack", { key: first.key, body: { through: new Date(older.device.enrolled_at).toISOString() } });
  expect(ack.status).toBe(204);
  const { notices } = DeviceNoticesResponse.parse(await (await call(t.app, "GET", "/api/client/device-notices", { key: first.key })).json());
  expect(notices.map((n) => n.id)).toEqual([newer.device.id]);
});

test("notices appear, then clear after ack through the newest enrolled_at", async () => {
  const user = seedUser(t.ctx);
  const first = seedDevice(t.ctx, user.id, { withCode: true });
  const empty = DeviceNoticesResponse.parse(await (await call(t.app, "GET", "/api/client/device-notices", { key: first.key })).json());
  expect(empty.notices).toEqual([]);
  t.clock.advance(5000);
  const second = seedDevice(t.ctx, user.id, { name: "Unknown laptop" });
  const res = await call(t.app, "GET", "/api/client/device-notices", { key: first.key });
  const { notices } = DeviceNoticesResponse.parse(await res.json());
  expect(notices.map((n) => [n.id, n.name])).toEqual([[second.device.id, "Unknown laptop"]]);
  const ack = await call(t.app, "POST", "/api/client/device-notices/ack", { key: first.key, body: { through: notices[0]!.enrolled_at } });
  expect(ack.status).toBe(204);
  const after = DeviceNoticesResponse.parse(await (await call(t.app, "GET", "/api/client/device-notices", { key: first.key })).json());
  expect(after.notices).toEqual([]);
});

test("a device under first-day limits can still read and acknowledge notices", async () => {
  const { limited } = accountWithLimitedDevice();
  expect((await call(t.app, "GET", "/api/client/device-notices", { key: limited.key })).status).toBe(200);
  const ack = await call(t.app, "POST", "/api/client/device-notices/ack", { key: limited.key, body: { through: new Date(t.clock.now()).toISOString() } });
  expect(ack.status).toBe(204);
});

test("an admin's require-code shows enforced_by_role true even when disabled", async () => {
  const admin = seedUser(t.ctx, { role: "admin" });
  const { key } = seedDevice(t.ctx, admin.id, { withCode: true });
  const res = await call(t.app, "PUT", "/api/client/require-code", { key, body: { enabled: false } });
  expect(res.status).toBe(200);
  expect(RequireCodeResponse.parse(await res.json())).toEqual({ require_code: { enabled: false, enforced_by_role: true } });
});

test("malformed bodies are invalid_request", async () => {
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  const bad: Array<[string, string, { body?: unknown; rawBody?: string }]> = [
    ["PUT", "/api/client/require-code", { body: { enabled: "yes" } }],
    ["PUT", "/api/client/require-code", { body: {} }],
    ["PUT", "/api/client/require-code", { rawBody: "{not json" }],
    ["POST", "/api/client/device-notices/ack", { body: { through: "yesterday" } }],
    ["POST", "/api/client/device-notices/ack", { body: { through: 5 } }],
  ];
  for (const [method, path, opts] of bad) {
    const res = await call(t.app, method, path, { key, ...opts });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  }
});
