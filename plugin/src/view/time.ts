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

/** "Dec 14" on the lab's calendar. */
export const formatMonthDay = (ms: number, tz: string): string => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(ms);

/** "Dec 2025" on the lab's calendar. */
export const formatMonthYear = (ms: number, tz: string): string => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", year: "numeric" }).format(ms);

/** "8,412". */
export const formatCount = (n: number): string => n.toLocaleString("en-US");

/** "1 turn", "1,200 turns". */
export const plural = (n: number, word: string): string => `${formatCount(n)} ${word}${n === 1 ? "" : "s"}`;

/** "950", "12.4 K", "2.1 M". */
export const formatTokens = (n: number): string =>
  new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n).replace(/[A-Z]$/, " $&");

/** "3 minutes", "1 hour 5 minutes", to the nearest minute, and from a day on "10 days 3 hours", to the nearest hour. */
export function formatDuration(ms: number): string {
  if (ms < 60_000) return "less than a minute";
  const min = Math.round(ms / 60_000);
  const hours = Math.round(min / 60);
  const parts: Array<[number, string]> = min < 1440 ? [[Math.floor(min / 60), "hour"], [min % 60, "minute"]] : [[Math.floor(hours / 24), "day"], [hours % 24, "hour"]];
  return parts.filter(([n]) => n > 0).map(([n, word]) => plural(n, word)).join(" ");
}

/** PA-108: "3:00 PM" on the lab's current day (at `now`), "Fri 18, 3:00 PM" on any other day. */
export function formatLabTime(ms: number, tz: string, now: number): string {
  const time = formatLocalTime(ms, tz);
  return labDay(ms, tz) === labDay(now, tz) ? time : `${formatDay(ms, tz)}, ${time}`;
}
