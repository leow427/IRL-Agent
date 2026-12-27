// node sim/battery.mjs [minutes]   Compiles node/node.ino, runs the real machine code with the parts around it, and adds up
// the current. Prints every message the receiver hears and what uses the battery. The button is pressed twice along the way.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'; import { Node, HZ } from './power.mjs';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), min = +(process.argv[2] || 10);
console.log(execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:pro:cpu=8MHzatmega328', '--output-dir', path.join(root, 'build'), path.join(root, 'node')], { encoding: 'utf8' }).trim() + '\n');
const c = new Node(fs.readFileSync(path.join(root, 'build/node.ino.hex'), 'utf8')), press = [0.37, 0.71].map((k) => +(k * min * 60).toFixed(1));
for (const t of press) { c.to(t); c.setPin(2, 2, 0); c.to(t + 0.25); c.setPin(2, 2, 1); } c.to(min * 60);
for (const m of c.messages()) console.log(`${m.at.toFixed(2).padStart(8)} s  ${m.text ?? '(garbage, the receiver could not read this)'}`);
console.log(`\nbutton pressed at ${press.join(' and ')} s`); const L = c.led.filter((e) => e[1]).map((e) => e[0] / HZ); console.log(`LED blinked ${L.length} times, longest wait ${Math.max(...L.map((t, i) => t - (L[i - 1] || 0)), min * 60 - (L.at(-1) || 0)).toFixed(1)} s`); if (c.resets) console.log(`the watchdog reset the chip ${c.resets} times`);
const r = c.report(min * 60); console.log('\naverage current'); for (const [k, v] of Object.entries(r.parts).sort((a, b) => b[1] - a[1])) if (v > 1e-7) console.log(`  ${k.padEnd(34)} ${(v * 1000).toFixed(1).padStart(9)} uA`); console.log(`  ${'together'.padEnd(34)} ${(r.averageMilliamps * 1000).toFixed(1).padStart(9)} uA\n\nTwo AA batteries (2500 mAh) last ${r.days.toFixed(1)} days`);
