import { afterEach, beforeEach, expect, test } from "bun:test";
import { finishBooking } from "../../src/scheduler/bookings";
import { runRetention } from "../../src/records/retention";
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

test("retention deletes bookings, outages and removed blocks one year after they end", () => {
  const now = t.clock.now();
  const year = 365 * DAY;
  seedBooking(t, a, now - year - 2 * HOUR, now - year - 1, "completed");
  const recentDone = seedBooking(t, a, now - year - HOUR, now - year, "completed");
  // A booking cancelled long before its start ends at its booked end, not at the cancellation.
  const cancelled = seedBooking(t, a, now - year + HOUR, now - year + 2 * HOUR);
  finishBooking(t.ctx.db, cancelled.id, "cancelled", now - 2 * year, "owner");
  outage(now - year - HOUR, now - year - 1);
  const recentOutage = outage(now - year - HOUR, now - year);
  const openOutage = outage(now - 2 * year, null);
  // A removed block ends at its removal, if that came first.
  block(now - year - HOUR, now + DAY, now - year - 1);
  block(now - year - HOUR, now - year - 1, null);
  const recentBlock = block(now - year - HOUR, now - year, null);

  const report = runRetention(t.ctx);
  expect(report).toMatchObject({ bookings: 1, outages: 1, maintenanceBlocks: 2 });
  expect(ids("bookings")).toEqual([recentDone.id, cancelled.id]);
  expect(ids("outages")).toEqual([recentOutage, openOutage]);
  expect(ids("maintenance_blocks")).toEqual([recentBlock]);

  t.ctx.settings.set("retention.bookings_days", 30, { kind: "setup" });
  expect(runRetention(t.ctx)).toMatchObject({ bookings: 2, outages: 1, maintenanceBlocks: 1 });
});

test("retention never deletes a scheduled or active booking", () => {
  const now = t.clock.now();
  const scheduled = seedBooking(t, a, now - 3 * 365 * DAY, now - 3 * 365 * DAY + DAY);
  const active = seedBooking(t, a, now - 2 * 365 * DAY, now - 2 * 365 * DAY + DAY, "active");
  expect(runRetention(t.ctx).bookings).toBe(0);
  expect(ids("bookings")).toEqual([scheduled.id, active.id]);
});
