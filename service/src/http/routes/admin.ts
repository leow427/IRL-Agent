import {
  AuditListQuery,
  CreateProjectRequest,
  CreateUserRequest,
  PutProfileRequest,
  SecurityEventListQuery,
  SetSettingRequest,
  UpdateProjectRequest,
  UpdateUserRequest,
  type AdminDeviceListResponse,
  type AdminUser,
  type AuditEntry,
  type AuditListResponse,
  type AuditVerifyResponse,
  type ProfileResponse,
  type ProjectListResponse,
  type ProjectResponse,
  type SettingsResponse,
} from "@irl/shared";
import type { Context, Hono } from "hono";
import type { ServiceContext } from "../../context";
import { ApiError } from "../../errors";
import { issueCode } from "../../identity/codes";
import { listAllDevices, listDevicesForUser, removeDevice } from "../../identity/devices";
import { getProfile, putProfile, toProfileResponse } from "../../identity/profiles";
import { createUser, disableUser, listUsers, requireActiveUser, updateUser, type UserRow } from "../../identity/users";
import { createProject, listProjects, toProjectInfo, updateProject } from "../../records/projects";
import { listAudit, verifyAuditChain, type AuditActor, type AuditRow } from "../../records/audit";
import { listSecurityEvents } from "../../records/security-events";
import type { SettingKey } from "../../settings";
import { settingsCatalog } from "../../settings-info";
import type { AppEnv } from "../app";
import { iso, parseBody, parseId, parseQuery, toAccountInfo, toDeviceInfo } from "./device";

export const actor = (c: Context<AppEnv>): AuditActor => ({ kind: "user", userId: c.var.user.id, deviceId: c.var.device.id });

const toAdminUser = (u: UserRow & { device_count: number }): AdminUser => ({
  id: u.id,
  display_name: u.display_name,
  role: u.role,
  status: u.status,
  require_code: toAccountInfo(u).require_code,
  created_at: iso(u.created_at),
  disabled_at: u.disabled_at === null ? null : iso(u.disabled_at),
  device_count: u.device_count,
});

/** 9999-12-31, the last day a timestamp in the API can hold. */
const LAST_MS = Date.UTC(9999, 11, 31);
const idOrNull = (v: unknown) => (typeof v === "number" ? v : null);

/** A planted row may hold any value, and must not hide the log that the check reports as broken: an unusable time reads as 1970. */
const toAuditEntry = (r: AuditRow): AuditEntry => ({
  ...r,
  at: iso(r.at >= 0 && r.at <= LAST_MS ? r.at : 0),
  actor_user_id: idOrNull(r.actor_user_id),
  actor_device_id: idOrNull(r.actor_device_id),
});

