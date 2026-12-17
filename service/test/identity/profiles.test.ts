import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deleteProfile, getProfile, profileDigest, putProfile, toProfileResponse } from "../../src/identity/profiles";
import { disableUser } from "../../src/identity/users";
import { ApiError } from "../../src/errors";
import { createTestContext, seedDevice, seedUser } from "../support/harness";

const TEXT = "Person A works on the drone project. MARKER-profile-5f2a";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const self = (userId: number, deviceId: number) => ({ kind: "user" as const, userId, deviceId });
const profileAudits = () =>
  t.ctx.db.all<{ target_id: string; details: string }>("SELECT target_id, details FROM audit_log WHERE action = 'profile.changed' ORDER BY id");

test("a profile is stored once per account and its digest is the SHA-256 of the body", () => {
  const a = seedUser(t.ctx, { displayName: "Person A" });
  const { device } = seedDevice(t.ctx, a.id);
  expect(getProfile(t.ctx.db, a.id)).toBeNull();
  // No row: an empty body, the digest of "", and nulls.
  expect(toProfileResponse(null)).toEqual({ body: "", digest: profileDigest(""), updated_at: null, updated_by: null, updated_by_device: null });
  putProfile(t.ctx, a.id, "first", "self", self(a.id, device.id));
  t.clock.advance(1000);
  putProfile(t.ctx, a.id, TEXT, "self", self(a.id, device.id));
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM profiles")!.n).toBe(1);
  const row = getProfile(t.ctx.db, a.id)!;
  expect(row.body).toBe(TEXT);
  expect(profileDigest(TEXT)).toBe(createHash("sha256").update(TEXT, "utf8").digest("hex"));
  // A non-ASCII body is hashed as UTF-8.
  expect(profileDigest("é")).toBe(createHash("sha256").update(Buffer.from([0xc3, 0xa9])).digest("hex"));
  expect(toProfileResponse(row)).toEqual({
    body: TEXT,
    digest: profileDigest(TEXT),
    updated_at: new Date(t.clock.now()).toISOString(),
    updated_by: "self",
    updated_by_device: "Test laptop",
  });
});

test("PA-81: a stale base_digest is refused with invalid_state profile_changed and nothing changes", () => {
  const a = seedUser(t.ctx, { displayName: "Person A" });
  const { device } = seedDevice(t.ctx, a.id);
  // The digest of "" matches an account without a row.
  putProfile(t.ctx, a.id, "one", "self", self(a.id, device.id), profileDigest(""));
  const audits = profileAudits().length;
  let err: unknown;
  try {
    putProfile(t.ctx, a.id, "two", "self", self(a.id, device.id), profileDigest(""));
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).code).toBe("invalid_state");
  expect((err as ApiError).details).toEqual({ reason: "profile_changed" });
  expect(getProfile(t.ctx.db, a.id)!.body).toBe("one");
  expect(profileAudits()).toHaveLength(audits);
  // The current digest is accepted.
  putProfile(t.ctx, a.id, "two", "self", self(a.id, device.id), profileDigest("one"));
  expect(getProfile(t.ctx.db, a.id)!.body).toBe("two");
});

test("5.7: disabling an account deletes its profile in the same transaction", () => {
  const a = seedUser(t.ctx, { displayName: "Person A" });
  const b = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  putProfile(t.ctx, a.id, TEXT, "admin", { kind: "setup" });
  putProfile(t.ctx, b.id, "Person B's text", "admin", { kind: "setup" });
  // A failing hook rolls the disable back, profile included.
  t.ctx.hooks.userDisabled.push(() => {
    throw new Error("hook failed");
  });
  expect(() => disableUser(t.ctx, a.id, { kind: "setup" })).toThrow("hook failed");
  expect(getProfile(t.ctx.db, a.id)!.body).toBe(TEXT);
  t.ctx.hooks.userDisabled.pop();
  disableUser(t.ctx, a.id, { kind: "setup" });
  expect(getProfile(t.ctx.db, a.id)).toBeNull();
  expect(getProfile(t.ctx.db, b.id)!.body).toBe("Person B's text");
  deleteProfile(t.ctx.db, b.id);
  expect(getProfile(t.ctx.db, b.id)).toBeNull();
});

test("every change is audited as profile.changed with by and no text", () => {
  const a = seedUser(t.ctx, { displayName: "Person A" });
  const admin = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001", role: "admin" });
  const { device } = seedDevice(t.ctx, a.id);
  putProfile(t.ctx, a.id, TEXT, "self", self(a.id, device.id));
  putProfile(t.ctx, a.id, `${TEXT} again`, "admin", { kind: "user", userId: admin.id, deviceId: null });
  const rows = profileAudits();
  expect(rows.map((r) => [r.target_id, JSON.parse(r.details)])).toEqual([
    [String(a.id), { by: "self" }],
    [String(a.id), { by: "admin" }],
  ]);
  const all = JSON.stringify(t.ctx.db.all("SELECT * FROM audit_log"));
  expect(all).not.toContain("MARKER-profile");
});

test("a body over 8,000 characters or with a NUL is refused by putProfile", () => {
  const a = seedUser(t.ctx, { displayName: "Person A" });
  for (const body of ["x".repeat(8001), "a\0b"]) {
    expect(() => putProfile(t.ctx, a.id, body, "admin", { kind: "setup" })).toThrow(ApiError);
  }
  expect(getProfile(t.ctx.db, a.id)).toBeNull();
  putProfile(t.ctx, a.id, "x".repeat(8000), "admin", { kind: "setup" });
  expect(getProfile(t.ctx.db, a.id)!.body).toHaveLength(8000);
});

test("migration 0004 creates the profiles table of the Data model", () => {
  const cols = t.ctx.db.all<{ name: string; type: string; notnull: number; pk: number }>("PRAGMA table_info(profiles)");
  expect(cols.map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
    ["user_id", "INTEGER", 0, 1],
    ["body", "TEXT", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
    ["updated_by_kind", "TEXT", 1, 0],
    ["updated_by_device_id", "INTEGER", 0, 0],
  ]);
  expect(t.ctx.db.all("PRAGMA foreign_key_list(profiles)")).toMatchObject([{ from: "user_id", table: "users", to: "id" }]);
  const a = seedUser(t.ctx);
  expect(() => t.ctx.db.run("INSERT INTO profiles (user_id, body, updated_at, updated_by_kind) VALUES (?, '', 0, 'setup')", a.id)).toThrow();
});
