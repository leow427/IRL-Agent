import { expect, test } from "bun:test";
import { formatCount, formatDuration, formatMonthDay, formatMonthYear, formatTokens, plural } from "../../src/view/time";

const MIN = 60_000;

test("a month and day, and a month and year, are those of the lab's calendar", () => {
  const ms = Date.parse("2026-01-01T03:00:00Z");
  expect([formatMonthDay(ms, "America/Chicago"), formatMonthYear(ms, "America/Chicago")]).toEqual(["Dec 31", "Dec 2025"]);
  expect([formatMonthDay(ms, "UTC"), formatMonthYear(ms, "UTC")]).toEqual(["Jan 1", "Jan 2026"]);
});

test("counts are grouped, one of a thing is singular, and tokens are shortened", () => {
  expect([formatCount(0), formatCount(8412)]).toEqual(["0", "8,412"]);
  expect([plural(0, "turn"), plural(1, "turn"), plural(1200, "turn")]).toEqual(["0 turns", "1 turn", "1,200 turns"]);
  expect([0, 950, 12_400, 999_960, 2_100_000, 3_200_000_000].map(formatTokens)).toEqual(["0", "950", "12.4 K", "1 M", "2.1 M", "3.2 B"]);
});

test("a duration is written in words, to the minute", () => {
  expect([0, 20_000, MIN, 3 * MIN, 60 * MIN - 1, 65 * MIN, 121 * MIN].map(formatDuration)).toEqual([
    "less than a minute",
    "less than a minute",
    "1 minute",
    "3 minutes",
    "1 hour",
    "1 hour 5 minutes",
    "2 hours 1 minute",
  ]);
});

test("a duration of a day or more is written in days and hours, to the hour", () => {
  const HOUR = 60 * MIN;
  expect([24 * HOUR - 1, 24 * HOUR + 29 * MIN, 25 * HOUR, 240 * HOUR, 48 * HOUR - 1, 8760 * HOUR].map(formatDuration)).toEqual([
    "1 day",
    "1 day",
    "1 day 1 hour",
    "10 days",
    "2 days",
    "365 days",
  ]);
});
