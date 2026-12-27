import type { AdminUsageResponse, UsageDays } from "@irl/shared";
import { accountNames } from "./admin";
import { hourLabel } from "./calendar";
import { hourChart } from "./chart";
import { screenTextWidth } from "./profile";
import { type Column, table } from "./table";
import { formatCount, formatDuration, formatHours, formatMonthDay, formatTokens, labDay, plural } from "./time";
import { fitLine, widthOf, wrapText } from "./width";

/** The windows `w` goes through, as `USAGE_DAYS` of `@irl/shared` lists them (PA-207). */
export const USAGE_WINDOWS: UsageDays[] = [7, 30, 90, 365];

const right = (title: string, width: number): Column => ({ title, width, align: "right" });
/** The first line of the people's two-line heading. */
const PEOPLE = [right("", 7), right("", 5), right("", 7), right("", 7), right("No-", 5), right("Quiet", 8), right("Machine", 7)];
const PEOPLE_HEADING = ["Held", "Turns", "Booked", "Used", "shows", "releases", "time"];
const PROJECTS = [right("Booked", 7), right("Requests", 8), right("Machine time", 12), right("Tokens in", 9), right("Tokens out", 10)];

/** A table whose first column holds names. A name wider than the column stands on its own line above its figures. */
function namedTable(title: string, cols: Column[], rows: Array<[string, ...string[]]>): string[] {
  // Never narrower than the title: in a narrow terminal the row grows, and the terminal wraps it.
  const room = Math.max(widthOf(title), screenTextWidth() - cols.reduce((sum, c) => sum + Number(c.width) + 2, 0));
  const long = rows.map(([name]) => widthOf(name) > room);
  const [head, ...body] = table([{ title, width: room }, ...cols], rows.map(([name, ...cells], i) => [long[i] ? "" : name, ...cells]));
  return [head!, ...body.flatMap((line, i) => (long[i] ? [rows[i]![0], line] : [line]))];
}

/** The Usage screen of `/admin` (section 10.3, PA-206, PA-210): the figures of the last `u.days` lab days. */
export function adminUsageView(u: AdminUsageResponse): string[] {
  const t = u.totals;
  const ends = [u.from, u.to].map((iso) => {
    const ms = Date.parse(iso);
    return { day: formatMonthDay(ms, u.time_zone), year: labDay(ms, u.time_zone).slice(0, 4) };
  });
  const years = ends[0]!.year !== ends[1]!.year;
  const title = `Last ${u.days} days (${ends.map((e) => (years ? `${e.day}, ${e.year}` : e.day)).join(" to ")}, lab time)`;
  const none = (what: string) => wrapText(`No ${what} in these ${u.days} days, not counting cancelled bookings.`, screenTextWidth());
  if (u.people.length === 0 && u.projects.length === 0) return [title, "", ...none("turns, bookings or requests")];

  const names = accountNames(u.people.map((p) => [p.user_id, p.display_name]), screenTextWidth());
  const { waits, median_ms, longest_ms } = u.queue;
  const most = Math.max(...u.hours);
  const busiest = u.hours.indexOf(most);
  return [
    title,
    "Times are hours:minutes.",
    "",
    ...[
      `Machine held ${formatHours(t.held_ms)}. Turns started: ${formatCount(t.turns)} (${formatCount(t.walk_up_turns)} walk-up, ${formatCount(t.booked_turns)} booked).`,
      t.booked_ms === 0
        ? "No bookings started in these days, not counting cancelled ones."
        : `Booked ${formatHours(t.booked_ms)}, used ${formatHours(t.used_ms)} (${Math.round((t.used_ms / t.booked_ms) * 100)} percent). ${plural(t.no_shows, "no-show")}. Cancelled bookings are not counted.`,
      `Quiet releases: ${formatCount(t.quiet_releases)}. ${
        median_ms === null || longest_ms === null
          ? "No turn came from the queue."
          : `Queue waits: ${formatCount(waits)}, median ${formatDuration(median_ms)}, longest ${formatDuration(longest_ms)}.`
      }`,
      `Requests ${formatCount(t.requests)}, machine time ${formatHours(t.busy_ms)}, tokens ${formatTokens(t.prompt_tokens)} in and ${formatTokens(t.completion_tokens)} out.`,
      ...(u.people.reduce((sum, p) => sum + p.held_ms, 0) > t.held_ms
        ? ["Several people used the machine at the same time. The time it was held counts that once, so the hours of the people below can add up to more."]
        : []),
    ].flatMap((l) => wrapText(l, screenTextWidth())),
    "",
    ...(most === 0
      ? []
      : [
          "Busiest hours (time held)",
          ...hourChart(u.hours),
          `Busiest: ${hourLabel(busiest)} to ${hourLabel((busiest + 1) % 24)}, ${formatHours(most)} held.`,
          "",
        ]),
    ...namedTable("People", PEOPLE, [
      ["", ...PEOPLE_HEADING],
      ...u.people.map((p): [string, ...string[]] => [
        names.get(p.user_id)!,
        formatHours(p.held_ms),
        formatCount(p.turns),
        formatHours(p.booked_ms),
        formatHours(p.used_ms),
        formatCount(p.no_shows),
        formatCount(p.quiet_releases),
        formatHours(p.busy_ms),
      ]),
    ]),
    "",
    "Projects (machine time, because a turn can serve several)",
    ...(u.projects.length === 0
      ? none("bookings or requests")
      : namedTable(
          "",
          PROJECTS,
          u.projects.map((p) => [
            fitLine(p.name ?? "No project", screenTextWidth()),
            formatHours(p.booked_ms),
            formatCount(p.requests),
            formatHours(p.busy_ms),
            formatTokens(p.prompt_tokens),
            formatTokens(p.completion_tokens),
          ]),
        )),
  ];
}
