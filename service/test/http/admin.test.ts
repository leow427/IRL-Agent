import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  AdminDeviceListResponse,
  AdminUserListResponse,
  AdminUserResponse,
  AuditListResponse,
  AuditVerifyResponse,
  CodeResponse,
  SecurityEventListResponse,
  SettingsResponse,
} from "@irl/shared";
import { recordSecurityEvent } from "../../src/records/security-events";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let admin: ReturnType<typeof seedUser>;
let adminKey: string;
let adminDeviceId: number;
beforeEach(() => {
  t = createTestContext();
  admin = seedUser(t.ctx, { role: "admin", displayName: "First Admin" });
  ({ key: adminKey, device: { id: adminDeviceId } } = seedDevice(t.ctx, admin.id, { withCode: true }));
});
afterEach(() => t.cleanup());

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
const adminRoutes = () => t.app.routes.filter((r) => r.path.startsWith("/api/admin/") && r.method !== "ALL");
// A GET request cannot carry a body.
const probeBody = (method: string) => (method === "GET" ? {} : { body: {} });

test("every /api/admin route refuses a staff device with forbidden", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001" });
  // Enrolled with a code, so the role check, not the code check, is what refuses it.
  const { key: staffKey } = seedDevice(t.ctx, staff.id, { withCode: true });
  expect(adminRoutes().length).toBeGreaterThanOrEqual(10);
  for (const r of adminRoutes()) {
    const res = await call(t.app, r.method, r.path.replace(/:\w+/g, "1"), { key: staffKey, ...probeBody(r.method) });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("forbidden");
  }
});

test("every /api/admin route refuses a missing key with account_disabled", async () => {
  for (const r of adminRoutes()) {
    const res = await call(t.app, r.method, r.path.replace(/:\w+/g, "1"), probeBody(r.method));
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe("account_disabled");
  }
});

test("creating a user never returns or logs the student ID", async () => {
  const res = await call(t.app, "POST", "/api/admin/users", { key: adminKey, body: { display_name: "New Person", student_id: "0000001", role: "staff" } });
  expect(res.status).toBe(201);
  const text = await res.text();
  const { user } = AdminUserResponse.parse(JSON.parse(text));
  expect(user).toMatchObject({ display_name: "New Person", role: "staff", status: "active", device_count: 0, disabled_at: null });
  const audit = t.ctx.db.all<{ details: string }>("SELECT details FROM audit_log WHERE action = 'user.created' AND target_id = ?", String(user.id));
  expect(audit.map((a) => JSON.parse(a.details))).toEqual([{ role: "staff" }]);
  for (const haystack of [text, t.logLines.join("\n"), JSON.stringify(audit)]) {
    expect(haystack).not.toContain("0000001");
    expect(haystack).not.toContain("hash");
  }
  const list = await call(t.app, "GET", "/api/admin/users", { key: adminKey });
  const listText = await list.text();
  expect(listText).not.toContain("0000001");
  expect(listText).not.toContain("student_id");
  expect(AdminUserListResponse.parse(JSON.parse(listText)).users.map((u) => [u.id, u.device_count])).toEqual([
    [admin.id, 1],
    [user.id, 0],
  ]);
});

test("creating an admin returns the admin role, enforced code, and audits the role", async () => {
  const res = await call(t.app, "POST", "/api/admin/users", { key: adminKey, body: { display_name: "Second Admin", student_id: "0000001", role: "admin" } });
  expect(res.status).toBe(201);
  const { user } = AdminUserResponse.parse(await res.json());
  expect(user.role).toBe("admin");
  expect(user.require_code.enforced_by_role).toBe(true);
  const audit = t.ctx.db.get<{ details: string }>("SELECT details FROM audit_log WHERE action = 'user.created' AND target_id = ?", String(user.id));
  expect(JSON.parse(audit!.details)).toEqual({ role: "admin" });
});

test("create user refusals: a taken student ID, a malformed one, and a bad body", async () => {
  const taken = await call(t.app, "POST", "/api/admin/users", { key: adminKey, body: { display_name: "Dup", student_id: "0000000", role: "staff" } });
  expect(taken.status).toBe(409);
  expect(await errorCode(taken)).toBe("student_id_in_use");
  const bad = await call(t.app, "POST", "/api/admin/users", { key: adminKey, body: { display_name: "Bad", student_id: "12ab", role: "staff" } });
  expect(bad.status).toBe(400);
  expect(await bad.text()).not.toContain("12ab");
  for (const body of [{}, { display_name: "X", student_id: "0000001", role: "owner" }, { display_name: " ", student_id: "0000001", role: "staff" }]) {
    const res = await call(t.app, "POST", "/api/admin/users", { key: adminKey, body });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  }
});

