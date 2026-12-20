import { html } from "hono/html";
import { dateFormat } from "../clock";
import type { DashboardData } from "../stats/dashboard";

const HOUR_MS = 3_600_000;
/** The drawing is as wide as a small phone, so its text stays readable there, and the style sheet caps its growth. */
const WIDTH = 320;

/** Hours without the word: whole from 10 up, one decimal below. A little use never reads as none. */
export function hoursText(ms: number): string {
  const h = ms / HOUR_MS;
  if (ms > 0 && h < 0.05) return "under 0.1";
  return h.toLocaleString("en-US", { maximumFractionDigits: h < 10 ? 1 : 0 });
}

/** Hours in a table: one decimal in every row, so that the rows compare and add up. */
export const hoursCell = (ms: number): string =>
  ms > 0 && ms < 0.05 * HOUR_MS ? "under 0.1" : (ms / HOUR_MS).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** "64 hours", "1 hour". */
export const hoursOf = (ms: number): string => `${hoursText(ms)} ${hoursText(ms) === "1" ? "hour" : "hours"}`;

/** "December 14 - 19, 2026", or one day: the lab-local days that [from, to) touches. A range over New Year names both years. */
export const dayRange = (from: number, to: number, tz: string, format: Intl.DateTimeFormatOptions): string =>
  dateFormat(tz, format).formatRange(from, Math.max(from, to - 1)).replace(/\s*–\s*/, " - ");

/** "Dec 14 - 19", never with a year, so that it fits a table and a chart. */
export const weekLabel = (from: number, to: number, tz: string): string => dayRange(from, to, tz, { month: "short", day: "numeric" }).replace(/, \d{4}/g, "");

const clock = (hour: number) => (hour % 24 === 0 ? "midnight" : hour === 12 ? "noon" : `${hour % 12} ${hour < 12 ? "AM" : "PM"}`);

/** Every span of hours that shares the highest use, as "2 PM to 3 PM", to the minute. Empty without use. */
export function busiestTimes(hours: number[]): string[] {
  const minutes = hours.map((ms) => Math.round(ms / 60_000));
  const most = Math.max(...minutes);
  const spans: Array<[number, number]> = [];
  minutes.forEach((m, h) => {
    if (most === 0 || m < most) return;
    const last = spans.at(-1);
    if (last?.[1] === h) last[1] = h + 1;
    else spans.push([h, h + 1]);
  });
  return spans.map(([from, to]) => `${clock(from)} to ${clock(to)}`);
}

/** One row of bars between `top` and `base`, with the highest value above its bar. */
function bars(values: number[], top: number, base: number, format: (v: number) => string) {
  const slot = WIDTH / values.length;
  const width = Math.min(24, slot - 2);
  const most = Math.max(...values);
  const peak = values.indexOf(most);
  const marks = values.map((v, i) => {
    if (v <= 0) return "";
    // Nothing small disappears.
    const height = Math.max(2, (v / most) * (base - top));
    const r = Math.min(4, width / 2, height);
    const n = (x: number) => Number(x.toFixed(2));
    const [x, y] = [i * slot, base - height];
    return html`<path class="bar" d="M${n(x)} ${base}V${n(y + r)}Q${n(x)} ${n(y)} ${n(x + r)} ${n(y)}H${n(x + width - r)}Q${n(x + width)} ${n(y)} ${n(x + width)} ${n(y + r)}V${base}Z"/>`;
  });
  // At an edge the number starts or ends with its bar, so that it is neither cut off nor over another bar.
  const left = peak * slot;
  const [at, anchor] = left + width / 2 < 20 ? [left, "start"] : left + width / 2 > WIDTH - 20 ? [left + width, "end"] : [left + width / 2, "middle"];
  return html`<line class="axis" x1="0" x2="${WIDTH}" y1="${base}" y2="${base}"/>${marks}${
    most > 0 ? html`<text x="${at}" y="${top - 5}" text-anchor="${anchor}">${format(most)}</text>` : ""
  }`;
}

/** What the pointer shows for each slot, over the whole height, because a bar can be thin. */
const tips = (texts: string[], height: number) =>
  texts.map((text, i) => html`<rect class="tip" x="${(i * WIDTH) / texts.length}" y="0" width="${WIDTH / texts.length}" height="${height}"><title>${text}</title></rect>`);

/** Two rows of bars over the same weeks, hours and people, because the two have no common scale. */
export function weekChart(weeks: DashboardData["use"]["weeks"], tz: string) {
  const days = weeks.map((w) => weekLabel(w.from, w.to, tz));
  const held = weeks.map((w) => w.heldMs);
  const people = weeks.map((w) => w.people);
  /** The highest figure as shown, with its week, or with how many weeks share it. */
  const most = (shown: string[], peak: number) => {
    const value = shown[peak]!;
    const ties = shown.filter((v) => v === value).length;
    return `${value}, in ${ties > 1 ? `${ties} weeks, first in ` : ""}the week of ${days[shown.indexOf(value)]}.`;
  };
  const peakOf = (values: number[]) => values.indexOf(Math.max(...values));
  const highest = held.some((ms) => ms > 0)
    ? `Most hours: ${most(held.map(hoursText), peakOf(held))} Most people: ${most(people.map(String), peakOf(people))}`
    : "The machine was not used.";
  const step = Math.ceil(weeks.length / 6);
  return html`<svg viewBox="0 0 ${WIDTH} 236" role="img" aria-label="Two bar charts by week. ${highest}">
<text class="title" x="0" y="12">Hours each week</text>${bars(held, 38, 128, hoursText)}
<text class="title" x="0" y="156">People each week</text>${bars(people, 180, 216, String)}
${weeks.map((w, i) => {
  const x = (i * WIDTH) / weeks.length;
  return i % step === 0 && x < WIDTH - 40 ? html`<text x="${x}" y="232">${weekLabel(w.from, w.from, tz)}</text>` : "";
})}
${tips(weeks.map((w, i) => `${days[i]}: ${hoursOf(w.heldMs)}, ${w.people} ${w.people === 1 ? "person" : "people"}`), 236)}</svg>`;
}

/** Held time by hour of the day, from midnight to midnight. */
export function hourChart(hours: number[]) {
  const times = busiestTimes(hours);
  const most = Math.max(...hours);
  const tied = hours.filter((ms) => Math.round(ms / 60_000) === Math.round(most / 60_000)).length > 1;
  const highest = times.length > 0 ? `Highest: ${hoursOf(most)}${tied ? " in each hour" : ","} from ${times.join(" and ")}.` : "The machine was not used.";
  return html`<svg viewBox="0 0 ${WIDTH} 148" role="img" aria-label="Bar chart of the hours of use by time of day. ${highest}">
<text class="title" x="0" y="12">Hours of use by time of day</text>${bars(hours, 38, 128, hoursText)}
${[0, 6, 12, 18].map((h) => html`<text x="${(h * WIDTH) / 24}" y="144">${clock(h)}</text>`)}
${tips(hours.map((ms, h) => `${clock(h)} to ${clock(h + 1)}: ${hoursOf(ms)}`), 148)}</svg>`;
}
