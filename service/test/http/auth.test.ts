import { afterEach, beforeEach, expect, test } from "bun:test";
import { connect } from "node:net";
import { ErrorBody } from "@irl/shared";
import type { Context } from "hono";
import type { AppEnv } from "../../src/http/app";
import { requireFullRights } from "../../src/http/auth";
import { consumeCode, issueCode } from "../../src/identity/codes";
import { DEVICE_IDLE_EXPIRY_MS, FIRST_DAY_MS, insertDevice, removeDevice } from "../../src/identity/devices";
import { normalizeOneTimeCode } from "../../src/identity/tokens";
import { disableUser, updateUser } from "../../src/identity/users";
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
  t.app.post("/api/client/__probe", who);
  t.app.post("/api/admin/__probe", who);
  t.app.post("/api/device/__probe", (c) => c.json({ ok: true }));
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
  // Enrolled with a code, so only the role check refuses it.
  const { key, device } = seedDevice(t.ctx, user.id, { withCode: true });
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

test("an admin device enrolled without a code is forbidden, with the staff body (D-40)", async () => {
  const admin = seedUser(t.ctx, { role: "admin" });
  const { key } = seedDevice(t.ctx, admin.id);
  const res = await call(t.app, "GET", "/api/admin/__probe", { key });
  expect(res.status).toBe(403);
  const staffKey = seedDevice(t.ctx, seedUser(t.ctx, { studentId: "0000001" }).id).key;
  expect(await res.text()).toBe(await (await call(t.app, "GET", "/api/admin/__probe", { key: staffKey })).text());
  // It keeps staff rights.
  expect((await call(t.app, "GET", "/api/client/__probe", { key })).status).toBe(200);
});

test("promotion signs out the old devices, and a device enrolled with an admin-issued code reaches admin routes", async () => {
  const user = seedUser(t.ctx);
  const { key: oldKey } = seedDevice(t.ctx, user.id);
  const { key: oldCodeKey } = seedDevice(t.ctx, user.id, { withCode: true });
  updateUser(t.ctx, user.id, { role: "admin" }, { kind: "setup" });
  for (const key of [oldKey, oldCodeKey]) {
    const res = await call(t.app, "GET", "/api/client/__probe", { key });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(SIGN_IN_AGAIN);
  }
  const { code } = issueCode(t.ctx, user.id, { kind: "setup", userId: null }, { kind: "setup" });
  expect(consumeCode(t.ctx, user.id, normalizeOneTimeCode(code)!)).toBe(true);
  const { key, device } = insertDevice(t.ctx, { userId: user.id, name: "laptop", platform: "macos", withCode: true });
  const ok = await call(t.app, "GET", "/api/admin/__probe", { key });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ user_id: user.id, device_id: device.id });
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

/**
 * Sends a POST over a real loopback socket with Content-Length 2 and only one body byte, runs change() while the
 * body is held open, then sends the last byte and returns the status.
 */
async function heldBodyStatus(path: string, key: string, change: () => void): Promise<number> {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: t.app.fetch, idleTimeout: 0 });
  try {
    const socket = connect(server.port!, "127.0.0.1");
    let text = "";
    const reply = new Promise<string>((resolve, reject) => {
      socket.on("data", (b) => (text += b.toString()));
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
    });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    socket.write(`POST ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${key}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{`);
    // Wait until the server holds the request (or, without the fix, has already answered it), then let any
    // middleware that does not wait for the body run.
    while (server.pendingRequests === 0 && text === "") await Bun.sleep(1);
    await Bun.sleep(20);
    change();
    socket.write("}");
    return Number((await reply).split(" ")[1]);
  } finally {
    server.stop(true);
  }
}

test("a request whose body is still arriving is checked against the key after the body, not before", async () => {
  // Promotion removes the account's devices.
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id, { withCode: true });
  expect(await heldBodyStatus("/api/client/__probe", key, () => updateUser(t.ctx, user.id, { role: "admin" }, { kind: "setup" }))).toBe(401);
  // Removing the device.
  const admin = seedUser(t.ctx, { role: "admin", studentId: "0000001" });
  const { key: adminKey, device } = seedDevice(t.ctx, admin.id, { withCode: true });
  expect(await heldBodyStatus("/api/admin/__probe", adminKey, () => removeDevice(t.ctx, device.id, { kind: "setup" }))).toBe(401);
  // Disabling the account (a staff account with no student ID, since only two example IDs exist).
  const staffId = t.ctx.db.run("INSERT INTO users (display_name, role, status, created_at) VALUES ('Staff Person', 'staff', 'active', 0)").lastInsertRowid;
  const { key: staffKey } = seedDevice(t.ctx, staffId, { withCode: true });
  expect(await heldBodyStatus("/api/client/__probe", staffKey, () => disableUser(t.ctx, staffId, { kind: "setup" }))).toBe(401);
  // The same held request with no change goes through.
  const { key: other } = seedDevice(t.ctx, user.id, { withCode: true });
  expect(await heldBodyStatus("/api/client/__probe", other, () => {})).toBe(200);
});

test("API bodies over 64 KiB return request_too_large before any key check", async () => {
  const user = seedUser(t.ctx);
  const { key } = seedDevice(t.ctx, user.id);
  const sized = (n: number) => JSON.stringify({ x: "a".repeat(n - 8) });
  expect(sized(65_536)).toHaveLength(65_536);
  for (const path of ["/api/client/__probe", "/api/admin/__probe", "/api/device/__probe"]) {
    for (const opts of [{ key }, {}]) {
      for (const headers of [{}, { "content-length": "65537" }] as Array<Record<string, string>>) {
        const res = await call(t.app, "POST", path, { ...opts, rawBody: sized(65_537), headers });
        expect(res.status).toBe(413);
        expect(await res.json()).toEqual({ error: { code: "request_too_large", message: "The request body is too large." } });
      }
    }
  }
  expect((await call(t.app, "POST", "/api/client/__probe", { key, rawBody: sized(65_536) })).status).toBe(200);
  expect((await call(t.app, "POST", "/api/device/__probe", { rawBody: sized(65_536) })).status).toBe(200);
});
