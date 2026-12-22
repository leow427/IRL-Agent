import { afterEach, expect, spyOn, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AdminHardwareResponse, AdminSystemResponse, AdminUsageResponse, AlertListResponse, HARDWARE_WINDOWS, SecurityEventListResponse, SettingsResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin";
import { telemetryOf } from "../../../service/src/context";
import { recordSecurityEvent } from "../../../service/src/records/security-events";
import { call, seedDevice, seedUser } from "../../../service/test/support/harness";
import { seedBooking } from "../../../service/test/support/sharing-harness";
import { flush } from "../../../service/test/support/wait";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { BASE, CHAT, IRL, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A window signed in as Person A, an admin whose device was enrolled with a code, beside Person B's account. */
async function adminWindow() {
  const s = await pluginService(cleanups);
  const admin = seedUser(s.t.ctx, { role: "admin", displayName: "Person A", studentId: "0000009" });
  const { key, device } = seedDevice(s.t.ctx, admin.id, { withCode: true });
  await s.storage.set("device", key);
  await s.storage.set("account", { userId: admin.id, displayName: "Person A", role: "admin" });
  const w = await pluginWindow(s, cleanups);
  // The last request of the stream's opening, so none of them lands among the test's own.
  while (!s.sent.some((r) => r.path === "/api/client/device-notices")) await Bun.sleep(1);
  return { s, w, admin, device };
}

test("admin_users lists every person", async () => {
  const { w, s, admin } = await adminWindow();
  const r = await w.call("admin_users", {});
  expect(r.ok).toBe(true);
  expect(r.output.users.map((u: { id: number; role: string }) => [u.id, u.role])).toEqual([
    [s.b.user.id, "staff"],
    [admin.id, "admin"],
  ]);
});

test("admin_devices names the current device, and admin_remove_device removes any device", async () => {
  const { s, w, admin, device } = await adminWindow();
  const shown = await w.call("admin_devices", {});
  expect(shown).toMatchObject({ ok: true, output: { current_device_id: device.id, now: new Date(s.t.clock.now()).toISOString() } });
  expect(shown.output.devices.map((d: { id: number; user_display_name: string }) => [d.id, d.user_display_name])).toEqual([
    [s.b.device.id, "Person B"],
    [device.id, "Person A"],
  ]);
  expect(await w.call("admin_remove_device", { user_id: admin.id, id: s.b.device.id })).toEqual({ ok: true, output: { signed_out: false } });
  expect((await w.call("admin_devices", {})).output.devices.map((d: { id: number }) => d.id)).toEqual([device.id]);
  expect((await w.snapshot()).account).toMatchObject({ userId: admin.id });
  // The service's refusal reaches the screen in its own words, and a screen of another account changes nothing.
  expect(await w.call("admin_remove_device", { user_id: admin.id, id: 999 })).toEqual({ ok: false, code: "not_found", message: "Device not found." });
  expect(await w.call("admin_remove_device", { user_id: s.b.user.id, id: device.id })).toMatchObject({ ok: false, code: "invalid_state" });
  expect((await w.call("admin_devices", {})).output.devices).toHaveLength(1);
});

test("a refused operation carries the service's code, message and details", async () => {
  const { w, s, admin } = await adminWindow();
  const saved = await w.call("save_profile", { body: "First." });
  expect(saved.ok).toBe(true);
  const refused = await w.call("save_profile", { body: "Second.", base_digest: "0".repeat(64) });
  expect(refused).toEqual({ ok: false, code: "invalid_state", message: expect.any(String), details: { reason: "profile_changed" } });
  // A refusal without details has no such property, and the contract allows the one that has.
  expect(Object.keys(await w.call("admin_remove_device", { user_id: admin.id, id: s.b.device.id + 999 }))).toEqual(["ok", "code", "message"]);
  const failure = IRL_RPC_CONTRACT.methods.call.output.oneOf[1];
  expect(failure.properties).toHaveProperty("details", { type: "object" });
  expect(failure.required as readonly string[]).not.toContain("details");
});

test("Review Focus 5: removing the device in use signs this client out", async () => {
  const { s, w, admin, device } = await adminWindow();
  expect(await w.call("admin_remove_device", { user_id: admin.id, id: device.id })).toEqual({ ok: true, output: { signed_out: true } });
  // Signed out already when the operation answers.
  expect(await w.snapshot()).toMatchObject({ service: "signed_out", account: null });
  expect(await s.storage.get("device")).toBeUndefined();
  expect(await s.storage.get("account")).toBeUndefined();
});

test("a client too old for /api/client still lists and removes devices, without naming its own", async () => {
  const { s, w, admin, device } = await adminWindow();
  s.t.ctx.settings.set("client.min_version", "9.0.0", { kind: "system" });
  expect(await w.call("admin_devices", {})).toMatchObject({ ok: true, output: { current_device_id: null, devices: [{ id: s.b.device.id }, { id: device.id }] } });
  expect(await w.call("admin_remove_device", { user_id: admin.id, id: s.b.device.id })).toEqual({ ok: true, output: { signed_out: false } });
  expect((await w.call("admin_devices", {})).output.devices).toHaveLength(1);
});

test("a model request held when its own device is removed ends at once with account_disabled", async () => {
  const { s, w, admin, device } = await adminWindow();
  const body = { model: "irl", messages: [{ role: "user", content: "hello" }] };
  expect((await call(s.t.app, "POST", CHAT, { key: s.b.key, body })).status).toBe(200);
  const request = new Request(`${BASE}${CHAT}`, { method: "POST", body: JSON.stringify(body) });
  const event: Plugin.SessionHttpRequest = { sessionID: "ses_root", agent: "build", model: IRL, kind: "primary", request };
  const done = w.host.fireSession("http.request", event);
  while ((await w.snapshot()).hold === null) await Bun.sleep(1);
  await flush();
  expect(event.response).toBeUndefined();
  expect(await w.call("admin_remove_device", { user_id: admin.id, id: device.id })).toMatchObject({ output: { signed_out: true } });
  await done;
  expect(event.response?.status).toBe(401);
  expect((await event.response!.json()).error.code).toBe("account_disabled");
});

test("a failure to learn the own device that is not its version fails the operation, and removes nothing", async () => {
  const { s, w, admin, device } = await adminWindow();
  s.net.down.add("/api/client/me");
  expect(await w.call("admin_devices", {})).toMatchObject({ ok: false, code: "network" });
  expect(await w.call("admin_remove_device", { user_id: admin.id, id: device.id })).toMatchObject({ ok: false, code: "network" });
  s.net.down.clear();
  expect((await w.call("admin_devices", {})).output.devices).toHaveLength(2);
});

test("admin_audit passes the order, cursor and filters through", async () => {
  const { s, w, admin } = await adminWindow();
  await w.call("admin_remove_device", { user_id: admin.id, id: s.b.device.id });
  const ids = async (input: object) => {
    const r = await w.call("admin_audit", input);
    expect(r.ok).toBe(true);
    return { ids: r.output.entries.map((e: { id: number }) => e.id), actions: r.output.entries.map((e: { action: string }) => e.action), before: r.output.next_before_id };
  };
  const all = (await ids({ order: "desc" })).ids;
  expect(all.length).toBeGreaterThan(2);
  expect(all).toEqual(all.toSorted((a: number, b: number) => b - a));
  const first = await ids({ order: "desc", limit: 1 });
  expect(first).toEqual({ ids: [all[0]], actions: ["device.removed"], before: all[0] });
  expect((await ids({ order: "desc", limit: 1, before_id: first.before })).ids).toEqual([all[1]]);
  expect((await ids({ order: "desc", action: "device.removed" })).actions).toEqual(["device.removed"]);
  // `id` is the person filtered by, since `user_id` names the signed-in account.
  expect((await ids({ order: "desc", action: "device.", id: s.b.user.id })).actions).toEqual(["device.removed"]);
  expect((await ids({ order: "desc", id: 999 })).ids).toEqual([]);
});

test("admin_verify_audit answers whether the log is intact", async () => {
  const { s, w } = await adminWindow();
  const r = await w.call("admin_verify_audit", {});
  expect(r).toEqual({ ok: true, output: { ok: true, checked: expect.any(Number) } });
  s.t.ctx.db.run("DELETE FROM audit_log WHERE id = 1");
  expect(await w.call("admin_verify_audit", {})).toEqual({ ok: true, output: { ok: false, broken_at_id: 2 } });
});

/** Everything the plugin keeps or tells: its state, its events, the files of its data folder and what it logs. */
function recorder(s: Awaited<ReturnType<typeof adminWindow>>["s"], w: Awaited<ReturnType<typeof adminWindow>>["w"]) {
  const logged: unknown[] = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    const spy = spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(args));
    cleanups.push(() => spy.mockRestore());
  }
  return async () => {
    const files = readdirSync(s.dataDir, { recursive: true }).map((f) => join(s.dataDir, String(f))).filter((f) => statSync(f).isFile());
    expect(files.length).toBeGreaterThan(0);
    return JSON.stringify([await w.snapshot(), w.host.rpcEvents(), logged, files.map((f) => readFileSync(f, "utf8"))]);
  };
}

