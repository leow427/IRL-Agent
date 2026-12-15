import { afterEach, expect, test } from "bun:test";
import type { CalendarResponse } from "@irl/shared";
import { CALENDAR_KEYS, calendarScreen, DEFAULT_ROWS, moveView, openView, slotDetails, weekGrid } from "../../src/view/calendar";
import { widthOf } from "../../src/view/width";
import { booking, TZ } from "../support/status-fixtures";

const RULES = { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5 };
const WEEK = "2026-12-14";

/** Chicago is UTC-6 in December: 2:00 PM on Monday 14 is 20:00Z. */
const CAL: CalendarResponse = {
  bookings: [
    booking(1, "Person A", "2026-12-14T20:00:00Z", "2026-12-14T21:00:00Z"),
    booking(2, "Person B", "2026-12-15T15:00:00Z", "2026-12-15T16:00:00Z", { yours: true, project: { id: 1, name: "Robot arm" } }),
    booking(3, "Person C with a very long display name", "2026-12-17T16:00:00Z", "2026-12-17T17:00:00Z"),
  ],
  blocks: [{ id: 1, start_at: "2026-12-16T14:00:00Z", end_at: "2026-12-16T16:00:00Z" }],
  time_zone: TZ,
  rules: RULES,
};

const row = (lines: string[], label: string) => lines.find((l) => l.startsWith(label.padEnd(5)))!;
/** The text of the cell of day `day` (0 to 6) in a grid row: 9 columns after the label and the gap. */
const cell = (line: string, day: number) => line.slice(6 + day * 10, 15 + day * 10).trimEnd();

