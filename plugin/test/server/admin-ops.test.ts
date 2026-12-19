import { afterEach, expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { call, seedDevice, seedUser } from "../../../service/test/support/harness";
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
  return { s, w: await pluginWindow(s, cleanups), admin, device };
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
  expect(shown).toMatchObject({ ok: true, output: { current_device_id: device.id } });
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
    expect(r).toMatchObject({ ok: true, output: { labels: {} } });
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
