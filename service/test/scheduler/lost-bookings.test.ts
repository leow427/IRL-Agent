import { afterEach, beforeEach, expect, test } from "bun:test";
import { chargedForOwner, getBooking } from "../../src/scheduler/bookings";
import { usageBetween } from "../../src/stats/usage";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

const MIN = 60_000;
let t: SharingTestContext;
let a: number;
let start: number;
beforeEach(() => {
  t = createSharingTestContext();
  a = t.user("Person A").user.id;
  start = t.clock.now() + 30 * MIN;
});
afterEach(() => {
  t.cleanup();
  cleanupTestDbs();
});
/** The model is down from `from` to `to`, in minutes after the booking's start. */
function down(from: number, to: number) {
  t.clock.advance(start + from * MIN - t.clock.now());
  t.sharing.ledger.open("model", t.clock.now());
  t.sharing.scheduler.reconcile({ changed: true });
  t.clock.advance((to - from) * MIN);
  t.sharing.ledger.close("model", t.clock.now());
  t.sharing.scheduler.reconcile({ changed: true });
}
const figures = () => {
  const { totals } = usageBetween(t.ctx, start, t.clock.now());
  return { no_shows: totals.no_shows, booked: totals.booked_ms, charged: chargedForOwner(t.ctx, a, ["2026-12-01"]).get("2026-12-01") };
};
const LOST = { state: "cancelled", end_reason: "outage" };

test("PA-433: a booking inside an outage is cancelled for it, and counts in no figure and not against the cap", () => {
  const b = seedBooking(t, a, start, start + 30 * MIN);
  down(-10, 45);
  expect(getBooking(t.ctx.db, b.id)).toMatchObject(LOST);
  expect(figures()).toEqual({ no_shows: 0, booked: 0, charged: 0 });
});

test("PA-433: a booking that an outage left less than the no-show time is lost too", () => {
  const b = seedBooking(t, a, start, start + 30 * MIN);
  down(2, 28);
  expect(getBooking(t.ctx.db, b.id)!.state).toBe("scheduled");
  t.clock.advance(2 * MIN);
  // 2 minutes before the outage and 2 after it: the owner never had the 5.
  expect(getBooking(t.ctx.db, b.id)).toMatchObject(LOST);
  expect(figures()).toEqual({ no_shows: 0, booked: 0, charged: 0 });
});

test("PA-433: an outage that leaves the whole no-show time does not excuse a no-show", () => {
  const b = seedBooking(t, a, start, start + 30 * MIN);
  down(2, 12);
  t.clock.advance(3 * MIN - 1);
  expect(getBooking(t.ctx.db, b.id)!.state).toBe("scheduled");
  t.clock.advance(1);
  expect(getBooking(t.ctx.db, b.id)).toMatchObject({ state: "no_show", ended_at: start + 15 * MIN });
  expect(figures()).toEqual({ no_shows: 1, booked: 30 * MIN, charged: 5 * MIN });
});

test("PA-433: a booking no longer than the no-show time is a no-show when there was no outage", () => {
  const b = seedBooking(t, a, start, start + 3 * MIN);
  t.clock.advance(start + 3 * MIN - t.clock.now());
  expect(getBooking(t.ctx.db, b.id)).toMatchObject({ state: "no_show", ended_at: start + 3 * MIN });
});

test("PA-433: a stopped service loses a booking the same way, also when it ended more than a day before the start", () => {
  const b = seedBooking(t, a, start, start + 30 * MIN);
  const early = seedBooking(t, a, start - 20 * MIN, start - 10 * MIN);
  t.clock.advance(start - 5 * MIN - t.clock.now());
  t.sharing.heartbeat.beat();
  t = t.restart({ downMs: 48 * 60 * MIN });
  t.sharing.scheduler.reconcile();
  expect(getBooking(t.ctx.db, b.id)).toMatchObject(LOST);
  expect(getBooking(t.ctx.db, early.id)!.state).toBe("no_show");
});
