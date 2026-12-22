import { afterEach, beforeEach, expect, test } from "bun:test";
import { extendBooking } from "../../src/scheduler/bookings";
import { buildStatus } from "../../src/scheduler/status";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

const MIN = 60_000;
let t: SharingTestContext;
let a: number;
let b: number;
let start: number;
const iso = (min: number) => new Date(start + min * MIN).toISOString();
/** The warnings A got: the end each names, its lead and what ends the turn. */
const warned = () =>
  t.events(a).flatMap((e) => (e.type === "card" && e.card.type === "booking_warning" ? [[e.card.starts_at, e.card.minutes_before, e.card.kind]] : []));
/** Advances to `min` minutes after the start of A's booking. A keeps working, so the turn is never quiet. */
const goTo = (min: number) => {
  while (t.clock.now() < start + min * MIN) {
    t.clock.advance(Math.min(MIN, start + min * MIN - t.clock.now()));
    if (t.engine.current()?.holderUserId === a) t.engine.admit(a);
  }
};
beforeEach(() => {
  t = createSharingTestContext();
  a = t.user("Person A").user.id;
  b = t.user("Person B").user.id;
  start = t.clock.now();
});
afterEach(() => {
  t.cleanup();
  cleanupTestDbs();
});
/** A's booking of an hour, started. */
const book = () => {
  const mine = seedBooking(t, a, start, start + 60 * MIN);
  t.engine.admit(a);
  return mine;
};
const wait = () => (t.sharing.scheduler.setStreaming(b, true), t.sharing.scheduler.joinQueue(b));

test("PA-432: a booked turn is warned 5 minutes and 1 minute before someone else's booking ends it, once each", () => {
  book();
  seedBooking(t, b, start + 60 * MIN, start + 90 * MIN);
  wait();
  goTo(54);
  expect(warned()).toEqual([]);
  goTo(55);
  expect(warned()).toEqual([[iso(60), 5, "booking"]]);
  goTo(59);
  expect(warned()).toEqual([[iso(60), 5, "booking"], [iso(60), 1, "booking"]]);
  expect(buildStatus(t.ctx, a).cards).toContainEqual({ type: "booking_warning", starts_at: iso(60), minutes_before: 1, kind: "booking" });
  goTo(60);
  expect(warned()).toHaveLength(2);
  expect(t.events(a)).toContainEqual(expect.objectContaining({ type: "turn_ended", reason: "booking_ended" }));
});

test("PA-432: a block right after the booking warns as maintenance", () => {
  book();
  t.sharing.scheduler.addBlock({ startAt: start + 60 * MIN, endAt: start + 90 * MIN }, { kind: "user", userId: b, deviceId: 1 });
  goTo(60);
  expect(warned()).toEqual([[iso(60), 5, "maintenance"], [iso(60), 1, "maintenance"]]);
});

test("PA-432: people waiting end the turn too, and a status leaves that warning out for older clients", () => {
  book();
  wait();
  goTo(59);
  expect(warned()).toEqual([[iso(60), 5, "queue"], [iso(60), 1, "queue"]]);
  expect(buildStatus(t.ctx, a).cards).toEqual([]);
  goTo(60);
  expect(t.engine.current()).toBeNull();
});

test("PA-432: no warning when the turn goes on as a walk-up, and a person who joins late brings one at once", () => {
  book();
  goTo(57);
  expect(warned()).toEqual([]);
  wait();
  expect(warned()).toEqual([[iso(60), 5, "queue"]]);
  t.sharing.scheduler.leaveQueue(b);
  goTo(61);
  expect(warned()).toHaveLength(1);
  expect(t.engine.current()).toMatchObject({ holderUserId: a, kind: "walk_up" });
});

test("PA-432: no warning when the holder's own booking follows directly, and one before the last of them ends", () => {
  book();
  seedBooking(t, a, start + 60 * MIN, start + 90 * MIN);
  seedBooking(t, b, start + 90 * MIN, start + 120 * MIN);
  wait();
  goTo(84);
  expect(warned()).toEqual([]);
  goTo(90);
  expect(warned()).toEqual([[iso(90), 5, "booking"], [iso(90), 1, "booking"]]);
});

test("PA-432: an extension moves the warnings", () => {
  const mine = book();
  wait();
  goTo(56);
  extendBooking(t.ctx, a, mine.id, start + 75 * MIN);
  goTo(69);
  expect(warned()).toEqual([[iso(60), 5, "queue"]]);
  goTo(75);
  expect(warned().slice(1)).toEqual([[iso(75), 5, "queue"], [iso(75), 1, "queue"]]);
});

test("PA-432: of two warnings due at once only the shorter is sent", () => {
  book();
  goTo(59);
  t.clock.advance(30_000);
  wait();
  expect(warned()).toEqual([[iso(60), 1, "queue"]]);
  t.sharing.scheduler.reconcile();
  expect(warned()).toHaveLength(1);
});

test("PA-432: a walk-up turn that starts in the last minute before a booking gets one warning", () => {
  seedBooking(t, b, start + 60 * MIN, start + 90 * MIN);
  t.clock.advance(59 * MIN + 30_000);
  t.engine.admit(a);
  expect(warned()).toEqual([[iso(60), 1, "booking"]]);
});

test("PA-432: a block added at the end already warned of brings no second warning", () => {
  book();
  wait();
  goTo(56);
  t.sharing.scheduler.addBlock({ startAt: start + 60 * MIN, endAt: start + 90 * MIN }, { kind: "user", userId: b, deviceId: 1 });
  expect(warned()).toEqual([[iso(60), 5, "queue"]]);
  goTo(59);
  expect(warned()).toEqual([[iso(60), 5, "queue"], [iso(60), 1, "maintenance"]]);
});
