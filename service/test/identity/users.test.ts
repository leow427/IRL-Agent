import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServiceContext } from "../../src/context";
import { ApiError } from "../../src/errors";
import { consumeCode, issueCode } from "../../src/identity/codes";
import { authenticateDeviceKey } from "../../src/identity/devices";
import { normalizeOneTimeCode } from "../../src/identity/tokens";
import { hashStudentId } from "../../src/identity/student-id";
import {
  codeRequired,
  countActiveAdmins,
  createUser,
  disableUser,
  findActiveUserByStudentId,
  getUser,
  listUsers,
  setRequireCode,
  updateUser,
  type UserRow,
} from "../../src/identity/users";
import { listAudit, verifyAuditChain } from "../../src/records/audit";
import type { FakeClock } from "../support/fake-clock";
import { createTestContext, seedDevice, seedUser, TEST_STUDENT_ID_KEY } from "../support/harness";
import { cleanupTestDbs } from "../support/test-db";

let ctx: ServiceContext;
let clock: FakeClock;
let logLines: string[];
const setupActor = { kind: "setup" } as const;
const as = (u: UserRow) => ({ kind: "user", userId: u.id, deviceId: null }) as const;

beforeEach(() => {
  ({ ctx, clock, logLines } = createTestContext());
});
afterEach(cleanupTestDbs);

// Only 0000000 and 0000001 may appear as example IDs, so a third account gets no ID.
const thirdAdmin = () =>
  ctx.db.run("INSERT INTO users (display_name, role, status, created_at) VALUES ('Third Admin', 'admin', 'active', ?)", clock.now());

const dbPath = () => join(ctx.config.data_dir, "test.db");

function apiError(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("expected an ApiError");
}

test("the test context carries the fixed student ID key", () => {
  expect(ctx.studentIdKey).toEqual(TEST_STUDENT_ID_KEY);
  expect(ctx.studentIdKey.length).toBe(32);
});

test("the database never holds the student ID", () => {
  createUser(ctx, { displayName: "Test Person", studentId: "0000001", role: "staff" }, setupActor);
  ctx.db.checkpoint();
  expect(readFileSync(dbPath()).includes(Buffer.from("0000001"))).toBe(false);
  expect(ctx.db.get<{ student_id_hash: string }>("SELECT student_id_hash FROM users")!.student_id_hash).toBe(
    hashStudentId(ctx.studentIdKey, "0000001"),
  );
});

test("createUser trims and stores the account, audits user.created without the ID, and returns no hash", () => {
  const u = createUser(ctx, { displayName: "  Test Person ", studentId: " 0000001\n", role: "admin" }, setupActor);
  expect(u).toEqual({
    id: u.id,
    display_name: "Test Person",
    role: "admin",
    status: "active",
    require_code: false,
    created_at: clock.now(),
    disabled_at: null,
  });
  expect(getUser(ctx.db, u.id)).toEqual(u);
  const audit = listAudit(ctx.db, { limit: 10 });
  expect(audit.map((e) => [e.action, e.actor_kind, e.target_kind, e.target_id, e.details])).toEqual([
    ["user.created", "setup", "user", String(u.id), { role: "admin" }],
  ]);
  const hash = hashStudentId(ctx.studentIdKey, "0000001");
  for (const text of [JSON.stringify(audit), logLines.join("\n")]) {
    expect(text).not.toContain("0000001");
    expect(text).not.toContain(hash);
  }
});

test("createUser refuses a bad display name or student ID with invalid_request and stores nothing", () => {
  for (const [displayName, studentId] of [
    ["", "0000000"],
    ["   ", "0000000"],
    ["x".repeat(81), "0000000"],
    ["Test Person", "00x0000"],
    ["Test Person", "0000"],
  ]) {
    const err = apiError(() => createUser(ctx, { displayName: displayName!, studentId: studentId!, role: "staff" }, setupActor));
    expect(err.code).toBe("invalid_request");
    expect(err.publicMessage).not.toContain(studentId!);
  }
  expect(createUser(ctx, { displayName: "x".repeat(80), studentId: "0000000", role: "staff" }, setupActor).display_name).toHaveLength(80);
  expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users")!.n).toBe(1);
});

