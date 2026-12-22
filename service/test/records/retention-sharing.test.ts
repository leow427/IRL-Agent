import { afterEach, beforeEach, expect, test } from "bun:test";
import { finishBooking } from "../../src/scheduler/bookings";
import { runRetention } from "../../src/records/retention";
import { heldTime } from "../../src/stats/usage";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const DAY = 86_400_000;
const HOUR = 3_600_000;

let t: SharingTestContext;
let a: number;
beforeEach(() => {
  t = createSharingTestContext();
  a = t.user("Person A").user.id;
});
afterEach(() => t.cleanup());

const ids = (table: string) => t.ctx.db.all<{ id: number }>(`SELECT id FROM ${table} ORDER BY id`).map((r) => r.id);
const block = (start: number, end: number, removedAt: number | null) =>
  t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id, removed_at) VALUES (?, ?, ?, 1, ?)", start, end, start - DAY, removedAt)
    .lastInsertRowid;
const outage = (start: number, end: number | null) =>
  t.ctx.db.run("INSERT INTO outages (kind, started_at, ended_at) VALUES ('model', ?, ?)", start, end).lastInsertRowid;

test("retention deletes bookings, outages and removed blocks one year after they end, and no outage that a kept record needs", () => {
  const now = t.clock.now();
  const year = 365 * DAY;
  seedBooking(t, a, now - year - 2 * HOUR, now - year - 1, "completed");
  const recentDone = seedBooking(t, a, now - year - HOUR, now - year, "completed");
  // A booking cancelled long before its start ends at its booked end, not at the cancellation.
  const cancelled = seedBooking(t, a, now - year + HOUR, now - year + 2 * HOUR);
  finishBooking(t.ctx.db, cancelled.id, "cancelled", now - 2 * year, "owner");
  outage(now - year - 2 * HOUR, now - year - HOUR - 1);
  // It ended more than a year ago, but inside a booking that is kept.
  const needed = outage(now - year - HOUR, now - year - 1);
  const recentOutage = outage(now - year - HOUR, now - year);
  const openOutage = outage(now - 2 * year, null);
  // A removed block ends at its removal, if that came first.
  block(now - year - HOUR, now + DAY, now - year - 1);
  block(now - year - HOUR, now - year - 1, null);
  const recentBlock = block(now - year - HOUR, now - year, null);

  const report = runRetention(t.ctx);
  expect(report).toMatchObject({ bookings: 1, outages: 1, maintenanceBlocks: 2 });
  expect(ids("bookings")).toEqual([recentDone.id, cancelled.id]);
  expect(ids("outages")).toEqual([needed, recentOutage, openOutage]);
  expect(ids("maintenance_blocks")).toEqual([recentBlock]);

  t.ctx.settings.set("retention.bookings_days", 30, { kind: "setup" });
  expect(runRetention(t.ctx)).toMatchObject({ bookings: 2, outages: 1, maintenanceBlocks: 1 });
  // The turns are still kept for a year.
  expect(ids("outages")).toEqual([recentOutage, openOutage]);
});

test("PA-448: held hours stay the same after a restart when booking records are kept for a shorter time than turns", () => {
  const start = t.clock.now() - 40 * DAY;
  t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason) VALUES (?, 'walk_up', ?, ?, 'released')", a, start, start + 6 * HOUR);
  outage(start + HOUR, start + 5 * HOUR);
  t.ctx.settings.set("retention.bookings_days", 30, { kind: "setup" });
  runRetention(t.ctx);
  t = t.restart();
  expect(heldTime(t.ctx, start - DAY, start + DAY).get(a)).toBe(2 * HOUR);
});

test("PA-448: an outage that ended before every limit stays while a kept turn began before its end", () => {
  const now = t.clock.now();
  const turn = (start: number, end: number) =>
    t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, ended_at, end_reason) VALUES (?, 'walk_up', ?, ?, 'released')", a, start, end);
  turn(now - 366 * DAY, now - 364 * DAY);
  outage(now - 367 * DAY, now - 366 * DAY - 1);
  const needed = outage(now - 366 * DAY + HOUR, now - 366 * DAY + 2 * HOUR);
  runRetention(t.ctx);
  expect(ids("outages")).toEqual([needed]);
});

test.each(["retention.turns_days", "retention.bookings_days", "retention.hardware_hourly_days"] as const)("PA-448: outages stay as long as %s says when it is the longest", (longest) => {
  const now = t.clock.now();
  for (const key of ["retention.turns_days", "retention.bookings_days", "retention.hardware_hourly_days"] as const) t.ctx.settings.set(key, key === longest ? 60 : 30, { kind: "setup" });
  outage(now - 60 * DAY - HOUR, now - 60 * DAY - 1);
  const kept = outage(now - 60 * DAY - HOUR, now - 60 * DAY);
  runRetention(t.ctx);
  expect(ids("outages")).toEqual([kept]);
});

test("retention never deletes a scheduled or active booking", () => {
  const now = t.clock.now();
  const scheduled = seedBooking(t, a, now - 3 * 365 * DAY, now - 3 * 365 * DAY + DAY);
  const active = seedBooking(t, a, now - 2 * 365 * DAY, now - 2 * 365 * DAY + DAY, "active");
  expect(runRetention(t.ctx).bookings).toBe(0);
  expect(ids("bookings")).toEqual([scheduled.id, active.id]);
});