const savedTz = process.env.TZ;
afterEach(() => {
  // An unset TZ is deleted again: assigning undefined would set the string "undefined".
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

test("V-06: the week grid is 76 columns and legible at 80", () => {
  const lines = weekGrid(CAL, WEEK, DEFAULT_ROWS, { day: 6, slot: 11 });
  expect(lines[0]).toBe("      Mon 14    Tue 15    Wed 16    Thu 17    Fri 18    Sat 19    Sun 20");
  // One row per hour from 8 AM to 8 PM, then the legend.
  expect(lines.length).toBe(1 + 12 + 1);
  expect(lines[1]!.startsWith("8 AM ")).toBe(true);
  expect(lines[12]!.startsWith("7 PM ")).toBe(true);
  for (const l of lines.slice(1, 13)) expect(widthOf(l)).toBe(76);
  // A cursor on the last day closes its bracket in the last column.
  expect(lines[12]!.endsWith(" [·        ]")).toBe(true);
  for (const l of [...lines, ...CALENDAR_KEYS]) expect(widthOf(l)).toBeLessThanOrEqual(80);
  expect(lines.at(-1)).toBe("· free   you: your booking   maint.: maintenance   [ ]: the selected hour");
  // The screen adds the week's title in the lab's zone and the keys.
  const screen = calendarScreen(CAL, WEEK, DEFAULT_ROWS, { day: 6, slot: 11 });
  expect(screen[0]).toBe("Week from Mon 14 · times in the lab's zone, America/Chicago");
  expect(screen.slice(-2)).toEqual([...CALENDAR_KEYS]);
  for (const l of screen) expect(widthOf(l)).toBeLessThanOrEqual(80);
});

test("names, you, maintenance and the cursor show in words", () => {
  const lines = weekGrid(CAL, WEEK, DEFAULT_ROWS, { day: 0, slot: 6 });
  expect(cell(row(lines, "2 PM"), 0)).toBe("Person A");
  expect(cell(row(lines, "9 AM"), 1)).toBe("you");
  expect(cell(row(lines, "8 AM"), 2)).toBe("maint.");
  expect(cell(row(lines, "9 AM"), 2)).toBe("maint.");
  expect(cell(row(lines, "10 AM"), 3)).toBe("Person C…");
  expect(cell(row(lines, "3 PM"), 0)).toBe("·");
  // The cursor's cell is in brackets, which sit in the gaps beside it.
  expect(row(lines, "2 PM").slice(0, 26)).toBe("2 PM [Person A ]·         ");
  expect(lines.filter((l) => l.includes("[")).length).toBe(2);
  // Enter's details name the booking's person, times and, for one's own, the project.
  expect(slotDetails(CAL, WEEK, 1, 9)).toEqual({ title: "Tue 15, 9 AM", lines: ["You, 9:00 AM to 10:00 AM, for Robot arm"] });
  expect(slotDetails(CAL, WEEK, 2, 8).lines).toEqual(["Maintenance, 8:00 AM to 10:00 AM"]);
  expect(slotDetails(CAL, WEEK, 0, 9).lines).toEqual(["Nothing is booked in this hour."]);
});

test("Review Focus 5: cells follow the lab's time zone, not the laptop's", () => {
  process.env.TZ = "Asia/Tokyo";
  const lines = weekGrid(CAL, WEEK, DEFAULT_ROWS, { day: 6, slot: 0 });
  expect(lines[0]).toContain("Mon 14");
  expect(cell(row(lines, "2 PM"), 0)).toBe("Person A");
  expect(cell(row(lines, "9 AM"), 1)).toBe("you");
  expect(slotDetails(CAL, WEEK, 0, 14).lines).toEqual(["Person A, 2:00 PM to 3:00 PM"]);
});

test("a booking across midnight shows on both days", () => {
  const cal = { ...CAL, bookings: [booking(4, "Person A", "2026-12-15T05:00:00Z", "2026-12-15T07:00:00Z")] };
  const lines = weekGrid(cal, WEEK, { fromHour: 0, toHour: 24 }, { day: 6, slot: 0 });
  expect(lines.length).toBe(1 + 24 + 1);
  expect(cell(row(lines, "11 PM"), 0)).toBe("Person A");
  expect(cell(row(lines, "12 AM"), 1)).toBe("Person A");
  expect(cell(row(lines, "12 AM"), 0)).toBe("·");
  expect(slotDetails(cal, WEEK, 1, 0).lines).toEqual(["Person A, Mon 14, 11:00 PM to 1:00 AM"]);
});

test("maintenance shows over a booking in the same hour, and a long name keeps its times in the details", () => {
  const cal = {
    ...CAL,
    bookings: [booking(5, "P".repeat(80), "2026-12-14T20:00:00Z", "2026-12-14T21:00:00Z"), booking(6, "Person C", "2026-12-14T20:00:00Z", "2026-12-14T21:00:00Z")],
    blocks: [{ id: 2, start_at: "2026-12-14T20:00:00Z", end_at: "2026-12-14T21:00:00Z" }],
  };
  expect(cell(row(weekGrid(cal, WEEK, DEFAULT_ROWS, { day: 6, slot: 0 }), "2 PM"), 0)).toBe("maint.");
  const details = slotDetails({ ...cal, blocks: [] }, WEEK, 0, 14).lines;
  expect(details[0]!.endsWith("…, 2:00 PM to 3:00 PM")).toBe(true);
});

test("two bookings in one hour are counted, and Enter lists both", () => {
  const cal = {
    ...CAL,
    bookings: [booking(5, "Person A", "2026-12-14T20:00:00Z", "2026-12-14T20:30:00Z"), booking(6, "Person C", "2026-12-14T20:30:00Z", "2026-12-14T21:00:00Z")],
  };
  expect(cell(row(weekGrid(cal, WEEK, DEFAULT_ROWS, { day: 6, slot: 0 }), "2 PM"), 0)).toBe("2 booked");
  expect(slotDetails(cal, WEEK, 0, 14).lines).toEqual(["Person A, 2:00 PM to 2:30 PM", "Person C, 2:30 PM to 3:00 PM"]);
});

test("the 12 rows open on the lab's current hour and move with the cursor, so a night booking can be reached", () => {
  // From 8 AM to 7 PM the default rows hold the cursor.
  expect(openView(13)).toEqual({ fromHour: 8, cursor: { day: 0, slot: 5 } });
  // At 10 PM the rows end at 10 PM, and at 3 AM they start there.
  expect(openView(22)).toEqual({ fromHour: 11, cursor: { day: 0, slot: 11 } });
  expect(openView(3)).toEqual({ fromHour: 3, cursor: { day: 0, slot: 0 } });
  // Down on the bottom row moves the rows, up to 12 PM to 11 PM, then stops.
  let v = openView(22);
  v = moveView(v, 0, 1);
  expect(v).toEqual({ fromHour: 12, cursor: { day: 0, slot: 11 } });
  expect(moveView(v, 0, 1)).toEqual(v);
  // Up on the top row moves them back, down to 12 AM.
  v = openView(0);
  expect(v).toEqual({ fromHour: 0, cursor: { day: 0, slot: 0 } });
  expect(moveView(v, 0, -1)).toEqual(v);
  expect(moveView(moveView(openView(8), 0, -1), 6, 0)).toEqual({ fromHour: 7, cursor: { day: 6, slot: 0 } });
  expect(moveView(openView(8), -1, 0).cursor.day).toBe(0);
  // A booking from 9 PM to 1 AM shows on the rows the view moved to.
  const cal = { ...CAL, bookings: [booking(7, "Person A", "2026-12-15T03:00:00Z", "2026-12-15T07:00:00Z")] };
  const night = weekGrid(cal, WEEK, { fromHour: 12, toHour: 24 }, { day: 0, slot: 11 });
  expect(cell(row(night, "9 PM"), 0)).toBe("Person A");
  expect(cell(row(night, "11 PM"), 0)).toBe("Person A");
});