test("a second active account with the same ID is refused with student_id_in_use", () => {
  const first = createUser(ctx, { displayName: "Test Person", studentId: "0000000", role: "staff" }, setupActor);
  const err = apiError(() => createUser(ctx, { displayName: "Other Person", studentId: " 0000000 ", role: "admin" }, setupActor));
  expect(err.code).toBe("student_id_in_use");
  expect(err.publicMessage).not.toContain("0000000");
  expect(listUsers(ctx.db).map((u) => u.id)).toEqual([first.id]);
  // Once the first account is disabled the ID is free again.
  disableUser(ctx, first.id, setupActor);
  expect(createUser(ctx, { displayName: "Test Person", studentId: "0000000", role: "staff" }, setupActor).status).toBe("active");
});

test("findActiveUserByStudentId matches the keyed hash of an active account only", () => {
  const u = seedUser(ctx, { studentId: "0000000" });
  expect(findActiveUserByStudentId(ctx, "0000000")).toEqual(u);
  expect(findActiveUserByStudentId(ctx, "0000001")).toBeNull();
  disableUser(ctx, u.id, setupActor);
  expect(findActiveUserByStudentId(ctx, "0000000")).toBeNull();
});

test("getUser returns null for an unknown id", () => {
  expect(getUser(ctx.db, 42)).toBeNull();
});

test("listUsers includes disabled accounts and counts devices", () => {
  const a = seedUser(ctx, { studentId: "0000000" });
  const b = seedUser(ctx, { studentId: "0000001", displayName: "Other Person" });
  const now = clock.now();
  for (const k of ["k1", "k2"]) {
    ctx.db.run(
      `INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at)
       VALUES (?, ?, 'laptop', 'macos', ?, ?, 0, ?)`,
      a.id, k, now, now, now,
    );
  }
  disableUser(ctx, b.id, setupActor);
  expect(listUsers(ctx.db).map((u) => [u.id, u.status, u.device_count])).toEqual([
    [a.id, "active", 2],
    [b.id, "disabled", 0],
  ]);
  expect(JSON.stringify(listUsers(ctx.db))).not.toContain("hash");
});

test("PA-437: a new student ID ends the account's unused codes only, and the same ID again changes nothing", () => {
  const [u, other] = [seedUser(ctx, { studentId: "0000000" }), seedUser(ctx, { studentId: "0000001" })];
  for (const x of [u, other]) issueCode(ctx, x.id, { kind: "setup", userId: null }, setupActor);
  const codes = () => ctx.db.all<{ user_id: number }>("SELECT user_id FROM enrollment_codes WHERE used_at IS NULL").map((c) => c.user_id);
  const audit = () => ctx.db.all<{ action: string; details: string }>("SELECT action, details FROM audit_log WHERE action LIKE 'user.%' AND action <> 'user.created'").map((e) => `${e.action} ${e.details}`);
  updateUser(ctx, u.id, { studentId: "0000000" }, setupActor);
  expect([codes(), audit()]).toEqual([[u.id, other.id], ["user.updated {}"]]);
  // A refusal changes nothing, the new name included.
  expect(apiError(() => updateUser(ctx, u.id, { displayName: "Changed", studentId: "0000001" }, setupActor)).code).toBe("student_id_in_use");
  expect([codes(), getUser(ctx.db, u.id)]).toEqual([[u.id, other.id], u]);
  updateUser(ctx, u.id, { displayName: "Changed", studentId: "0000002" }, setupActor);
  expect(codes()).toEqual([other.id]);
  expect(audit().slice(1)).toEqual(['user.updated {"name_changed":true}', 'user.student_id_changed {"codes_removed":1}']);
  expect(findActiveUserByStudentId(ctx, "0000000")).toBeNull();
  expect(findActiveUserByStudentId(ctx, "0000002")?.id).toBe(u.id);
  // The ID of a disabled account is free, and a disabled account takes none.
  disableUser(ctx, other.id, setupActor);
  updateUser(ctx, u.id, { studentId: "0000001" }, setupActor);
  expect(apiError(() => updateUser(ctx, other.id, { studentId: "0000003" }, setupActor)).code).toBe("not_found");
});

test("updateUser changes the name and role and audits without the name", () => {
  const u = seedUser(ctx);
  const updated = updateUser(ctx, u.id, { displayName: " Renamed Person ", role: "admin" }, setupActor);
  expect(updated).toEqual({ ...u, display_name: "Renamed Person", role: "admin" });
  const e = listAudit(ctx.db, { limit: 10 }).at(-1)!;
  expect([e.action, e.target_id, e.details]).toEqual(["user.updated", String(u.id), { name_changed: true, old_role: "staff", new_role: "admin", devices_removed: 0, codes_removed: 0 }]);
  expect(JSON.stringify(e)).not.toContain("Renamed");
  expect(apiError(() => updateUser(ctx, u.id, { displayName: " " }, setupActor)).code).toBe("invalid_request");
  expect(apiError(() => updateUser(ctx, 999, { role: "staff" }, setupActor)).code).toBe("not_found");
});

