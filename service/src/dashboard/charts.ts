import { html } from "hono/html";
import { dateFormat } from "../clock";
import type { DashboardData } from "../stats/dashboard";

const HOUR_MS = 3_600_000;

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

/** The length of a row's figure against the table's highest. The figure stands beside it, so a screen reader skips the drawing. */
export function meter(v: number, most: number) {
  const width = v > 0 ? Math.max(1, (v / most) * 100) : 0;
  return html`<svg class="meter" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true"><rect width="${Number(width.toFixed(1))}" height="1"/></svg>`;
}

/**
 * A caption with the highest value, and a bar for each value. The drawing is `slots` wide and stretches to the page, so
 * it holds no text. `tips` are what the pointer shows, over the whole height, because a bar can be thin.
 */
function bars(title: string, values: number[], format: (v: number) => string, tips: string[], { slots = values.length, low = false, accent = (_: number): boolean => true } = {}) {
  const most = Math.max(...values);
  return html`<p>${title}${most > 0 ? `, highest ${format(most)}` : ""}</p>
<svg${low ? html` class="low"` : ""} viewBox="0 0 ${slots} 100" preserveAspectRatio="none"><line class="axis" x2="${values.length}" y1="100" y2="100"/>${values.map((v, i) => {
    if (v <= 0) return "";
    // Nothing small disappears.
    const height = Number(Math.max(2, (v / most) * 100).toFixed(2));
    return html`<rect class="bar${accent(v) ? "" : " rest"}" x="${(i + 0.06).toFixed(2)}" y="${Number((100 - height).toFixed(2))}" width="0.88" height="${height}"/>`;
  })}${tips.map((text, i) => html`<rect class="tip" x="${i}" y="0" width="1" height="100"><title>${text}</title></rect>`)}</svg>`;
}

/** The label says in words what the drawing and its captions show, so a screen reader reads it alone. */
const chart = (label: string, body: unknown, scale: string[]) => html`<figure class="chart" role="img" aria-label="${label}">
${body}
<div class="scale">${scale.map((text) => html`<span>${text}</span>`)}</div>
</figure>`;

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
  const tips = weeks.map((w, i) => `${days[i]}: ${hoursOf(w.heldMs)}, ${w.people} ${w.people === 1 ? "person" : "people"}`);
  // The dates share the width equally, so the drawing is a whole number of steps wide. Its base line ends at the last week.
  const step = Math.ceil(weeks.length / 6);
  const dated = weeks.filter((_, i) => i % step === 0);
  const slots = dated.length * step;
  return chart(
    `Two bar charts by week. ${highest}`,
    html`${bars("Hours each week", held, hoursText, tips, { slots })}
${bars("People each week", people, String, tips, { slots, low: true })}`,
    dated.map((w) => weekLabel(w.from, w.from, tz)),
  );
}

/** The machine's held time by hour of the day, from midnight to midnight. */
export function hourChart(hours: number[]) {
  const times = busiestTimes(hours);
  const most = Math.max(...hours);
  /** The same tie, to the minute, as in busiestTimes. */
  const busiest = (ms: number) => Math.round(ms / 60_000) === Math.round(most / 60_000);
  const tied = hours.filter(busiest).length > 1;
  const highest = times.length > 0 ? `Highest: ${hoursOf(most)}${tied ? " in each hour" : ","} from ${times.join(" and ")}.` : "The machine was not used.";
  const tips = hours.map((ms, h) => `${clock(h)} to ${clock(h + 1)}: ${hoursOf(ms)}`);
  return chart(`Bar chart of the hours of use by time of day. ${highest}`, bars("Hours of use by time of day", hours, hoursText, tips, { accent: busiest }), [0, 6, 12, 18].map(clock));
}
