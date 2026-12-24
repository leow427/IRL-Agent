// Measures the step pulses of a compiled motor_axis sketch.
// Usage: node measure.mjs <sketch.hex> <top speed in steps/s> <steps>
import { run } from "./avr.mjs";

const [hex, rate, steps] = process.argv.slice(2);
const count = Math.abs(Number(steps));
// The move at the set speed, plus time to speed up, slow down and answer the last command.
const seconds = 1.5 + (1.2 * count) / rate;

const { rises, commits, out } = run(hex, {
  input: [[0.05, `V${rate}\n`], [0.1, `M${steps}\n`], [seconds - 0.1, "P\n"]],
  seconds,
});

const median = (values) => values.slice().sort((a, b) => a - b)[values.length >> 1];
const gaps = rises.slice(1).map((cycle, i) => (cycle - rises[i]) / 16); // microseconds
const middle = gaps.length >> 1;

// The largest rise in speed between nine steps and the next nine, after the first 100 steps.
let jump = 1;
for (let i = 109; i < gaps.length - 9; i++) jump = Math.max(jump, median(gaps.slice(i - 9, i)) / median(gaps.slice(i, i + 9)));

// The time from the start of the interrupt until it sets the next step.
const delays = commits.map(([cycle, start]) => (cycle - start) / 16);

console.log(`set speed        ${rate} steps/s`);
console.log(`measured speed   ${Math.round(1e6 / median(gaps.slice(middle - 200, middle + 200)))} steps/s`);
console.log(`largest jump     ${Math.round((jump - 1) * 100)}%`);
console.log(`time to schedule ${median(delays.slice(100, 400)).toFixed(0)} us while accelerating, ${delays[middle].toFixed(0)} us at top speed`);
console.log(`steps            ${rises.length}`);
console.log(`final status     ${out.trim().split("\r\n").at(-2)}`);
