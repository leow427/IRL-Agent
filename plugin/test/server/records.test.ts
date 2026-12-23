import { afterEach, expect, test } from "bun:test";
import { seedDevice, seedUser } from "../../../service/test/support/harness";
import { pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const OTHER_ACCOUNT = "The account that opened this screen is no longer signed in. Open it again.";
const SIGNED_OUT = "Sign in to IRL Agent to see your records and devices.";

test("/devices lists the account's devices with the code setting, and its changes go through the service", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const userId = s.b.user.id;
  const second = s.t.secondDevice(userId);
  const shown = await w.call("devices", {});
  expect(shown).toMatchObject({ ok: true, output: { require_code: { enabled: false, enforced_by_role: false } } });
  expect(shown.output.devices.map((d: { id: number; current: boolean }) => [d.id, d.current])).toEqual([
    [s.b.device.id, true],
    [second.device.id, false],
  ]);
  expect(await w.call("set_require_code", { user_id: userId, enabled: true })).toEqual({ ok: true, output: { require_code: { enabled: true, enforced_by_role: false } } });
  expect((await w.call("devices", {})).output.require_code.enabled).toBe(true);
  const code = await w.call("issue_code", { user_id: userId });
  expect(code).toMatchObject({ ok: true, output: { code: expect.any(String), expires_at: expect.any(String) } });
  expect(await w.call("remove_device", { user_id: userId, id: second.device.id })).toEqual({ ok: true, output: {} });
  expect((await w.call("devices", {})).output.devices.map((d: { id: number }) => d.id)).toEqual([s.b.device.id]);
  // The service's refusal reaches the screen in its own words.
  expect(await w.call("remove_device", { user_id: userId, id: 999 })).toEqual({ ok: false, code: "not_found", message: "Device not found." });
});

test("/browser reads the page's address, gets a code and signs the browsers out through the service", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const userId = s.b.user.id;
  expect(await w.call("browsers", {})).toEqual({ ok: true, output: { url: null, signed_in: 0 } });
  s.t.ctx.config.booking_site_url = "https://book.example.org";
  expect(await w.call("browser_code", { user_id: userId })).toMatchObject({ ok: true, output: { code: expect.any(String) } });
  expect(await w.call("browsers", {})).toEqual({ ok: true, output: { url: "https://book.example.org", signed_in: 0 } });
  expect(await w.call("sign_out_browsers", { user_id: userId })).toEqual({ ok: true, output: { signed_out: 0 } });
});

test("a change on /devices names the account the screen showed, and signed out nothing reaches the service", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const other = s.b.user.id + 1;
  for (const [op, input] of [
    ["remove_device", { user_id: other, id: s.b.device.id }],
    ["set_require_code", { user_id: other, enabled: true }],
    ["issue_code", { user_id: other }],
    ["browser_code", { user_id: other }],
    ["sign_out_browsers", { user_id: other }],
  ] as const) {
    expect(await w.call(op, input)).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  }
  const out = await pluginService(cleanups);
  await out.storage.remove("device");
  await out.storage.remove("account");
  const signedOut = await pluginWindow(out, cleanups);
  const before = out.sent.length;
  for (const op of ["devices", "usage", "notice", "admin_projects"]) expect(await signedOut.call(op, {})).toMatchObject({ ok: false, code: "invalid_state" });
  expect(await signedOut.call("devices", {})).toEqual({ ok: false, code: "invalid_state", message: SIGNED_OUT });
  expect(out.sent.slice(before).filter((r) => r.path.startsWith("/api/"))).toEqual([]);
});

test("/admin's Projects screen adds, renames, archives and restores through the service for an admin", async () => {
  const s = await pluginService(cleanups);
  const admin = seedUser(s.t.ctx, { role: "admin", displayName: "Person A", studentId: "0000009" });
  const { key } = seedDevice(s.t.ctx, admin.id, { withCode: true });
  await s.storage.set("device", key);
  await s.storage.set("account", { userId: admin.id, displayName: "Person A", role: "admin" });
  const w = await pluginWindow(s, cleanups);
  const added = await w.call("admin_create_project", { user_id: admin.id, name: "Robot arm" });
  expect(added).toMatchObject({ ok: true, output: { project: { name: "Robot arm", active: true } } });
  const id = added.output.project.id as number;
  expect(await w.call("admin_update_project", { user_id: admin.id, id, name: "Robot arm 2" })).toMatchObject({ ok: true, output: { project: { name: "Robot arm 2" } } });
  expect(await w.call("admin_update_project", { user_id: admin.id, id, active: false })).toMatchObject({ ok: true, output: { project: { active: false } } });
  expect(await w.call("admin_projects", {})).toEqual({ ok: true, output: { projects: [{ id, name: "Robot arm 2", active: false }] } });
  // The service decides: a duplicate name is refused in its words.
  const dup = await w.call("admin_create_project", { user_id: admin.id, name: "robot ARM 2" });
  expect(dup).toMatchObject({ ok: false });
  expect(await w.call("admin_update_project", { user_id: admin.id + 1, id, active: true })).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
});

test("removing the laptop in use signs this window out, and the next read is refused without reaching the service", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  expect(await w.call("remove_device", { user_id: s.b.user.id, id: s.b.device.id })).toEqual({ ok: true, output: {} });
  // The screen reads the list again with the removed key, which the service refuses.
  expect(await w.call("devices", {})).toMatchObject({ ok: false, code: "account_disabled" });
  while ((await w.snapshot()).account !== null) await Bun.sleep(1);
  expect((await w.snapshot()).service).toBe("signed_out");
  expect(await s.storage.get("device")).toBeUndefined();
  expect(await s.storage.get("account")).toBeUndefined();
  const before = s.sent.length;
  expect(await w.call("devices", {})).toEqual({ ok: false, code: "invalid_state", message: SIGNED_OUT });
  expect(s.sent.slice(before).filter((r) => r.path.startsWith("/api/"))).toEqual([]);
});

test("PA-117: the records operations read the stored key first, so another window's key shows and changes nothing of this account", async () => {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const c = s.t.user("Person C");
  await s.storage.set("device", c.key);
  const before = s.sent.length;
  expect(await w.call("remove_device", { user_id: s.b.user.id, id: s.b.device.id })).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  expect(await w.call("save_usage", { user_id: s.b.user.id, folder: "/nowhere" })).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  for (const op of ["devices", "usage"]) expect(await w.call(op, {})).toEqual({ ok: false, code: "invalid_state", message: SIGNED_OUT });
  const records = ["/api/client/devices", "/api/client/usage", `/api/client/devices/${s.b.device.id}`];
  expect(s.sent.slice(before).filter((r) => records.includes(r.path))).toEqual([]);
  expect(s.t.ctx.db.all<{ id: number }>("SELECT id FROM devices WHERE id = ?", s.b.device.id)).toEqual([{ id: s.b.device.id }]);
});
