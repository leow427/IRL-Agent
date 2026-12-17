import { afterEach, beforeEach, expect, test } from "bun:test";
import { AdminBookingListResponse, BookingResponse, CalendarResponse, OwnBookingsResponse, ProjectListResponse, ProjectResponse, UsageResponse } from "@irl/shared";
import { updateUser } from "../../src/identity/users";
import { createProject } from "../../src/records/projects";
import { localDay, recordRequest, type RequestRecord } from "../../src/records/requests";
import { runRetention } from "../../src/records/retention";
import { call, seedDevice } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const iso = (ms: number) => new Date(ms).toISOString();

type Person = ReturnType<SharingTestContext["user"]>;

let t: SharingTestContext;
let pa: Person;
let pb: Person;
let adminId: number;
let adminKey: string;
beforeEach(() => {
  t = createSharingTestContext();
  pa = t.user("Person A");
  pb = t.user("Person B");
  adminId = t.user("Person C").user.id;
  updateUser(t.ctx, adminId, { role: "admin" }, { kind: "setup" });
  adminKey = seedDevice(t.ctx, adminId, { withCode: true }).key;
});
afterEach(() => t.cleanup());

const admin = () => ({ kind: "user" as const, userId: adminId, deviceId: null });
const req = (key: string, method: string, path: string, body?: unknown) => call(t.app, method, path, { key, ...(body === undefined ? {} : { body }) });
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error;
const audit = (action: string) =>
  t.ctx.db.all<{ actor_user_id: number | null; target_kind: string | null; target_id: string | null; details: string }>(
    "SELECT actor_user_id, target_kind, target_id, details FROM audit_log WHERE action = ? ORDER BY id",
    action,
  );
const book = (key: string, start: number, end: number, project_id?: number) =>
  req(key, "POST", "/api/client/bookings", { start_at: iso(start), end_at: iso(end), ...(project_id === undefined ? {} : { project_id }) });

