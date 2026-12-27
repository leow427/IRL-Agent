import { afterEach, beforeEach, expect, test } from "bun:test";
import { AdminBookingListResponse, AdminBookingResponse, AdminCurrentTurnResponse, AdminEndTurnResponse, CreateBlockResponse, MaintenanceResponse } from "@irl/shared";
import { updateUser } from "../../src/identity/users";
import { finishBooking, getBooking } from "../../src/scheduler/bookings";
import { call, seedDevice } from "../support/harness";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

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
  // OQ-7: an admin device is enrolled with a one-time code; promotion removes earlier devices (OQ-8).
  adminId = t.user("Person C").user.id;
  updateUser(t.ctx, adminId, { role: "admin" }, { kind: "setup" });
  adminKey = seedDevice(t.ctx, adminId, { withCode: true }).key;
});
afterEach(() => t.cleanup());

const goTo = (ms: number) => t.clock.advance(ms - t.clock.now());
const req = (method: string, path: string, body?: unknown) => call(t.app, method, path, { key: adminKey, ...(body === undefined ? {} : { body }) });
const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; details?: Record<string, unknown> } }).error;
const audit = (action: string) =>
  t.ctx.db.all<{ actor_user_id: number | null; target_kind: string | null; target_id: string | null; details: string }>(
    "SELECT actor_user_id, target_kind, target_id, details FROM audit_log WHERE action = ? ORDER BY id",
    action,
  );

const SHARING_ADMIN_ROUTES = [
  ["GET", "/api/admin/bookings"],
  ["POST", "/api/admin/bookings/:id/cancel"],
  ["GET", "/api/admin/turn"],
  ["POST", "/api/admin/turn/end"],
  ["GET", "/api/admin/maintenance"],
  ["PUT", "/api/admin/maintenance/mode"],
  ["POST", "/api/admin/maintenance/blocks"],
  ["DELETE", "/api/admin/maintenance/blocks/:id"],
] as const;

test("S-20: an admin can cancel any booking and the action is audited", async () => {
  const b1 = seedBooking(t, pa.user.id, at(16), at(17));
  const res = await req("POST", `/api/admin/bookings/${b1.id}/cancel`);
  expect(res.status).toBe(200);
  expect(AdminBookingResponse.parse(await res.json()).booking).toMatchObject({
    id: b1.id,
    owner: { display_name: "Person A" },
    owner_user_id: pa.user.id,
    state: "cancelled",
    end_reason: "admin",
    charged_ms: 0,
  });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "cancelled", cancelled_by_user_id: adminId });
  expect(audit("booking.cancelled")).toEqual([
    { actor_user_id: adminId, target_kind: "booking", target_id: String(b1.id), details: JSON.stringify({ owner_user_id: pa.user.id, state_before: "scheduled" }) },
  ]);
  expect(t.events(pa.user.id)).toContainEqual({ type: "booking_cancelled", booking_id: b1.id, by: "admin" });
  // Gone or finished bookings.
  expect((await req("POST", "/api/admin/bookings/999/cancel")).status).toBe(404);
  const again = await req("POST", `/api/admin/bookings/${b1.id}/cancel`);
  expect(again.status).toBe(409);
  expect(await errorOf(again)).toMatchObject({ code: "invalid_state", details: { reason: "not_cancellable" } });
  expect(audit("booking.cancelled")).toHaveLength(1);
});

test("an admin cancel whose audit fails cancels nothing", async () => {
  const b1 = seedBooking(t, pa.user.id, at(16), at(17));
  t.ctx.db.run("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'booking.cancelled' BEGIN SELECT RAISE(ABORT, 'audit failed'); END");
  expect((await req("POST", `/api/admin/bookings/${b1.id}/cancel`)).status).toBe(500);
  expect(getBooking(t.ctx.db, b1.id)!.state).toBe("scheduled");
  expect(t.events(pa.user.id).some((e) => e.type === "booking_cancelled")).toBe(false);
});

