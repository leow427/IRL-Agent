/** "3:00 PM" on the lab's clock, the same output as the service's `formatLocalTime` (S-23). */
export function formatLocalTime(ms: number, tz: string): string {
  // Newer ICU puts a narrow no-break space before AM/PM.
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(ms).replace(/ /g, " ");
}

/** "Mon 14" on the lab's calendar. */
export function formatDay(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", day: "numeric" }).formatToParts(ms);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("weekday")} ${part("day")}`;
}

/** "14:32": minutes and seconds left, rounded up to the second, never below zero. */
export function formatCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Formatters are slow to build, and the booking choices read hundreds of times. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(key: string, make: () => Intl.DateTimeFormat): Intl.DateTimeFormat {
  let f = formatters.get(key);
  if (f === undefined) formatters.set(key, (f = make()));
  return f;
}

/** The lab's calendar day of an instant, `YYYY-MM-DD` (S-23). */
export const labDay = (ms: number, tz: string): string => formatter(`day ${tz}`, () => new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "short" })).format(ms);

/** The day `n` days after a `YYYY-MM-DD` day. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The zone's offset at `ms`: its wall time read as UTC, less `ms`. */
function offset(ms: number, tz: string): number {
  const parts = formatter(`wall ${tz}`, () =>
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }),
  ).formatToParts(ms);
  const p = (type: string) => Number(parts.find((x) => x.type === type)!.value);
  return Date.UTC(p("year"), p("month") - 1, p("day"), p("hour"), p("minute")) - (ms - (((ms % 60_000) + 60_000) % 60_000));
}

/** Minutes since midnight on the lab's clock, as the service's `localMinuteOfDay` reads them. */
export function labMinuteOfDay(ms: number, tz: string): number {
  // The wall time read as UTC: its part of a UTC day is the time of day on the lab's clock.
  const wall = ms + offset(ms, tz);
  return Math.floor((((wall % 86_400_000) + 86_400_000) % 86_400_000) / 60_000);
}

/** The instant of a wall time on the lab's clock: `minutes` after the start of `day`, as the service's `localMidnight` reads it. */
export function labInstant(day: string, minutes: number, tz: string): number {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, 0, minutes);
  let g = wall - offset(wall - offset(wall, tz), tz);
  // A clock change that skips midnight: the day starts at the first minute that belongs to it.
  if (minutes === 0 && labMinuteOfDay(g, tz) !== 0) while (labDay(g, tz) !== day) g += 60_000;
  return g;
}

/** "1:30": hours and minutes of a duration. */
export function formatHours(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

/** PA-108: "3:00 PM" on the lab's current day (at `now`), "Fri 18, 3:00 PM" on any other day. */
export function formatLabTime(ms: number, tz: string, now: number): string {
  const time = formatLocalTime(ms, tz);
  return labDay(ms, tz) === labDay(now, tz) ? time : `${formatDay(ms, tz)}, ${time}`;
}
