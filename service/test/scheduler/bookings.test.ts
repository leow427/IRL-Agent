import { afterEach, beforeEach, expect, test } from "bun:test";
import { cancelScheduledBooking, createBooking, extendBooking, finishBooking, getBooking } from "../../src/scheduler/bookings";
import { call } from "../support/harness";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const refused = (reason: string, details: Record<string, unknown> = {}) =>
  expect.objectContaining({ code: "booking_refused", details: expect.objectContaining({ reason, ...details }) });

let t: SharingTestContext;
let pa: ReturnType<SharingTestContext["user"]>;
let pb: ReturnType<SharingTestContext["user"]>;
let a: number;
let b: number;
beforeEach(() => {
  t = createSharingTestContext();
  pa = t.user("Person A");
  pb = t.user("Person B");
  [a, b] = [pa.user.id, pb.user.id];
});
afterEach(() => t.cleanup());

const book = (owner: number, startAt: number, endAt: number) => createBooking(t.ctx, owner, { startAt, endAt });

test("S-17: start and end must fall on 15-minute steps of the lab's local clock", () => {
  expect(() => book(a, at(16, 10), at(17, 0))).toThrow(refused("step"));
  expect(() => book(a, at(16, 15), at(17, 5))).toThrow(refused("step"));
  expect(() => book(a, at(16, 15) + 1000, at(17, 0))).toThrow(refused("step"));
  expect(book(a, at(16, 15), at(17, 0)).state).toBe("scheduled");
});

test("S-17: steps follow local time in a zone with a half-hour offset", () => {
  t.cleanup();
  t = createSharingTestContext({ config: { lab_time_zone: "Asia/Kolkata" }, settings: { "booking.step_minutes": 60 } });
  const p = t.user("Person A").user.id;
  // 00:30Z is 06:00 in Kolkata, on the hour; 01:00Z is 06:30.
  expect(createBooking(t.ctx, p, { startAt: Date.UTC(2026, 11, 2, 0, 30), endAt: Date.UTC(2026, 11, 2, 1, 30) }).state).toBe("scheduled");
  expect(() => createBooking(t.ctx, p, { startAt: Date.UTC(2026, 11, 2, 1, 0), endAt: Date.UTC(2026, 11, 2, 2, 30) })).toThrow(refused("step"));
});

test("S-26: a booking must start at least 30 minutes ahead", () => {
  expect(() => book(a, at(15, 15), at(16, 0))).toThrow(refused("lead_time"));
  expect(() => book(a, at(14, 0), at(16, 0))).toThrow(refused("lead_time"));
  expect(book(a, at(15, 30), at(16, 0)).id).toBeGreaterThan(0);
});

test("S-02: a booking must end within 7 days", () => {
  const start = t.clock.now();
  expect(book(a, start + 7 * DAY - HOUR, start + 7 * DAY).end_at).toBe(Date.UTC(2026, 11, 8, 15, 0));
  expect(() => book(a, start + 7 * DAY, start + 7 * DAY + 15 * MIN)).toThrow(refused("horizon"));
});

test("an end at or before the start is refused", () => {
  expect(() => book(a, at(17, 0), at(17, 0))).toThrow(refused("invalid_range"));
  expect(() => book(a, at(17, 0), at(16, 0))).toThrow(refused("invalid_range"));
});

test("bookings may not overlap and adjacent bookings are allowed", () => {
  book(a, at(16, 0), at(17, 0));
  expect(() => book(b, at(16, 30), at(17, 30))).toThrow(
    refused("conflict", { conflict_with: { start_at: new Date(at(16, 0)).toISOString(), end_at: new Date(at(17, 0)).toISOString() } }),
  );
  expect(() => book(b, at(15, 30), at(18, 0))).toThrow(refused("conflict"));
  expect(() => book(a, at(16, 0), at(17, 0))).toThrow(refused("conflict"));
  expect(book(b, at(17, 0), at(18, 0)).state).toBe("scheduled");
  expect(book(b, at(15, 30), at(16, 0)).state).toBe("scheduled");
});

test("a released, no-show or cancelled booking does not block the time", () => {
  for (const state of ["released", "no_show", "cancelled"] as const) {
    const x = book(a, at(16, 0), at(17, 0));
    finishBooking(t.ctx.db, x.id, state, at(16, 0), state);
  }
  expect(book(b, at(16, 0), at(17, 0)).state).toBe("scheduled");
});

test("S-06: the owner can extend while the time after is free", () => {
  const x = book(a, at(16, 0), at(17, 0));
  expect(extendBooking(t.ctx, a, x.id, at(17, 30))).toMatchObject({ id: x.id, start_at: at(16, 0), end_at: at(17, 30), state: "scheduled" });
  expect(getBooking(t.ctx.db, x.id)!.end_at).toBe(at(17, 30));
  expect(() => extendBooking(t.ctx, a, x.id, at(17, 30))).toThrow(refused("invalid_range"));
  expect(() => extendBooking(t.ctx, a, x.id, at(17, 40))).toThrow(refused("step"));
  expect(() => extendBooking(t.ctx, a, x.id, t.clock.now() + 7 * DAY + 15 * MIN)).toThrow(refused("horizon"));
});

test("S-06: an extension may meet the next booking exactly and may not overlap it", () => {
  const x = book(a, at(16, 0), at(17, 0));
  book(b, at(18, 0), at(19, 0));
  expect(extendBooking(t.ctx, a, x.id, at(18, 0)).end_at).toBe(at(18, 0));
  expect(() => extendBooking(t.ctx, a, x.id, at(18, 15))).toThrow(refused("conflict"));
  expect(getBooking(t.ctx.db, x.id)!.end_at).toBe(at(18, 0));
});