test("an admin cancel records the state after transitions already due", async () => {
  const b1 = seedBooking(t, pa.user.id, at(16), at(17));
  goTo(at(15, 55));
  if (!t.engine.admit(pa.user.id).ok) throw new Error("not admitted");
  // A's own booking starts while A holds a walk-up turn (PA-32), but the wake fires late.
  t.clock.jump(at(16, 1) - t.clock.now());
  expect((await req("POST", `/api/admin/bookings/${b1.id}/cancel`)).status).toBe(200);
  expect(JSON.parse(audit("booking.cancelled")[0]!.details)).toEqual({ owner_user_id: pa.user.id, state_before: "active" });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "cancelled", ended_at: at(16, 1) });
  expect(t.engine.current()).toBeNull();
});

test("S-20: an admin can end the current turn and the action is audited", async () => {
  const r = t.engine.admit(pa.user.id);
  if (!r.ok) throw new Error("not admitted");
  t.startReply(r.turn.id);
  const res = await req("POST", "/api/admin/turn/end", { turn_id: r.turn.id });
  expect(res.status).toBe(200);
  expect(AdminEndTurnResponse.parse(await res.json())).toEqual({
    turn: { id: r.turn.id, holder_user_id: pa.user.id, kind: "walk_up", started_at: iso(at(15)), ended_at: iso(at(15)), end_reason: "admin_ended" },
  });
  expect(audit("turn.ended")).toEqual([
    { actor_user_id: adminId, target_kind: "turn", target_id: String(r.turn.id), details: JSON.stringify({ holder_user_id: pa.user.id, kind: "walk_up" }) },
  ]);
  // S-13: the reply in progress may finish within the grace.
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(60_000 - 1);
  expect(t.abortedReplies()).toBe(0);
  t.clock.advance(1);
  expect(t.abortedReplies()).toBe(1);
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("an admin ending a booked turn frees the rest of the booking as an early end", async () => {
  const b1 = seedBooking(t, pa.user.id, at(16), at(18));
  goTo(at(16));
  const r = t.engine.admit(pa.user.id);
  if (!r.ok) throw new Error("not admitted");
  goTo(at(16, 20));
  expect((await req("POST", "/api/admin/turn/end", { turn_id: r.turn.id })).status).toBe(200);
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "released", ended_at: at(16, 20), end_reason: "admin_ended" });
  expect(audit("turn.ended")[0]!.details).toBe(JSON.stringify({ holder_user_id: pa.user.id, kind: "booked" }));
  expect(t.engine.admit(pb.user.id)).toMatchObject({ ok: true, turn: { kind: "walk_up" } });
});

test("ending a turn that is no longer current returns invalid_state", async () => {
  const none = await req("POST", "/api/admin/turn/end", { turn_id: 1 });
  expect(none.status).toBe(409);
  expect(await errorOf(none)).toMatchObject({ code: "invalid_state", details: { reason: "turn_not_current" } });
  const r = t.engine.admit(pa.user.id);
  if (!r.ok) throw new Error("not admitted");
  t.engine.release(pa.user.id);
  t.engine.admit(pb.user.id);
  const stale = await req("POST", "/api/admin/turn/end", { turn_id: r.turn.id });
  expect(stale.status).toBe(409);
  expect(await errorOf(stale)).toMatchObject({ code: "invalid_state", details: { reason: "turn_not_current" } });
  expect(t.engine.current()?.holderUserId).toBe(pb.user.id);
  expect(audit("turn.ended")).toEqual([]);
  expect((await req("POST", "/api/admin/turn/end", { turn_id: "x" })).status).toBe(400);
});

test("D-30: setting changes are audited and apply to running timers", async () => {
  const r = t.engine.admit(pa.user.id);
  if (!r.ok) throw new Error("not admitted");
  t.clock.advance(4 * MIN);
  const res = await req("PUT", "/api/admin/settings/walk_up.quiet_minutes", { value: 5 });
  expect(res.status).toBe(200);
  expect(audit("setting.changed").at(-1)).toMatchObject({ actor_user_id: adminId, target_id: "walk_up.quiet_minutes" });
  t.clock.advance(MIN - 1);
  expect(t.engine.current()?.id).toBe(r.turn.id);
  t.clock.advance(1);
  expect(t.engine.current()).toBeNull();
  expect(t.ctx.db.get<{ end_reason: string; ended_at: number }>("SELECT end_reason, ended_at FROM turns WHERE id = ?", r.turn.id)).toEqual({
    end_reason: "walk_up_quiet",
    ended_at: at(15, 5),
  });
});

