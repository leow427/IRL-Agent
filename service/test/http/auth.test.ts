import { afterEach, beforeEach, expect, test } from "bun:test";
import { ErrorBody } from "@irl/shared";
import type { Context } from "hono";
import type { AppEnv } from "../../src/http/app";
import { requireFullRights } from "../../src/http/auth";
import { DEVICE_IDLE_EXPIRY_MS, FIRST_DAY_MS } from "../../src/identity/devices";
import { disableUser } from "../../src/identity/users";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
  // Probe routes behind the guards that createApp mounts on each group.
  const who = (c: Context<AppEnv>) => c.json({ user_id: c.var.user.id, device_id: c.var.device.id });
  t.app.get("/api/client/__probe", who);
  t.app.get("/api/client/__full", requireFullRights, who);
  t.app.get("/api/admin/__probe", who);
  t.app.get("/v1/__probe", who);
});
afterEach(() => t.cleanup());

const SIGN_IN_AGAIN = { error: { code: "account_disabled", message: "Sign in again on this device." } };

test("a valid key reaches the route with its user and device", async () => {
  const user = seedUser(t.ctx);
  const { key, device } = seedDevice(t.ctx, user.id);
  for (const path of ["/api/client/__probe", "/v1/__probe"]) {
    const res = await call(t.app, "GET", path, { key });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user_id: user.id, device_id: device.id });
  }
});

test("missing, malformed and unknown keys all return account_disabled 401", async () => {
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  const attempts: Array<Record<string, string>> = [
    {},
    { authorization: "" },
    { authorization: key },
    { authorization: `bearer ${key}` },
    { authorization: `Basic ${key}` },
    { authorization: `Bearer ${key.slice(5)}` },
    { authorization: `Bearer ${key}x` },
    { authorization: `Bearer irld_${"A".repeat(43)}` },
  ];
  for (const path of ["/api/client/__probe", "/api/admin/__probe", "/v1/__probe"]) {
    for (const headers of attempts) {
      const res = await call(t.app, "GET", path, { headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(SIGN_IN_AGAIN);
    }
  }
});

test("expired keys and disabled accounts return the same body", async () => {
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  const other = seedUser(t.ctx, { studentId: "0000001" });
  const { key: otherKey } = seedDevice(t.ctx, other.id);
  disableUser(t.ctx, other.id, { kind: "setup" });
  const disabled = await call(t.app, "GET", "/api/client/__probe", { key: otherKey });
  t.clock.advance(DEVICE_IDLE_EXPIRY_MS);
  const expired = await call(t.app, "GET", "/api/client/__probe", { key });
  for (const res of [disabled, expired]) {
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(SIGN_IN_AGAIN);
  }
});

test("an unknown route under a guarded group still needs a key", async () => {
  const res = await call(t.app, "GET", "/api/client/nope");
  expect(res.status).toBe(401);
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  expect((await call(t.app, "GET", "/api/client/nope", { key })).status).toBe(404);
});

test("a staff device on an admin route returns forbidden 403", async () => {
  // The admin is seeded first, so a key that resolved to the wrong account would pass.
  const admin = seedUser(t.ctx, { role: "admin" });
  seedDevice(t.ctx, admin.id, { withCode: true });
  const user = seedUser(t.ctx, { studentId: "0000001" });
  const { key, device } = seedDevice(t.ctx, user.id);
  const own = await call(t.app, "GET", "/api/client/__probe", { key });
  expect(await own.json()).toEqual({ user_id: user.id, device_id: device.id });
  const res = await call(t.app, "GET", "/api/admin/__probe", { key });
  expect(res.status).toBe(403);
  expect(ErrorBody.parse(await res.json()).error.code).toBe("forbidden");
});

test("an admin device reaches an admin route", async () => {
  const admin = seedUser(t.ctx, { role: "admin" });
  const { key, device } = seedDevice(t.ctx, admin.id, { withCode: true });
  const res = await call(t.app, "GET", "/api/admin/__probe", { key });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ user_id: admin.id, device_id: device.id });
});

test("a device under first-day limits gets restricted_device 403 until 24 hours pass", async () => {
  const user = seedUser(t.ctx);
  const { key: fullKey } = seedDevice(t.ctx, user.id);
  const { key } = seedDevice(t.ctx, user.id);
  expect((await call(t.app, "GET", "/api/client/__full", { key: fullKey })).status).toBe(200);
  const res = await call(t.app, "GET", "/api/client/__full", { key });
  expect(res.status).toBe(403);
  expect(ErrorBody.parse(await res.json()).error.code).toBe("restricted_device");
  // The limits touch only routes that ask for full rights.
  expect((await call(t.app, "GET", "/api/client/__probe", { key })).status).toBe(200);
  t.clock.advance(FIRST_DAY_MS);
  expect((await call(t.app, "GET", "/api/client/__full", { key })).status).toBe(200);
});

test("the key never reaches a log line", async () => {
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  await call(t.app, "GET", "/api/client/__probe", { key });
  await call(t.app, "GET", "/api/client/__probe", { key: key + "x" });
  const logs = t.logLines.join("\n");
  expect(logs).not.toContain(key.slice(5));
});
