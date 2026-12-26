import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createProject, updateProject } from "../../../service/src/records/projects";
import { call } from "../../../service/test/support/harness";
import { flush, until } from "../../../service/test/support/wait";
import { CHAT, DIR, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const SETUP = { kind: "setup" } as const;

test("11.4: the project is asked once per folder and sent with each request", async () => {
  const s = await pluginService(cleanups);
  const arm = createProject(s.t.ctx, "Robot arm", SETUP);
  createProject(s.t.ctx, "Conveyor", SETUP);
  const w = await pluginWindow(s, cleanups);

  // PA-84: the first request in a folder with no answer is sent at once, without a project, and the folder is asked.
  expect((await w.request())["x-irl-project"]).toBeUndefined();
  expect(w.asks("project")).toEqual([{ directory: DIR }]);
  await w.request("ses_child");
  expect(w.asks("project")).toHaveLength(1);

  expect(await w.call("projects", {})).toMatchObject({ ok: true, output: { projects: [{ name: "Conveyor" }, { name: "Robot arm" }] } });
  expect(await w.call("set_project", { directory: DIR, project_id: arm.id })).toEqual({ ok: true, output: {} });
  expect((await w.request())["x-irl-project"]).toBe(String(arm.id));
  // A subagent works in its parent's folder.
  expect((await w.request("ses_child"))["x-irl-project"]).toBe(String(arm.id));
  // The service records the declared project.
  expect(s.t.ctx.db.get<{ project_id: number }>("SELECT project_id FROM requests ORDER BY id DESC LIMIT 1")).toEqual({ project_id: arm.id });

  // Another folder is asked on its own.
  expect((await w.request("ses_other"))["x-irl-project"]).toBeUndefined();
  expect(w.asks("project")).toEqual([{ directory: DIR }, { directory: "/work/other" }]);
  // The folder's path is stored only as its SHA-256.
  const hash = createHash("sha256").update(DIR).digest("hex");
  expect(await s.storage.get(`project:${hash}`)).toBe(arm.id);
  expect(JSON.stringify(await Bun.file(`${s.dataDir}/state.json`).json())).not.toContain(DIR);
});

test("Not an IRL project is remembered and sends no header", async () => {
  const s = await pluginService(cleanups);
  createProject(s.t.ctx, "Robot arm", SETUP);
  const w = await pluginWindow(s, cleanups);
  await w.request();
  expect(await w.call("set_project", { directory: DIR, project_id: null })).toEqual({ ok: true, output: {} });
  expect((await w.request())["x-irl-project"]).toBeUndefined();
  expect(w.asks("project")).toHaveLength(1);

  // The next client run remembers the answer.
  const next = await pluginWindow(s, cleanups);
  expect((await next.request())["x-irl-project"]).toBeUndefined();
  expect(next.asks("project")).toEqual([]);
});

test("an archived project is asked again", async () => {
  const s = await pluginService(cleanups);
  const arm = createProject(s.t.ctx, "Robot arm", SETUP);
  const w = await pluginWindow(s, cleanups);
  await w.call("set_project", { directory: DIR, project_id: arm.id });
  updateProject(s.t.ctx, arm.id, { active: false }, SETUP);

  const next = await pluginWindow(s, cleanups);
  await next.request();
  await until(() => next.asks("project").length === 1);
  expect(next.asks("project")).toEqual([{ directory: DIR }]);
  expect((await next.request())["x-irl-project"]).toBeUndefined();
  expect(next.asks("project")).toHaveLength(1);
});

test("a stored project is sent at once while the check of the active projects is still waiting", async () => {
  const s = await pluginService(cleanups);
  const arm = createProject(s.t.ctx, "Robot arm", SETUP);
  const w = await pluginWindow(s, cleanups);
  await w.call("set_project", { directory: DIR, project_id: arm.id });
  s.net.hang.add("/api/client/projects");
  const next = await pluginWindow(s, cleanups);
  expect((await next.request())["x-irl-project"]).toBe(String(arm.id));
  await until(() => s.sent.some((r) => r.path === "/api/client/projects"));
  expect(next.asks("project")).toEqual([]);
});

test("a stored project is checked once per folder in a run, and checked again at the next request after a failed check", async () => {
  const s = await pluginService(cleanups);
  const arm = createProject(s.t.ctx, "Robot arm", SETUP);
  const w = await pluginWindow(s, cleanups);
  await w.call("set_project", { directory: DIR, project_id: arm.id });
  const checks = () => s.sent.filter((r) => r.path === "/api/client/projects").length;
  s.net.down.add("/api/client/projects");
  const next = await pluginWindow(s, cleanups);
  expect((await next.request())["x-irl-project"]).toBe(String(arm.id));
  await until(() => checks() === 1);
  // The failed check is made again at the next request, which succeeds, and then no more in this run.
  s.net.down.delete("/api/client/projects");
  await next.request();
  await until(() => checks() === 2);
  await next.request("ses_child");
  await next.request();
  expect(checks()).toBe(2);
  expect(next.asks("project")).toEqual([]);
});

test("a request that waits in the queue asks once it is answered, and not when the folder was answered meanwhile", async () => {
  for (const meanwhile of [false, true]) {
    const s = await pluginService(cleanups);
    const a = s.t.user("Person A");
    const w = await pluginWindow(s, cleanups);
    expect((await call(s.t.app, "POST", CHAT, { key: a.key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } })).status).toBe(200);
    const request = w.request();
    const waiting = async (held: boolean) => {
      while (((await w.snapshot()).hold !== null) !== held) await flush();
    };
    await waiting(true);
    await flush();
    expect(w.asks("project")).toEqual([]);
    if (meanwhile) await w.call("set_project", { directory: DIR, project_id: null });
    await call(s.t.app, "POST", "/api/client/release", { key: a.key });
    await w.call("rejoin", {});
    await request;
    expect(w.asks("project")).toEqual(meanwhile ? [] : [{ directory: DIR }]);
  }
});