const record = (userId: number, over: Partial<RequestRecord> = {}): RequestRecord => ({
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

test("staff list active projects only, sorted by name", async () => {
  createProject(t.ctx, "rover", admin());
  const archived = createProject(t.ctx, "Archive", admin());
  createProject(t.ctx, "Drone", admin());
  t.ctx.db.run("UPDATE projects SET active = 0 WHERE id = ?", archived.id);
  const res = await req(pa.key, "GET", "/api/client/projects");
  expect(res.status).toBe(200);
  expect(ProjectListResponse.parse(await res.json()).projects.map((p) => [p.name, p.active])).toEqual([
    ["Drone", true],
    ["rover", true],
  ]);
  expect((await call(t.app, "GET", "/api/client/projects")).status).toBe(401);
});

test("admins create, rename and archive projects, each audited", async () => {
  const created = await req(adminKey, "POST", "/api/admin/projects", { name: "  Drone  " });
  expect(created.status).toBe(201);
  const { project } = ProjectResponse.parse(await created.json());
  expect(project).toEqual({ id: project.id, name: "Drone", active: true });
  expect(await errorOf(await req(adminKey, "POST", "/api/admin/projects", { name: "DRONE" }))).toEqual({
    code: "invalid_request",
    message: "A project with that name already exists.",
  });
  for (const name of ["", "   ", "x".repeat(61)]) expect((await req(adminKey, "POST", "/api/admin/projects", { name })).status).toBe(400);
  expect((await req(adminKey, "POST", "/api/admin/projects", { name: "x".repeat(60) })).status).toBe(201);

  const renamed = await req(adminKey, "PATCH", `/api/admin/projects/${project.id}`, { name: "Drone Lab" });
  expect(ProjectResponse.parse(await renamed.json()).project).toEqual({ id: project.id, name: "Drone Lab", active: true });
  const archived = await req(adminKey, "PATCH", `/api/admin/projects/${project.id}`, { active: false });
  expect(ProjectResponse.parse(await archived.json()).project).toEqual({ id: project.id, name: "Drone Lab", active: false });
  expect((await req(adminKey, "PATCH", `/api/admin/projects/${project.id}`, {})).status).toBe(400);
  for (const name of ["", "   ", "x".repeat(61)]) expect((await req(adminKey, "PATCH", `/api/admin/projects/${project.id}`, { name })).status).toBe(400);
  expect(t.ctx.db.get<{ name: string }>("SELECT name FROM projects WHERE id = ?", project.id)!.name).toBe("Drone Lab");
  expect((await req(adminKey, "PATCH", "/api/admin/projects/999", { active: true })).status).toBe(404);

  // The admin list keeps archived projects.
  const list = ProjectListResponse.parse(await (await req(adminKey, "GET", "/api/admin/projects")).json());
  expect(list.projects.map((p) => [p.name, p.active])).toEqual([
    ["Drone Lab", false],
    ["x".repeat(60), true],
  ]);
  // Audited without names.
  expect(audit("project.created")[0]).toEqual({ actor_user_id: adminId, target_kind: "project", target_id: String(project.id), details: "{}" });
  expect(audit("project.updated")).toEqual([
    { actor_user_id: adminId, target_kind: "project", target_id: String(project.id), details: JSON.stringify({ name_changed: true }) },
    { actor_user_id: adminId, target_kind: "project", target_id: String(project.id), details: JSON.stringify({ active: false }) },
  ]);
  expect(JSON.stringify(t.ctx.db.all("SELECT details FROM audit_log"))).not.toContain("Drone");
});

test("staff cannot reach the admin project routes", async () => {
  const p = createProject(t.ctx, "Drone", admin());
  for (const [method, path, body] of [
    ["GET", "/api/admin/projects", undefined],
    ["POST", "/api/admin/projects", { name: "Rover" }],
    ["PATCH", `/api/admin/projects/${p.id}`, { active: false }],
  ] as const) {
    const res = await req(pa.key, method, path, body);
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe("forbidden");
  }
  expect(t.ctx.db.get<{ n: number; active: number }>("SELECT COUNT(*) AS n, MIN(active) AS active FROM projects")).toEqual({ n: 1, active: 1 });
});

test("a booking may carry an active project and returns it", async () => {
  const p = createProject(t.ctx, "Drone", admin());
  const res = await book(pa.key, at(16), at(17), p.id);
  expect(res.status).toBe(201);
  const { booking } = BookingResponse.parse(await res.json());
  expect(booking.project).toEqual({ id: p.id, name: "Drone" });
  // Without a project.
  const plain = BookingResponse.parse(await (await book(pa.key, at(17), at(18))).json()).booking;
  expect(plain.project).toBeNull();
  // The owner's own lists show it.
  const own = OwnBookingsResponse.parse(await (await req(pa.key, "GET", "/api/client/bookings")).json());
  expect(own.bookings.find((b) => b.id === booking.id)!.project).toEqual({ id: p.id, name: "Drone" });
  // An unknown or archived project is refused and nothing is booked.
  const archived = createProject(t.ctx, "Rover", admin());
  t.ctx.db.run("UPDATE projects SET active = 0 WHERE id = ?", archived.id);
  for (const id of [999, archived.id]) {
    const refused = await book(pa.key, at(19), at(20), id);
    expect(refused.status).toBe(400);
    expect(await errorOf(refused)).toEqual({ code: "invalid_request", message: "Unknown project." });
  }
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM bookings")!.n).toBe(2);
  // A booking keeps its project after the project is archived.
  t.ctx.db.run("UPDATE projects SET active = 0 WHERE id = ?", p.id);
  const after = OwnBookingsResponse.parse(await (await req(pa.key, "GET", "/api/client/bookings")).json());
  expect(after.bookings.find((b) => b.id === booking.id)!.project).toEqual({ id: p.id, name: "Drone" });
});

test("11.2: another person's booking shows its owner's name but not its project", async () => {
  const p = createProject(t.ctx, "Drone", admin());
  const { booking } = BookingResponse.parse(await (await book(pa.key, at(16), at(17), p.id)).json());
  const seenByB = CalendarResponse.parse(await (await req(pb.key, "GET", "/api/client/calendar")).json());
  expect(seenByB.bookings).toHaveLength(1);
  expect(seenByB.bookings[0]).toMatchObject({ id: booking.id, owner: { display_name: "Person A" }, yours: false, project: null });
  expect(JSON.stringify(seenByB)).not.toContain("Drone");
  const seenByA = CalendarResponse.parse(await (await req(pa.key, "GET", "/api/client/calendar")).json());
  expect(seenByA.bookings[0]!.project).toEqual({ id: p.id, name: "Drone" });
  // Admins see every booking's project.
  const adminList = AdminBookingListResponse.parse(await (await req(adminKey, "GET", `/api/admin/bookings?from=${iso(at(15))}&to=${iso(at(18))}`)).json());
  expect(adminList.bookings[0]!.project).toEqual({ id: p.id, name: "Drone" });
});

test("the usage response lists the person's projects and daily project totals", async () => {
  const drone = createProject(t.ctx, "Drone", admin());
  const rover = createProject(t.ctx, "Rover", admin());
  const unused = createProject(t.ctx, "Unused", admin());
  const booked = createProject(t.ctx, "Booked", admin());
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, promptTokens: 11, completionTokens: 7 }));
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, promptTokens: 1, completionTokens: 1, busyMs: 200 }));
  recordRequest(t.ctx, record(pa.user.id));
  recordRequest(t.ctx, record(pb.user.id, { projectId: unused.id }));
  t.clock.jump(DAY);
  recordRequest(t.ctx, record(pa.user.id, { projectId: rover.id }));
  // Archived after use: still listed, so the records keep its name.
  t.ctx.db.run("UPDATE projects SET active = 0 WHERE id = ?", rover.id);
  expect((await book(pa.key, t.clock.now() + 60 * MIN, t.clock.now() + 120 * MIN, booked.id)).status).toBe(201);

  const res = await req(pa.key, "GET", "/api/client/usage");
  expect(res.status).toBe(200);
  const raw = await res.text();
  const body = UsageResponse.parse(JSON.parse(raw));
  expect(body.projects).toEqual([
    { id: booked.id, name: "Booked", active: true },
    { id: drone.id, name: "Drone", active: true },
    { id: rover.id, name: "Rover", active: false },
  ]);
  const day0 = localDay(at(15), "America/Chicago");
  const day1 = localDay(at(15) + DAY, "America/Chicago");
  expect(body.daily_projects).toEqual([
    { day: day1, project_id: rover.id, request_count: 1, prompt_tokens: 10, completion_tokens: 5, busy_ms: 800 },
    { day: day0, project_id: drone.id, request_count: 2, prompt_tokens: 12, completion_tokens: 8, busy_ms: 1000 },
  ]);
  expect(body.requests.map((r) => r.project_id)).toEqual([rover.id, null, drone.id, drone.id]);
  expect(raw).not.toContain("Unused");
});

