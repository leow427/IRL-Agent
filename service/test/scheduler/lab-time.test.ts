import { expect, test } from "bun:test";
import { formatLocalTime, isOnStep, localDayOf, localDaySpans, localMidnight, localMinuteOfDay, nextDay } from "../../src/scheduler/lab-time";

const HOUR = 3_600_000;

test("Chicago local days are 23, 24 and 25 hours long around DST", () => {
  const tz = "America/Chicago";
  expect(localMidnight("2027-03-14", tz)).toBe(Date.UTC(2027, 2, 14, 6));
  expect(localMidnight("2027-03-15", tz)).toBe(Date.UTC(2027, 2, 15, 5));
  expect(localMidnight("2027-11-07", tz)).toBe(Date.UTC(2027, 10, 7, 5));
  expect(localMidnight("2027-11-08", tz)).toBe(Date.UTC(2027, 10, 8, 6));
  expect(localMidnight("2026-12-02", tz) - localMidnight("2026-12-01", tz)).toBe(24 * HOUR);
  expect(localMidnight("2027-03-15", tz) - localMidnight("2027-03-14", tz)).toBe(23 * HOUR);
  expect(localMidnight("2027-11-08", tz) - localMidnight("2027-11-07", tz)).toBe(25 * HOUR);
  // Sydney leaves DST at 03:00 that day, so its midnight is still at +11: the offset must be read at the result.
  expect(localMidnight("2026-04-05", "Australia/Sydney")).toBe(Date.UTC(2026, 3, 4, 13));
});

test("a local day that starts after a skipped midnight starts at its first instant", () => {
  // Chile moves its clocks from 00:00 to 01:00 on 2026-09-06, so that day starts at 01:00 local, 04:00 UTC.
  expect(localMidnight("2026-09-06", "America/Santiago")).toBe(Date.UTC(2026, 8, 6, 4));
  expect(localDayOf(Date.UTC(2026, 8, 6, 4) - 1, "America/Santiago")).toBe("2026-09-05");
  expect(localMidnight("2026-09-07", "America/Santiago")).toBe(Date.UTC(2026, 8, 7, 3));
});

test("nextDay crosses months and years", () => {
  expect(nextDay("2026-12-31")).toBe("2027-01-01");
  expect(nextDay("2028-02-28")).toBe("2028-02-29");
});

test("localDaySpans splits an interval at local midnight", () => {
  expect(localDaySpans(Date.UTC(2026, 11, 2, 5), Date.UTC(2026, 11, 2, 7), "America/Chicago")).toEqual([
    { day: "2026-12-01", start: Date.UTC(2026, 11, 2, 5), end: Date.UTC(2026, 11, 2, 6) },
    { day: "2026-12-02", start: Date.UTC(2026, 11, 2, 6), end: Date.UTC(2026, 11, 2, 7) },
  ]);
  // An interval ending exactly at midnight stays on one day, and an empty one has no spans.
  expect(localDaySpans(Date.UTC(2026, 11, 2, 5), Date.UTC(2026, 11, 2, 6), "America/Chicago")).toEqual([
    { day: "2026-12-01", start: Date.UTC(2026, 11, 2, 5), end: Date.UTC(2026, 11, 2, 6) },
  ]);
  expect(localDaySpans(Date.UTC(2026, 11, 2, 5), Date.UTC(2026, 11, 2, 5), "America/Chicago")).toEqual([]);
});

test("isOnStep uses local wall time", () => {
  expect(isOnStep(Date.UTC(2026, 11, 1, 0, 30), "Asia/Kolkata", 60)).toBe(true); // 06:00 local
  expect(isOnStep(Date.UTC(2026, 11, 1, 1, 0), "Asia/Kolkata", 60)).toBe(false); // 06:30 local
  expect(isOnStep(Date.UTC(2026, 11, 1, 15, 15, 1), "America/Chicago", 15)).toBe(false); // seconds
  expect(localMinuteOfDay(Date.UTC(2026, 11, 1, 0, 30), "Asia/Kolkata")).toBe(360);
  // Afternoon hours count on the 24-hour clock.
  expect(localMinuteOfDay(Date.UTC(2026, 11, 1, 21, 15), "America/Chicago")).toBe(915);
  expect(isOnStep(Date.UTC(2026, 11, 1, 22, 0), "America/Chicago", 480)).toBe(true); // 16:00 local
});

test("both copies of a fall-back repeated quarter hour are on step", () => {
  const tz = "America/Chicago";
  for (const ms of [Date.UTC(2027, 10, 7, 6, 15), Date.UTC(2027, 10, 7, 7, 15)]) {
    expect(localMinuteOfDay(ms, tz)).toBe(75);
    expect(isOnStep(ms, tz, 15)).toBe(true);
  }
});

test("formatLocalTime renders the lab's 12-hour clock", () => {
  expect(formatLocalTime(Date.UTC(2026, 11, 1, 21, 0), "America/Chicago")).toBe("3:00 PM");
  expect(formatLocalTime(Date.UTC(2026, 11, 1, 6, 5), "America/Chicago")).toBe("12:05 AM");
});