test("PA-219: adding a person sends the student ID once, and it appears in no state, event, storage or console output", async () => {
  const { s, w, admin } = await adminWindow();
  const kept = recorder(s, w);
  const before = s.sent.length;
  const person = { user_id: admin.id, display_name: "Person C", student_id: "0000001", role: "staff" };
  const added = await w.call("admin_create_user", person);
  expect(added).toMatchObject({ ok: true, output: { user: { display_name: "Person C", role: "staff", status: "active", device_count: 0 } } });
  expect(s.sent.slice(before).filter((r) => r.path.startsWith("/api/admin/")).map((r) => [r.method, r.path])).toEqual([["POST", "/api/admin/users"]]);
  // The refusals do not repeat it either.
  const again = await w.call("admin_create_user", person);
  expect(again).toEqual({ ok: false, code: "student_id_in_use", message: "An active account already has this student ID." });
  const malformed = await w.call("admin_create_user", { ...person, student_id: "0000001x" });
  expect(malformed).toEqual({ ok: false, code: "invalid_request", message: "Student ID must be 5 to 12 digits." });
  expect(JSON.stringify([added, again, malformed]) + (await kept())).not.toContain("0000001");
});

test("PA-437: a corrected student ID is sent once, and it appears in no state, event, storage or console output", async () => {
  const { s, w, admin } = await adminWindow();
  const kept = recorder(s, w);
  const change = { user_id: admin.id, id: s.b.user.id, student_id: "0000041" };
  const answers = [await w.call("admin_update_user", change)];
  expect(answers[0]).toMatchObject({ ok: true, output: { user: { id: s.b.user.id, device_count: 1 } } });
  await w.call("admin_create_user", { user_id: admin.id, display_name: "Person C", student_id: "0000042", role: "staff" });
  answers.push(await w.call("admin_update_user", { ...change, student_id: "0000042" }), await w.call("admin_update_user", { ...change, student_id: "0000041x" }));
  expect(answers.slice(1)).toEqual([
    { ok: false, code: "student_id_in_use", message: "An active account already has this student ID." },
    { ok: false, code: "invalid_request", message: "Student ID must be 5 to 12 digits." },
  ]);
  expect(JSON.stringify(answers) + (await kept())).not.toMatch(/000004[12]/);
});