test("D-30: an invalid combination is refused over HTTP", async () => {
  const before = audit("setting.changed").length;
  const res = await req("PUT", "/api/admin/settings/booking.quiet_hold_minutes", { value: 20 });
  expect(res.status).toBe(400);
  expect(await errorOf(res)).toMatchObject({ code: "invalid_request", details: { constraint: "quiet_release_within_hold" } });
  expect(t.ctx.settings.get("booking.quiet_hold_minutes")).toBe(60);
  expect(audit("setting.changed")).toHaveLength(before);
});

test("the admin booking list shows every state with charged time", async () => {
  const scheduled = seedBooking(t, pa.user.id, at(20), at(21));
  const completed = seedBooking(t, pb.user.id, at(10), at(11), "completed");
  const released = seedBooking(t, pa.user.id, at(11), at(13), "active");
  finishBooking(t.ctx.db, released.id, "released", at(11, 45), "early_end");
  const cancelled = seedBooking(t, pb.user.id, at(18), at(19));
  finishBooking(t.ctx.db, cancelled.id, "cancelled", at(14), "owner", pb.user.id);
  const outside = seedBooking(t, pa.user.id, at(10) + 2 * DAY, at(11) + 2 * DAY);

  const res = await req("GET", `/api/admin/bookings?from=${iso(at(0))}&to=${iso(at(0) + DAY)}`);
  expect(res.status).toBe(200);
  const { bookings } = AdminBookingListResponse.parse(await res.json());
  expect(bookings.map((b) => [b.id, b.state, b.owner_user_id, b.charged_ms])).toEqual([
    [completed.id, "completed", pb.user.id, 60 * MIN],
    [released.id, "released", pa.user.id, 45 * MIN],
    [cancelled.id, "cancelled", pb.user.id, 0],
    [scheduled.id, "scheduled", pa.user.id, 60 * MIN],
  ]);
  expect(bookings.find((b) => b.id === outside.id)).toBeUndefined();
  expect(bookings[0]).toMatchObject({ owner: { display_name: "Person B" }, yours: false });

  for (const q of [`from=${iso(at(0))}&to=${iso(at(0) + 32 * DAY)}`, `from=${iso(at(1))}&to=${iso(at(0))}`, "", `from=${iso(at(0))}`]) {
    const bad = await req("GET", `/api/admin/bookings?${q}`);
    expect(bad.status).toBe(400);
  }
  expect((await req("GET", `/api/admin/bookings?from=${iso(at(0))}&to=${iso(at(0) + 31 * DAY)}`)).status).toBe(200);
});

