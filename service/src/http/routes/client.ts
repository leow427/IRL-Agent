import { AckNoticesRequest, PutProfileRequest, ReleaseRequest, RequireCodeRequest, type BrowsersResponse, type CodeResponse, type DeviceListResponse, type MeResponse, type NoticeResponse, type ProfileResponse, type ProjectListResponse, type ReleaseResponse, type RequireCodeResponse, type SignOutBrowsersResponse, type StatusResponse, type UsageResponse } from "@irl/shared";
import type { Context, Hono } from "hono";
import { sharingOf, type ServiceContext } from "../../context";
import { ApiError } from "../../errors";
import { countBrowsers, issueBrowserCode, signOutBrowsers } from "../../identity/browsers";
import { issueCode } from "../../identity/codes";
import { ackDeviceNotices, listDevicesForUser, pendingDeviceNotices, removeDevice, toDeviceInfo } from "../../identity/devices";
import { getProfile, putProfile, toProfileResponse } from "../../identity/profiles";
import { hasStudentIdHash, setRequireCode } from "../../identity/users";
import { listProjects, projectsForUser, toProjectInfo } from "../../records/projects";
import { reportsOf } from "../../records/reports";
import { projectsOfTurns, usageForUser } from "../../records/requests";
import { listOwnBookings } from "../../scheduler/bookings";
import { buildStatus } from "../../scheduler/status";
import type { AuditActor } from "../../records/audit";
import type { AppEnv } from "../app";
import { requireFullRights } from "../auth";
import { iso, parseBody, parseId, toAccountInfo } from "./device";
import { toReportInfo } from "./reports";
import { toBookingInfo } from "./sharing";

const actor = (c: Context<AppEnv>): AuditActor => ({ kind: "user", userId: c.var.user.id, deviceId: c.var.device.id });

