import { afterEach, beforeEach, expect, test } from "bun:test";
import { BookingResponse, CalendarResponse, OwnBookingsResponse, UsageResponse } from "@irl/shared";
import { chargedForOwner, finishBooking, getBooking } from "../../src/scheduler/bookings";
import { call } from "../support/harness";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const iso = (ms: number) => new Date(ms).toISOString();

let t: SharingTestContext;
let pa: ReturnType<SharingTestContext["user"]>;
let pb: ReturnType<SharingTestContext["user"]>;
beforeEach(() => {
  t = createSharingTestContext();
  pa = t.user("Person A");
  pb = t.user("Person B");
});
afterEach(() => t.cleanup());

const create = (key: string, start_at: string, end_at: string) => call(t.app, "POST", "/api/client/bookings", { key, body: { start_at, end_at } });
const get = async (key: string, path: string) => {
  const res = await call(t.app, "GET", path, { key });
  expect(res.status).toBe(200);
  return res.json();
};

test("S-19: the calendar shows current and upcoming bookings with names to every signed-in person", async () => {
  const res = await create(pa.key, iso(at(16)), iso(at(17)));
  expect(res.status).toBe(201);
  const { booking } = BookingResponse.parse(await res.json());
  // Finished bookings are history, not calendar.
  finishBooking(t.ctx.db, seedBooking(t, pa.user.id, at(18), at(19)).id, "cancelled", t.clock.now(), "owner");
  const done = seedBooking(t, pa.user.id, at(19), at(20));
  finishBooking(t.ctx.db, done.id, "released", at(19, 30), "early_end");
  const block = t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id) VALUES (?, ?, ?, 1)", at(21), at(22), t.clock.now());
  t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id, removed_at) VALUES (?, ?, ?, 1, ?)", at(22), at(23), t.clock.now(), t.clock.now());

  const seenByB = CalendarResponse.parse(await get(pb.key, "/api/client/calendar"));
  expect(seenByB).toEqual({
    bookings: [
      {
        id: booking.id,
        owner: { display_name: "Person A" },
        yours: false,
        start_at: iso(at(16)),
        end_at: iso(at(17)),
        state: "scheduled",
        started_at: null,
        ended_at: null,
        end_reason: null,
        project: null,
      },
    ],
    blocks: [{ id: block.lastInsertRowid, start_at: iso(at(21)), end_at: iso(at(22)) }],
    time_zone: "America/Chicago",
    // Phase 3: the default booking rules (Task 1).
    rules: { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5, no_show_minutes: 5, capacity: 1 },
  });
  expect((await get(pa.key, "/api/client/calendar")).bookings[0].yours).toBe(true);
  // A booking in progress is current: from defaults to now.
  t.ctx.db.run("UPDATE bookings SET state = 'active', started_at = ? WHERE id = ?", at(16), booking.id);
  t.clock.jump(90 * MIN);
  expect((await get(pb.key, "/api/client/calendar")).bookings.map((x: { id: number }) => x.id)).toEqual([booking.id]);
  // A window outside the booking.
  const later = await get(pb.key, `/api/client/calendar?from=${iso(at(17))}&to=${iso(at(23))}`);
  expect(later.bookings).toEqual([]);
});

test("the calendar refuses a span longer than 14 days or an empty one", async () => {
  const now = t.clock.now();
  const q = (from: number, to: number) => call(t.app, "GET", `/api/client/calendar?from=${iso(from)}&to=${iso(to)}`, { key: pa.key });
  expect((await q(now, now + 14 * DAY)).status).toBe(200);
  expect((await q(now, now + 14 * DAY + 1)).status).toBe(400);
  expect((await q(now, now)).status).toBe(400);
  expect((await call(t.app, "GET", "/api/client/calendar?from=yesterday", { key: pa.key })).status).toBe(400);
});

test("the calendar's default span stays within 14 days when the horizon is longer", async () => {
  t.ctx.settings.set("booking.horizon_days", 30, { kind: "setup" });
  seedBooking(t, pa.user.id, t.clock.now() + 14 * DAY + HOUR, t.clock.now() + 14 * DAY + 2 * HOUR);
  const near = seedBooking(t, pa.user.id, at(16), at(17));
  const body = await get(pb.key, "/api/client/calendar");
  expect(body.bookings.map((x: { id: number }) => x.id)).toEqual([near.id]);
});

