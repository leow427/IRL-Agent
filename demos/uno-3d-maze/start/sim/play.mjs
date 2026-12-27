// node sim/play.mjs "wait 5, forward 20, left 8, forward+right 10, show"
// Compiles maze/maze.ino for the Uno, runs the real machine code in a cycle-counted simulator with an SSD1306 on I2C (0x3C) and
// presses the buttons for you. Numbers are tenths of a second. "show" prints the screen. Always ends with frame rate and memory.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'; import { AVR } from './avr.mjs'; import { Oled } from './oled.mjs';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), pins = { forward: 2, back: 3, left: 4, right: 5 };
console.log(execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:uno', '--output-dir', path.join(root, 'build'), path.join(root, 'maze')], { encoding: 'utf8' }).trim());
const c = new AVR(fs.readFileSync(path.join(root, 'build/maze.ino.hex'), 'utf8')), o = new Oled(c); for (const p of Object.values(pins)) c.setPin(2, p, 1);
for (const s of (process.argv[2] || 'wait 10, show').split(',').map((x) => x.trim())) {
  if (s === 'show') { console.log(`\nscreen at ${c.seconds.toFixed(1)} s`); console.log(o.text()); continue; }
  const [w, n] = s.split(/\s+/), keys = w === 'wait' ? [] : w.split('+'); for (const k of keys) { if (!(k in pins)) throw new Error('unknown step ' + s); c.setPin(2, pins[k], 0); } c.run(c.cyc + (+n || 1) * c.hz / 10); for (const k of keys) c.setPin(2, pins[k], 1);
}
const f = o.frames.slice(-60), fps = f.length > 1 ? (f.length - 1) / ((f.at(-1) - f[0]) / c.hz) : 0;
console.log(`\nframes per second over the last ${f.length} frames: ${fps.toFixed(1)}\ndeepest stack: 0x${c.minSp.toString(16)} (globals end at the address the compiler reports + 0x100)`); if (c.serial.length) console.log('serial: ' + c.text().slice(-300)); if (o.unknown.size) console.log('unknown display commands: ' + [...o.unknown].join(' '));