test("4.7 and D-34: people waiting in the queue do not limit an extension", () => {
  const c = t.user("Person C").user.id;
  const x = book(a, at(16, 0), at(17, 0));
  t.engine.admit(c);
  t.sharing.scheduler.joinQueue(b);
  t.sharing.scheduler.joinQueue(a);
  expect(t.sharing.scheduler.queuePosition(b)).toBe(1);
  expect(extendBooking(t.ctx, a, x.id, at(18, 0)).end_at).toBe(at(18, 0));
});

test("S-06: only the owner can extend, and only a scheduled or active booking", () => {
  const x = book(a, at(16, 0), at(17, 0));
  expect(() => extendBooking(t.ctx, b, x.id, at(17, 30))).toThrow(expect.objectContaining({ code: "not_found" }));
  expect(() => extendBooking(t.ctx, a, 9999, at(17, 30))).toThrow(expect.objectContaining({ code: "not_found" }));
  finishBooking(t.ctx.db, x.id, "released", at(16, 30), "early_end");
  expect(() => extendBooking(t.ctx, a, x.id, at(17, 30))).toThrow(refused("not_extendable"));
  for (const state of ["completed", "no_show", "cancelled"] as const) {
    const y = seedBooking(t, a, at(20), at(21), state);
    expect(() => extendBooking(t.ctx, a, y.id, at(21, 30))).toThrow(refused("not_extendable"));
    expect(getBooking(t.ctx.db, y.id)!.end_at).toBe(at(21));
    t.ctx.db.run("DELETE FROM bookings WHERE id = ?", y.id);
  }
});

test("a request that fails two checks is refused for the first in the plan's order", () => {
  // invalid_range before step, step before lead_time.
  expect(() => book(a, at(17, 10), at(16, 0))).toThrow(refused("invalid_range"));
  expect(() => book(a, at(15, 10), at(16, 0))).toThrow(refused("step"));
  // horizon before conflict: B's booking past the horizon is seeded.
  const far = t.clock.now() + 7 * DAY;
  seedBooking(t, b, far, far + HOUR);
  expect(() => book(a, far, far + HOUR)).toThrow(refused("horizon"));
  // conflict before cap: A's own booking fills 4 h 45 min, and the request both overlaps it and passes the cap.
  book(a, at(16, 0), at(20, 45));
  expect(() => book(a, at(20, 30), at(21, 15))).toThrow(refused("conflict"));
});

test("a scheduled booking can be cancelled only before its start and only while scheduled", () => {
  const notCancellable = expect.objectContaining({ code: "invalid_state", details: { reason: "not_cancellable" } });
  for (const state of ["completed", "released", "no_show", "cancelled"] as const) {
    const y = seedBooking(t, a, at(20), at(21), state);
    const before = getBooking(t.ctx.db, y.id);
    expect(() => cancelScheduledBooking(t.ctx, y.id, { kind: "owner", userId: a })).toThrow(notCancellable);
    expect(getBooking(t.ctx.db, y.id)).toEqual(before);
  }
  const x = seedBooking(t, a, at(16), at(17));
  t.clock.advance(at(16) - t.clock.now());
  const before = getBooking(t.ctx.db, x.id);
  expect(() => cancelScheduledBooking(t.ctx, x.id, { kind: "owner", userId: a })).toThrow(notCancellable);
  expect(getBooking(t.ctx.db, x.id)).toEqual(before);
});

test("creating and extending a booking announces a change", () => {
  let changed = 0;
  t.sharing.scheduler.subscribe((e) => void (e.type === "changed" && changed++));
  const x = book(a, at(16, 0), at(17, 0));
  expect(changed).toBe(1);
  extendBooking(t.ctx, a, x.id, at(17, 30));
  expect(changed).toBe(2);
});

const post = (key: string, path: string, body: unknown) => call(t.app, "POST", path, { key, body });

test("two bookings for the same slot in the same instant: exactly one succeeds", async () => {
  const body = { start_at: "2026-12-01T16:00:00Z", end_at: "2026-12-01T17:00:00Z" };
  const res = await Promise.all([post(pa.key, "/api/client/bookings", body), post(pb.key, "/api/client/bookings", body)]);
  expect(res.map((r) => r.status).sort()).toEqual([201, 409]);
  const lost = res.find((r) => r.status === 409)!;
  expect((await lost.json()).error).toMatchObject({ code: "booking_refused", details: { reason: "conflict" } });
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM bookings")!.n).toBe(1);
});

test("an extension and a new booking racing for the same slot: exactly one succeeds", async () => {
  const x = book(a, at(16, 0), at(17, 0));
  const res = await Promise.all([
    post(pa.key, `/api/client/bookings/${x.id}/extend`, { end_at: "2026-12-01T18:00:00Z" }),
    post(pb.key, "/api/client/bookings", { start_at: "2026-12-01T17:30:00Z", end_at: "2026-12-01T18:30:00Z" }),
  ]);
  expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
  const live = t.ctx.db.all<{ start_at: number; end_at: number }>("SELECT start_at, end_at FROM bookings ORDER BY start_at");
  for (let i = 1; i < live.length; i++) expect(live[i]!.start_at).toBeGreaterThanOrEqual(live[i - 1]!.end_at);
});
