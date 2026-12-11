import {
  CalendarQuery,
  CreateBookingRequest,
  ExtendBookingRequest,
  type BookingInfo,
  type BookingResponse,
  type CalendarResponse,
  type OwnBookingsResponse,
  type QueueJoinResponse,
  type QueueLeaveResponse,
} from "@irl/shared";
import type { Hono } from "hono";
import { sharingOf, type ServiceContext } from "../../context";
import { ApiError } from "../../errors";
import { cancelScheduledBooking, chargedForOwner, createBooking, extendBooking, listCalendar, listOwnBookings, type BookingRow } from "../../scheduler/bookings";
import { localDaySpans } from "../../scheduler/lab-time";
import { readDurations } from "../../scheduler/setting-constraints";
import type { AppEnv } from "../app";
import { iso, parseBody, parseId, parseQuery } from "./device";

const MAX_CALENDAR_SPAN_MS = 14 * 24 * 60 * 60 * 1000;
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

export const toBookingInfo = (b: BookingRow, ownerName: string, viewerId: number): BookingInfo => ({
  id: b.id,
  owner: { display_name: ownerName },
  yours: b.owner_user_id === viewerId,
  start_at: iso(b.start_at),
  end_at: iso(b.end_at),
  state: b.state,
  started_at: isoOrNull(b.started_at),
  ended_at: isoOrNull(b.ended_at),
  end_reason: b.end_reason,
});

/** The client sharing routes. requireDevice runs group-wide (app.ts). Task 7 adds turn routes. */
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

  // S-19, PA-48: current and upcoming bookings of everyone, with names.
  app.get("/api/client/calendar", (c) => {
    const q = parseQuery(c, CalendarQuery);
    const from = q.from ? Date.parse(q.from) : ctx.clock.now();
    // The default stays within the 14-day span when the horizon is longer.
    const to = q.to ? Date.parse(q.to) : from + Math.min(readDurations(ctx.settings).horizonMs, MAX_CALENDAR_SPAN_MS);
    if (to <= from || to - from > MAX_CALENDAR_SPAN_MS) throw new ApiError("invalid_request", "The calendar spans more than 0 and at most 14 days.");
    const blocks = ctx.db.all<{ id: number; start_at: number; end_at: number }>(
      "SELECT id, start_at, end_at FROM maintenance_blocks WHERE removed_at IS NULL AND start_at < ? AND end_at > ? ORDER BY start_at, id",
      to,
      from,
    );
    return c.json({
      bookings: listCalendar(ctx.db, from, to).map((b) => toBookingInfo(b, b.owner_display_name, c.var.user.id)),
      blocks: blocks.map((b) => ({ id: b.id, start_at: iso(b.start_at), end_at: iso(b.end_at) })),
      time_zone: ctx.config.lab_time_zone,
    } satisfies CalendarResponse);
  });

  // The caller's history, and the cap use of each local day from today to the horizon's last day.
  app.get("/api/client/bookings", (c) => {
    const user = c.var.user;
    const now = ctx.clock.now();
    const d = readDurations(ctx.settings);
    const days = localDaySpans(now, now + d.horizonMs, ctx.config.lab_time_zone).map((s) => s.day);
    const charged = chargedForOwner(ctx, user.id, days);
    return c.json({
      bookings: listOwnBookings(ctx.db, user.id, 500).map((b) => toBookingInfo(b, user.display_name, user.id)),
      cap: days.map((day) => ({ day, charged_ms: charged.get(day)!, cap_ms: d.dailyCapMs })),
    } satisfies OwnBookingsResponse);
  });

  app.post("/api/client/bookings", async (c) => {
    const body = await parseBody(c, CreateBookingRequest);
    const user = c.var.user;
    const b = createBooking(ctx, user.id, { startAt: Date.parse(body.start_at), endAt: Date.parse(body.end_at) });
    return c.json({ booking: toBookingInfo(b, user.display_name, user.id) } satisfies BookingResponse, 201);
  });

  app.post("/api/client/bookings/:id/extend", async (c) => {
    const id = parseId(c.req.param("id"), "Booking");
    const body = await parseBody(c, ExtendBookingRequest);
    const user = c.var.user;
    const b = extendBooking(ctx, user.id, id, Date.parse(body.end_at));
    return c.json({ booking: toBookingInfo(b, user.display_name, user.id) } satisfies BookingResponse);
  });

  // Task 6: a scheduled booking before its start. Task 7 adds reserved and started bookings.
  app.delete("/api/client/bookings/:id", (c) => {
    cancelScheduledBooking(ctx, parseId(c.req.param("id"), "Booking"), { kind: "owner", userId: c.var.user.id });
    return c.body(null, 204);
  });
}
