import { hourLabel } from "./calendar";

const BLOCKS = "▁▂▃▄▅▆▇█";

/** PA-209: one column per value, scaled from 0 to `max`, or else to the highest value, with a blank for no reading. */
export function sparkline(values: Array<number | null>, max = Math.max(0, ...values.map((v) => v ?? 0))): string {
  const top = BLOCKS.length - 1;
  return values.map((v) => (v === null ? " " : max === 0 ? BLOCKS[0]! : BLOCKS[Math.min(top, Math.round((v / max) * top))]!)).join("");
}

/** The held time of each lab hour, two columns per hour, over an axis line that names every sixth. */
export function hourChart(heldMs: number[]): string[] {
  const axis = [0, 6, 12, 18].map((h) => hourLabel(h).padEnd(12)).join("").trimEnd();
  return [sparkline(heldMs.flatMap((ms) => [ms, ms])), axis];
}
