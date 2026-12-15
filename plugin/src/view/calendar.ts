import type { CalendarResponse } from "@irl/shared";
import { addDays, formatDay, formatLabTime, labInstant } from "./time";
import { SCREEN_TEXT_WIDTH } from "./profile";
import { cutName, fitLine, widthOf } from "./width";

const HOUR_MIN = 60;
/** One row per hour from 8 AM to 8 PM (V-06). */
export const DEFAULT_ROWS = { fromHour: 8, toHour: 20 } as const;
export type Rows = { fromHour: number; toHour: number };
/** The day (0 to 6) and the row (an hour from `rows.fromHour`) of the cursor. */
export type Cursor = { day: number; slot: number };

/** The grid always shows 12 hours: 8 AM to 8 PM by default, moved by the cursor anywhere from 12 AM to 12 AM. */
export const SLOTS = DEFAULT_ROWS.toHour - DEFAULT_ROWS.fromHour;
/** The first hour of the rows and the cursor in them. */
export type View = { fromHour: number; cursor: Cursor };
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** The view `/calendar` opens on: today, the default rows when they hold the lab's current `hour`, else rows that do. */
export function openView(hour: number): View {
  const fromHour = hour < DEFAULT_ROWS.fromHour ? hour : hour >= DEFAULT_ROWS.toHour ? hour - SLOTS + 1 : DEFAULT_ROWS.fromHour;
  return { fromHour, cursor: { day: 0, slot: hour - fromHour } };
}

/** The arrow keys: the cursor moves, and past the top or bottom row the rows move with it, within the day. */
export function moveView(v: View, days: number, hours: number): View {
  const slot = v.cursor.slot + hours;
  const fromHour = clamp(v.fromHour + Math.min(0, slot) + Math.max(0, slot - (SLOTS - 1)), 0, 24 - SLOTS);
  return { fromHour, cursor: { day: clamp(v.cursor.day + days, 0, 6), slot: clamp(slot, 0, SLOTS - 1) } };
}

export const CALENDAR_KEYS = ["Arrows: move · [ and ]: week · b: book · c: cancel your booking", "Enter: details · Escape: back"] as const;
const LEGEND = "· free   you: your booking   maint.: maintenance   [ ]: the selected hour";
const CELL = 9;

const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - widthOf(text)));
/** "8 AM", "12 PM". */
export const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
/** Noon on the day, so a change of daylight saving time at night does not move the label. */
const dayLabel = (day: string, tz: string) => formatDay(labInstant(day, 12 * HOUR_MIN, tz), tz);

/** What lies in one hour of the lab's clock: its maintenance blocks and its bookings, in order. */
export function slotItems(cal: CalendarResponse, day: string, hour: number) {
  const from = labInstant(day, hour * HOUR_MIN, cal.time_zone);
  const to = labInstant(day, (hour + 1) * HOUR_MIN, cal.time_zone);
  const meets = (x: { start_at: string; end_at: string }) => Date.parse(x.start_at) < to && Date.parse(x.end_at) > from;
  return { from, blocks: cal.blocks.filter(meets), bookings: cal.bookings.filter(meets) };
}

function cellText(cal: CalendarResponse, day: string, hour: number): string {
  const { blocks, bookings } = slotItems(cal, day, hour);
  if (blocks.length > 0) return "maint.";
  if (bookings.length > 1) return `${bookings.length} booked`;
  const b = bookings[0];
  if (b === undefined) return "·";
  return b.yours ? "you" : fitLine(b.owner.display_name, CELL);
}

/**
 * The week calendar (S-19, V-06) from `weekStartDay` (`YYYY-MM-DD`, the lab's day): a 5-column hour label and 7 day
 * columns of 10, 76 columns in all, one row per hour of the lab's clock. Each cell shows `·`, a name cut to 9 columns,
 * `you` or `maint.`. The cursor's cell is in brackets, which sit in the gaps beside it. A legend line ends the grid.
 */
export function weekGrid(cal: CalendarResponse, weekStartDay: string, rows: Rows, cursor: Cursor): string[] {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(weekStartDay, i));
  const lines = [(" ".repeat(5) + days.map((d) => ` ${pad(dayLabel(d, cal.time_zone), CELL)}`).join("")).trimEnd()];
  for (let hour = rows.fromHour; hour < rows.toHour; hour++) {
    const at = hour - rows.fromHour === cursor.slot ? cursor.day : -2;
    let line = pad(hourLabel(hour), 5);
    days.forEach((d, i) => (line += (i === at ? "[" : i === at + 1 ? "]" : " ") + pad(cellText(cal, d, hour), CELL)));
    lines.push(line + (at === 6 ? "]" : " "));
  }
  lines.push(LEGEND);
  return lines;
}

/** Enter's details of one hour: who has it booked and when, with the project of one's own booking. The alert wraps them. */
export function slotDetails(cal: CalendarResponse, weekStartDay: string, day: number, hour: number): { title: string; lines: string[] } {
  const d = addDays(weekStartDay, day);
  const tz = cal.time_zone;
  const { from, blocks, bookings } = slotItems(cal, d, hour);
  const span = (x: { start_at: string; end_at: string }) => `${formatLabTime(Date.parse(x.start_at), tz, from)} to ${formatLabTime(Date.parse(x.end_at), tz, from)}`;
  const lines = [
    ...blocks.map((b) => `Maintenance, ${span(b)}`),
    ...bookings.map((b) => `${b.yours ? "You" : cutName(b.owner.display_name)}, ${span(b)}${b.project ? `, for ${b.project.name}` : ""}`),
  ];
  return { title: `${dayLabel(d, tz)}, ${hourLabel(hour)}`, lines: lines.length > 0 ? lines : ["Nothing is booked in this hour."] };
}

/** `/calendar`: the week's title in the lab's zone, the grid and the keys. */
export function calendarScreen(cal: CalendarResponse, weekStartDay: string, rows: Rows, cursor: Cursor): string[] {
  const title = fitLine(`Week from ${dayLabel(weekStartDay, cal.time_zone)} · times in the lab's zone, ${cal.time_zone}`, SCREEN_TEXT_WIDTH);
  return [title, "", ...weekGrid(cal, weekStartDay, rows, cursor), "", ...CALENDAR_KEYS];
}
