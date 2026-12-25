import { afterEach, beforeEach, expect, test } from "bun:test";
import { HereResponse, StillHereResponse } from "@irl/shared";
import { getBooking, type BookingRow } from "../../src/scheduler/bookings";
import { call } from "../support/harness";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const iso = (ms: number) => new Date(ms).toISOString();

let t: SharingTestContext;
let pa: ReturnType<SharingTestContext["user"]>;
let pb: ReturnType<SharingTestContext["user"]>;
let b1: BookingRow;
beforeEach(() => {
  t = createSharingTestContext();
  pa = t.user("Person A");
  pb = t.user("Person B");
  b1 = seedBooking(t, pa.user.id, at(16), at(18));
});
afterEach(() => t.cleanup());

const goTo = (ms: number) => t.clock.advance(ms - t.clock.now());
const post = (key: string, path: string) => call(t.app, "POST", path, { key });

test("S-14: I'm here starts the booking without a prompt", async () => {
  goTo(at(16, 2));
  const res = await post(pa.key, "/api/client/here");
  expect(res.status).toBe(200);
  expect(HereResponse.parse(await res.json())).toEqual({ turn: { kind: "booked", started_at: iso(at(16, 2)) } });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "active", started_at: at(16, 2) });
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM requests")!.n).toBe(0);
});

test("I'm here outside a reserved window or offer returns invalid_state", async () => {
  const res = await post(pa.key, "/api/client/here");
  expect(res.status).toBe(409);
  expect((await res.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "not_reserved" } });
  goTo(at(16));
  // Someone else's reserved window.
  expect((await (await post(pb.key, "/api/client/here")).json()).error.details.reason).toBe("not_reserved");
  expect(t.engine.current()).toBeNull();
});

test("I'm still here answers the card and is refused without one", async () => {
  goTo(at(16));
  t.engine.admit(pa.user.id);
  const early = await post(pa.key, "/api/client/still-here");
  expect(early.status).toBe(409);
  expect((await early.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "no_card" } });
  t.clock.advance(25 * MIN);
  const res = await post(pa.key, "/api/client/still-here");
  expect(res.status).toBe(200);
  expect(StillHereResponse.parse(await res.json())).toEqual({ quiet_release_at: iso(at(17)) });
});

test("cancelling an active booking ends the turn with the grace and cancelling a reserved booking frees the machine", async () => {
  goTo(at(16));
  const admitted = t.engine.admit(pa.user.id);
  if (!admitted.ok) throw new Error("not admitted");
  t.startReply(admitted.turn.id);
  goTo(at(16, 30));
  expect((await call(t.app, "DELETE", `/api/client/bookings/${b1.id}`, { key: pa.key })).status).toBe(204);
  // The owner's cancel of a running booking is an early release (S-05, PA-55).
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "released", ended_at: at(16, 30), end_reason: "early_end" });
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(60_000);
  expect(t.abortedReplies()).toBe(1);
  expect(t.sharing.scheduler.phase()).toBe("free");

  const b2 = seedBooking(t, pb.user.id, at(17), at(18));
  goTo(at(17, 2));
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect((await call(t.app, "DELETE", `/api/client/bookings/${b2.id}`, { key: pb.key })).status).toBe(204);
  expect(getBooking(t.ctx.db, b2.id)).toMatchObject({ state: "cancelled", ended_at: at(17, 2), end_reason: "owner", cancelled_by_user_id: pb.user.id });
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("the card's release button is POST /api/client/release", async () => {
  goTo(at(16));
  t.engine.admit(pa.user.id);
  t.clock.advance(25 * MIN);
  const res = await post(pa.key, "/api/client/release");
  expect(await res.json()).toEqual({ released: true });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "released", ended_at: at(16, 25), end_reason: "early_end" });
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("during maintenance I'm here and I'm still here return invalid_state with the maintenance reason", async () => {
  goTo(at(15, 30));
  t.sharing.scheduler.setMaintenanceMode(true, { kind: "system" });
  goTo(at(16, 1));
  for (const path of ["/api/client/here", "/api/client/still-here"]) {
    const res = await post(pa.key, path);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "maintenance" } });
  }
});

test("S-05: a release that names the walk-up turn leaves the own booking that starts at that moment", async () => {
  goTo(at(15, 55));
  t.ctx.turns.admit(pa.user.id);
  // The booking's start is due, but its timer has not run yet.
  t.clock.jump(5 * MIN);
  const res = await call(t.app, "POST", "/api/client/release", { key: pa.key, body: { turn_started_at: iso(at(15, 55)) } });
  expect(res.status).toBe(409);
  expect(t.ctx.turns.current()).toMatchObject({ holderUserId: pa.user.id, kind: "booked" });
});

test("S-05: a release that names a booked turn leaves the own booking that starts while the request is answered", async () => {
  const b2 = seedBooking(t, pa.user.id, at(18), at(19));
  goTo(at(16));
  t.engine.admit(pa.user.id);
  while (t.clock.now() < at(18) - 1) {
    t.clock.advance(Math.min(9 * MIN, at(18) - 1 - t.clock.now()));
    t.engine.admit(pa.user.id);
  }
  // The second booking's start is reached right after the route has checked which turn it ends.
  const now = t.clock.now.bind(t.clock);
  const { current } = t.ctx.turns;
  t.ctx.turns.current = () => {
    t.clock.now = () => now() + 1;
    return current();
  };
  const res = await call(t.app, "POST", "/api/client/release", { key: pa.key, body: { turn_started_at: iso(at(16)) } });
  t.clock.now = now;
  t.ctx.turns.current = current;
  expect(await res.json()).toEqual({ released: false });
  expect(getBooking(t.ctx.db, b2.id)).toMatchObject({ state: "active", ended_at: null });
});
