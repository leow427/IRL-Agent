import { afterEach, beforeEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS, PROJECT_HEADER } from "@irl/shared";
import { createEngineClient } from "../../src/gateway/upstream";
import { createProject, updateProject } from "../../src/records/projects";
import { sseCompletion, startFakeEngine } from "../support/fake-engine";
import { call, createTestContext, seedDevice, seedUser, TEST_ENGINE_KEY } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let stopFake: (() => void) | null = null;
beforeEach(async () => {
  t = createTestContext();
  const fake = await startFakeEngine(sseCompletion("hi", { prompt_tokens: 11, completion_tokens: 7 }));
  stopFake = fake.stop;
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
});
afterEach(() => {
  stopFake?.();
  t.cleanup();
});

const NAME = "MARKER-project-7c1e";
const body = { model: "whatever", messages: [{ role: "user", content: "hello" }] };
const chat = (key: string, project?: string) =>
  call(t.app, "POST", "/v1/chat/completions", { key, body, headers: project === undefined ? {} : { [PROJECT_HEADER]: project } });

function setup() {
  const a = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const b = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  const admin = { kind: "user" as const, userId: a.id, deviceId: null };
  const project = createProject(t.ctx, NAME, admin);
  return { a, b, aKey: seedDevice(t.ctx, a.id).key, bKey: seedDevice(t.ctx, b.id).key, project, admin };
}

const requestProjects = () => t.ctx.db.all<{ outcome: string; project_id: number | null }>("SELECT outcome, project_id FROM requests ORDER BY id");
const projectTotals = () => t.ctx.db.all("SELECT user_id, project_id, request_count, prompt_tokens, completion_tokens FROM daily_project_totals ORDER BY user_id");

test("11.4: a request with X-IRL-Project records the project and adds to the daily project totals", async () => {
  const { a, aKey, project } = setup();
  for (let i = 0; i < 2; i++) expect((await chat(aKey, String(project.id))).status).toBe(200);
  expect((await chat(aKey)).status).toBe(200);
  expect(requestProjects()).toEqual([
    { outcome: "ok", project_id: project.id },
    { outcome: "ok", project_id: project.id },
    { outcome: "ok", project_id: null },
  ]);
  expect(projectTotals()).toEqual([{ user_id: a.id, project_id: project.id, request_count: 2, prompt_tokens: 22, completion_tokens: 14 }]);
  expect(t.ctx.db.get<{ busy_ms: number }>("SELECT busy_ms FROM daily_project_totals")!.busy_ms).toBeGreaterThanOrEqual(0);
  // A project name never appears in a log line.
  expect(t.logLines.join("\n")).not.toContain(NAME);
});

test("an unknown or archived project is recorded as none and the request is still served", async () => {
  const { aKey, project, admin } = setup();
  for (const raw of ["999", "abc", "07", ""]) expect((await chat(aKey, raw)).status).toBe(200);
  updateProject(t.ctx, project.id, { active: false }, admin);
  expect((await chat(aKey, String(project.id))).status).toBe(200);
  expect(requestProjects().map((r) => r.project_id)).toEqual([null, null, null, null, null]);
  expect(projectTotals()).toEqual([]);
});

test("a refused request records the project but adds nothing to the project's token totals", async () => {
  const { aKey, bKey, project } = setup();
  expect((await chat(aKey)).status).toBe(200);
  // Person A holds the walk-up turn, so Person B is refused.
  const res = await chat(bKey, String(project.id));
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect(requestProjects()).toEqual([
    { outcome: "ok", project_id: null },
    { outcome: "refused", project_id: project.id },
  ]);
  expect(projectTotals()).toEqual([]);
});
