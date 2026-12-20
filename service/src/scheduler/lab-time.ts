import { dateFormat } from "../clock";
import { localDay } from "../records/requests";

const MIN = 60_000;

/** The part of an interval that falls on one local day (S-23). */
export interface DaySpan {
  day: string;
  start: number;
  end: number;
}

/** The lab's local calendar day, YYYY-MM-DD. */
export const localDayOf: (ms: number, tz: string) => string = localDay;

/** Local wall time at ms, read as if it were UTC, minus ms: the zone's offset in ms. */
function offset(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(ms);
  const p = (type: string) => Number(parts.find((x) => x.type === type)!.value);
  return Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute"), p("second")) - (ms - (((ms % 1000) + 1000) % 1000));
}

const parseDay = (day: string) => day.split("-").map(Number) as [number, number, number];

/** The first instant of a local day. */
export function localMidnight(day: string, tz: string): number {
  const [y, m, d] = parseDay(day);
  const u = Date.UTC(y, m - 1, d);
  let g = u - offset(u, tz);
  g = u - offset(g, tz);
  // A zone whose DST change skips midnight: the day starts at the first minute that belongs to it.
  if (localMinuteOfDay(g, tz) !== 0) while (localDayOf(g, tz) !== day) g += MIN;
  return g;
}

export function nextDay(day: string): string {
  const [y, m, d] = parseDay(day);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** [fromMs, toMs) split at local midnights; empty when toMs <= fromMs. */
export function localDaySpans(fromMs: number, toMs: number, tz: string): DaySpan[] {
  const spans: DaySpan[] = [];
  let day = localDayOf(fromMs, tz);
  for (let start = fromMs; start < toMs; day = nextDay(day)) {
    const end = Math.min(toMs, localMidnight(nextDay(day), tz));
    spans.push({ day, start, end });
    start = end;
  }
  return spans;
}

export function localMinuteOfDay(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric" }).formatToParts(ms);
  const p = (type: string) => Number(parts.find((x) => x.type === type)!.value);
  return p("hour") * 60 + p("minute");
}

/** PA-28: whole minutes on a step counted from local midnight. */
export function isOnStep(ms: number, tz: string, stepMinutes: number): boolean {
  return ms % MIN === 0 && localMinuteOfDay(ms, tz) % stepMinutes === 0;
}

/** "3:00 PM" on the lab's clock. */
export function formatLocalTime(ms: number, tz: string): string {
  // Newer ICU puts a narrow no-break space before AM/PM.
  return dateFormat(tz, { hour: "numeric", minute: "2-digit" }).format(ms).replace(/\u202f/g, " ");
}
