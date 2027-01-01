import { afterEach, beforeEach, expect, test } from "bun:test";
import { AdminReportsResponse, CreateReportResponse, MeResponse, UsageResponse } from "@irl/shared";
import { listAudit } from "../../src/records/audit";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

const TEXT = "The screen stays black. MARKER-report-5d1a";
const DETAILS = "IRL Agent 0.9.0, OpenCode 2.5.1\nmacOS, Darwin 27.0.0 (arm64)";
const DAY = 86_400_000;

let t: ReturnType<typeof createTestContext>;
let person: string;
let other: string;
let admin: string;
beforeEach(() => {
  t = createTestContext();
  const key = (name: string, studentId: string, role: "staff" | "admin" = "staff") => seedDevice(t.ctx, seedUser(t.ctx, { role, studentId, displayName: name }).id, { withCode: true }).key;
  person = key("Person A", "0000001");
  other = key("Person B", "0000002");
  admin = key("Person C", "0000003", "admin");
});
afterEach(() => t.cleanup());

const send = (key: string | undefined, body: unknown = { text: TEXT, details: DETAILS }, headers?: Record<string, string>) => call(t.app, "POST", "/api/client/reports", { key, body, headers });
const list = async () => AdminReportsResponse.parse(await (await call(t.app, "GET", "/api/admin/reports", { key: admin })).json()).reports;
const own = async (key: string) => UsageResponse.parse(await (await call(t.app, "GET", "/api/client/usage", { key })).json()).reports;

test("a report reaches the admins with its author, and its author sees it in their records", async () => {
  const res = await send(person);
  expect(res.status).toBe(201);
  const { id } = CreateReportResponse.parse(await res.json());
  const report = { id, created_at: new Date(t.clock.now()).toISOString(), text: TEXT, details: DETAILS, done_at: null };
  expect(await list()).toEqual([{ ...report, user_id: 1, display_name: "Person A" }]);
  expect(await own(person)).toEqual([report]);
  expect(await own(other)).toEqual([]);
});

test("the text of a report reaches neither the log nor the audit log", async () => {
  const { id } = (await (await send(person)).json()) as CreateReportResponse;
  await call(t.app, "PUT", `/api/admin/reports/${id}`, { key: admin, body: { done: true } });
  await call(t.app, "DELETE", `/api/admin/reports/${id}`, { key: admin });
  expect(JSON.stringify([t.logLines, t.ctx.db.all("SELECT * FROM audit_log")])).not.toContain("MARKER");
});

test("only a signed-in person sends a report, and only an admin reads, closes or deletes one", async () => {
  expect((await send(undefined)).status).toBe(401);
  const { id } = (await (await send(person)).json()) as CreateReportResponse;
  for (const [method, path, body] of [["GET", "/api/admin/reports"], ["PUT", `/api/admin/reports/${id}`, { done: true }], ["DELETE", `/api/admin/reports/${id}`]] as const)
    expect((await call(t.app, method, path, { key: person, body })).status).toBe(403);
});

test("an empty, too long or malformed report is refused, and control characters are left out", async () => {
  for (const body of [{ text: "  \n ", details: "" }, { text: "x".repeat(4001), details: "" }, { text: "x", details: "x".repeat(8001) }, { text: "x" }, { details: "" }]) expect((await send(person, body)).status).toBe(400);
  expect((await send(person, { text: " a\u001b[31mb\0\r\n\tc ", details: "d\u0007" })).status).toBe(201);
  expect(await own(person)).toMatchObject([{ text: "a[31mb\n\tc", details: "d" }]);
  // Nothing is left of it.
  expect((await send(person, { text: "\u001b\0", details: "" })).status).toBe(400);
});

test("PA-515: a client that is too old for everything else can still report", async () => {
  t.ctx.settings.set("client.min_version", "9.0.0", { kind: "setup" });
  const old = { "X-IRL-Client-Version": "0.3.0" };
  expect((await call(t.app, "GET", "/api/client/me", { key: person, headers: old })).status).toBe(426);
  expect((await send(person, undefined, old)).status).toBe(201);
});

test("a person sends at most 20 reports within 24 hours", async () => {
  for (let i = 0; i < 20; i++) expect((await send(person)).status).toBe(201);
  const refused = await send(person);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: { code: "invalid_state", details: { reason: "too_many_reports" } } });
  expect((await send(other)).status).toBe(201);
  t.clock.jump(DAY);
  expect((await send(person)).status).toBe(201);
});

test("open reports come first, and each change is audited once", async () => {
  const ids: number[] = [];
  for (const key of [person, other, person]) {
    ids.push(((await (await send(key)).json()) as CreateReportResponse).id);
    t.clock.advance(1000);
  }
  const put = (id: number | string, done: boolean) => call(t.app, "PUT", `/api/admin/reports/${id}`, { key: admin, body: { done } });
  expect((await put(ids[2]!, true)).status).toBe(204);
  expect((await put(ids[2]!, true)).status).toBe(204);
  expect((await list()).map((r) => [r.id, r.done_at !== null])).toEqual([[ids[1]!, false], [ids[0]!, false], [ids[2]!, true]]);
  expect((await put(ids[2]!, false)).status).toBe(204);
  expect((await list()).map((r) => r.id)).toEqual([ids[2]!, ids[1]!, ids[0]!]);
  expect((await call(t.app, "DELETE", `/api/admin/reports/${ids[2]}`, { key: admin })).status).toBe(204);
  expect((await list()).map((r) => r.id)).toEqual([ids[1]!, ids[0]!]);
  for (const res of [await put(ids[2]!, true), await put("x", true), await call(t.app, "DELETE", `/api/admin/reports/${ids[2]}`, { key: admin })]) expect(res.status).toBe(404);
  expect(listAudit(t.ctx.db, { limit: 100 }).filter((e) => e.action.startsWith("report.")).map((e) => [e.action, e.target_kind, e.target_id, e.details])).toEqual([
    ["report.done", "report", String(ids[2]), {}],
    ["report.reopened", "report", String(ids[2]), {}],
    ["report.deleted", "report", String(ids[2]), {}],
  ]);
  // A number is never used again, so a list that is out of date cannot name another report.
  expect(((await (await send(person)).json()) as CreateReportResponse).id).toBe(ids[2]! + 1);
});

test("the contact is in a client's own account and in a refused sign-in once the lab has set it", async () => {
  const me = async () => MeResponse.parse(await (await call(t.app, "GET", "/api/client/me", { key: person })).json()).support_contact;
  const refusal = async () => ((await (await call(t.app, "POST", "/api/device/enroll", { body: { student_id: "9999999", device_name: "Laptop", platform: "macos" } })).json()) as { error: { message: string } }).error.message;
  expect(await me()).toBeNull();
  expect(await refusal()).toEndWith("if your account requires one.");
  t.ctx.settings.set("support.contact", "Person C at the front desk", { kind: "setup" });
  expect(await me()).toBe("Person C at the front desk");
  expect(await refusal()).toEndWith("if your account requires one. For help, ask: Person C at the front desk");
  expect(JSON.stringify(t.ctx.db.all("SELECT details FROM audit_log WHERE action = 'setting.changed'"))).not.toContain("front desk");
});