/** Section 8.2: every query is scoped to the account the device key belongs to. requireDevice runs group-wide (app.ts). */
export function registerClient(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/api/client/me", (c) =>
    c.json({
      user: toAccountInfo(c.var.user),
      device: toDeviceInfo(c.var.device),
      client: { minimum_version: ctx.settings.get("client.min_version"), recommended_version: ctx.settings.get("client.recommended_version") },
      support_contact: ctx.settings.get("support.contact"),
    } satisfies MeResponse),
  );

  // PA-80: the notice and the usage rules, from settings.
  app.get("/api/client/notice", (c) =>
    c.json({ notice: ctx.settings.get("notice.recorded_text"), usage_rules: ctx.settings.get("notice.usage_rules_text") } satisfies NoticeResponse),
  );

  // Section 9.7 and PA-81: the caller's own profile. Editing needs full rights (section 5.6).
  app.get("/api/client/profile", (c) => c.json(toProfileResponse(getProfile(ctx.db, c.var.user.id)) satisfies ProfileResponse));

  app.put("/api/client/profile", requireFullRights, async (c) => {
    const { body, base_digest } = await parseBody(c, PutProfileRequest);
    return c.json(toProfileResponse(putProfile(ctx, c.var.user.id, body, "self", actor(c), base_digest)) satisfies ProfileResponse);
  });

  // Section 11.4: the projects a person can declare.
  app.get("/api/client/projects", (c) => c.json({ projects: listProjects(ctx.db, { activeOnly: true }).map(toProjectInfo) } satisfies ProjectListResponse));

  app.get("/api/client/devices", (c) =>
    c.json({
      devices: listDevicesForUser(ctx.db, c.var.user.id).map((d) => ({ ...toDeviceInfo(d), current: d.id === c.var.device.id })),
    } satisfies DeviceListResponse),
  );

  app.delete("/api/client/devices/:id", requireFullRights, (c) => {
    // Another account's device reads as missing (Routes table).
    if (!removeDevice(ctx, parseId(c.req.param("id"), "Device"), actor(c), c.var.user.id)) throw new ApiError("not_found", "Device not found.");
    return c.body(null, 204);
  });

  app.put("/api/client/require-code", requireFullRights, async (c) => {
    const { enabled } = await parseBody(c, RequireCodeRequest);
    const user = setRequireCode(ctx, c.var.user.id, enabled, actor(c));
    return c.json({ require_code: toAccountInfo(user).require_code } satisfies RequireCodeResponse);
  });

  // Owner decision: issuing a code needs full rights, unlike the plan's first draft.
  app.post("/api/client/codes", requireFullRights, (c) => {
    const { code, expiresAt } = issueCode(ctx, c.var.user.id, { kind: "self", userId: c.var.user.id }, actor(c));
    return c.json({ code, expires_at: iso(expiresAt) } satisfies CodeResponse);
  });

  // D-62: the booking page. A code and signing out need full rights, as a code for a new laptop and removing one do.
  app.get("/api/client/browsers", (c) =>
    c.json({ url: ctx.config.booking_site_url ?? null, signed_in: countBrowsers(ctx, c.var.user.id) } satisfies BrowsersResponse),
  );

  app.post("/api/client/browsers/code", requireFullRights, (c) => {
    if (ctx.config.booking_site_url === undefined) throw new ApiError("not_found", "The booking page is not set up.");
    const { code, expiresAt } = issueBrowserCode(ctx, c.var.device.id);
    return c.json({ code, expires_at: iso(expiresAt) } satisfies CodeResponse);
  });

  app.delete("/api/client/browsers", requireFullRights, (c) => c.json({ signed_out: signOutBrowsers(ctx, c.var.device) } satisfies SignOutBrowsersResponse));

  app.get("/api/client/device-notices", (c) => c.json({ notices: pendingDeviceNotices(ctx.db, c.var.device).map(toDeviceInfo) }));

  app.post("/api/client/device-notices/ack", async (c) => {
    const { through } = await parseBody(c, AckNoticesRequest);
    ackDeviceNotices(ctx.db, c.var.device.id, Date.parse(through));
    return c.body(null, 204);
  });

  // S-19 and section 4.6: the machine, the queue and the caller's own turn.
  app.get("/api/client/status", (c) => {
    const { scheduler } = sharingOf(ctx);
    // Transitions already due apply first (A-4), so a contact already timed out is not renewed by this poll.
    scheduler.reconcile();
    // A status poll is queue contact (S-18, PA-39).
    scheduler.touch(c.var.user.id);
    return c.json(buildStatus(ctx, c.var.user.id) satisfies StatusResponse);
  });

  // Section 12.3: the caller's own records only. PA-18: the newest 1000 request rows.
  app.get("/api/client/usage", (c) => {
    const user = c.var.user;
    const { daily, dailyProjects, turns, requests } = usageForUser(ctx.db, user.id, { limit: 1000 });
    const turnProjects = projectsOfTurns(ctx.db, turns.map((x) => x.id));
    return c.json({
      account: { ...toAccountInfo(user), created_at: iso(user.created_at), student_id_stored: hasStudentIdHash(ctx.db, user.id) },
      devices: listDevicesForUser(ctx.db, user.id).map(toDeviceInfo),
      browsers: countBrowsers(ctx, user.id),
      daily,
      turns: turns.map((x) => ({
        kind: x.kind,
        started_at: iso(x.startedAt),
        ended_at: x.endedAt === null ? null : iso(x.endedAt),
        end_reason: x.endReason,
        projects: turnProjects.get(x.id) ?? [],
      })),
      requests: requests.map((r) => ({ ...r, started_at: iso(r.started_at) })),
      // PA-50: every retained booking; -1 is SQLite's no limit.
      bookings: listOwnBookings(ctx.db, user.id, -1).map((b) => toBookingInfo(ctx.db, b, user.display_name, user.id)),
      reports: reportsOf(ctx.db, user.id).map(toReportInfo),
      profile: toProfileResponse(getProfile(ctx.db, user.id)),
      projects: projectsForUser(ctx.db, user.id).map(toProjectInfo),
      daily_projects: dailyProjects,
    } satisfies UsageResponse);
  });

  app.post("/api/client/release", async (c) => {
    const { turn_started_at } = await parseBody(c, ReleaseRequest);
    // A-4: what is due comes first, so that the check sees the turn that would end.
    sharingOf(ctx).scheduler.reconcile();
    const turn = ctx.turns.current(c.var.user.id);
    if (turn_started_at !== undefined && turn && turn.startedAt !== Date.parse(turn_started_at))
      throw new ApiError("invalid_state", "Another turn of yours has begun since you were asked, so nothing was ended.", { reason: "turn_not_current" });
    return c.json({ released: ctx.turns.release(c.var.user.id, turn_started_at === undefined ? undefined : turn?.id) !== null } satisfies ReleaseResponse);
  });
}
