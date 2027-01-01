import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createReport, reportsOf } from "../../../service/src/records/reports";
import { seedDevice, seedUser } from "../../../service/test/support/harness";
import { type PluginService, pluginService, pluginWindow } from "../support/plugin";
import { TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
const REPORTS = "/api/client/reports";
const posts = (s: PluginService) => s.sent.filter((r) => r.path === REPORTS).length;

test("/report shows the versions, the system and the recorded failures, and stores what was shown", async () => {
  const s = await pluginService(cleanups);
  appendFileSync(join(s.dataDir, "failures.log"), "2026-12-01T10:00:00.000Z GET /api/client/status ECONNREFUSED\n");
  const w = await pluginWindow(s, cleanups, { env: { TERM_PROGRAM: "ghostty" } });
  const { details, contact } = (await w.call("report_details", {})).output;
  expect(contact).toBeNull();
  for (const part of [`IRL Agent ${TEST_CLIENT_VERSION}`, "macOS", "ghostty", "Lab service: ", "GET /api/client/status ECONNREFUSED"]) expect(details).toContain(part);
  // Neither the key nor a name or a folder of the person.
  for (const secret of [s.b.key, "Person B", s.dataDir, "/work/project", "laptop"]) expect(details).not.toContain(secret);
  expect(posts(s)).toBe(0);
  expect(await w.call("send_report", { user_id: s.b.user.id, text: "The screen stayed empty.", details })).toEqual({ ok: true, output: {} });
  expect(reportsOf(s.t.ctx.db, s.b.user.id)).toMatchObject([{ text: "The screen stayed empty.", details, done_at: null }]);
  expect((await w.call("usage", {})).output.reports).toMatchObject([{ text: "The screen stayed empty." }]);
});

test("a report names the account that wrote it, and signed out the contact of the last sign-in is still shown", async () => {
  const s = await pluginService(cleanups);
  s.t.ctx.settings.set("support.contact", "Person C at the front desk", { kind: "setup" });
  const w = await pluginWindow(s, cleanups);
  for (let i = 0; i < 200 && (await s.storage.get("support_contact")) === undefined; i++) await Bun.sleep(5);
  expect(await w.call("send_report", { user_id: s.b.user.id + 1, text: "x", details: "" })).toMatchObject({ ok: false, code: "invalid_state" });
  s.net.down.add(REPORTS);
  expect(await w.call("send_report", { user_id: s.b.user.id, text: "x", details: "" })).toMatchObject({ ok: false, code: "network" });
  await s.storage.remove("device");
  await s.storage.remove("account");
  const out = await pluginWindow(s, cleanups);
  const before = posts(s);
  expect((await out.call("report_details", {})).output.contact).toBe("Person C at the front desk");
  expect(await out.call("send_report", { text: "x", details: "" })).toEqual({ ok: false, code: "invalid_state", message: "Sign in to IRL Agent to send a report." });
  expect(posts(s)).toBe(before);
});

test("an admin reads the reports, marks one done and deletes it", async () => {
  const s = await pluginService(cleanups);
  createReport(s.t.ctx, s.b.user.id, { text: "The screen stayed empty.", details: "" });
  const admin = seedUser(s.t.ctx, { role: "admin", displayName: "Person A", studentId: "0000009" });
  await s.storage.set("device", seedDevice(s.t.ctx, admin.id, { withCode: true }).key);
  await s.storage.set("account", { userId: admin.id, displayName: "Person A", role: "admin" });
  const w = await pluginWindow(s, cleanups);
  const list = async () => (await w.call("admin_reports", {})).output.reports;
  const [{ id }] = await list();
  expect(await list()).toMatchObject([{ display_name: "Person B", text: "The screen stayed empty.", done_at: null }]);
  expect(await w.call("admin_set_report", { user_id: admin.id, id, done: true })).toEqual({ ok: true, output: {} });
  expect((await list())[0].done_at).not.toBeNull();
  expect(await w.call("admin_delete_report", { user_id: admin.id, id })).toEqual({ ok: true, output: {} });
  expect(await list()).toEqual([]);
});
