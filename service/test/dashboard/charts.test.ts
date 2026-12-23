import { expect, test } from "bun:test";
import { hourChart, hoursCell, hoursText, meter, weekChart, weekLabel } from "../../src/dashboard/charts";

const TZ = "America/Chicago";
const HOUR = 3_600_000;
const ms = (iso: string) => Date.parse(iso);
const week = (monday: string, hours: number, people: number) => {
  const from = ms(`${monday}T06:00Z`);
  return { from, to: from + 7 * 24 * HOUR, heldMs: hours * HOUR, people };
};
const label = (svg: string) => svg.match(/<figure[^>]* role="img" aria-label="([^"]*)"/)![1]!;
const hours = (at: Record<number, number>) => Array.from({ length: 24 }, (_, h) => (at[h] ?? 0) * HOUR);
const bars = (svg: string) => svg.match(/<rect class="bar/g)?.length ?? 0;
/** Each bar as [slot, height], with "rest" for a gray one. Every bar stands on the base, at 100. */
const shapes = (svg: string) =>
  [...svg.matchAll(/<rect class="bar( rest)?" x="([\d.]+)" y="([\d.]+)" width="0.88" height="([\d.]+)"/g)].map((m) => {
    expect(Number(m[3]) + Number(m[4])).toBeCloseTo(100);
    return [Math.floor(Number(m[2])), Number(m[4]), ...(m[1] ? ["rest"] : [])];
  });
const captions = (svg: string) => [...svg.matchAll(/<p>([^<]*)<\/p>/g)].map((m) => m[1]);
const scale = (svg: string) => [...svg.matchAll(/<span>([^<]*)<\/span>/g)].map((m) => m[1]);
/** The slots that each drawing is wide. */
const slots = (svg: string) => [...svg.matchAll(/viewBox="0 0 (\d+) 100"/g)].map((m) => Number(m[1]));
/** The slots that the pointer finds in each drawing, over its whole height. */
const hovers = (svg: string) => svg.split("<svg").slice(1).map((one) => [...one.matchAll(/<rect class="tip" x="(\d+)" y="0" width="1" height="100">/g)].map((m) => Number(m[1])));
const weeks = (n: number, hours: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ ...week("2026-01-05", hours(i), 1), from: ms("2026-01-05T18:00Z") + i * 7 * 24 * HOUR }));

test("a chart of zeros or of one week draws no broken shape", async () => {
  const charts = [
    await weekChart([week("2026-12-07", 0, 0)], TZ),
    await weekChart([week("2026-12-07", 5, 2)], TZ),
    await weekChart(Array.from({ length: 53 }, (_, i) => ({ ...week("2026-01-05", i, i), from: ms("2026-01-05T06:00Z") + i * 7 * 24 * HOUR })), TZ),
    await hourChart(hours({})),
    await hourChart(hours({ 14: 1 })),
  ].map(String);
  for (const svg of charts) expect(svg).not.toMatch(/NaN|undefined|null|Infinity|style=/);
  // Nothing is drawn for a zero, and a value too small for its scale still shows.
  expect(charts.map(bars)).toEqual([0, 2, 104, 0, 1]);
  expect(bars(String(await hourChart(hours({ 3: 0.001, 14: 900 }))))).toBe(2);
});

test("each chart's label gives its highest value in words", async () => {
  expect(label(String(await weekChart([week("2026-11-30", 9.5, 4), week("2026-12-07", 18.2, 3)], TZ)))).toBe(
    "Two bar charts by week. Most hours: 18, in the week of Dec 7 - 13. Most people: 4, in the week of Nov 30 - Dec 6.",
  );
  // Weeks that tie as shown: 13.2 and 12.9 hours both read 13.
  expect(label(String(await weekChart([week("2026-11-30", 2, 1), week("2026-12-07", 12.9, 3), week("2026-12-14", 13.2, 3), week("2026-12-28", 4, 3)], TZ)))).toBe(
    "Two bar charts by week. Most hours: 13, in 2 weeks, first in the week of Dec 7 - 13. Most people: 3, in 3 weeks, first in the week of Dec 7 - 13.",
  );
  expect(label(String(await weekChart([week("2026-12-07", 0, 0)], TZ)))).toBe("Two bar charts by week. The machine was not used.");
  expect(label(String(await hourChart(hours({ 12: 2, 14: 6.25 }))))).toBe("Bar chart of the hours of use by time of day. Highest: 6.3 hours, from 2 PM to 3 PM.");
  // Hours that tie: each one holds the figure, not the span.
  expect(label(String(await hourChart(hours({ 14: 1, 15: 1, 16: 1 }))))).toEndWith("Highest: 1 hour in each hour from 2 PM to 5 PM.");
  expect(label(String(await hourChart(hours({ 9: 2, 14: 2 }))))).toEndWith("Highest: 2 hours in each hour from 9 AM to 10 AM and 2 PM to 3 PM.");
  expect(label(String(await hourChart(hours({ 23: 1 }))))).toEndWith("Highest: 1 hour, from 11 PM to midnight.");
  expect(label(String(await hourChart(hours({}))))).toBe("Bar chart of the hours of use by time of day. The machine was not used.");
});

