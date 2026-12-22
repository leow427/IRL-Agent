import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageResponse } from "@irl/shared";
import { afterEach, expect, test } from "bun:test";
import { labDay } from "../../src/view/time";
import { pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup() {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  const folder = mkdtempSync(join(tmpdir(), "irl-usage-"));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, `irl-usage-${labDay(s.t.clock.now(), "America/Chicago")}.json`);
  return { s, w, folder, file, userId: s.b.user.id };
}

test("PA-96: the export is written once, as JSON, and never overwrites", async () => {
  const { w, folder, file, userId } = await setup();
  const shown = await w.call("usage", {});
  expect(shown).toMatchObject({ ok: true, output: { account: { id: userId, display_name: "Person B", student_id_stored: true } } });
  expect(await w.call("save_usage", { user_id: userId, folder })).toEqual({ ok: true, output: { path: file } });
  // The whole UsageResponse, as the service sent it.
  const saved = UsageResponse.parse(JSON.parse(readFileSync(file, "utf8")));
  expect(saved).toEqual(shown.output);
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  // A second save in the same lab day keeps the first file.
  writeFileSync(file, "the person's own file");
  expect(await w.call("save_usage", { user_id: userId, folder })).toEqual({
    ok: false,
    code: "invalid_state",
    message: `${file} already exists. Nothing was saved.`,
  });
  expect(readFileSync(file, "utf8")).toBe("the person's own file");
  // A folder that does not exist, or a relative one, saves nothing.
  expect(await w.call("save_usage", { user_id: userId, folder: join(folder, "missing") })).toMatchObject({ ok: false, message: "That folder does not exist. Nothing was saved." });
  expect(await w.call("save_usage", { user_id: userId, folder: "records" })).toMatchObject({ ok: false, message: "Give the folder as a full path. Nothing was saved." });
});

test("the export names the account the screen showed, and signed out reads and writes nothing", async () => {
  const { w, folder, file, userId } = await setup();
  expect(await w.call("save_usage", { user_id: userId + 1, folder })).toMatchObject({ ok: false, code: "invalid_state" });
  expect(() => statSync(file)).toThrow();
  const s = await pluginService(cleanups);
  await s.storage.remove("device");
  await s.storage.remove("account");
  const out = await pluginWindow(s, cleanups);
  const before = s.sent.length;
  expect(await out.call("usage", {})).toEqual({ ok: false, code: "invalid_state", message: "Sign in to IRL Agent to see your records and devices." });
  expect(await out.call("save_usage", { user_id: userId, folder })).toMatchObject({ ok: false, code: "invalid_state" });
  expect(s.sent.slice(before).filter((r) => r.path.startsWith("/api/"))).toEqual([]);
  expect(() => statSync(file)).toThrow();
});

test("the export is named for the lab's day, not the UTC day", async () => {
  const { s, w, folder, userId } = await setup();
  // 3:00 AM UTC on 2 December is 9:00 PM on 1 December in the lab's zone.
  s.t.clock.jump(12 * 3_600_000);
  expect(new Date(s.t.clock.now()).toISOString()).toBe("2026-12-02T03:00:00.000Z");
  expect(await w.call("save_usage", { user_id: userId, folder })).toEqual({ ok: true, output: { path: join(folder, "irl-usage-2026-12-01.json") } });
});

test("a key another window stores while the records are read saves nothing of the other account", async () => {
  const s = await pluginService(cleanups);
  const c = s.t.user("Person C");
  // The records request goes out with the key stored meanwhile: Person C's.
  const inner = s.fetch;
  s.fetch = async (req: Request) => {
    if (new URL(req.url).pathname !== "/api/client/usage") return inner(req);
    await s.storage.set("device", c.key);
    const headers = new Headers(req.headers);
    headers.set("authorization", `Bearer ${c.key}`);
    return inner(new Request(req, { headers }));
  };
  const w = await pluginWindow(s, cleanups);
  const folder = mkdtempSync(join(tmpdir(), "irl-usage-"));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  expect(await w.call("save_usage", { user_id: s.b.user.id, folder })).toEqual({
    ok: false,
    code: "invalid_state",
    message: "The account that opened this screen is no longer signed in. Open it again.",
  });
  expect(readdirSync(folder)).toEqual([]);
});

test("PA-423: the export holds the reply as the service sent it, with values and fields of a later release", async () => {
  const s = await pluginService(cleanups);
  let sent: unknown;
  const inner = s.fetch;
  s.fetch = async (req: Request) => {
    const res = await inner(req);
    if (new URL(req.url).pathname !== "/api/client/usage") return res;
    const reply = (await res.json()) as UsageResponse;
    sent = { ...reply, account: { ...reply.account, role: "guest" }, profile: { ...reply.profile, updated_by: "parent" }, badges: ["laser"] };
    return Response.json(sent);
  };
  const w = await pluginWindow(s, cleanups);
  const folder = mkdtempSync(join(tmpdir(), "irl-usage-"));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  const saved = await w.call("save_usage", { user_id: s.b.user.id, folder });
  expect(saved).toMatchObject({ ok: true });
  expect(JSON.parse(readFileSync(saved.output.path, "utf8"))).toEqual(sent);
});

test("PA-423: a role of a later release is shown as unknown and never stored", async () => {
  const s = await pluginService(cleanups);
  const inner = s.fetch;
  s.fetch = async (req: Request) => {
    const res = await inner(req);
    if (new URL(req.url).pathname !== "/api/client/me") return res;
    const me = (await res.json()) as { user: object };
    return Response.json({ ...me, user: { ...me.user, role: "guest" } });
  };
  for (let i = 0; i < 2; i++) {
    const w = await pluginWindow(s, cleanups);
    while ((await w.snapshot()).account?.role !== "unknown") await Bun.sleep(1);
    expect(await s.storage.get("account")).toEqual({ userId: s.b.user.id, displayName: "Person B" });
  }
});