test("PA-437: a service from before the change says that it cannot change a student ID", async () => {
  const { s, w, admin } = await adminWindow();
  const { app } = s.t;
  const now = app.fetch;
  // As that service does: it ignores the field, and refuses a change without another one.
  app.fetch = async (req, ...rest) => {
    if (req.method !== "PATCH") return now(req, ...rest);
    const { student_id: _, ...known } = (await req.json()) as Record<string, unknown>;
    return now(new Request(req.url, { method: "PATCH", headers: req.headers, body: JSON.stringify(known) }), ...rest);
  };
  const target = { user_id: admin.id, id: s.b.user.id };
  expect(await w.call("admin_update_user", { ...target, student_id: "0000041" })).toEqual({
    ok: false,
    code: "invalid_request",
    message: "The lab service is an earlier release, which cannot change a student ID. Nothing was changed.",
  });
  expect(await w.call("admin_update_user", { ...target, display_name: "Person D" })).toMatchObject({ ok: true });
});

test("a code is returned once, with its expiry, and kept nowhere", async () => {
  const { s, w, admin } = await adminWindow();
  const kept = recorder(s, w);
  const r = await w.call("admin_issue_code", { user_id: admin.id, id: s.b.user.id });
  expect(r).toEqual({ ok: true, output: { code: expect.any(String), expires_at: new Date(s.t.clock.now() + 600_000).toISOString() } });
  expect(await kept()).not.toContain(r.output.code);
  // It is the person's own, not the admin's.
  expect(s.t.ctx.db.all<{ user_id: number }>("SELECT user_id FROM enrollment_codes")).toEqual([{ user_id: s.b.user.id }]);
});