test("updating a user changes the name and role, and an empty patch is invalid", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001" });
  seedDevice(t.ctx, staff.id);
  const res = await call(t.app, "PATCH", `/api/admin/users/${staff.id}`, { key: adminKey, body: { display_name: "Renamed" } });
  expect(res.status).toBe(200);
  expect(AdminUserResponse.parse(await res.json()).user).toMatchObject({ display_name: "Renamed", device_count: 1 });
  const empty = await call(t.app, "PATCH", `/api/admin/users/${staff.id}`, { key: adminKey, body: {} });
  expect(empty.status).toBe(400);
  expect(await errorCode(empty)).toBe("invalid_request");
  const missing = await call(t.app, "PATCH", "/api/admin/users/999", { key: adminKey, body: { display_name: "X" } });
  expect(missing.status).toBe(404);
});

test("PA-437: a corrected student ID signs in, the old one does not, and neither is returned, logged or audited", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001", displayName: "Person B" });
  const { key } = seedDevice(t.ctx, staff.id);
  const enroll = (student_id: string) => call(t.app, "POST", "/api/device/enroll", { body: { student_id, device_name: "Laptop", platform: "macos" } });
  const patch = (student_id: string) => call(t.app, "PATCH", `/api/admin/users/${staff.id}`, { key: adminKey, body: { student_id } });
  const answers: string[] = [];
  const saved = await patch(" 0000002 ");
  answers.push(await saved.text());
  expect(saved.status).toBe(200);
  expect(AdminUserResponse.parse(JSON.parse(answers[0]!)).user).toMatchObject({ id: staff.id, display_name: "Person B", device_count: 1 });
  // The device stays signed in.
  expect((await call(t.app, "GET", "/api/client/me", { key })).status).toBe(200);
  expect((await enroll("0000001")).status).toBe(401);
  expect((await enroll("0000002")).status).toBe(201);
  // The first admin's own, refused in the words of adding a person.
  for (const [id, status, message] of [["0000000", 409, "An active account already has this student ID."], ["12ab9", 400, "Student ID must be 5 to 12 digits."], ["", 400, "Student ID must be 5 to 12 digits."], ["9".repeat(40), 400, "Student ID must be 5 to 12 digits."]] as const) {
    const res = await patch(id);
    const text = await res.text();
    expect([res.status, JSON.parse(text).error.message]).toEqual([status, message]);
    answers.push(text);
  }
  const audit = t.ctx.db.all<{ action: string; target_id: string; details: string }>("SELECT action, target_id, details FROM audit_log WHERE action LIKE 'user.%' AND action <> 'user.created'");
  expect(audit).toEqual([{ action: "user.student_id_changed", target_id: String(staff.id), details: '{"codes_removed":0}' }]);
  expect(JSON.stringify([answers, audit, t.logLines])).not.toMatch(/000000[012]|12ab9|99999|hash/);
});

test("promoting a user through PATCH signs out their devices", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001" });
  const { key } = seedDevice(t.ctx, staff.id, { withCode: true });
  expect((await call(t.app, "GET", "/api/client/me", { key })).status).toBe(200);
  const res = await call(t.app, "PATCH", `/api/admin/users/${staff.id}`, { key: adminKey, body: { role: "admin" } });
  expect(res.status).toBe(200);
  const { user } = AdminUserResponse.parse(await res.json());
  expect(user).toMatchObject({ role: "admin", device_count: 0, require_code: { enforced_by_role: true } });
  expect((await call(t.app, "GET", "/api/client/me", { key })).status).toBe(401);
});

test("disabling signs the account out, a second disable is a no-op, and an unknown id is not_found", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001" });
  const { key } = seedDevice(t.ctx, staff.id);
  const res = await call(t.app, "POST", `/api/admin/users/${staff.id}/disable`, { key: adminKey });
  expect(res.status).toBe(200);
  const { user } = AdminUserResponse.parse(await res.json());
  expect(user.status).toBe("disabled");
  expect(user.disabled_at).toBe(new Date(t.clock.now()).toISOString());
  expect((await call(t.app, "GET", "/api/client/me", { key })).status).toBe(401);
  const auditCount = () => t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.disabled'")!.n;
  expect(auditCount()).toBe(1);
  const again = await call(t.app, "POST", `/api/admin/users/${staff.id}/disable`, { key: adminKey });
  expect(again.status).toBe(200);
  expect(auditCount()).toBe(1);
  expect((await call(t.app, "POST", "/api/admin/users/999/disable", { key: adminKey })).status).toBe(404);
  // A disabled account cannot be changed or get a code.
  expect((await call(t.app, "PATCH", `/api/admin/users/${staff.id}`, { key: adminKey, body: { display_name: "X" } })).status).toBe(404);
  expect((await call(t.app, "POST", `/api/admin/users/${staff.id}/codes`, { key: adminKey })).status).toBe(404);
});

