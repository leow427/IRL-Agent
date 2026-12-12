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

const labDay = (ms: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "short" }).format(ms);

/** PA-108: "3:00 PM" on the lab's current day (at `now`), "Fri 18, 3:00 PM" on any other day. */
export function formatLabTime(ms: number, tz: string, now: number): string {
  const time = formatLocalTime(ms, tz);
  return labDay(ms, tz) === labDay(now, tz) ? time : `${formatDay(ms, tz)}, ${time}`;
}
