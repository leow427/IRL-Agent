import { expect, test } from "bun:test";
import { hourChart, sparkline } from "../../src/view/chart";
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
