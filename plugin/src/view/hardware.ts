import type { HardwareWindow } from "@irl/shared";
import type { AdminHardwareResponse } from "../core/replies";
import { sparkline, timeAxis } from "./chart";
import { formatStamp } from "./devices";
import { screenTextWidth } from "./profile";
import { formatCount, formatDuration, plural } from "./time";
import { fitLine, wrapText } from "./width";

/** The windows `w` goes through, as `HARDWARE_WINDOWS` of `@irl/shared` lists them (PA-208). */
export const HARDWARE_WINDOWS: HardwareWindow[] = ["1h", "24h", "7d", "30d", "365d"];
export const HARDWARE_WINDOW_NAMES: Record<HardwareWindow, string> = { "1h": "hour", "24h": "24 hours", "7d": "7 days", "30d": "30 days", "365d": "365 days" };

const DAY_MS = 86_400_000;

type Points = Array<number | null>;
const known = (points: Points) => points.filter((v) => v !== null);
const average = (points: Points) => known(points).reduce((sum, v) => sum + v, 0) / known(points).length;
const highest = (points: Points) => Math.max(...known(points));

const whole = (n: number) => formatCount(Math.round(n));
export const tenths = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
export const gib = (mib: number) => tenths(mib / 1024);
const ofTotal = (total: string | null) => (total === null ? " GiB" : ` of ${total} GiB`);

/** Why there is no reading of now, or nothing while the reads work and one is `known`. */
export function noReading(failingSince: string | null, known: boolean, tz: string): string[] {
  if (failingSince !== null) return wrapText(`No reading from the engine since ${formatStamp(Date.parse(failingSince), tz)}. It may be down or loading the model.`, screenTextWidth());
  return known ? [] : ["No reading from the engine yet."];
}

