import { afterEach, beforeEach, expect, test } from "bun:test";
import { ApiError } from "../../src/errors";
import { activeProjectId, createProject, listProjects, updateProject } from "../../src/records/projects";
import { createTestContext, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const admin = (userId: number) => ({ kind: "user" as const, userId, deviceId: null });

function refusal(f: () => unknown): ApiError {
  try {
    f();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("not refused");
}

test("PA-83: names are unique ignoring case and projects are archived, never deleted", () => {
  const { id } = seedUser(t.ctx, { role: "admin" });
  const drone = createProject(t.ctx, "Drone", admin(id));
  expect(drone).toMatchObject({ name: "Drone", active: 1 });
  const dup = refusal(() => createProject(t.ctx, "dRONE", admin(id)));
  expect(dup.code).toBe("invalid_request");
  expect(dup.message).toBe("A project with that name already exists.");
  const rover = createProject(t.ctx, "Rover", admin(id));
  expect(refusal(() => updateProject(t.ctx, rover.id, { name: "drone" }, admin(id))).message).toBe("A project with that name already exists.");
  // A change of case of its own name is a rename, not a clash.
  expect(updateProject(t.ctx, drone.id, { name: "DRONE" }, admin(id)).name).toBe("DRONE");
  // Archived: listed for admins, hidden from the active list, and the row stays.
  updateProject(t.ctx, drone.id, { active: false }, admin(id));
  expect(listProjects(t.ctx.db, { activeOnly: true }).map((p) => p.name)).toEqual(["Rover"]);
  expect(listProjects(t.ctx.db, { activeOnly: false }).map((p) => [p.name, p.active])).toEqual([
    ["DRONE", 0],
    ["Rover", 1],
  ]);
  // An archived project's name stays taken.
  expect(refusal(() => createProject(t.ctx, "drone", admin(id))).code).toBe("invalid_request");
  expect(refusal(() => updateProject(t.ctx, 999, { active: false }, admin(id))).code).toBe("not_found");
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM projects")!.n).toBe(2);
});

test("activeProjectId accepts only the decimal id of an active project", () => {
  const { id } = seedUser(t.ctx, { role: "admin" });
  // Six projects, so the seventh has id 7.
  for (const n of ["A", "B", "C", "D", "E", "F"]) createProject(t.ctx, n, admin(id));
  const seventh = createProject(t.ctx, "G", admin(id));
  expect(seventh.id).toBe(7);
  expect(activeProjectId(t.ctx.db, "7")).toBe(7);
  for (const raw of ["07", "7.0", "-1", "", undefined, "abc", " 7", "7 ", "+7", "1e1", "99999999999999999999"]) expect(activeProjectId(t.ctx.db, raw)).toBeNull();
  updateProject(t.ctx, 7, { active: false }, admin(id));
  expect(activeProjectId(t.ctx.db, "7")).toBeNull();
  expect(activeProjectId(t.ctx.db, "8")).toBeNull();
});

test("migration 0005 creates projects and daily_project_totals as the Data model says", () => {
  const columns = (table: string) =>
    t.ctx.db
      .all<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(`PRAGMA table_info(${table})`)
      .map((c) => [c.name, c.type, c.notnull, c.dflt_value, c.pk]);
  expect(columns("projects")).toEqual([
    ["id", "INTEGER", 0, null, 1],
    ["name", "TEXT", 1, null, 0],
    ["active", "INTEGER", 1, "1", 0],
    ["created_at", "INTEGER", 1, null, 0],
  ]);
  expect(columns("daily_project_totals")).toEqual([
    ["day", "TEXT", 1, null, 1],
    ["user_id", "INTEGER", 1, null, 2],
    ["project_id", "INTEGER", 1, null, 3],
    ...["request_count", "prompt_tokens", "completion_tokens", "busy_ms"].map((c) => [c, "INTEGER", 1, "0", 0]),
  ]);
  // The unique name ignores case in the database too.
  t.ctx.db.run("INSERT INTO projects (name, created_at) VALUES ('Drone', 0)");
  expect(() => t.ctx.db.run("INSERT INTO projects (name, created_at) VALUES ('DRONE', 0)")).toThrow();
});
