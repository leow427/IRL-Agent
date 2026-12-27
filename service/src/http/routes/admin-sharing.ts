import {
  AdminBookingListQuery,
  AdminEndTurnRequest,
  CreateBlockRequest,
  SetMaintenanceModeRequest,
  type AdminBooking,
  type AdminBookingListResponse,
  type AdminBookingResponse,
  type AdminCurrentTurnResponse,
  type AdminEndTurnResponse,
  type CreateBlockResponse,
  type MaintenanceBlock,
  type MaintenanceResponse,
} from "@irl/shared";
import type { Context, Hono } from "hono";
import { sharingOf, type ServiceContext } from "../../context";
import { ApiError } from "../../errors";
import { getUser } from "../../identity/users";
import type { AuditActor } from "../../records/audit";
import { chargedByDay, type BookingRow } from "../../scheduler/bookings";
import { getMaintenanceMode, listBlocks, type BlockRow } from "../../scheduler/maintenance";
import type { AppEnv } from "../app";
import { iso, parseBody, parseId, parseQuery } from "./device";
import { toBookingInfo } from "./sharing";

const MIN_MS = 60_000;
const MAX_LIST_SPAN_MS = 31 * 24 * 60 * 60 * 1000;

const actor = (c: Context<AppEnv>): AuditActor => ({ kind: "user", userId: c.var.user.id, deviceId: c.var.device.id });

const toBlock = (b: BlockRow): MaintenanceBlock => ({
  id: b.id,
  start_at: iso(b.start_at),
  end_at: iso(b.end_at),
  removed_at: b.removed_at === null ? null : iso(b.removed_at),
});

/** S-20 and section 4.3. requireDevice and requireAdmin run group-wide (app.ts). */
export function registerAdminSharingRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  const toAdminBooking = (b: BookingRow, ownerName: string, viewerId: number): AdminBooking => {
    const charged = chargedByDay(b, sharingOf(ctx).ledger, ctx.config.lab_time_zone);
    return { ...toBookingInfo(ctx.db, b, ownerName, viewerId, true), owner_user_id: b.owner_user_id, charged_ms: [...charged.values()].reduce((x, y) => x + y, 0) };
  };
  const maintenance = (): MaintenanceResponse => ({
    mode: getMaintenanceMode(ctx.db),
    blocks: listBlocks(ctx.db, { from: ctx.clock.now(), includeRemoved: true }).map(toBlock),
  });

  // PA-48: every booking in every state, with names.
  app.get("/api/admin/bookings", (c) => {
    const q = parseQuery(c, AdminBookingListQuery);
    const from = Date.parse(q.from);
    const to = Date.parse(q.to);
    if (to <= from || to - from > MAX_LIST_SPAN_MS) throw new ApiError("invalid_request", "The list spans more than 0 and at most 31 days.");
    const rows = ctx.db.all<BookingRow & { owner_display_name: string }>(
      `SELECT b.*, u.display_name AS owner_display_name FROM bookings b JOIN users u ON u.id = b.owner_user_id
       WHERE b.start_at < ? AND b.end_at > ? ORDER BY b.start_at, b.id`,
      to,
      from,
    );
    return c.json({ bookings: rows.map((b) => toAdminBooking(b, b.owner_display_name, c.var.user.id)) } satisfies AdminBookingListResponse);
  });

  app.post("/api/admin/bookings/:id/cancel", (c) => {
    const id = parseId(c.req.param("id"), "Booking");
    const b = sharingOf(ctx).scheduler.cancelBooking(id, { kind: "admin", userId: c.var.user.id }, actor(c));
    const owner = getUser(ctx.db, b.owner_user_id)!;
    return c.json({ booking: toAdminBooking(b, owner.display_name, c.var.user.id) } satisfies AdminBookingResponse);
  });

  app.get("/api/admin/turn", (c) => {
    // Transitions already due apply first (A-4).
    sharingOf(ctx).scheduler.reconcile();
    const turns = ctx.turns.open().map((t) => ({ id: t.id, holder_user_id: t.holderUserId, holder_display_name: getUser(ctx.db, t.holderUserId)!.display_name, kind: t.kind, started_at: iso(t.startedAt) }));
    return c.json({
      turn: turns[0] ?? null,
      turns,
      now: iso(ctx.clock.now()),
      time_zone: ctx.config.lab_time_zone,
    } satisfies AdminCurrentTurnResponse);
  });

  app.post("/api/admin/turn/end", async (c) => {
    const { turn_id } = await parseBody(c, AdminEndTurnRequest);
    const t = sharingOf(ctx).scheduler.adminEndTurn(turn_id, actor(c));
    return c.json({
      turn: { id: t.id, holder_user_id: t.holderUserId, kind: t.kind, started_at: iso(t.startedAt), ended_at: iso(t.endedAt!), end_reason: t.endReason! },
    } satisfies AdminEndTurnResponse);
  });

  app.get("/api/admin/maintenance", (c) => c.json(maintenance()));

  app.put("/api/admin/maintenance/mode", async (c) => {
    const { on } = await parseBody(c, SetMaintenanceModeRequest);
    sharingOf(ctx).scheduler.setMaintenanceMode(on, actor(c));
    return c.json(maintenance());
  });

  app.post("/api/admin/maintenance/blocks", async (c) => {
    const body = await parseBody(c, CreateBlockRequest);
    const now = ctx.clock.now();
    const startAt = body.start_at === "now" ? now - (now % MIN_MS) : Date.parse(body.start_at);
    const r = sharingOf(ctx).scheduler.addBlock({ startAt, endAt: Date.parse(body.end_at) }, actor(c));
    return c.json({ block: toBlock(r.block), cancelled_booking_ids: r.cancelledBookingIds } satisfies CreateBlockResponse, 201);
  });

  app.delete("/api/admin/maintenance/blocks/:id", (c) => {
    sharingOf(ctx).scheduler.removeBlock(parseId(c.req.param("id"), "Maintenance block"), actor(c));
    return c.body(null, 204);
  });
}