test("admin_update_user renames a person and changes a role", async () => {
  const { s, w, admin } = await adminWindow();
  const id = s.b.user.id;
  expect(await w.call("admin_update_user", { user_id: admin.id, id, display_name: "Person D" })).toMatchObject({ ok: true, output: { user: { id, display_name: "Person D", role: "staff", device_count: 1 } } });
  expect(await w.call("admin_update_user", { user_id: admin.id, id, role: "admin" })).toMatchObject({ ok: true, output: { user: { id, display_name: "Person D", role: "admin", device_count: 0 } } });
});

test("admin_disable_user disables the person, and every change of a person names the admin whose screen sent it", async () => {
  const { s, w, admin } = await adminWindow();
  const id = s.b.user.id;
  for (const [op, input] of [
    ["admin_create_user", { display_name: "Person C", student_id: "0000001", role: "staff" }],
    ["admin_update_user", { id, display_name: "Person D" }],
    ["admin_disable_user", { id }],
    ["admin_issue_code", { id }],
    ["admin_put_profile", { id, body: "Text.", base_digest: "0" }],
  ] as const) {
    expect([op, await w.call(op, { ...input, user_id: id })]).toMatchObject([op, { ok: false, code: "invalid_state" }]);
    // Without the admin's account it is not even tried.
    expect([op, await w.call(op, input)]).toMatchObject([op, { ok: false, code: "invalid_request" }]);
  }
  expect((await w.call("admin_users", {})).output.users.map((u: { display_name: string; status: string }) => [u.display_name, u.status])).toEqual([
    ["Person B", "active"],
    ["Person A", "active"],
  ]);
  expect(await w.call("admin_disable_user", { user_id: admin.id, id })).toMatchObject({ ok: true, output: { user: { id, status: "disabled", device_count: 0 } } });
  expect(await w.call("admin_profile", { id })).toEqual({ ok: false, code: "not_found", message: "Account not found." });
});

test("Review Focus 5: demoting oneself or one of the last two admins shows the service's refusal", async () => {
  const { s, w, admin } = await adminWindow();
  const second = seedUser(s.t.ctx, { role: "admin", displayName: "Person C", studentId: "0000008" });
  const own = { ok: false, code: "admin_minimum", message: "You cannot remove your own admin role or disable your own account." };
  const last = { ok: false, code: "admin_minimum", message: "At least two admin accounts must remain." };
  expect(await w.call("admin_update_user", { user_id: admin.id, id: admin.id, role: "staff" })).toEqual(own);
  expect(await w.call("admin_disable_user", { user_id: admin.id, id: admin.id })).toEqual(own);
  expect(await w.call("admin_update_user", { user_id: admin.id, id: second.id, role: "staff" })).toEqual(last);
  expect(await w.call("admin_disable_user", { user_id: admin.id, id: second.id })).toEqual(last);
});

test("Review Focus 3: an admin's save over a newer profile is refused with profile_changed", async () => {
  const { s, w, admin } = await adminWindow();
  // Person A, whose profile the admin screen shows, edits it meanwhile.
  const read = await w.call("admin_profile", { id: admin.id });
  expect(read).toMatchObject({ ok: true, output: { body: "", updated_by: null } });
  const edited = await w.call("save_profile", { body: "Mine." });
  const stale = { user_id: admin.id, id: admin.id, body: "The admin's.", base_digest: read.output.digest };
  expect(await w.call("admin_put_profile", stale)).toEqual({ ok: false, code: "invalid_state", message: "The profile changed since it was read.", details: { reason: "profile_changed" } });
  expect((await w.call("admin_profile", { id: admin.id })).output).toEqual(edited.output);
  // From the copy it shows, the save is the admin's, also for another person.
  expect(await w.call("admin_put_profile", { ...stale, base_digest: edited.output.digest })).toMatchObject({ ok: true, output: { body: "The admin's.", updated_by: "admin" } });
  const other = await w.call("admin_profile", { id: s.b.user.id });
  expect(await w.call("admin_put_profile", { user_id: admin.id, id: s.b.user.id, body: "For B.", base_digest: other.output.digest })).toMatchObject({ ok: true, output: { body: "For B." } });
  expect((await w.call("admin_profile", { id: s.b.user.id })).output.body).toBe("For B.");
});

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