test("promotion to admin removes the account's devices and unused codes, and audits the counts", () => {
  const u = seedUser(ctx, { studentId: "0000001" });
  const keep = seedUser(ctx, { studentId: "0000000", displayName: "Other Person" });
  const a = seedDevice(ctx, u.id).key;
  const b = seedDevice(ctx, u.id, { withCode: true }).key;
  const kept = seedDevice(ctx, keep.id).key;
  const spent = issueCode(ctx, u.id, { kind: "setup", userId: null }, setupActor);
  consumeCode(ctx, u.id, normalizeOneTimeCode(spent.code)!);
  const unused = issueCode(ctx, u.id, { kind: "self", userId: u.id }, as(u));
  const keptCode = issueCode(ctx, keep.id, { kind: "setup", userId: null }, setupActor);
  updateUser(ctx, u.id, { role: "admin" }, setupActor);
  expect(authenticateDeviceKey(ctx, a)).toBeNull();
  expect(authenticateDeviceKey(ctx, b)).toBeNull();
  expect(consumeCode(ctx, u.id, normalizeOneTimeCode(unused.code)!)).toBe(false);
  // The spent code stays as a record, and the other account is untouched.
  expect(ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM enrollment_codes WHERE user_id = ?", u.id)!.n).toBe(1);
  expect(authenticateDeviceKey(ctx, kept)).not.toBeNull();
  expect(consumeCode(ctx, keep.id, normalizeOneTimeCode(keptCode.code)!)).toBe(true);
  const e = listAudit(ctx.db, { limit: 100 }).at(-1)!;
  expect([e.action, e.details]).toEqual(["user.updated", { old_role: "staff", new_role: "admin", devices_removed: 2, codes_removed: 1 }]);
  expect(verifyAuditChain(ctx.db).ok).toBe(true);
});

test("demotion and renames remove no device or code", () => {
  const admin = seedUser(ctx, { role: "admin", studentId: "0000001" });
  const staff = seedUser(ctx, { studentId: "0000000", displayName: "Other Person" });
  const keys = [seedDevice(ctx, admin.id, { withCode: true }).key, seedDevice(ctx, staff.id).key];
  const codes = [admin, staff].map((x) => [x.id, issueCode(ctx, x.id, { kind: "setup", userId: null }, setupActor).code] as const);
  // An admin renamed, with the role restated, is not a promotion.
  updateUser(ctx, admin.id, { displayName: "Renamed Admin", role: "admin" }, setupActor);
  for (const k of keys) expect(authenticateDeviceKey(ctx, k)).not.toBeNull();
  updateUser(ctx, admin.id, { role: "staff" }, setupActor);
  expect(listAudit(ctx.db, { limit: 100 }).at(-1)!.details).toEqual({ old_role: "admin", new_role: "staff" });
  updateUser(ctx, staff.id, { displayName: "Renamed Person" }, setupActor);
  updateUser(ctx, staff.id, { role: "staff" }, setupActor);
  for (const k of keys) expect(authenticateDeviceKey(ctx, k)).not.toBeNull();
  for (const [id, code] of codes) expect(consumeCode(ctx, id, normalizeOneTimeCode(code)!)).toBe(true);
});

test("with two admins, demoting or disabling one is refused with admin_minimum", () => {
  const a = seedUser(ctx, { role: "admin", studentId: "0000000" });
  const b = seedUser(ctx, { role: "admin", studentId: "0000001" });
  expect(countActiveAdmins(ctx.db)).toBe(2);
  const auditBefore = listAudit(ctx.db, { limit: 100 }).length;
  expect(apiError(() => updateUser(ctx, b.id, { role: "staff" }, as(a))).code).toBe("admin_minimum");
  expect(apiError(() => disableUser(ctx, b.id, as(a))).code).toBe("admin_minimum");
  expect(apiError(() => disableUser(ctx, b.id, setupActor)).code).toBe("admin_minimum");
  expect([getUser(ctx.db, b.id)!.role, getUser(ctx.db, b.id)!.status]).toEqual(["admin", "active"]);
  expect(listAudit(ctx.db, { limit: 100 })).toHaveLength(auditBefore);
  // Renaming an admin is not a safeguard change.
  expect(updateUser(ctx, b.id, { displayName: "Other Person", role: "admin" }, as(a)).display_name).toBe("Other Person");
  // With a third admin, one can go.
  thirdAdmin();
  expect(updateUser(ctx, b.id, { role: "staff" }, as(a)).role).toBe("staff");
  expect(apiError(() => disableUser(ctx, a.id, setupActor)).code).toBe("admin_minimum");
});

test("with two admins, changes to a staff account are not admin safeguard changes", () => {
  const a = seedUser(ctx, { role: "admin", studentId: "0000000" });
  thirdAdmin();
  const s = seedUser(ctx, { studentId: "0000001" });
  expect(countActiveAdmins(ctx.db)).toBe(2);
  expect(updateUser(ctx, s.id, { displayName: "Renamed Person" }, as(a)).display_name).toBe("Renamed Person");
  expect(updateUser(ctx, s.id, { role: "staff" }, as(a)).role).toBe("staff");
  expect(disableUser(ctx, s.id, as(a)).status).toBe("disabled");
  expect(countActiveAdmins(ctx.db)).toBe(2);
});

test("an admin cannot remove their own admin role or disable themselves", () => {
  const a = seedUser(ctx, { role: "admin", studentId: "0000000" });
  seedUser(ctx, { role: "admin", studentId: "0000001" });
  thirdAdmin();
  expect(apiError(() => updateUser(ctx, a.id, { role: "staff" }, as(a))).code).toBe("admin_minimum");
  expect(apiError(() => disableUser(ctx, a.id, as(a))).code).toBe("admin_minimum");
  // Their own name is fine.
  expect(updateUser(ctx, a.id, { displayName: "New Name" }, as(a)).display_name).toBe("New Name");
});

test("a sole admin can be demoted by setup, since the two-admin floor applies only once two exist", () => {
  const a = seedUser(ctx, { role: "admin" });
  expect(updateUser(ctx, a.id, { role: "staff" }, setupActor).role).toBe("staff");
});

test("disable nulls the hash, deletes devices and codes, runs userDisabled hooks and audits", () => {
  const u = seedUser(ctx, { studentId: "0000001" });
  const keep = seedUser(ctx, { studentId: "0000000", displayName: "Other Person" });
  const now = clock.now();
  const addDevice = (userId: number, k: string) =>
    ctx.db.run(
      `INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, notices_seen_at)
       VALUES (?, ?, 'laptop', 'macos', ?, ?, 0, ?)`,
      userId, k, now, now, now,
    );
  addDevice(u.id, "a1");
  addDevice(u.id, "a2");
  addDevice(keep.id, "b1");
  issueCode(ctx, u.id, { kind: "setup", userId: null }, setupActor);
  ctx.db.run("UPDATE enrollment_codes SET used_at = ? WHERE user_id = ?", now, u.id); // a spent code stays as a record
  issueCode(ctx, u.id, { kind: "setup", userId: null }, setupActor);
  issueCode(ctx, keep.id, { kind: "setup", userId: null }, setupActor);
  const seen: number[] = [];
  ctx.hooks.userDisabled.push((id) => seen.push(id), (id) => seen.push(id * 10));
  const hash = hashStudentId(ctx.studentIdKey, "0000001");

  clock.advance(5000);
  const d = disableUser(ctx, u.id, as(keep));
  expect(d).toEqual({ ...u, status: "disabled", disabled_at: clock.now() });
  expect(ctx.db.get("SELECT student_id_hash FROM users WHERE id = ?", u.id)).toEqual({ student_id_hash: null });
  expect(ctx.db.all<{ user_id: number }>("SELECT user_id FROM devices").map((r) => r.user_id)).toEqual([keep.id]);
  expect(ctx.db.all<{ user_id: number; used_at: number | null }>("SELECT user_id, used_at FROM enrollment_codes ORDER BY id")).toEqual([
    { user_id: u.id, used_at: now },
    { user_id: keep.id, used_at: null },
  ]);
  expect(seen).toEqual([u.id, u.id * 10]);
  const e = listAudit(ctx.db, { limit: 100 }).at(-1)!;
  expect([e.action, e.actor_user_id, e.target_kind, e.target_id, e.details]).toEqual(["user.disabled", keep.id, "user", String(u.id), {}]);
  expect(verifyAuditChain(ctx.db).ok).toBe(true);
  // The hash is gone from the file, not just from the row.
  ctx.db.checkpoint();
  expect(readFileSync(dbPath()).includes(Buffer.from(hash))).toBe(false);
  // Disabling again changes nothing and runs no hook.
  expect(disableUser(ctx, u.id, as(keep))).toEqual(d);
  expect(seen).toHaveLength(2);
  expect(apiError(() => disableUser(ctx, 999, setupActor)).code).toBe("not_found");
});

test("a hook that throws rolls the disable back", () => {
  const u = seedUser(ctx);
  ctx.hooks.userDisabled.push(() => {
    throw new Error("hook failed");
  });
  expect(() => disableUser(ctx, u.id, setupActor)).toThrow("hook failed");
  expect(getUser(ctx.db, u.id)!.status).toBe("active");
  expect(findActiveUserByStudentId(ctx, "0000000")).toEqual(u);
});

test("a disabled account cannot be updated or changed", () => {
  const u = seedUser(ctx);
  disableUser(ctx, u.id, setupActor);
  expect(apiError(() => updateUser(ctx, u.id, { role: "admin" }, setupActor)).code).toBe("not_found");
  expect(apiError(() => setRequireCode(ctx, u.id, true, setupActor)).code).toBe("not_found");
});

test("setRequireCode stores the flag and audits require_code.changed", () => {
  const u = seedUser(ctx);
  expect(setRequireCode(ctx, u.id, true, as(u)).require_code).toBe(true);
  expect(getUser(ctx.db, u.id)!.require_code).toBe(true);
  expect(setRequireCode(ctx, u.id, false, as(u)).require_code).toBe(false);
  expect(listAudit(ctx.db, { limit: 10 }).slice(1).map((e) => [e.action, e.actor_user_id, e.target_id, e.details])).toEqual([
    ["require_code.changed", u.id, String(u.id), { enabled: true }],
    ["require_code.changed", u.id, String(u.id), { enabled: false }],
  ]);
});

test("codeRequired is true for every admin regardless of require_code", () => {
  const staff = seedUser(ctx, { studentId: "0000000" });
  const admin = seedUser(ctx, { role: "admin", studentId: "0000001" });
  expect(codeRequired(staff)).toBe(false);
  expect(codeRequired(setRequireCode(ctx, staff.id, true, setupActor))).toBe(true);
  expect(codeRequired(admin)).toBe(true);
  expect(admin.require_code).toBe(false);
});

test("countActiveAdmins ignores staff and disabled admins", () => {
  seedUser(ctx, { studentId: "0000000" });
  const a = seedUser(ctx, { role: "admin", studentId: "0000001" });
  expect(countActiveAdmins(ctx.db)).toBe(1);
  disableUser(ctx, a.id, setupActor);
  expect(countActiveAdmins(ctx.db)).toBe(0);
});

test("seedUser defaults to a staff account with student ID 0000000 and can turn on the code", () => {
  const u = seedUser(ctx, { requireCode: true });
  expect([u.role, u.require_code]).toEqual(["staff", true]);
  expect(findActiveUserByStudentId(ctx, "0000000")?.id).toBe(u.id);
});

test("a code that an admin issued for someone else ends with that admin's rights", () => {
  const [a, b, c] = [seedUser(ctx, { role: "admin" }), seedUser(ctx, { role: "admin", studentId: "0000001" }), seedUser(ctx, { studentId: "0000002" })];
  thirdAdmin();
  thirdAdmin();
  const issue = (kind: "admin" | "self", by: UserRow, forId: number) => normalizeOneTimeCode(issueCode(ctx, forId, { kind, userId: by.id }, as(by)).code)!;
  const [byDisabled, byDemoted, byOther, own] = [issue("admin", a, c.id), issue("admin", b, c.id), issue("self", c, c.id), issue("self", b, b.id)];
  disableUser(ctx, a.id, setupActor);
  expect(consumeCode(ctx, c.id, byDisabled)).toBe(false);
  updateUser(ctx, b.id, { displayName: "Another Name" }, setupActor);
  expect(ctx.db.all("SELECT issued_by_user_id AS id FROM enrollment_codes ORDER BY rowid")).toEqual([{ id: b.id }, { id: c.id }, { id: b.id }]);
  updateUser(ctx, b.id, { role: "staff" }, setupActor);
  expect(consumeCode(ctx, c.id, byDemoted)).toBe(false);
  // Staff may issue codes for their own account.
  expect([consumeCode(ctx, c.id, byOther), consumeCode(ctx, b.id, own)]).toEqual([true, true]);
});
