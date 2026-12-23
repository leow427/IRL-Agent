import { afterEach, beforeEach, expect, test } from "bun:test";
import { chargedForOwner, createBooking, extendBooking, finishBooking, heldWindow } from "../../src/scheduler/bookings";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const dec2 = (h: number, m = 0) => Date.UTC(2026, 11, 2, h, m);
const refused = (reason: string, details: Record<string, unknown> = {}) =>
  expect.objectContaining({ code: "booking_refused", details: expect.objectContaining({ reason, ...details }) });

let t: SharingTestContext;
let a: number;
beforeEach(() => {
  t = createSharingTestContext();
  a = t.user("Person A").user.id;
});
afterEach(() => t.cleanup());

const book = (startAt: number, endAt: number) => createBooking(t.ctx, a, { startAt, endAt });
const charged = (day: string) => chargedForOwner(t.ctx, a, [day]).get(day);

test("S-02: the cap is 5 hours per local day", () => {
  book(at(16, 0), at(20, 45));
  expect(book(at(21, 0), at(21, 15)).id).toBeGreaterThan(0);
  expect(() => book(at(22, 0), at(22, 15))).toThrow(refused("cap"));
  expect(charged("2026-12-01")).toBe(5 * HOUR);
  // Another person's bookings do not count.
  const b = t.user("Person B").user.id;
  expect(createBooking(t.ctx, b, { startAt: at(22, 0), endAt: at(23, 0) }).owner_user_id).toBe(b);
});

test("S-02 and S-23: a booking across local midnight counts on both days", () => {
  book(at(16, 0), at(20, 0));
  book(dec2(5), dec2(7));
  expect(chargedForOwner(t.ctx, a, ["2026-12-01", "2026-12-02"])).toEqual(
    new Map([
      ["2026-12-01", 5 * HOUR],
      ["2026-12-02", 1 * HOUR],
    ]),
  );
  expect(() => book(at(21, 0), at(21, 15))).toThrow(
    refused("cap", { day: "2026-12-01", charged_ms: 5 * HOUR, requested_ms: 15 * MIN, cap_ms: 5 * HOUR }),
  );
  expect(() => book(at(21, 0), at(21, 15))).toThrow("You can book 5 hours a day, and you have no time left on Tue 1. Nothing was booked.");
});

test("the refusal over the cap names a full day as 24 hours, and rounds the time left down", () => {
  const used = book(at(16, 0), at(20, 0));
  finishBooking(t.ctx.db, used.id, "released", at(19, 0) + 30_000, "early_end");
  expect(() => book(at(20, 0), at(22, 15))).toThrow("you have 1 hour 59 minutes left on Tue 1.");
  // Only the 25-hour day has more than a cap of a whole day.
  t.cleanup();
  t = createSharingTestContext({ start: Date.UTC(2027, 10, 5, 15) });
  a = t.user("Person A").user.id;
  t.ctx.settings.set("booking.daily_cap_minutes", 1440, { kind: "setup" });
  expect(() => book(Date.UTC(2027, 10, 7, 5), Date.UTC(2027, 10, 8, 6))).toThrow("You can book 24 hours a day, and you have 24 hours left on Sun 7.");
});

test("S-23: on a 25-hour fall-back day the cap counts real hours", () => {
  t.cleanup();
  t = createSharingTestContext({ start: Date.UTC(2027, 10, 5, 15) });
  a = t.user("Person A").user.id;
  // Local 00:00 to 05:00 on 2027-11-07 is 6 real hours.
  expect(() => book(Date.UTC(2027, 10, 7, 5), Date.UTC(2027, 10, 7, 11))).toThrow(refused("cap", { day: "2027-11-07", requested_ms: 6 * HOUR }));
  expect(book(Date.UTC(2027, 10, 7, 5), Date.UTC(2027, 10, 7, 10)).id).toBeGreaterThan(0);
  expect(charged("2027-11-07")).toBe(5 * HOUR);
});

test("S-23: on a 23-hour spring-forward day the cap counts real hours", () => {
  t.cleanup();
  t = createSharingTestContext({ start: Date.UTC(2027, 2, 12, 15) });
  a = t.user("Person A").user.id;
  // Local 00:00 to 06:00 on 2027-03-14 is 5 real hours.
  expect(book(Date.UTC(2027, 2, 14, 6), Date.UTC(2027, 2, 14, 11)).id).toBeGreaterThan(0);
  expect(charged("2027-03-14")).toBe(5 * HOUR);
});