test("Review Focus 3: ending a turn that changed hands shows the service's refusal", async () => {
  const { s, w, admin } = await adminWindow();
  expect(await w.call("admin_current_turn", {})).toMatchObject({ ok: true, output: { turn: null, now: iso(s.t.clock.now()) } });
  s.t.engine.admit(s.b.user.id);
  const read = await w.call("admin_current_turn", {});
  expect(read).toMatchObject({ ok: true, output: { turn: { holder_user_id: s.b.user.id, holder_display_name: "Person B", kind: "walk_up" } } });
  s.t.engine.release(s.b.user.id);
  expect(s.t.engine.admit(admin.id).ok).toBe(true);
  const stale = await w.call("admin_end_turn", { user_id: admin.id, turn_id: read.output.turn.id });
  expect(stale).toEqual({ ok: false, code: "invalid_state", message: "That turn is no longer current.", details: { reason: "turn_not_current" } });
  const now = await w.call("admin_current_turn", {});
  expect(now.output.turn.holder_user_id).toBe(admin.id);
  expect(await w.call("admin_end_turn", { user_id: admin.id, turn_id: now.output.turn.id })).toMatchObject({ ok: true, output: { turn: { end_reason: "admin_ended" } } });
  expect(s.t.engine.current()).toBeNull();
});

test("Review Focus 3: cancelling a booking that already ended shows the service's refusal", async () => {
  const { s, w, admin } = await adminWindow();
  const now = s.t.clock.now();
  const b = seedBooking(s.t, s.b.user.id, now + 60 * MIN, now + 120 * MIN);
  const list = async () => (await w.call("admin_bookings", { from: iso(now), to: iso(now + 180 * MIN) })).output.bookings;
  expect(await list()).toMatchObject([{ id: b.id, owner_user_id: s.b.user.id, owner: { display_name: "Person B" }, state: "scheduled" }]);
  expect(await w.call("admin_cancel_booking", { user_id: admin.id, id: b.id })).toMatchObject({ ok: true, output: { booking: { state: "cancelled", end_reason: "admin" } } });
  expect(await w.call("admin_cancel_booking", { user_id: admin.id, id: b.id })).toEqual({
    ok: false,
    code: "invalid_state",
    message: "This booking can no longer be cancelled.",
    details: { reason: "not_cancellable" },
  });
  expect(await list()).toMatchObject([{ state: "cancelled" }]);
});

test("a block reports how many bookings it cancelled", async () => {
  const { s, w, admin } = await adminWindow();
  const now = s.t.clock.now();
  const ids = [1, 2].map((h) => seedBooking(s.t, s.b.user.id, now + h * 60 * MIN, now + h * 60 * MIN + 30 * MIN).id);
  const added = await w.call("admin_add_block", { user_id: admin.id, start_at: iso(now + 60 * MIN), end_at: iso(now + 180 * MIN) });
  expect(added).toMatchObject({ ok: true, output: { cancelled_booking_ids: ids, block: { start_at: iso(now + 60 * MIN) } } });
  const id = added.output.block.id;
  expect(await w.call("admin_remove_block", { user_id: admin.id, id })).toEqual({ ok: true, output: {} });
  expect(await w.call("admin_remove_block", { user_id: admin.id, id })).toEqual({ ok: false, code: "not_found", message: "Maintenance block not found." });
  expect((await w.call("admin_maintenance", {})).output).toMatchObject({ mode: false, blocks: [{ id, removed_at: iso(now) }] });
  expect(await w.call("admin_set_maintenance_mode", { user_id: admin.id, on: true })).toMatchObject({ ok: true, output: { mode: true } });
  expect((await w.call("admin_maintenance", {})).output.mode).toBe(true);
  expect(await w.call("admin_set_maintenance_mode", { user_id: admin.id, on: false })).toMatchObject({ ok: true, output: { mode: false } });
  expect((await w.call("admin_maintenance", {})).output.mode).toBe(false);
});

test("a block starting Now uses the service's current minute", async () => {
  const { s, w, admin } = await adminWindow();
  const chosen = s.t.clock.now();
  // The question stays open past the minute it was asked in.
  s.t.clock.advance(MIN + 5000);
  const r = await w.call("admin_add_block", { user_id: admin.id, start_at: "now", end_at: iso(chosen + 60 * MIN) });
  expect(r).toMatchObject({ ok: true, output: { block: { start_at: iso(chosen + MIN) } } });
});