test("admin safeguards surface as admin_minimum over HTTP", async () => {
  const second = seedUser(t.ctx, { role: "admin", studentId: "0000001" });
  const attempts = [
    await call(t.app, "PATCH", `/api/admin/users/${admin.id}`, { key: adminKey, body: { role: "staff" } }),
    await call(t.app, "POST", `/api/admin/users/${admin.id}/disable`, { key: adminKey }),
    await call(t.app, "PATCH", `/api/admin/users/${second.id}`, { key: adminKey, body: { role: "staff" } }),
    await call(t.app, "POST", `/api/admin/users/${second.id}/disable`, { key: adminKey }),
  ];
  for (const res of attempts) {
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("admin_minimum");
  }
});

test("an admin issues a code for another account, audited as issued by an admin", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001" });
  const res = await call(t.app, "POST", `/api/admin/users/${staff.id}/codes`, { key: adminKey });
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toContain("hash");
  const { code, expires_at } = CodeResponse.parse(JSON.parse(text));
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  expect(Date.parse(expires_at)).toBe(t.clock.now() + 600_000);
  const row = t.ctx.db.get<{ issued_by_kind: string; issued_by_user_id: number }>("SELECT issued_by_kind, issued_by_user_id FROM enrollment_codes WHERE user_id = ?", staff.id);
  expect(row).toEqual({ issued_by_kind: "admin", issued_by_user_id: admin.id });
});

test("admins list every device with its account and can remove any device at once", async () => {
  const staff = seedUser(t.ctx, { studentId: "0000001", displayName: "Staff Person" });
  seedDevice(t.ctx, staff.id, { withCode: true });
  const fresh = seedDevice(t.ctx, staff.id, { name: "Fresh" });
  const res = await call(t.app, "GET", "/api/admin/devices", { key: adminKey });
  const text = await res.text();
  expect(text).not.toContain("hash");
  const { devices } = AdminDeviceListResponse.parse(JSON.parse(text));
  expect(devices.map((d) => [d.id, d.user_id, d.user_display_name])).toEqual([
    [adminDeviceId, admin.id, "First Admin"],
    [fresh.device.id - 1, staff.id, "Staff Person"],
    [fresh.device.id, staff.id, "Staff Person"],
  ]);
  expect((await call(t.app, "DELETE", `/api/admin/devices/${fresh.device.id}`, { key: adminKey })).status).toBe(204);
  expect((await call(t.app, "GET", "/api/client/me", { key: fresh.key })).status).toBe(401);
  expect((await call(t.app, "DELETE", `/api/admin/devices/${fresh.device.id}`, { key: adminKey })).status).toBe(404);
  expect((await call(t.app, "DELETE", "/api/admin/devices/abc", { key: adminKey })).status).toBe(404);
});

test("the audit list pages with after_id and limit", async () => {
  for (let i = 0; i < 4; i++) t.ctx.settings.set("enroll.window_minutes", 10 + i, { kind: "setup" });
  const all = AuditListResponse.parse(await (await call(t.app, "GET", "/api/admin/audit", { key: adminKey })).json());
  expect(all.next_after_id).toBeNull();
  const ids = all.entries.map((e) => e.id);
  expect(ids.length).toBeGreaterThanOrEqual(5);
  expect(all.entries[0]!.at).toMatch(/Z$/);
  const page1 = AuditListResponse.parse(await (await call(t.app, "GET", "/api/admin/audit?limit=2", { key: adminKey })).json());
  expect(page1.entries.map((e) => e.id)).toEqual(ids.slice(0, 2));
  expect(page1.next_after_id).toBe(ids[1]!);
  const page2 = AuditListResponse.parse(await (await call(t.app, "GET", `/api/admin/audit?limit=2&after_id=${page1.next_after_id}`, { key: adminKey })).json());
  expect(page2.entries.map((e) => e.id)).toEqual(ids.slice(2, 4));
  const last = AuditListResponse.parse(await (await call(t.app, "GET", `/api/admin/audit?limit=${ids.length - 1}&after_id=${ids[0]}`, { key: adminKey })).json());
  expect(last.next_after_id).toBeNull();
  for (const q of ["limit=0", "limit=501", "limit=abc", "after_id=-1", "limit=1.5"]) {
    const res = await call(t.app, "GET", `/api/admin/audit?${q}`, { key: adminKey });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  }
  expect((await call(t.app, "GET", "/api/admin/audit?limit=500", { key: adminKey })).status).toBe(200);
});

