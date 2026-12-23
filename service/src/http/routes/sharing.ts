import {
  CalendarQuery,
  CreateBookingRequest,
  ExtendBookingRequest,
  type BookingInfo,
  type BookingResponse,
  type CalendarResponse,
  type HereResponse,
  type OwnBookingsResponse,
  type QueueJoinResponse,
  type QueueLeaveResponse,
  type StillHereResponse,
} from "@irl/shared";
import type { Hono } from "hono";
import { sharingOf, type ServiceContext } from "../../context";
import type { Db } from "../../db/sqlite";
import { ApiError } from "../../errors";
import type { UserRow } from "../../identity/users";
import { projectRef } from "../../records/projects";
import { chargedForOwner, createBooking, extendBooking, listCalendar, listOwnBookings, type BookingRow } from "../../scheduler/bookings";
import { localDaySpans } from "../../scheduler/lab-time";
import { readDurations } from "../../scheduler/setting-constraints";
import { bookingRules } from "../../scheduler/status";
import type { AppEnv } from "../app";
import { iso, parseBody, parseId, parseQuery } from "./device";

const MAX_CALENDAR_SPAN_MS = 14 * 24 * 60 * 60 * 1000;
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

/** `project` only for the viewer's own booking, or for an admin route (`admin`), as section 11.2 shows it. */
export const toBookingInfo = (db: Db, b: BookingRow, ownerName: string, viewerId: number, admin = false): BookingInfo => ({
  id: b.id,
  owner: { display_name: ownerName },
  yours: b.owner_user_id === viewerId,
  start_at: iso(b.start_at),
  end_at: iso(b.end_at),
  state: b.state,
  started_at: isoOrNull(b.started_at),
  ended_at: isoOrNull(b.ended_at),
  end_reason: b.end_reason,
  project: admin || b.owner_user_id === viewerId ? projectRef(db, b.project_id) : null,
});

/** The default stays within the 14-day span when the horizon is longer. */
const defaultCalendarEnd = (ctx: ServiceContext, from: number) => from + Math.min(readDurations(ctx.settings).horizonMs, MAX_CALENDAR_SPAN_MS);

/** S-19, PA-48: current and upcoming bookings of everyone, with names, as `viewerId` sees them. */
export function calendarFor(ctx: ServiceContext, viewerId: number, span?: { from: number; to: number }): CalendarResponse {
  const from = span?.from ?? ctx.clock.now();
  const to = span?.to ?? defaultCalendarEnd(ctx, from);
  const blocks = ctx.db.all<{ id: number; start_at: number; end_at: number }>(
    "SELECT id, start_at, end_at FROM maintenance_blocks WHERE removed_at IS NULL AND start_at < ? AND end_at > ? ORDER BY start_at, id",
    to,
    from,
  );
  return {
    bookings: listCalendar(ctx.db, from, to).map((b) => toBookingInfo(ctx.db, b, b.owner_display_name, viewerId)),
    blocks: blocks.map((b) => ({ id: b.id, start_at: iso(b.start_at), end_at: iso(b.end_at) })),
    time_zone: ctx.config.lab_time_zone,
    rules: bookingRules(ctx.settings),
  };
}

/** The person's history, and the cap use of each local day from today to the horizon's last day. */
export function ownBookingsFor(ctx: ServiceContext, user: UserRow): OwnBookingsResponse {
  const now = ctx.clock.now();
  const d = readDurations(ctx.settings);
  const days = localDaySpans(now, now + d.horizonMs, ctx.config.lab_time_zone).map((s) => s.day);
  const charged = chargedForOwner(ctx, user.id, days);
  return {
    bookings: listOwnBookings(ctx.db, user.id, 500).map((b) => toBookingInfo(ctx.db, b, user.display_name, user.id)),
    cap: days.map((day) => ({ day, charged_ms: charged.get(day)!, cap_ms: d.dailyCapMs })),
  };
}

/** The client sharing routes. requireDevice runs group-wide (app.ts). */
export function registerSharingRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  // Every call is queue contact (PA-39), made before the change.
  app.post("/api/client/queue", (c) => {
    const { scheduler } = sharingOf(ctx);
    scheduler.touch(c.var.user.id);
    return c.json(scheduler.joinQueue(c.var.user.id) satisfies QueueJoinResponse);
  });

  app.delete("/api/client/queue", (c) => {
    const { scheduler } = sharingOf(ctx);
    scheduler.touch(c.var.user.id);
    return c.json({ left: scheduler.leaveQueue(c.var.user.id) } satisfies QueueLeaveResponse);
  });

  app.get("/api/client/calendar", (c) => {
    const q = parseQuery(c, CalendarQuery);
    const from = q.from ? Date.parse(q.from) : ctx.clock.now();
    const to = q.to ? Date.parse(q.to) : defaultCalendarEnd(ctx, from);
    if (to <= from || to - from > MAX_CALENDAR_SPAN_MS) throw new ApiError("invalid_request", "The calendar spans more than 0 and at most 14 days.");
    return c.json(calendarFor(ctx, c.var.user.id, { from, to }) satisfies CalendarResponse);
  });

  app.get("/api/client/bookings", (c) => c.json(ownBookingsFor(ctx, c.var.user) satisfies OwnBookingsResponse));

  app.post("/api/client/bookings", async (c) => {
    const body = await parseBody(c, CreateBookingRequest);
    const user = c.var.user;
    const b = createBooking(ctx, user.id, { startAt: Date.parse(body.start_at), endAt: Date.parse(body.end_at), projectId: body.project_id });
    return c.json({ booking: toBookingInfo(ctx.db, b, user.display_name, user.id) } satisfies BookingResponse, 201);
  });

  app.post("/api/client/bookings/:id/extend", async (c) => {
    const id = parseId(c.req.param("id"), "Booking");
    const body = await parseBody(c, ExtendBookingRequest);
    const user = c.var.user;
    const b = extendBooking(ctx, user.id, id, Date.parse(body.end_at));
    return c.json({ booking: toBookingInfo(ctx.db, b, user.display_name, user.id) } satisfies BookingResponse);
  });

  // Scheduled, reserved or running; cancelling a running booking releases it early (S-05, PA-55).
  app.delete("/api/client/bookings/:id", (c) => {
    sharingOf(ctx).scheduler.cancelBooking(parseId(c.req.param("id"), "Booking"), { kind: "owner", userId: c.var.user.id });
    return c.body(null, 204);
  });

  // S-14 and PA-35: "I'm here" starts the reserved booking or claims an offer without a model request.
  app.post("/api/client/here", (c) => {
    const turn = sharingOf(ctx).scheduler.imHere(c.var.user.id);
    return c.json({ turn: { kind: turn.kind, started_at: iso(turn.startedAt) } } satisfies HereResponse);
  });

  // S-09: the card's "I'm still here".
  app.post("/api/client/still-here", (c) => {
    const { quietReleaseAt } = sharingOf(ctx).scheduler.stillHere(c.var.user.id);
    return c.json({ quiet_release_at: isoOrNull(quietReleaseAt) } satisfies StillHereResponse);
  });
}