test("every change of the Bookings screen names the admin whose screen sent it", async () => {
  const { s, w, admin } = await adminWindow();
  const now = s.t.clock.now();
  const b = seedBooking(s.t, s.b.user.id, now + 60 * MIN, now + 120 * MIN);
  s.t.engine.admit(s.b.user.id);
  const turn_id = s.t.engine.current()!.id;
  const block = (await w.call("admin_add_block", { user_id: admin.id, start_at: iso(now + 180 * MIN), end_at: iso(now + 240 * MIN) })).output.block;
  for (const [op, input] of [
    ["admin_cancel_booking", { id: b.id }],
    ["admin_end_turn", { turn_id }],
    ["admin_set_maintenance_mode", { on: true }],
    ["admin_add_block", { start_at: "now", end_at: iso(now + 60 * MIN) }],
    ["admin_remove_block", { id: block.id }],
  ] as const) {
    expect([op, await w.call(op, { ...input, user_id: s.b.user.id })]).toMatchObject([op, { ok: false, code: "invalid_state" }]);
    expect([op, await w.call(op, input)]).toMatchObject([op, { ok: false, code: "invalid_request" }]);
  }
  expect(s.t.engine.current()?.id).toBe(turn_id);
  expect((await w.call("admin_maintenance", {})).output).toEqual({ mode: false, blocks: [block] });
});

test("admin_settings returns the catalog and this client's version", async () => {
  const { w } = await adminWindow();
  const r = await w.call("admin_settings", {});
  expect(r).toMatchObject({ ok: true, output: { client_version: "0.3.0" } });
  expect(SettingsResponse.parse(r.output).catalog.length).toBeGreaterThan(30);
});

test("admin_set_setting returns the service's constraint refusal with its id", async () => {
  const { s, w, admin } = await adminWindow();
  const set = (key: string, value: unknown) => w.call("admin_set_setting", { user_id: admin.id, key, value });
  expect(await set("booking.step_minutes", 7)).toEqual({ ok: false, code: "invalid_request", message: expect.any(String), details: { constraint: "step_divides_day" } });
  expect(await set("booking.step_minutes", 0)).toEqual({ ok: false, code: "invalid_request", message: "Invalid setting value.", details: { key: "booking.step_minutes" } });
  // A key is one part of the path, whatever it holds.
  expect(await set("../maintenance/mode", 1)).toMatchObject({ ok: false, code: "not_found" });
  expect(s.t.ctx.settings.get("booking.step_minutes")).toBe(15);
});

test("a successful admin_set_setting returns the updated catalog, and names the admin whose screen sent it", async () => {
  const { s, w, admin } = await adminWindow();
  const r = await w.call("admin_set_setting", { user_id: admin.id, key: "walk_up.booking_warning_minutes", value: [10, 2] });
  expect(SettingsResponse.parse(r.output).catalog.find((x) => x.key === "walk_up.booking_warning_minutes")!.value).toEqual([10, 2]);
  expect(await w.call("admin_set_setting", { user_id: s.b.user.id, key: "client.min_version", value: "9.0.0" })).toMatchObject({ ok: false, code: "invalid_state" });
  expect(s.t.ctx.settings.get("client.min_version")).toBeNull();
});

test("Review Focus 5: an admin whose client fell below the minimum can lower it again, and gets the lab back", async () => {
  const { s, w, admin } = await adminWindow();
  const set = (value: string | null) => w.call("admin_set_setting", { user_id: admin.id, key: "client.min_version", value });
  expect((await set("9.0.0")).ok).toBe(true);
  expect(await w.call("own_bookings", {})).toMatchObject({ ok: false, code: "client_too_old" });
  while ((await w.snapshot()).service !== "client_too_old") await Bun.sleep(1);
  expect((await w.call("admin_settings", {})).ok).toBe(true);
  // A minimum that this client still does not meet changes nothing for it.
  expect((await set("8.0.0")).ok).toBe(true);
  expect((await w.snapshot()).service).toBe("client_too_old");
  expect((await set(null)).ok).toBe(true);
  while ((await w.snapshot()).service !== "ok") await Bun.sleep(1);
  expect((await w.snapshot()).account).toMatchObject({ userId: admin.id });
});

test("admin_audit returns setting labels from the catalog, and the entries alone when it cannot be read", async () => {
  const { s, w, admin } = await adminWindow();
  await w.call("admin_set_setting", { user_id: admin.id, key: "booking.daily_cap_minutes", value: 240 });
  const r = await w.call("admin_audit", { order: "desc", limit: 1 });
  expect(r.output.entries[0]).toMatchObject({ action: "setting.changed", target_id: "booking.daily_cap_minutes" });
  expect(r.output.labels["booking.daily_cap_minutes"]).toBe("Daily booking cap");
  s.net.down.add("/api/admin/settings");
  expect(await w.call("admin_audit", { order: "desc", limit: 1 })).toEqual({ ok: true, output: { ...r.output, labels: {} } });
});

