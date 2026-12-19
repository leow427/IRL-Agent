import { afterEach, beforeEach, expect, test } from "bun:test";
import { AuditListResponse, AuditVerifyResponse } from "@irl/shared";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let adminId: number;
let adminKey: string;
beforeEach(() => {
  t = createTestContext();
  adminId = seedUser(t.ctx, { role: "admin", displayName: "Person A" }).id;
  adminKey = seedDevice(t.ctx, adminId, { withCode: true }).key;
  for (let i = 0; i < 4; i++) t.ctx.settings.set("enroll.window_minutes", 10 + i, { kind: "setup" });
});
afterEach(() => t.cleanup());

const get = (query: string) => call(t.app, "GET", `/api/admin/audit${query}`, { key: adminKey });
const list = async (query: string) => {
  const r = AuditListResponse.parse(await (await get(query)).json());
  return { ids: r.entries.map((e) => e.id), after: r.next_after_id, before: r.next_before_id, actions: r.entries.map((e) => e.action) };
};

test("order=desc pages newest first with before_id and next_before_id", async () => {
  const all = (await list("")).ids;
  const newest = all.toReversed();
  const first = await list("?order=desc&limit=2");
  expect(first).toMatchObject({ ids: newest.slice(0, 2), after: null, before: newest[1]! });
  const second = await list(`?order=desc&limit=2&before_id=${first.before}`);
  expect(second).toMatchObject({ ids: newest.slice(2, 4), before: newest[3]! });
  expect(await list(`?order=desc&before_id=${second.before}`)).toMatchObject({ ids: newest.slice(4), after: null, before: null });
});

test("action and user_id filter the list, and the cursor keeps to the filter", async () => {
  const settings = await list("?order=desc&action=setting.&limit=3");
  expect(settings.actions).toEqual(Array(3).fill("setting.changed"));
  expect((await list(`?order=desc&action=setting.&limit=3&before_id=${settings.before}`)).ids).toHaveLength(1);
  const own = await list(`?user_id=${adminId}`);
  expect(own.ids.length).toBeGreaterThan(0);
  expect(own.actions).not.toContain("setting.changed");
});

test("after_id with desc, or before_id with asc, is invalid_request", async () => {
  for (const q of ["order=desc&after_id=1", "order=asc&before_id=3", "before_id=3", "before_id=0&order=desc", "order=up", "action=user", "action=User.x", "action=%25", "user_id=0", "user_id=x"]) {
    const res = await get(`?${q}`);
    expect([q, res.status]).toEqual([q, 400]);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
  }
});

test("the default order and next_after_id are unchanged", async () => {
  const all = await list("");
  expect(all.ids).toEqual(all.ids.toSorted((a, b) => a - b));
  expect(all).toMatchObject({ after: null, before: null });
  expect(await list("?limit=2")).toMatchObject({ ids: all.ids.slice(0, 2), after: all.ids[1]!, before: null });
  expect(await list(`?order=asc&limit=2&after_id=${all.ids[1]}`)).toMatchObject({ ids: all.ids.slice(2, 4), before: null });
});

for (const [column, value] of [
  ["details", '{"user_id":{"a":1}}'],
  ["details", "not json"],
  ["at", "x"],
  ["at", 9e18],
  ["at", 3e14],
  ["at", -9e18],
  ["actor_user_id", "x"],
  ["actor_device_id", "x"],
] as const) {
  test(`a planted row whose ${column} is ${value} is still listed, and the check names it`, async () => {
    const { ids } = await list("");
    t.ctx.db.exec("DROP TRIGGER audit_log_no_update");
    t.ctx.db.run(`UPDATE audit_log SET ${column} = ? WHERE id = ?`, value, ids[1]!);
    for (const query of ["?order=desc", "", `?user_id=${adminId}`]) expect((await get(query)).status).toBe(200);
    expect((await list("")).ids).toEqual(ids);
    const verified = AuditVerifyResponse.parse(await (await call(t.app, "GET", "/api/admin/audit/verify", { key: adminKey })).json());
    expect(verified).toEqual({ ok: false, broken_at_id: ids[1]! });
  });
}