test("a project that is active again is declared again in the same run", async () => {
  const s = await pluginService(cleanups);
  const arm = createProject(s.t.ctx, "Robot arm", SETUP);
  const w = await pluginWindow(s, cleanups);
  await w.call("set_project", { directory: DIR, project_id: arm.id });
  updateProject(s.t.ctx, arm.id, { active: false }, SETUP);
  const next = await pluginWindow(s, cleanups);
  await next.request();
  await until(() => next.asks("project").length === 1);
  updateProject(s.t.ctx, arm.id, { active: true }, SETUP);
  const checks = () => s.sent.filter((r) => r.path === "/api/client/projects").length;
  await next.request();
  await until(() => checks() === 2);
  await flush();
  expect((await next.request())["x-irl-project"]).toBe(String(arm.id));
  // It was asked about once, and an active project needs no further check.
  expect([next.asks("project").length, checks()]).toEqual([1, 2]);
});

test("a check that ends after the person has given another answer asks nothing", async () => {
  const s = await pluginService(cleanups);
  const [arm, conveyor] = [createProject(s.t.ctx, "Robot arm", SETUP), createProject(s.t.ctx, "Conveyor", SETUP)];
  const w = await pluginWindow(s, cleanups);
  await w.call("set_project", { directory: DIR, project_id: arm.id });
  updateProject(s.t.ctx, arm.id, { active: false }, SETUP);
  let open: () => void = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const next = await pluginWindow({ ...s, fetch: async (req) => (new URL(req.url).pathname === "/api/client/projects" && (await gate), s.fetch(req)) }, cleanups);
  await next.request();
  await next.call("set_project", { directory: DIR, project_id: conveyor.id });
  open();
  await until(() => s.sent.some((r) => r.path === "/api/client/projects"));
  await flush();
  expect(next.asks("project")).toEqual([]);
});