test("admin_usage passes the window and validates the answer", async () => {
  const { s, w, admin } = await adminWindow();
  seedBooking(s.t, admin.id, s.t.clock.now() - 3_600_000, s.t.clock.now(), "no_show");
  for (const days of [7, 30, 90, 365]) {
    const r = await w.call("admin_usage", { days });
    expect(r).toMatchObject({ ok: true, output: { days, people: [{ user_id: admin.id, no_shows: 1 }] } });
    expect(AdminUsageResponse.parse(r.output)).toEqual(r.output);
  }
  const before = s.sent.length;
  expect(await w.call("admin_usage", { days: 8 })).toMatchObject({ ok: false });
  expect(s.sent.slice(before)).toEqual([]);
  spyOn(s.t.app, "fetch").mockResolvedValueOnce(Response.json({ days: 7 }) as never);
  expect(await w.call("admin_usage", { days: 7 })).toMatchObject({ ok: false });
});

test("admin_hardware passes the window and validates the answer", async () => {
  const { s, w } = await adminWindow();
  await telemetryOf(s.t.ctx).sampleOnce();
  for (const window of HARDWARE_WINDOWS) {
    const r = await w.call("admin_hardware", { window });
    expect(r).toMatchObject({ ok: true, output: { window, current: { gpu_name: "Test GPU" } } });
    expect(AdminHardwareResponse.parse(r.output)).toEqual(r.output);
  }
  const before = s.sent.length;
  expect(await w.call("admin_hardware", { window: "2h" })).toMatchObject({ ok: false });
  expect(s.sent.slice(before)).toEqual([]);
  spyOn(s.t.app, "fetch").mockResolvedValueOnce(Response.json({ window: "1h" }) as never);
  expect(await w.call("admin_hardware", { window: "1h" })).toMatchObject({ ok: false });
});

test("admin_system and admin_security_events validate their answers", async () => {
  const { s, w } = await adminWindow();
  recordSecurityEvent(s.t.ctx.db, s.t.clock, "enroll_no_match", null);
  recordSecurityEvent(s.t.ctx.db, s.t.clock, "enroll_bad_code", s.b.user.id);
  const system = await w.call("admin_system", {});
  expect(system).toMatchObject({ ok: true, output: { versions: { model: "irl" }, security_events: { last_24h: 2, last_30d: 2 } } });
  expect(AdminSystemResponse.parse(system.output)).toEqual(system.output);
  const events = await w.call("admin_security_events", { limit: 1 });
  expect(events).toMatchObject({ ok: true, output: { events: [{ type: "enroll_bad_code", user_id: s.b.user.id }] } });
  expect(events.output.events).toHaveLength(1);
  expect(SecurityEventListResponse.parse(events.output)).toEqual(events.output);
  const before = s.sent.length;
  expect(await w.call("admin_security_events", { limit: 0 })).toMatchObject({ ok: false });
  expect(s.sent.slice(before)).toEqual([]);
  spyOn(s.t.app, "fetch").mockResolvedValueOnce(Response.json({ now: "today" }) as never);
  expect(await w.call("admin_system", {})).toMatchObject({ ok: false });
  spyOn(s.t.app, "fetch").mockResolvedValueOnce(Response.json({ events: [{ id: 1 }] }) as never);
  expect(await w.call("admin_security_events", { limit: 10 })).toMatchObject({ ok: false });
});

test("admin_alerts lists the alerts, and admin_ack_alerts marks them read for the admin", async () => {
  const { s, w, admin } = await adminWindow();
  s.t.ctx.db.run("INSERT INTO alerts (kind, raised_at, details) VALUES ('disk_full', ?, '{\"used_pct\":81}')", s.t.clock.now());
  const listed = await w.call("admin_alerts", {});
  expect(listed).toMatchObject({ ok: true, output: { alerts: [{ text: "The disk is 81 percent full.", acknowledged_by: null }] } });
  expect(AlertListResponse.parse(listed.output)).toEqual(listed.output);
  const ids = listed.output.alerts.map((a: { id: number }) => a.id);
  expect(await w.call("admin_ack_alerts", { user_id: s.b.user.id, ids })).toMatchObject({ ok: false, code: "invalid_state" });
  expect(await w.call("admin_ack_alerts", { user_id: admin.id, ids: [] })).toMatchObject({ ok: false });
  expect(await w.call("admin_ack_alerts", { user_id: admin.id, ids })).toEqual({ ok: true, output: { acknowledged: 1 } });
  expect((await w.call("admin_alerts", {})).output.alerts).toMatchObject([{ acknowledged_by: "Person A" }]);
});

