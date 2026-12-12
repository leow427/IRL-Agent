import { afterEach, beforeEach, expect, test } from "bun:test";
import { ProfileResponse, UsageResponse } from "@irl/shared";
import { profileDigest } from "../../src/identity/profiles";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

function people() {
  const a = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const b = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  const admin = seedUser(t.ctx, { displayName: "Person C", studentId: "0000002", role: "admin" });
  return {
    a,
    b,
    admin,
    aDevice: seedDevice(t.ctx, a.id, { withCode: true, name: "Laptop A" }),
    bKey: seedDevice(t.ctx, b.id, { withCode: true, name: "Laptop B" }).key,
    adminKey: seedDevice(t.ctx, admin.id, { withCode: true }).key,
  };
}

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

async function profile(path: string, key: string): Promise<ProfileResponse> {
  const res = await call(t.app, "GET", path, { key });
  expect(res.status).toBe(200);
  return ProfileResponse.parse(await res.json());
}

test("a person reads and writes their own profile", async () => {
  const { aDevice } = people();
  const key = aDevice.key;
  expect(await profile("/api/client/profile", key)).toEqual({ body: "", digest: profileDigest(""), updated_at: null, updated_by: null, updated_by_device: null });
  const put = await call(t.app, "PUT", "/api/client/profile", { key, body: { body: "Hello from Person A.", base_digest: profileDigest("") } });
  expect(put.status).toBe(200);
  const written = ProfileResponse.parse(await put.json());
  expect(await profile("/api/client/profile", key)).toEqual(written);
  expect(written).toMatchObject({ body: "Hello from Person A.", digest: profileDigest("Hello from Person A."), updated_by: "self" });
  // A stale base digest is refused, and an edit without one overwrites.
  const stale = await call(t.app, "PUT", "/api/client/profile", { key, body: { body: "x", base_digest: profileDigest("") } });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as { error: { code: string; details: unknown } }).error).toMatchObject({ code: "invalid_state", details: { reason: "profile_changed" } });
  expect((await call(t.app, "PUT", "/api/client/profile", { key, body: { body: "" } })).status).toBe(200);
  expect((await profile("/api/client/profile", key)).body).toBe("");
});

test("an own edit names the editing device, and a removed device reads as a removed device", async () => {
  const { a, aDevice, adminKey } = people();
  const other = seedDevice(t.ctx, a.id, { withCode: true, name: "Desktop A" });
  expect((await call(t.app, "PUT", "/api/client/profile", { key: other.key, body: { body: "From the desktop." } })).status).toBe(200);
  expect((await profile("/api/client/profile", aDevice.key)).updated_by_device).toBe("Desktop A");
  expect((await call(t.app, "DELETE", `/api/client/devices/${other.device.id}`, { key: aDevice.key })).status).toBe(204);
  expect((await profile("/api/client/profile", aDevice.key)).updated_by_device).toBe("a removed device");
  // An admin's edit names no device.
  expect((await call(t.app, "PUT", `/api/admin/users/${a.id}/profile`, { key: adminKey, body: { body: "From an admin." } })).status).toBe(200);
  expect(await profile("/api/client/profile", aDevice.key)).toMatchObject({ updated_by: "admin", updated_by_device: null });
});

test("5.6: a device under first-day limits cannot edit the profile", async () => {
  const { a } = people();
  const limited = seedDevice(t.ctx, a.id, { name: "New laptop" });
  expect(limited.device.limited_until).not.toBeNull();
  const res = await call(t.app, "PUT", "/api/client/profile", { key: limited.key, body: { body: "x" } });
  expect(res.status).toBe(403);
  expect(await errorCode(res)).toBe("restricted_device");
  // It can still read it.
  expect((await profile("/api/client/profile", limited.key)).body).toBe("");
});