/** requireDevice and requireAdmin run group-wide (app.ts), so every route here is checked for the admin role. */
export function registerAdmin(app: Hono<AppEnv>, ctx: ServiceContext): void {
  const userResponse = (u: UserRow) => ({ user: toAdminUser({ ...u, device_count: listDevicesForUser(ctx.db, u.id).length }) });

  app.get("/api/admin/users", (c) => c.json({ users: listUsers(ctx.db).map(toAdminUser) }));

  app.post("/api/admin/users", async (c) => {
    const body = await parseBody(c, CreateUserRequest);
    const user = createUser(ctx, { displayName: body.display_name, studentId: body.student_id, role: body.role }, actor(c));
    return c.json(userResponse(user), 201);
  });

  app.patch("/api/admin/users/:id", async (c) => {
    const id = parseId(c.req.param("id"), "Account");
    const body = await parseBody(c, UpdateUserRequest);
    return c.json(userResponse(updateUser(ctx, id, { displayName: body.display_name, role: body.role, studentId: body.student_id }, actor(c))));
  });

  app.post("/api/admin/users/:id/disable", (c) => c.json(userResponse(disableUser(ctx, parseId(c.req.param("id"), "Account"), actor(c)))));

  app.post("/api/admin/users/:id/codes", (c) => {
    const { code, expiresAt } = issueCode(ctx, parseId(c.req.param("id"), "Account"), { kind: "admin", userId: c.var.user.id }, actor(c));
    return c.json({ code, expires_at: iso(expiresAt) });
  });

  // PA-81: an admin reads and edits any active account's profile.
  app.get("/api/admin/users/:id/profile", (c) => {
    const id = requireActiveUser(ctx.db, parseId(c.req.param("id"), "Account")).id;
    return c.json(toProfileResponse(getProfile(ctx.db, id)) satisfies ProfileResponse);
  });

  app.put("/api/admin/users/:id/profile", async (c) => {
    const id = parseId(c.req.param("id"), "Account");
    const { body, base_digest } = await parseBody(c, PutProfileRequest);
    return c.json(toProfileResponse(putProfile(ctx, id, body, "admin", actor(c), base_digest)) satisfies ProfileResponse);
  });

  // PA-83: every project, archived ones included. Projects are archived, never deleted.
  app.get("/api/admin/projects", (c) => c.json({ projects: listProjects(ctx.db, { activeOnly: false }).map(toProjectInfo) } satisfies ProjectListResponse));

  app.post("/api/admin/projects", async (c) => {
    const { name } = await parseBody(c, CreateProjectRequest);
    return c.json({ project: toProjectInfo(createProject(ctx, name, actor(c))) } satisfies ProjectResponse, 201);
  });

  app.patch("/api/admin/projects/:id", async (c) => {
    const id = parseId(c.req.param("id"), "Project");
    const body = await parseBody(c, UpdateProjectRequest);
    return c.json({ project: toProjectInfo(updateProject(ctx, id, body, actor(c))) } satisfies ProjectResponse);
  });

  app.get("/api/admin/devices", (c) =>
    c.json({
      devices: listAllDevices(ctx.db).map((d) => ({ ...toDeviceInfo(d), user_id: d.user_id, user_display_name: d.user_display_name })),
      now: iso(ctx.clock.now()),
    } satisfies AdminDeviceListResponse),
  );

  app.delete("/api/admin/devices/:id", (c) => {
    if (!removeDevice(ctx, parseId(c.req.param("id"), "Device"), actor(c))) throw new ApiError("not_found", "Device not found.");
    return c.body(null, 204);
  });

  app.get("/api/admin/audit", (c) => {
    const q = parseQuery(c, AuditListQuery);
    // One row past the page says whether another page follows.
    const rows = listAudit(ctx.db, { afterId: q.after_id, beforeId: q.before_id, order: q.order, action: q.action, userId: q.user_id, limit: q.limit + 1 });
    const page = rows.slice(0, q.limit);
    const next = rows.length > q.limit ? page.at(-1)!.id : null;
    return c.json({ entries: page.map(toAuditEntry), next_after_id: q.order === "asc" ? next : null, next_before_id: q.order === "desc" ? next : null } satisfies AuditListResponse);
  });

  app.get("/api/admin/audit/verify", (c) => {
    const r = verifyAuditChain(ctx.db);
    return c.json((r.ok ? { ok: true, checked: r.checked } : { ok: false, broken_at_id: r.brokenAtId }) satisfies AuditVerifyResponse);
  });

  app.get("/api/admin/security-events", (c) => {
    const { limit } = parseQuery(c, SecurityEventListQuery);
    return c.json({ events: listSecurityEvents(ctx.db, { limit }).map((e) => ({ ...e, at: iso(e.at) })) });
  });

  const settingsResponse = () => {
    const settings = ctx.settings.all();
    return { settings, catalog: settingsCatalog(settings) } satisfies SettingsResponse;
  };
  app.get("/api/admin/settings", (c) => c.json(settingsResponse()));

  app.put("/api/admin/settings/:key", async (c) => {
    const { value } = await parseBody(c, SetSettingRequest);
    // Settings.set refuses an unknown key with not_found and validates the value.
    ctx.settings.set(c.req.param("key") as SettingKey, value, actor(c));
    return c.json(settingsResponse());
  });
}