test("the maintenance routes switch the mode and create and remove blocks, audited", async () => {
  const b1 = seedBooking(t, pa.user.id, at(16), at(17));
  const created = await req("POST", "/api/admin/maintenance/blocks", { start_at: iso(at(16, 30)), end_at: iso(at(18)) });
  expect(created.status).toBe(201);
  const { block, cancelled_booking_ids } = CreateBlockResponse.parse(await created.json());
  expect(block).toMatchObject({ start_at: iso(at(16, 30)), end_at: iso(at(18)), removed_at: null });
  expect(cancelled_booking_ids).toEqual([b1.id]);
  expect(audit("maintenance.block_created")).toHaveLength(1);

  const bad = await req("POST", "/api/admin/maintenance/blocks", { start_at: iso(at(18)), end_at: iso(at(17)) });
  expect(bad.status).toBe(400);
  expect((await errorOf(bad)).code).toBe("invalid_request");

  const mode = await req("PUT", "/api/admin/maintenance/mode", { on: true });
  expect(mode.status).toBe(200);
  expect(MaintenanceResponse.parse(await mode.json())).toEqual({ mode: true, blocks: [{ id: block.id, start_at: iso(at(16, 30)), end_at: iso(at(18)), removed_at: null }] });
  expect(audit("maintenance.mode_changed")).toEqual([{ actor_user_id: adminId, target_kind: null, target_id: null, details: '{"on":true}' }]);
  expect((await req("PUT", "/api/admin/maintenance/mode", { on: "yes" })).status).toBe(400);

  t.clock.advance(MIN);
  expect((await req("DELETE", `/api/admin/maintenance/blocks/${block.id}`)).status).toBe(204);
  expect((await req("DELETE", `/api/admin/maintenance/blocks/${block.id}`)).status).toBe(404);
  expect(audit("maintenance.block_removed")).toHaveLength(1);
  const after = MaintenanceResponse.parse(await (await req("GET", "/api/admin/maintenance")).json());
  expect(after).toEqual({ mode: true, blocks: [{ id: block.id, start_at: iso(at(16, 30)), end_at: iso(at(18)), removed_at: iso(at(15, 1)) }] });
});

test("GET /api/admin/turn returns the current turns with their holders' names, and the first alone, or null", async () => {
  const read = async () => AdminCurrentTurnResponse.parse(await (await req("GET", "/api/admin/turn")).json());
  expect(await read()).toEqual({ turn: null, turns: [], now: iso(at(15)), time_zone: t.ctx.config.lab_time_zone });
  const r = t.engine.admit(pa.user.id);
  if (!r.ok) throw new Error("not admitted");
  t.clock.advance(MIN);
  const turn = { id: r.turn.id, holder_user_id: pa.user.id, holder_display_name: "Person A", kind: "walk_up" as const, started_at: iso(at(15)) };
  expect(await read()).toEqual({
    turn,
    turns: [turn],
    now: iso(at(15, 1)),
    time_zone: t.ctx.config.lab_time_zone,
  });
  // A turn whose end is due is over, although the wake timer has not fired.
  seedBooking(t, pb.user.id, at(16), at(17));
  t.clock.jump(at(16) - t.clock.now());
  expect((await read()).turn).toBeNull();
});

test("a block with start_at now starts at the service's current minute", async () => {
  t.clock.advance(90_000);
  const r = t.engine.admit(pa.user.id);
  if (!r.ok) throw new Error("not admitted");
  const created = await req("POST", "/api/admin/maintenance/blocks", { start_at: "now", end_at: iso(at(16)) });
  expect(created.status).toBe(201);
  expect(CreateBlockResponse.parse(await created.json()).block).toMatchObject({ start_at: iso(at(15, 1)), end_at: iso(at(16)) });
  // It holds at once: the turn under way ends.
  expect(t.engine.current()).toBeNull();
  // Only the start can be "now", and an end that has passed is refused.
  expect((await req("POST", "/api/admin/maintenance/blocks", { start_at: iso(at(16)), end_at: "now" })).status).toBe(400);
  expect((await req("POST", "/api/admin/maintenance/blocks", { start_at: "now", end_at: iso(at(15, 1)) })).status).toBe(400);
  expect((await req("POST", "/api/admin/maintenance/blocks", { start_at: "later", end_at: iso(at(16)) })).status).toBe(400);
});

test("every new admin route refuses a staff device", async () => {
  const registered = t.app.routes.filter((r) => r.path.startsWith("/api/admin/") && r.method !== "ALL").map((r) => `${r.method} ${r.path}`);
  // Phase 1's loop in admin.test.ts covers every registered admin route; these are now among them.
  for (const [method, path] of SHARING_ADMIN_ROUTES) expect(registered).toContain(`${method} ${path}`);
  const { key: staffKey } = seedDevice(t.ctx, pa.user.id, { withCode: true });
  for (const [method, path] of SHARING_ADMIN_ROUTES) {
    const res = await call(t.app, method, path.replace(/:\w+/g, "1"), { key: staffKey, ...(method === "GET" ? {} : { body: {} }) });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe("forbidden");
  }
});
