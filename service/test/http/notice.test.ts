import { afterEach, beforeEach, expect, test } from "bun:test";
import { CalendarResponse, NoticeResponse, StatusResponse } from "@irl/shared";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

const NOTICE_DEFAULT =
  "IRL Agent records when you use the lab's model, for how long, and for which project. Admins and the lab's managers can see this. Admins can also see your other usage records. The service also stores your profile file, which admins can read and edit, and the problem reports and questions you send with /report or irl report, which admins can read. They can also reach an admin by email, without your name, through the company Formspree. The IRL service never stores your prompts, replies or code. Work you send to another model goes to that provider and is handled under its terms. The agent can search the web and open pages without asking you, and what it looks up goes to outside companies. Type /records to see everything the service holds about you.";
const USAGE_RULES_DEFAULT = "Use the lab's model for IRL projects only. Nothing illegal or harmful.";

let t: ReturnType<typeof createTestContext>;
let key: string;
let adminKey: string;
beforeEach(() => {
  t = createTestContext();
  ({ key } = seedDevice(t.ctx, seedUser(t.ctx, { displayName: "Person A" }).id));
  ({ key: adminKey } = seedDevice(t.ctx, seedUser(t.ctx, { role: "admin", studentId: "0000001", displayName: "Person B" }).id, { withCode: true }));
});
afterEach(() => t.cleanup());

const notice = async (k = key) => {
  const res = await call(t.app, "GET", "/api/client/notice", { key: k });
  expect(res.status).toBe(200);
  return NoticeResponse.parse(await res.json());
};
const settingAudits = (k: string) =>
  t.ctx.db.all<{ details: string }>("SELECT details FROM audit_log WHERE action = 'setting.changed' AND target_id = ? ORDER BY id", k).map((r) => JSON.parse(r.details));

test("PA-80: the notice and the usage rules come from settings with their default text", async () => {
  expect(await notice()).toEqual({ notice: NOTICE_DEFAULT, usage_rules: USAGE_RULES_DEFAULT });
});

test("an admin's change to the notice text is served and audited, without the text in the audit details", async () => {
  const text = "A new notice for Person A to read.";
  const res = await call(t.app, "PUT", "/api/admin/settings/notice.recorded_text", { key: adminKey, body: { value: text } });
  expect(res.status).toBe(200);
  expect((await notice()).notice).toBe(text);
  const rows = t.ctx.db.all<{ details: string }>("SELECT details FROM audit_log WHERE action = 'setting.changed'");
  expect(rows).toHaveLength(1);
  expect(rows[0]!.details).not.toContain("Person A");
  // Out of range: empty, or longer than 4,000 characters.
  for (const value of ["", "x".repeat(4001)]) {
    expect((await call(t.app, "PUT", "/api/admin/settings/notice.usage_rules_text", { key: adminKey, body: { value } })).status).toBe(400);
  }
  expect((await notice()).usage_rules).toBe(USAGE_RULES_DEFAULT);
  // In range: 1 and 4,000 characters.
  for (const value of ["x", "x".repeat(4000)]) {
    expect((await call(t.app, "PUT", "/api/admin/settings/notice.usage_rules_text", { key: adminKey, body: { value } })).status).toBe(200);
    expect((await notice()).usage_rules).toBe(value);
  }
});

test("the notice route needs a device key", async () => {
  const res = await call(t.app, "GET", "/api/client/notice");
  expect(res.status).toBe(401);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("account_disabled");
});

test("the calendar and the status carry the rules from settings", async () => {
  const rules = async () => {
    const status = StatusResponse.parse(await (await call(t.app, "GET", "/api/client/status", { key })).json()).rules;
    const calendar = CalendarResponse.parse(await (await call(t.app, "GET", "/api/client/calendar", { key })).json()).rules;
    expect(calendar).toEqual(status);
    return status;
  };
  const defaults = { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5, no_show_minutes: 5, capacity: 1 };
  expect(await rules()).toEqual(defaults);
  const changes = [
    ["booking.step_minutes", 30, "step_minutes"],
    ["booking.lead_minutes", 60, "lead_minutes"],
    ["booking.horizon_days", 14, "horizon_days"],
    ["booking.daily_cap_minutes", 240, "daily_cap_minutes"],
    ["booking.quiet_release_minutes", 45, "quiet_release_minutes"],
    ["booking.no_show_minutes", 10, "no_show_minutes"],
    ["booking.still_there_lead_minutes", 10, "still_there_lead_minutes"],
    ["machine.capacity", 2, "capacity"],
  ] as const;
  for (const [k, value] of changes) t.ctx.settings.set(k, value, { kind: "setup" });
  expect(await rules()).toEqual(Object.fromEntries(changes.map(([, value, field]) => [field, value])) as typeof defaults);
});

test("the notice texts are audited by length only", async () => {
  t.ctx.settings.set("notice.recorded_text", "Twelve chars", { kind: "setup" });
  t.ctx.settings.set("notice.usage_rules_text", "Rules.", { kind: "setup" });
  expect(settingAudits("notice.recorded_text")).toEqual([{ old: `${NOTICE_DEFAULT.length} characters`, new: "12 characters" }]);
  expect(settingAudits("notice.usage_rules_text")).toEqual([{ old: `${USAGE_RULES_DEFAULT.length} characters`, new: "6 characters" }]);
  // Every other key keeps the JSON text.
  t.ctx.settings.set("client.recommended_version", "0.3.1", { kind: "setup" });
  expect(settingAudits("client.recommended_version")).toEqual([{ old: "null", new: '"0.3.1"' }]);
});