/** The Hardware screen of `/admin` (section 10.3, PA-208, PA-209). Every age is counted from `h.to`, the service's time. */
export function hardwareView(h: AdminHardwareResponse): string[] {
  const [from, to] = [Date.parse(h.from), Date.parse(h.to)];
  const stamp = (iso: string) => formatStamp(Date.parse(iso), h.time_zone);
  const wrap = (line: string) => wrapText(line, screenTextWidth());
  const { current: c, series: s } = h;
  const failing = h.failing_since !== null;

  const reading = () => {
    if (c === null) return [];
    const parts = [
      c.gpu_name === null ? "GPU" : fitLine(c.gpu_name, 60),
      ...(c.gpu_util_pct === null ? [] : [`load ${whole(c.gpu_util_pct)} percent`]),
      ...(c.vram_used_mib === null ? [] : [`video memory ${gib(c.vram_used_mib)}${ofTotal(c.vram_total_mib === null ? null : gib(c.vram_total_mib))}`]),
      ...(c.gpu_temp_c === null ? [] : [`${whole(c.gpu_temp_c)} degrees C`]),
      ...(c.gpu_power_w === null ? [] : [`${whole(c.gpu_power_w)} W`]),
    ];
    const ram = c.ram_used_gib === null ? "" : ` System memory ${tenths(c.ram_used_gib)}${ofTotal(c.ram_total_gib === null ? null : tenths(c.ram_total_gib))}.`;
    return wrap(`${failing ? "Last reading" : "Now"} (${formatDuration(to - Date.parse(c.at))} ago): ${parts.join(", ")}.${ram}`);
  };

  const chart = (points: Points, max?: number) => [sparkline(points, max), timeAxis(from, to, h.window, h.time_zone), ""];
  /** A metric's caption, with the unit after its first figure, and its chart. A figure that is null is left out. */
  const metric = (name: string, unit: string, points: Points, figures: Array<[string, number | null]>, format: (n: number) => string, max?: number) => {
    if (known(points).length === 0) return [`${name}: no reading in this window.`, ""];
    const shown = figures.flatMap(([word, v]) => (v === null ? [] : [`${word} ${format(v)}`]));
    return [...wrap(`${name}: ${shown.map((f, i) => (i === 0 ? f + unit : f)).join(", ")}.`), ...chart(points, max)];
  };
  // What was read before the reads failed says nothing about now.
  const now = failing ? "last" : "now";

  /** A request timing, whose figures are those of the columns: the service gives one value per column and no more. */
  const timing = (name: string, points: Points, format: (n: number) => string, more: Array<[string, number]> = []) =>
    metric(known(points).length === 0 ? name : `${name}, by column`, "", points, [["latest", known(points).at(-1) ?? null], ["average", average(points)], ...more], format);

  const sum = (points: Points) => known(points).reduce((a, b) => a + b, 0);
  const trimmed = to - from > h.requests_kept_days * DAY_MS;

  const outages = (["service", "model", "unknown"] as const).flatMap((kind) => {
    const name = kind === "unknown" ? "other part" : kind;
    const list = h.outages.filter((o) => o.kind === kind);
    if (list.length === 0) return [];
    const total = list.reduce((ms, o) => ms + (o.ended_at === null ? to : Math.min(to, Date.parse(o.ended_at))) - Math.max(from, Date.parse(o.started_at)), 0);
    const open = list.find((o) => o.ended_at === null);
    return wrap(
      `${name[0]!.toUpperCase()}${name.slice(1)} down ${plural(list.length, "time")} in this window, ${formatDuration(total)} in total.${open ? ` The ${name} has been down since ${stamp(open.started_at)}.` : ""}`,
    );
  });

  return [
    `${h.window === "unknown" ? `From ${stamp(h.from)}` : `Last ${HARDWARE_WINDOW_NAMES[h.window]},`} to ${stamp(h.to)} lab time`,
    "",
    ...noReading(h.failing_since, c !== null, h.time_zone),
    ...reading(),
    "",
    ...wrap(`Each column covers ${h.bucket_ms < 60_000 ? `${whole(h.bucket_ms / 1000)} seconds` : formatDuration(h.bucket_ms)}. Blank columns mean no reading. Averages are the mean of the columns.`),
    "",
    ...metric("GPU load", " percent", s.gpu_util_pct.avg, [[now, c && c.gpu_util_pct], ["average", average(s.gpu_util_pct.avg)], ["highest", highest(s.gpu_util_pct.max)]], whole, 100),
    ...metric(
      "Video memory",
      ofTotal(h.vram_total_mib === null ? null : gib(h.vram_total_mib)),
      s.vram_used_mib.avg,
      [[now, c && c.vram_used_mib], ["highest", highest(s.vram_used_mib.max)]],
      gib,
      h.vram_total_mib ?? undefined,
    ),
    ...metric("GPU temperature", " degrees C", s.gpu_temp_c.avg, [[now, c && c.gpu_temp_c], ["highest", highest(s.gpu_temp_c.max)]], whole),
    ...metric("GPU power", " W", s.gpu_power_w.avg, [[now, c && c.gpu_power_w], ["average", average(s.gpu_power_w.avg)], ["highest", highest(s.gpu_power_w.max)]], whole),
    ...(trimmed ? [...wrap(`Requests and their timings are kept for ${plural(h.requests_kept_days, "day")}. Older columns are blank.`), ""] : []),
    ...timing("Tokens per second", s.tokens_per_s, tenths),
    ...timing("Time to first token", s.ttft_ms, (ms) => `${tenths(ms / 1000)} s`, [["highest", highest(s.ttft_ms)]]),
    ...(known(s.requests).length === 0
      ? ["Requests: no reading in this window.", ""]
      : [
          ...wrap(
            `Requests: ${formatCount(sum(s.requests))} in ${trimmed ? "the columns below that are not blank" : "this window"}, ${plural(sum(s.errors), "error")}. Refused requests are not counted.`,
          ),
          ...chart(s.requests).slice(0, -1),
          ...(h.errors_by_code.length === 0 ? [] : wrap(`Errors: ${h.errors_by_code.map((e) => `${formatCount(e.count)} ${e.code.replaceAll("_", " ")}`).join(", ")}.`)),
          "",
        ]),
    `Service up since ${stamp(h.service_started_at)}.`,
    ...(outages.length === 0 ? ["No outages recorded in this window."] : outages),
  ];
}