test("S-23: times are returned as ISO strings ending in Z and a request with an offset is refused", async () => {
  const res = await create(pa.key, "2026-12-01T16:00:00Z", "2026-12-01T17:00:00Z");
  expect(res.status).toBe(201);
  const { booking } = await res.json();
  expect(booking.start_at).toBe("2026-12-01T16:00:00.000Z");
  expect(booking.end_at).toBe("2026-12-01T17:00:00.000Z");
  for (const [s, e] of [
    ["2026-12-01T12:00:00-06:00", "2026-12-01T13:00:00-06:00"],
    ["2026-12-01T18:00:00+00:00", "2026-12-01T19:00:00+00:00"],
    ["2026-12-01T18:00:00", "2026-12-01T19:00:00"],
  ]) {
    const refused = await create(pa.key, s!, e!);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.code).toBe("invalid_request");
  }
  const ext = await call(t.app, "POST", `/api/client/bookings/${booking.id}/extend`, { key: pa.key, body: { end_at: "2026-12-01T11:30:00-06:00" } });
  expect(ext.status).toBe(400);
  expect(t.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM bookings")!.n).toBe(1);
});

test("own bookings list shows history and per-day cap use", async () => {
  const old = seedBooking(t, pa.user.id, at(14), at(14, 30), "completed");
  const mine = BookingResponse.parse(await (await create(pa.key, iso(at(16)), iso(at(18)))).json()).booking;
  await create(pb.key, iso(at(19)), iso(at(20)));
  const extended = await call(t.app, "POST", `/api/client/bookings/${mine.id}/extend`, { key: pa.key, body: { end_at: iso(at(18, 30)) } });
  expect(extended.status).toBe(200);
  expect(BookingResponse.parse(await extended.json()).booking.end_at).toBe(iso(at(18, 30)));

  const body = OwnBookingsResponse.parse(await get(pa.key, "/api/client/bookings"));
  expect(body.bookings.map((x) => [x.id, x.state, x.yours, x.owner.display_name])).toEqual([
    [mine.id, "scheduled", true, "Person A"],
    [old.id, "completed", true, "Person A"],
  ]);
  // Today through the horizon's last day: 2026-12-01 to 2026-12-08 in Chicago.
  expect(body.cap.map((c) => c.day)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]);
  expect(body.cap[0]).toEqual({ day: "2026-12-01", charged_ms: 3 * HOUR, cap_ms: 5 * HOUR });
  expect(body.cap[1]).toEqual({ day: "2026-12-02", charged_ms: 0, cap_ms: 5 * HOUR });
});

test("an owner cancels a scheduled booking with full credit and another person's is not_found", async () => {
  const { booking } = await (await create(pa.key, iso(at(16)), iso(at(18)))).json();
  const theirs = await call(t.app, "DELETE", `/api/client/bookings/${booking.id}`, { key: pb.key });
  expect(theirs.status).toBe(404);
  expect((await theirs.json()).error.code).toBe("not_found");
  expect((await call(t.app, "DELETE", "/api/client/bookings/9999", { key: pa.key })).status).toBe(404);
  expect((await call(t.app, "DELETE", "/api/client/bookings/abc", { key: pa.key })).status).toBe(404);
  expect(getBooking(t.ctx.db, booking.id)!.state).toBe("scheduled");

  let changed = 0;
  t.sharing.scheduler.subscribe((e) => void (e.type === "changed" && changed++));
  const res = await call(t.app, "DELETE", `/api/client/bookings/${booking.id}`, { key: pa.key });
  expect(res.status).toBe(204);
  expect(changed).toBe(1);
  expect(getBooking(t.ctx.db, booking.id)).toMatchObject({ state: "cancelled", ended_at: t.clock.now(), cancelled_by_user_id: pa.user.id });
  expect(chargedForOwner(t.ctx, pa.user.id, ["2026-12-01"]).get("2026-12-01")).toBe(0);
  // A second cancel finds nothing to cancel.
  const again = await call(t.app, "DELETE", `/api/client/bookings/${booking.id}`, { key: pa.key });
  expect(again.status).toBe(409);
  expect((await again.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "not_cancellable" } });
  // Cancelled time is free again, for anyone.
  expect((await create(pb.key, iso(at(16)), iso(at(18)))).status).toBe(201);
});

test("usage includes the caller's own bookings only", async () => {
  const { booking } = await (await create(pa.key, iso(at(16)), iso(at(17)))).json();
  await create(pb.key, iso(at(17)), iso(at(18)));
  const old = seedBooking(t, pa.user.id, at(10), at(11), "completed");
  const body = UsageResponse.parse(await get(pa.key, "/api/client/usage"));
  expect(body.bookings.map((x) => x.id)).toEqual([booking.id, old.id]);
  expect(body.bookings.every((x) => x.yours && x.owner.display_name === "Person A")).toBe(true);
});