test("a profile over 8,000 characters or with a NUL is refused", async () => {
  const { a, aDevice, adminKey } = people();
  for (const [path, key] of [["/api/client/profile", aDevice.key], [`/api/admin/users/${a.id}/profile`, adminKey]] as const) {
    for (const body of ["x".repeat(8001), "before\u0000after"]) {
      const res = await call(t.app, "PUT", path, { key, body: { body } });
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe("invalid_request");
    }
    expect((await call(t.app, "PUT", path, { key, body: { body: "x".repeat(8000) } })).status).toBe(200);
  }
});

test("an admin reads and writes any profile, and a staff account cannot", async () => {
  const { a, b, bKey, adminKey, aDevice } = people();
  const path = `/api/admin/users/${a.id}/profile`;
  const put = await call(t.app, "PUT", path, { key: adminKey, body: { body: "Set by an admin.", base_digest: profileDigest("") } });
  expect(put.status).toBe(200);
  expect(ProfileResponse.parse(await put.json())).toMatchObject({ body: "Set by an admin.", updated_by: "admin", updated_by_device: null });
  expect(await profile(path, adminKey)).toMatchObject({ body: "Set by an admin." });
  expect((await profile("/api/client/profile", aDevice.key)).body).toBe("Set by an admin.");
  // A stale digest is refused for an admin too.
  const stale = await call(t.app, "PUT", path, { key: adminKey, body: { body: "x", base_digest: profileDigest("") } });
  expect(stale.status).toBe(409);
  for (const [method, body] of [["GET", undefined], ["PUT", { body: "x" }]] as const) {
    const res = await call(t.app, method, path, { key: bKey, body });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("forbidden");
  }
  // An unknown or disabled account reads as missing.
  expect((await call(t.app, "GET", "/api/admin/users/999/profile", { key: adminKey })).status).toBe(404);
  expect((await call(t.app, "POST", `/api/admin/users/${b.id}/disable`, { key: adminKey })).status).toBe(200);
  for (const [method, body] of [["GET", undefined], ["PUT", { body: "x" }]] as const) {
    expect((await call(t.app, method, `/api/admin/users/${b.id}/profile`, { key: adminKey, body })).status).toBe(404);
  }
  expect((await profile(path, adminKey)).body).toBe("Set by an admin.");
});

test("the usage response includes the person's profile", async () => {
  const { aDevice } = people();
  expect((await call(t.app, "PUT", "/api/client/profile", { key: aDevice.key, body: { body: "Person A's profile." } })).status).toBe(200);
  const res = await call(t.app, "GET", "/api/client/usage", { key: aDevice.key });
  expect(res.status).toBe(200);
  const usage = UsageResponse.parse(await res.json());
  expect(usage.profile).toEqual(await profile("/api/client/profile", aDevice.key));
});

test("12.3: a person cannot read another person's profile", async () => {
  const { a, aDevice, bKey } = people();
  expect((await call(t.app, "PUT", "/api/client/profile", { key: aDevice.key, body: { body: "Only Person A's." } })).status).toBe(200);
  // The client route has no id: Person B reads their own, empty profile.
  expect((await profile("/api/client/profile", bKey)).body).toBe("");
  const usage = UsageResponse.parse(await (await call(t.app, "GET", "/api/client/usage", { key: bKey })).json());
  expect(usage.profile.body).toBe("");
  // Every route that takes another account's id is under /api/admin: outside it, only the caller's own profile routes exist.
  const outside = t.app.routes.filter((r) => r.path.includes("profile") && !r.path.startsWith("/api/admin/") && r.method !== "ALL");
  // A route with a middleware is listed once per handler, hence the Set.
  expect([...new Set(outside.map((r) => `${r.method} ${r.path}`))]).toEqual(["GET /api/client/profile", "PUT /api/client/profile"]);
  for (const path of [`/api/client/profile/${a.id}`, `/api/client/users/${a.id}/profile`]) {
    expect((await call(t.app, "GET", path, { key: bKey })).status).toBe(404);
  }
  expect((await call(t.app, "GET", `/api/admin/users/${a.id}/profile`, { key: bKey })).status).toBe(403);
});
