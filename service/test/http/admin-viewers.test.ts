import { afterEach, beforeEach, expect, test } from "bun:test";
import { AdminViewersResponse, ViewerLinkResponse } from "@irl/shared";
import { verifyAuditChain } from "../../src/records/audit";
import { NOTICE_DEFAULT } from "../../src/settings";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

const DAY = 86_400_000;
let t: ReturnType<typeof createTestContext>;
let key: string;
beforeEach(() => {
  t = createTestContext();
  key = newKey();
});
afterEach(() => t.cleanup());

let admin: number | undefined;
/** A fresh admin key: a device's key ends after 180 idle days. */
function newKey(): string {
  admin = t.ctx.db.get<{ id: number }>("SELECT id FROM users")?.id ?? seedUser(t.ctx, { role: "admin" }).id;
  return seedDevice(t.ctx, admin, { withCode: true }).key;
}
const req = (method: string, path = "", body?: unknown) => call(t.app, method, `/api/admin/viewers${path}`, { key, body });
const list = async () => AdminViewersResponse.parse(await (await req("GET")).json());
const add = async (name: string) => ViewerLinkResponse.parse(await (await req("POST", "", { name })).json());
const press = async (path: string) => (await call(t.app, "POST", path, { headers: { "sec-fetch-site": "same-origin" } })).headers.get("set-cookie")!.split(";")[0]!;
const iso = (ms: number) => new Date(ms).toISOString();

test("adding a viewer answers a link once, and the list never holds one", async () => {
  const res = await req("POST", "", { name: "  Person B " });
  expect(res.status).toBe(201);
  const b = ViewerLinkResponse.parse(await res.json());
  const expires_at = iso(t.clock.now() + 7 * DAY);
  expect(b).toEqual({
    viewer: { id: b.viewer.id, name: "Person B", created_at: iso(t.clock.now()), last_visit_at: null, browsers: 0, link_expires_at: expires_at },
    path: expect.stringMatching(/^\/dashboard\/open\/[\w-]{22}$/),
    expires_at,
  });
  expect((await call(t.app, "GET", b.path)).status).toBe(200);
  const a = await add("person A");
  const again = await req("POST", `/${b.viewer.id}/link`);
  expect(again.status).toBe(200);
  const next = ViewerLinkResponse.parse(await again.json());
  expect(next.viewer).toEqual(b.viewer);
  expect((await call(t.app, "GET", b.path)).status).toBe(404);

  const text = await (await req("GET")).text();
  expect(AdminViewersResponse.parse(JSON.parse(text)).viewers).toEqual([a.viewer, b.viewer]);
  for (const { path } of [a, b, next]) expect(text + t.logLines.join("\n")).not.toContain(path.split("/").at(-1)!);
  expect(text).not.toContain("hash");
});

test("a name follows the rule of a person's display name, and an unknown viewer is not found", async () => {
  for (const body of [{}, { name: " " }, { name: "x".repeat(81) }, { name: 1 }]) expect((await req("POST", "", body)).status).toBe(400);
  for (const id of ["99", "0", "x"]) {
    expect((await req("POST", `/${id}/link`)).status).toBe(404);
    expect((await req("DELETE", `/${id}`)).status).toBe(404);
  }
  expect((await list()).viewers).toEqual([]);
  expect(t.ctx.db.all("SELECT id FROM audit_log WHERE action LIKE 'viewer.%'")).toEqual([]);
});

test("the list shows the last visit, the browsers and the unused link's expiry", async () => {
  const a = await add("Person A");
  const { id } = a.viewer;
  const first = await press(a.path);
  expect((await list()).viewers[0]).toMatchObject({ last_visit_at: null, browsers: 1, link_expires_at: null });
  t.clock.advance(DAY);
  const visited = iso(t.clock.now());
  await call(t.app, "GET", "/dashboard", { headers: { cookie: first } });
  const next = ViewerLinkResponse.parse(await (await req("POST", `/${id}/link`)).json());
  await press(next.path);
  // Person B has no browser and no visit, and a link with another expiry.
  const b = await add("Person B");
  await call(t.app, "GET", "/dashboard", { headers: { cookie: first } });
  t.clock.advance(DAY);
  await req("POST", `/${id}/link`);
  const rowA = { ...a.viewer, last_visit_at: visited, browsers: 2, link_expires_at: iso(t.clock.now() + 7 * DAY) };
  const rowB = { ...b.viewer, last_visit_at: null, browsers: 0, link_expires_at: b.expires_at };
  expect(b.expires_at).toBe(iso(t.clock.now() + 6 * DAY));
  expect((await list()).viewers).toEqual([rowA, rowB]);
  t.clock.advance(6 * DAY - 1);
  expect((await list()).viewers).toEqual([rowA, rowB]);
  // At the moment it expires, the link no longer works and is no longer listed.
  t.clock.advance(1);
  expect((await list()).viewers).toEqual([rowA, { ...rowB, link_expires_at: null }]);

  // What has expired is not shown, though retention has not run yet.
  t.clock.advance(180 * DAY);
  key = newKey();
  expect((await list()).viewers[0]).toMatchObject({ last_visit_at: visited, browsers: 0, link_expires_at: null });
});

test("notice_is_default is false once an admin changed the notice", async () => {
  expect((await list()).notice_is_default).toBe(true);
  await call(t.app, "PUT", "/api/admin/settings/notice.recorded_text", { key, body: { value: "Another text." } });
  expect((await list()).notice_is_default).toBe(false);
});

test("PA-238: the earlier default, stored as a value, is kept and counts as not the default", async () => {
  const earlier =
    "IRL Agent records when you use the lab's model, for how long, and for which project. Admins can see these records. The service also stores your profile file, which admins can read and edit. The IRL service never stores your prompts, replies or code. Work you send to another model goes to that provider and is handled under its terms. Type /records to see everything the service holds about you.";
  t.ctx.settings.set("notice.recorded_text", earlier, { kind: "setup" });
  expect((await list()).notice_is_default).toBe(false);
  expect(t.ctx.settings.get("notice.recorded_text")).toBe(earlier);
  t.ctx.settings.set("notice.recorded_text", NOTICE_DEFAULT, { kind: "setup" });
  expect((await list()).notice_is_default).toBe(true);
});

test("adding, issuing, use and removal are in the audit log, and the chain verifies", async () => {
  const { viewer, path } = await add("Person A");
  await press(path);
  await req("POST", `/${viewer.id}/link`);
  const removed = await req("DELETE", `/${viewer.id}`);
  expect(removed.status).toBe(204);
  expect((await req("DELETE", `/${viewer.id}`)).status).toBe(404);
  const rows = t.ctx.db.all<{ action: string; actor_kind: string; actor_user_id: number | null; target_id: string }>(
    "SELECT action, actor_kind, actor_user_id, target_id FROM audit_log WHERE target_kind = 'viewer' ORDER BY id",
  );
  expect(rows.map((r) => [r.action, r.actor_kind, r.actor_user_id, r.target_id])).toEqual([
    ["viewer.created", "user", admin!, String(viewer.id)],
    ["viewer.link_issued", "user", admin!, String(viewer.id)],
    ["viewer.link_used", "system", null, String(viewer.id)],
    ["viewer.link_issued", "user", admin!, String(viewer.id)],
    ["viewer.removed", "user", admin!, String(viewer.id)],
  ]);
  expect(verifyAuditChain(t.ctx.db).ok).toBe(true);
  expect((await list()).viewers).toEqual([]);
});
