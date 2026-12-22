import type { HardwareWindow } from "@irl/shared";
import { hourLabel } from "./calendar";
import { formatDay, formatLocalTime, formatMonthDay, formatMonthYear, labDay } from "./time";

const BLOCKS = "▁▂▃▄▅▆▇█";

/** PA-209: one column per value, scaled from 0 to `max`, or else to the highest value, with a blank for no reading. */
export function sparkline(values: Array<number | null>, max = Math.max(0, ...values.map((v) => v ?? 0))): string {
  const top = BLOCKS.length - 1;
  return values.map((v) => (v === null ? " " : max === 0 ? BLOCKS[0]! : BLOCKS[Math.min(top, Math.round((v / max) * top))]!)).join("");
}

/** The held time of each lab hour, two columns per hour, over an axis line that names every sixth. */
export function hourChart(heldMs: number[]): string[] {
  const axis = [0, 6, 12, 18].map((h) => hourLabel(h).padEnd(12)).join("").trimEnd();
  return [sparkline(heldMs.flatMap((ms) => [ms, ms])), axis];
}

/** The line below a Hardware chart: the window's start at the left and its end at the right, on the lab's clock (PA-209). */
export function timeAxis(from: number, to: number, window: HardwareWindow | "unknown", tz: string): string {
  // O-9: times alone repeat when the window spans two days, so each end then names its day.
  // shortcut: an hour's window in the hour that comes twice when the clocks go back shows one time at both ends, left as it is.
  const time = labDay(from, tz) === labDay(to, tz) ? formatLocalTime : (ms: number, zone: string) => `${formatDay(ms, zone)}, ${formatLocalTime(ms, zone)}`;
  const label = { "1h": time, "24h": time, "7d": formatMonthDay, "30d": formatMonthDay, "365d": formatMonthYear, unknown: time }[window];
  const end = label(to, tz);
  // As wide as the chart: the service's 72 points (PA-208).
  return label(from, tz).padEnd(72 - end.length) + end;
}
