import { afterEach, expect, test } from "bun:test";
import { removeDevice } from "../../../service/src/identity/devices";
import { seedDevice, seedUser } from "../../../service/test/support/harness";
import { flush } from "../../../service/test/support/wait";
import { type PluginService, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const NOTICE = "/api/client/notice";
const DEVICE_NOTICES = "/api/client/device-notices";
type Window = Awaited<ReturnType<typeof pluginWindow>>;

async function until(s: PluginService, cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    s.t.clock.advance(100);
    await flush();
    await Bun.sleep(1);
  }
  throw new Error("the condition did not hold within 20 seconds on the clock");
}
const reads = (s: PluginService) => s.sent.filter((r) => r.path === DEVICE_NOTICES).length;
/** A new window whose opening has finished: the device notices are its last request, after the notice. */
async function opened(s: PluginService): Promise<Window> {
  const before = reads(s);
  const w = await pluginWindow(s, cleanups);
  await until(s, () => reads(s) > before);
  return w;
}
const due = async (w: Window) => (await w.snapshot()).noticeDue;
const setText = (s: PluginService, text: string) => s.t.ctx.settings.set("notice.recorded_text", text, { kind: "setup" });
const text = async (w: Window) => (await w.call("notice", {})).output.notice as string;
const seen = async (s: PluginService, w: Window, notice?: string) => w.call("notice_seen", { user_id: s.b.user.id, notice: notice ?? (await text(w)) });

test("a changed notice is due once on each laptop, until the person presses OK", async () => {
  const s = await pluginService(cleanups);
  const w = await opened(s);
  expect(await due(w)).toBe(true);
  // Not confirmed: it is due again at the next start.
  await w.cleanup();
  const again = await opened(s);
  expect(await due(again)).toBe(true);
  expect(await seen(s, again)).toEqual({ ok: true, output: {} });
  expect(await due(again)).toBe(false);
  // The digest is kept, not the text.
  expect(await s.storage.get(`notice:${s.b.user.id}`)).toEqual(expect.stringMatching(/^[0-9a-f]{64}$/));
  expect(await due(await opened(s))).toBe(false);
  setText(s, "Another text.");
  expect(await due(await opened(s))).toBe(true);
});

test("the notice is kept per account", async () => {
  const s = await pluginService(cleanups);
  const w = await opened(s);
  await seen(s, w);
  // Another person signs in on this laptop from another window.
  const c = seedUser(s.t.ctx, { displayName: "Person C", studentId: "0000001" });
  const before = reads(s);
  await s.storage.set("device", seedDevice(s.t.ctx, c.id).key);
  await w.call("notice", {});
  await until(s, () => reads(s) > before);
  expect((await w.snapshot()).account?.userId).toBe(c.id);
  expect(await due(w)).toBe(true);
  // OK on the first person's dialog confirms nothing for either.
  expect((await seen(s, w)).ok).toBe(false);
  expect(await due(w)).toBe(true);
  expect(await s.storage.get(`notice:${c.id}`)).toBeUndefined();
});

test("a new key makes nothing due until the service has answered for its account", async () => {
  const s = await pluginService(cleanups);
  const w = await opened(s);
  expect(await due(w)).toBe(true);
  const c = seedUser(s.t.ctx, { displayName: "Person C", studentId: "0000001" });
  await s.storage.set("device", seedDevice(s.t.ctx, c.id).key);
  s.net.down.add("/api/client/me");
  await w.call("notice", {});
  expect(await w.snapshot()).toMatchObject({ account: null, noticeDue: false });
});

test("a sign-out makes nothing due", async () => {
  const s = await pluginService(cleanups);
  const w = await opened(s);
  expect(await due(w)).toBe(true);
  removeDevice(s.t.ctx, s.b.device.id, { kind: "setup" });
  await w.call("release", {});
  for (let i = 0; i < 200 && (await w.snapshot()).service !== "signed_out"; i++) await Bun.sleep(1);
  expect(await w.snapshot()).toMatchObject({ service: "signed_out", noticeDue: false });
});

test("notice_seen stores the text the person saw, not a newer one", async () => {
  const s = await pluginService(cleanups);
  const w = await opened(s);
  const shown = await text(w);
  setText(s, "Changed while the dialog was open.");
  await seen(s, w, shown);
  expect(await due(w)).toBe(false);
  expect(await due(await opened(s))).toBe(true);
});

test("a notice confirmed in one window is no longer due when the other asks", async () => {
  const s = await pluginService(cleanups);
  const one = await opened(s);
  const two = await opened(s);
  expect((await two.call("notice", { asking: true })).output.due).toBe(true);
  await seen(s, one);
  expect(await due(two)).toBe(true);
  expect((await two.call("notice", { asking: true })).output.due).toBe(false);
  expect(await due(two)).toBe(false);
});

test("a service that does not answer makes nothing due", async () => {
  const s = await pluginService(cleanups);
  s.net.down.add(NOTICE);
  const w = await opened(s);
  expect(s.sent.some((r) => r.path === NOTICE)).toBe(true);
  // The rest of the opening goes on.
  expect(await w.snapshot()).toMatchObject({ service: "ok", noticeDue: false });
});

test("a client below the minimum version makes nothing due", async () => {
  const s = await pluginService(cleanups);
  s.t.ctx.settings.set("client.min_version", "9.0.0", { kind: "setup" });
  const w = await pluginWindow(s, cleanups);
  await flush();
  expect(await w.snapshot()).toMatchObject({ service: "client_too_old", noticeDue: false });
  expect(s.sent.some((r) => r.path === NOTICE)).toBe(false);
});
