import { afterEach, beforeEach, expect, test } from "bun:test";
import { UsageResponse } from "@irl/shared";
import { issueCode } from "../../src/identity/codes";
import { createProject, updateProject } from "../../src/records/projects";
import { recordRequest, type RequestRecord } from "../../src/records/requests";
import { runRetention } from "../../src/records/retention";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

const DAY = 86_400_000;
let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const request = (userId: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
  userId,
  turnId: null,
  startedAt: t.clock.now(),
  durationMs: 1000,
  busyMs: 800,
  ttftMs: 100,
  promptTokens: 10,
  completionTokens: 5,
  stream: true,
  outcome: "ok",
  errorCode: null,
  httpStatus: 200,
  clientVersion: "1.0.0",
  projectId: null,
  ...over,
});

function people() {
  const alice = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const bob = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  const aliceDevice = seedDevice(t.ctx, alice.id, { withCode: true, name: "Laptop A" });
  const bobDevice = seedDevice(t.ctx, bob.id, { withCode: true, name: "Laptop B" });
  return { alice, bob, aliceDevice, bobDevice };
}

async function usage(key: string): Promise<{ raw: string; body: UsageResponse }> {
  const res = await call(t.app, "GET", "/api/client/usage", { key });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const json: unknown = JSON.parse(raw);
  UsageResponse.parse(json);
  // The unparsed body, so toEqual also catches a field the schema would strip.
  return { raw, body: json as UsageResponse };
}

test("a person sees only their own records", async () => {
  const { alice, bob, aliceDevice } = people();
  const t0 = t.clock.now();
  const aliceTurn = t.ctx.turns.admit(alice.id);
  if (!aliceTurn.ok) throw new Error("not admitted");
  recordRequest(t.ctx, request(alice.id, { turnId: aliceTurn.turn.id, promptTokens: 11, completionTokens: 7 }));
  recordRequest(t.ctx, request(bob.id, { outcome: "refused", errorCode: "machine_busy", httpStatus: 409, promptTokens: null, completionTokens: null, ttftMs: null }));
  t.clock.advance(60_000);
  t.ctx.turns.release(alice.id);
  const bobTurn = t.ctx.turns.admit(bob.id);
  if (!bobTurn.ok) throw new Error("not admitted");
  recordRequest(t.ctx, request(bob.id, { turnId: bobTurn.turn.id, promptTokens: 999, completionTokens: 999, clientVersion: "9.9.9" }));

  const { raw, body } = await usage(aliceDevice.key);
  expect(body.account).toEqual({
    id: alice.id,
    display_name: "Person A",
    role: "staff",
    require_code: { enabled: false, enforced_by_role: false },
    created_at: new Date(t0).toISOString(),
    student_id_stored: true,
  });
  expect(body.devices.map((d) => d.name)).toEqual(["Laptop A"]);
  expect(body.daily).toEqual([
    { day: "2026-12-01", request_count: 1, refused_count: 0, error_count: 0, prompt_tokens: 11, completion_tokens: 7, busy_ms: 800 },
  ]);
  expect(body.turns).toEqual([
    { kind: "walk_up", started_at: new Date(t0).toISOString(), ended_at: new Date(t0 + 60_000).toISOString(), end_reason: "released", projects: [{ project_id: null, request_count: 1, busy_ms: 800 }] },
  ]);
  expect(body.requests).toEqual([
    {
      started_at: new Date(t0).toISOString(),
      duration_ms: 1000,
      ttft_ms: 100,
      prompt_tokens: 11,
      completion_tokens: 7,
      stream: true,
      outcome: "ok",
      error_code: null,
      client_version: "1.0.0",
      project_id: null,
      busy_ms: 800,
    },
  ]);
  for (const s of ["Person B", "Laptop B", "999", "9.9.9", "machine_busy"]) expect(raw).not.toContain(s);
});

test("usage never contains the student ID, a key or code hash, or another account's data", async () => {
  const { alice, bob, aliceDevice, bobDevice } = people();
  issueCode(t.ctx, alice.id, { kind: "self", userId: alice.id }, { kind: "user", userId: alice.id, deviceId: aliceDevice.device.id });
  issueCode(t.ctx, bob.id, { kind: "self", userId: bob.id }, { kind: "user", userId: bob.id, deviceId: bobDevice.device.id });
  recordRequest(t.ctx, request(alice.id));

  const { raw } = await usage(aliceDevice.key);
  const secrets = [
    "0000000",
    "0000001",
    aliceDevice.key,
    bobDevice.key,
    ...t.ctx.db.all<{ h: string }>("SELECT student_id_hash AS h FROM users WHERE student_id_hash IS NOT NULL").map((r) => r.h),
    ...t.ctx.db.all<{ h: string }>("SELECT key_hash AS h FROM devices").map((r) => r.h),
    ...t.ctx.db.all<{ h: string }>("SELECT code_hash AS h FROM enrollment_codes").map((r) => r.h),
  ];
  expect(secrets).toHaveLength(10);
  for (const s of secrets) expect(raw).not.toContain(s);
  expect(raw).not.toContain("Person B");
  expect(raw).not.toContain(`"user_id"`);
});