test("S-06: an extension is bounded by the cap, including on the next local day", () => {
  const z = book(at(16, 0), at(19, 0)); // 3 h on 2026-12-01
  const y = book(dec2(4), dec2(5)); // local 22:00 to 23:00 on 2026-12-01
  book(dec2(16), dec2(20)); // 4 h on 2026-12-02
  expect(() => extendBooking(t.ctx, a, z.id, at(20, 15))).toThrow("and you have 1 hour left on Tue 1. Your booking was not extended.");
  expect(() => extendBooking(t.ctx, a, z.id, at(20, 15))).toThrow(refused("cap", { day: "2026-12-01", charged_ms: 4 * HOUR, requested_ms: 75 * MIN }));
  // To local 01:15: one more hour on 2026-12-01 fits, 1 h 15 min on 2026-12-02 does not.
  expect(() => extendBooking(t.ctx, a, y.id, dec2(7, 15))).toThrow(refused("cap", { day: "2026-12-02", charged_ms: 4 * HOUR, requested_ms: 75 * MIN }));
  expect(extendBooking(t.ctx, a, y.id, dec2(7)).end_at).toBe(dec2(7));
  expect(chargedForOwner(t.ctx, a, ["2026-12-01", "2026-12-02"])).toEqual(
    new Map([
      ["2026-12-01", 5 * HOUR],
      ["2026-12-02", 5 * HOUR],
    ]),
  );
});

test("S-15: early end, quiet release and no-show return the unused time to the cap", () => {
  const early = seedBooking(t, a, at(16), at(18));
  const quiet = seedBooking(t, a, at(18), at(20));
  const noShow = seedBooking(t, a, at(20), at(22));
  finishBooking(t.ctx.db, early.id, "released", at(16, 30), "early_end");
  finishBooking(t.ctx.db, quiet.id, "released", at(18, 40), "booked_quiet");
  finishBooking(t.ctx.db, noShow.id, "no_show", at(20, 5), "no_show");
  expect(charged("2026-12-01")).toBe(75 * MIN);
  const cancelled = book(at(22), at(23));
  expect(charged("2026-12-01")).toBe(135 * MIN);
  expect(t.sharing.scheduler.cancelBooking(cancelled.id, { kind: "owner", userId: a })).toMatchObject({ state: "cancelled", end_reason: "owner", cancelled_by_user_id: a });
  expect(charged("2026-12-01")).toBe(75 * MIN);
  // The returned time can be booked again.
  expect(book(at(22), at(23, 45)).id).toBeGreaterThan(0);
});

test("S-15: outage time inside a booking is credited", () => {
  seedBooking(t, a, at(15), at(17), "active");
  t.clock.advance(30 * MIN);
  t.sharing.ledger.open("model", t.clock.now());
  t.clock.advance(20 * MIN);
  // An open outage counts up to now.
  expect(charged("2026-12-01")).toBe(100 * MIN);
  t.sharing.ledger.close("model", t.clock.now());
  t.clock.advance(30 * MIN);
  expect(charged("2026-12-01")).toBe(100 * MIN);
});

test("heldWindow follows PA-25 and PA-55", () => {
  const row = seedBooking(t, a, at(16), at(18));
  const w = (state: string, ended_at: number | null) => heldWindow({ ...row, state: state as never, ended_at });
  expect(w("scheduled", null)).toEqual({ start: at(16), end: at(18) });
  expect(w("active", null)).toEqual({ start: at(16), end: at(18) });
  expect(w("completed", at(18))).toEqual({ start: at(16), end: at(18) });
  expect(w("released", at(17))).toEqual({ start: at(16), end: at(17) });
  expect(w("no_show", at(16, 5))).toEqual({ start: at(16), end: at(16, 5) });
  expect(w("cancelled", at(16, 3))).toEqual({ start: at(16), end: at(16, 3) });
  expect(w("cancelled", at(15))).toBeNull();
  expect(w("cancelled", at(16))).toBeNull();
});