test("hours are whole from 10 up, have one decimal below, and are never a false zero", () => {
  expect([0, 0.04, 0.05, 1, 1.25, 9.94, 9.97, 10.4, 1234.5].map((h) => hoursText(h * HOUR))).toEqual(["0", "under 0.1", "0.1", "1", "1.3", "9.9", "10", "10", "1,235"]);
});

test("hours in a table have one decimal in every row, and a little is never zero", () => {
  expect([0, 0.04, 3, 9.97, 16.24, 1234.5].map((h) => hoursCell(h * HOUR))).toEqual(["0.0", "under 0.1", "3.0", "10.0", "16.2", "1,234.5"]);
});

test("a week's label has no year, also over New Year", () => {
  expect(weekLabel(ms("2026-12-28T06:00Z"), ms("2027-01-04T06:00Z"), TZ)).toBe("Dec 28 - Jan 3");
  expect(weekLabel(ms("2026-12-14T06:00Z"), ms("2026-12-19T18:00Z"), TZ)).toBe("Dec 14 - 19");
  expect(weekLabel(ms("2026-11-30T06:00Z"), ms("2026-12-01T06:00Z"), TZ)).toBe("Nov 30");
});

test("the week chart draws hours above people, each to its own scale, with its highest number and the weeks' dates", async () => {
  const svg = String(await weekChart([week("2026-12-21", 5, 3), week("2026-12-28", 20, 1), week("2027-01-04", 10, 4), week("2027-01-11", 0, 0)], TZ));
  expect(shapes(svg)).toEqual([[0, 25], [1, 100], [2, 50], [0, 75], [1, 25], [2, 100]]);
  expect(captions(svg)).toEqual(["Hours each week, highest 20", "People each week, highest 4"]);
  expect(scale(svg)).toEqual(["Dec 21", "Dec 28", "Jan 4", "Jan 11"]);
  const tips = ["Dec 21 - 27: 5 hours, 3 people", "Dec 28 - Jan 3: 20 hours, 1 person", "Jan 4 - 10: 10 hours, 4 people", "Jan 11 - 17: 0 hours, 0 people"];
  expect([...svg.matchAll(/<title>([^<]*)</g)].map((m) => m[1])).toEqual([...tips, ...tips]);
  expect(hovers(svg)).toEqual([[0, 1, 2, 3], [0, 1, 2, 3]]);
});

test("the base line ends at the last week, where the dates' steps leave room after it", async () => {
  const lines = (svg: string) => [...svg.matchAll(/<line class="axis" x2="(\d+)" y1="100" y2="100"\/>/g)].map((m) => Number(m[1]));
  const svg = String(await weekChart(weeks(31, () => 1), TZ));
  expect([slots(svg), lines(svg)]).toEqual([[36, 36], [31, 31]]);
  expect(lines(String(await hourChart(hours({ 14: 1 }))))).toEqual([24]);
});

test("hours that tie to the minute are all highlighted, as the sentence names them", async () => {
  const all = hours({ 9: 1, 14: 2, 15: 2 });
  all[15]! -= 20_000;
  const svg = String(await hourChart(all));
  expect(shapes(svg).map((bar) => [bar[0], bar[2]])).toEqual([[9, "rest"], [14, undefined], [15, undefined]]);
  expect(label(svg)).toEndWith("from 2 PM to 4 PM.");
});

test("many weeks have few dates, each below its own week", async () => {
  // The dates share the width equally, so the drawing is as many whole steps wide.
  for (const [n, wide, dates] of [
    [15, 15, ["Jan 5", "Jan 26", "Feb 16", "Mar 9", "Mar 30"]],
    [52, 54, ["Jan 5", "Mar 9", "May 11", "Jul 13", "Sep 14", "Nov 16"]],
    [53, 54, ["Jan 5", "Mar 9", "May 11", "Jul 13", "Sep 14", "Nov 16"]],
  ] as const) {
    const svg = String(await weekChart(weeks(n, () => 1), TZ));
    expect(slots(svg)).toEqual([wide, wide]);
    expect(scale(svg)).toEqual([...dates]);
  }
});

test("the hour chart draws each hour in its place, the busiest in the accent color, and nothing too small to see", async () => {
  const svg = String(await hourChart(hours({ 0: 3, 12: 6, 13: 6, 23: 0.001 })));
  expect(shapes(svg)).toEqual([[0, 50, "rest"], [12, 100], [13, 100], [23, 2, "rest"]]);
  expect(captions(svg)).toEqual(["Hours of use by time of day, highest 6"]);
  expect(scale(svg)).toEqual(["midnight", "6 AM", "noon", "6 PM"]);
  expect(svg).toContain("<title>noon to 1 PM: 6 hours</title>");
  expect(hovers(svg)).toEqual([Array.from({ length: 24 }, (_, h) => h)]);
  expect(captions(String(await hourChart(hours({}))))).toEqual(["Hours of use by time of day"]);
});

test("a meter is hidden from screen readers, and never empty for a little nor broken without use", async () => {
  const width = async (v: number, most: number) => String(await meter(v, most)).match(/^<svg class="meter"[^>]* aria-hidden="true"><rect width="([^"]*)"/)?.[1];
  expect([await width(5, 5), await width(1, 3), await width(1, 1e6), await width(0, 5), await width(0, 0)]).toEqual(["100", "33.3", "1", "0", "0"]);
});