test("usage says that a student ID hash is stored and never returns it", async () => {
  const { alice, aliceDevice } = people();
  const { raw, body } = await usage(aliceDevice.key);
  expect(body.account.student_id_stored).toBe(true);
  const hash = t.ctx.db.get<{ h: string }>("SELECT student_id_hash AS h FROM users WHERE id = ?", alice.id)!.h;
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  const values: unknown[] = [];
  const walk = (v: unknown): void => {
    if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
    else values.push(v);
  };
  walk(JSON.parse(raw));
  expect(values).not.toContain(hash);
});

test("usage returns the newest 1000 request rows, all daily totals and all turns, newest first", async () => {
  const { alice, aliceDevice } = people();
  const t0 = t.clock.now();
  t.ctx.db.transaction(() => {
    for (let i = 0; i < 1001; i++) recordRequest(t.ctx, request(alice.id, { startedAt: t0 - i * DAY, durationMs: i }));
  });
  for (let i = 0; i < 2; i++) {
    t.ctx.turns.admit(alice.id);
    t.clock.advance(1000);
    t.ctx.turns.release(alice.id);
  }
  const { body } = await usage(aliceDevice.key);
  expect(body.turns.map((x) => x.started_at)).toEqual([new Date(t0 + 1000).toISOString(), new Date(t0).toISOString()]);
  expect(body.requests).toHaveLength(1000);
  expect(body.requests[0]!.duration_ms).toBe(0);
  expect(body.requests[999]!.duration_ms).toBe(999);
  expect(body.daily).toHaveLength(1001);
  expect(body.daily[0]!.day > body.daily[1]!.day).toBe(true);
});

test("each turn in a person's records names its projects, archived ones included, after its requests are gone", async () => {
  const { alice, bob } = people();
  const setup = { kind: "setup" } as const;
  const [arm, other] = ["Robot arm", "Laser cutter guide"].map((name) => createProject(t.ctx, name, setup));
  const turnOf = (userId: number, projectIds: Array<number | null>) => {
    const a = t.ctx.turns.admit(userId);
    if (!a.ok) throw new Error("not admitted");
    for (const projectId of projectIds) recordRequest(t.ctx, request(userId, { turnId: a.turn.id, projectId }));
    t.clock.advance(1000);
    t.ctx.turns.release(userId);
  };
  turnOf(alice.id, [arm!.id, null, arm!.id]);
  turnOf(bob.id, [other!.id]);
  turnOf(alice.id, []);
  updateProject(t.ctx, arm!.id, { active: false }, setup);
  // Only the turn's own rows still name the project.
  t.ctx.settings.set("retention.daily_totals_days", 90, setup);
  t.clock.advance(100 * DAY);
  const device = seedDevice(t.ctx, alice.id, { withCode: true, name: "New laptop" });
  expect(runRetention(t.ctx)).toMatchObject({ requests: 4, dailyProjectTotals: 2, turns: 0 });

  const { raw, body } = await usage(device.key);
  expect(body.requests).toEqual([]);
  expect(body.daily_projects).toEqual([]);
  expect(body.turns.map((x) => x.projects)).toEqual([
    [],
    [
      { project_id: arm!.id, request_count: 2, busy_ms: 1600 },
      { project_id: null, request_count: 1, busy_ms: 800 },
    ],
  ]);
  expect(body.projects).toEqual([{ id: arm!.id, name: "Robot arm", active: false }]);
  expect(raw).not.toContain("Laser cutter guide");
});

test("a request from before machine time was recorded shows none", async () => {
  const { alice, aliceDevice } = people();
  recordRequest(t.ctx, request(alice.id));
  t.ctx.db.run("UPDATE requests SET busy_ms = NULL");
  expect((await usage(aliceDevice.key)).body.requests.map((r) => r.busy_ms)).toEqual([null]);
});

test("usage needs a device key", async () => {
  const res = await call(t.app, "GET", "/api/client/usage");
  expect(res.status).toBe(401);
});
