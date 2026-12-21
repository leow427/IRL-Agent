import { expect, test } from "bun:test";
import { hourChart, sparkline, timeAxis } from "../../src/view/chart";
import { widthOf } from "../../src/view/width";

test("a sparkline has one column per value and a blank for no reading", () => {
  expect(sparkline([0, 1, 2, 3, 4, 5, 6, 7])).toBe("▁▂▃▄▅▆▇█");
  expect(sparkline([null, 7, null, 0])).toBe(" █ ▁");
  expect(sparkline([null, null])).toBe("  ");
});

test("values scale to the given range, and a flat series of zeros stays low", () => {
  expect(sparkline([0, 50, 100], 100)).toBe("▁▅█");
  expect(sparkline([50], 100)).toBe("▅");
  expect(sparkline([50])).toBe("█");
  // A reading above its range, such as more memory in use than the last known total, is the highest block.
  expect(sparkline([120], 100)).toBe("█");
  expect(sparkline([0, 0, null, 0])).toBe("▁▁ ▁");
  expect(sparkline([0], 0)).toBe("▁");
});

test("the hour chart labels lab hours and fits 75 columns", () => {
  const held = new Array<number>(24).fill(0);
  held[6] = 1;
  held[18] = 7;
  const [chart, axis, ...rest] = hourChart(held);
  expect(rest).toEqual([]);
  expect(widthOf(chart!)).toBe(48);
  expect(axis).toBe("12 AM       6 AM        12 PM       6 PM");
  // Each hour's two columns stand over its label.
  expect(chart!.slice(axis!.indexOf("6 AM"), axis!.indexOf("6 AM") + 3)).toBe("▂▂▁");
  expect(chart!.slice(axis!.indexOf("6 PM") - 1, axis!.indexOf("6 PM") + 3)).toBe("▁██▁");
});

const LAB = "America/Chicago";
const axis = (window: "1h" | "24h" | "7d" | "30d" | "365d", days: number, to: string) => timeAxis(Date.parse(to) - days * 86_400_000, Date.parse(to), window, LAB);

test("Review Focus 4: the time axis follows lab time across the 2026-11-01 change", () => {
  const line = axis("24h", 1, "2026-11-01T18:00:00Z");
  expect(line).toBe(`Sat 31, 1:00 PM${" ".repeat(42)}Sun 1, 12:00 PM`);
  expect(widthOf(line)).toBe(72);
});

test("each window's axis uses times, month and day, or month and year", () => {
  const to = "2026-12-20T21:05:00Z";
  expect((["1h", "24h", "7d", "30d", "365d"] as const).map((w, i) => axis(w, [1 / 24, 1, 7, 30, 365][i]!, to).split(/ {2,}/))).toEqual([
    ["2:05 PM", "3:05 PM"],
    // O-9: a window over two days names the day at each end.
    ["Sat 19, 3:05 PM", "Sun 20, 3:05 PM"],
    ["Dec 13", "Dec 20"],
    ["Nov 20", "Dec 20"],
    ["Dec 2025", "Dec 2026"],
  ]);
});

test("O-9: an hour's window within one day shows times alone, and one across midnight names the days", () => {
  expect(axis("1h", 1 / 24, "2026-12-20T21:05:00Z").split(/ {2,}/)).toEqual(["2:05 PM", "3:05 PM"]);
  expect(axis("1h", 1 / 24, "2026-12-21T06:30:00Z").split(/ {2,}/)).toEqual(["Sun 20, 11:30 PM", "Mon 21, 12:30 AM"]);
});