test("audit and security-event lists default to 100 entries", async () => {
  for (let i = 0; i < 101; i++) {
    t.ctx.settings.set("enroll.window_minutes", 10 + (i % 2), { kind: "setup" });
    recordSecurityEvent(t.ctx.db, t.clock, "enroll_no_match", null);
  }
  const audit = AuditListResponse.parse(await (await call(t.app, "GET", "/api/admin/audit", { key: adminKey })).json());
  expect(audit.entries.length).toBe(100);
  expect(audit.next_after_id).toBe(audit.entries[99]!.id);
  const events = SecurityEventListResponse.parse(await (await call(t.app, "GET", "/api/admin/security-events", { key: adminKey })).json());
  expect(events.events.length).toBe(100);
});

test("audit verify reports ok and then the broken row after tampering", async () => {
  const ok = AuditVerifyResponse.parse(await (await call(t.app, "GET", "/api/admin/audit/verify", { key: adminKey })).json());
  expect(ok.ok).toBe(true);
  expect(ok.checked).toBeGreaterThan(0);
  const first = t.ctx.db.get<{ id: number }>("SELECT MIN(id) AS id FROM audit_log")!.id;
  t.ctx.db.exec("DROP TRIGGER audit_log_no_update");
  t.ctx.db.run("UPDATE audit_log SET details = '{\"role\":\"admin\",\"x\":1}' WHERE id = ?", first);
  const broken = await call(t.app, "GET", "/api/admin/audit/verify", { key: adminKey });
  expect(broken.status).toBe(200);
  expect(AuditVerifyResponse.parse(await broken.json())).toEqual({ ok: false, broken_at_id: first });
});

test("security events are listed newest first with a limit", async () => {
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_no_match", null);
  t.clock.advance(1000);
  recordSecurityEvent(t.ctx.db, t.clock, "enroll_rate_limited", null, { scope: "service" });
  const res = await call(t.app, "GET", "/api/admin/security-events?limit=1", { key: adminKey });
  expect(res.status).toBe(200);
  const { events } = SecurityEventListResponse.parse(await res.json());
  expect(events).toEqual([{ id: events[0]!.id, at: new Date(t.clock.now()).toISOString(), type: "enroll_rate_limited", user_id: null, details: { scope: "service" } }]);
  const all = SecurityEventListResponse.parse(await (await call(t.app, "GET", "/api/admin/security-events", { key: adminKey })).json());
  expect(all.events.map((e) => e.type)).toEqual(["enroll_rate_limited", "enroll_no_match"]);
  expect((await call(t.app, "GET", "/api/admin/security-events?limit=501", { key: adminKey })).status).toBe(400);
});

test("setting changes are validated and audited", async () => {
  const before = SettingsResponse.parse(await (await call(t.app, "GET", "/api/admin/settings", { key: adminKey })).json());
  expect(before.settings["enroll.window_minutes"]).toBe(15);
  const ok = await call(t.app, "PUT", "/api/admin/settings/enroll.window_minutes", { key: adminKey, body: { value: 20 } });
  expect(ok.status).toBe(200);
  expect(SettingsResponse.parse(await ok.json()).settings["enroll.window_minutes"]).toBe(20);
  expect(t.ctx.settings.get("enroll.window_minutes")).toBe(20);
  const audit = t.ctx.db.get<{ actor_user_id: number; actor_device_id: number; details: string }>(
    "SELECT actor_user_id, actor_device_id, details FROM audit_log WHERE action = 'setting.changed'",
  );
  expect(audit).toEqual({ actor_user_id: admin.id, actor_device_id: adminDeviceId, details: JSON.stringify({ new: "20", old: "15" }) });
  for (const body of [{ value: -1 }, { value: "20" }, {}]) {
    const res = await call(t.app, "PUT", "/api/admin/settings/enroll.window_minutes", { key: adminKey, body });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  }
  for (const key of ["no.such.setting", "__proto__"]) {
    const res = await call(t.app, "PUT", `/api/admin/settings/${key}`, { key: adminKey, body: { value: 1 } });
    expect(res.status).toBe(404);
  }
  expect(t.ctx.settings.get("enroll.window_minutes")).toBe(20);
});