test("a viewer's link is returned once, on this client's service address, and kept nowhere", async () => {
  const { s, w, admin } = await adminWindow();
  const kept = recorder(s, w);
  const before = s.sent.length;
  const added = await w.call("admin_create_viewer", { user_id: admin.id, name: " Person C " });
  const expires_at = new Date(s.t.clock.now() + 7 * 86_400_000).toISOString();
  expect(added).toEqual({ ok: true, output: { viewer: expect.objectContaining({ name: "Person C", browsers: 0, link_expires_at: expires_at }), link: expect.any(String), expires_at } });
  const { id } = added.output.viewer;
  const opens = async (link: string) => (await s.t.app.fetch(new Request(link))).status;
  expect(added.output.link).toStartWith(`${BASE}/dashboard/open/`);
  expect(await opens(added.output.link)).toBe(200);
  const again = await w.call("admin_issue_viewer_link", { user_id: admin.id, id });
  expect(again).toMatchObject({ ok: true, output: { viewer: { id }, expires_at } });
  expect([await opens(added.output.link), await opens(again.output.link)]).toEqual([404, 200]);
  const list = await w.call("admin_viewers", {});
  expect(list).toEqual({ ok: true, output: { viewers: [again.output.viewer], notice_is_default: true } });
  const rest = JSON.stringify(list) + (await kept());
  for (const { link } of [added.output, again.output]) expect(rest).not.toContain(link.split("/").at(-1));
  expect(s.sent.slice(before).filter((r) => r.path.startsWith("/api/admin/")).map((r) => `${r.method} ${r.path}`)).toEqual([
    "POST /api/admin/viewers",
    `POST /api/admin/viewers/${id}/link`,
    "GET /api/admin/viewers",
  ]);
  expect(await w.call("admin_remove_viewer", { user_id: admin.id, id })).toEqual({ ok: true, output: {} });
  expect(await opens(again.output.link)).toBe(404);
  // Removed by another admin meanwhile: the service's own words.
  for (const op of ["admin_issue_viewer_link", "admin_remove_viewer"]) expect(await w.call(op, { user_id: admin.id, id })).toEqual({ ok: false, code: "not_found", message: "Viewer not found." });
});

test("every change of the Viewers screen names the admin whose screen sent it", async () => {
  const { s, w, admin } = await adminWindow();
  const { id } = (await w.call("admin_create_viewer", { user_id: admin.id, name: "Person C" })).output.viewer;
  for (const [op, input] of [["admin_create_viewer", { name: "Person D" }], ["admin_issue_viewer_link", { id }], ["admin_remove_viewer", { id }]] as const) {
    expect([op, await w.call(op, { ...input, user_id: s.b.user.id })]).toMatchObject([op, { ok: false, code: "invalid_state" }]);
    expect([op, await w.call(op, input)]).toMatchObject([op, { ok: false, code: "invalid_request" }]);
  }
  expect((await w.call("admin_viewers", {})).output.viewers).toHaveLength(1);
});

test("admin_audit names a viewer, and shows the id once the viewer is removed", async () => {
  const { s, w, admin } = await adminWindow();
  const add = async () => (await w.call("admin_create_viewer", { user_id: admin.id, name: "Person C" })).output.viewer.id as number;
  const [first, second] = [await add(), await add()];
  const viewers = async () => {
    const r = await w.call("admin_audit", { action: "viewer." });
    expect(r).toMatchObject({ ok: true, output: { labels: { "booking.daily_cap_minutes": "Daily booking cap" } } });
    expect(r.output.entries.length).toBeGreaterThanOrEqual(4);
    return Object.fromEntries(Object.entries(r.output.labels).filter(([k]) => k.startsWith("viewer:")));
  };
  // Two of one name are told apart.
  expect(await viewers()).toEqual({ [`viewer:${first}`]: `Person C (viewer ${first})`, [`viewer:${second}`]: `Person C (viewer ${second})` });
  await w.call("admin_remove_viewer", { user_id: admin.id, id: first });
  expect(await viewers()).toEqual({ [`viewer:${second}`]: "Person C" });
  // The page and the settings' labels do not depend on the viewers.
  s.net.down.add("/api/admin/viewers");
  expect(await viewers()).toEqual({});
});