test("retention removes old daily project totals", () => {
  const drone = createProject(t.ctx, "Drone", admin());
  const now = t.clock.now();
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, startedAt: now - 400 * DAY }));
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, startedAt: now - 300 * DAY }));
  const report = runRetention(t.ctx);
  expect(report.dailyProjectTotals).toBe(1);
  expect(report.dailyTotals).toBe(1);
  expect(t.ctx.db.all<{ day: string }>("SELECT day FROM daily_project_totals").map((r) => r.day)).toEqual([localDay(now - 300 * DAY, t.ctx.config.lab_time_zone)]);
});

test("per-project daily totals count each outcome as the daily totals do", () => {
  const drone = createProject(t.ctx, "Drone", admin());
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, promptTokens: 11, completionTokens: 7, busyMs: 900 }));
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, outcome: "error", errorCode: "stalled", httpStatus: 503, promptTokens: 3, completionTokens: null, busyMs: 400 }));
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, outcome: "cancelled", errorCode: "client_disconnected", httpStatus: 499, promptTokens: 2, completionTokens: 1, busyMs: 50 }));
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, outcome: "refused", errorCode: "machine_busy", httpStatus: 423, promptTokens: null, completionTokens: null, ttftMs: null, busyMs: 0 }));
  const cols = "day, request_count, prompt_tokens, completion_tokens, busy_ms";
  const daily = t.ctx.db.all(`SELECT ${cols} FROM daily_totals WHERE user_id = ?`, pa.user.id);
  expect(daily).toEqual([{ day: localDay(t.clock.now(), "America/Chicago"), request_count: 3, prompt_tokens: 16, completion_tokens: 8, busy_ms: 1350 }]);
  expect(t.ctx.db.all(`SELECT ${cols} FROM daily_project_totals WHERE user_id = ? AND project_id = ?`, pa.user.id, drone.id)).toEqual(daily);
});

test("the usage response keeps a project's name after its request rows expire", async () => {
  const drone = createProject(t.ctx, "Drone", admin());
  const startedAt = t.clock.now() - 100 * DAY;
  recordRequest(t.ctx, record(pa.user.id, { projectId: drone.id, startedAt }));
  expect(runRetention(t.ctx).requests).toBe(1);
  const body = UsageResponse.parse(await (await req(pa.key, "GET", "/api/client/usage")).json());
  expect(body.requests).toEqual([]);
  expect(body.projects).toEqual([{ id: drone.id, name: "Drone", active: true }]);
  expect(body.daily_projects).toEqual([
    { day: localDay(startedAt, "America/Chicago"), project_id: drone.id, request_count: 1, prompt_tokens: 10, completion_tokens: 5, busy_ms: 800 },
  ]);
});
