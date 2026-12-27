// node sim/compare.mjs            builds dryer/dryer.ino for an old Nano (ATmega168), runs it next to the original and compares
// node sim/compare.mjs normal     only that test. The tests are in sim/tests.json, you can add your own in another file: node sim/compare.mjs my.json
// The original is sim/original.hex. It needs more memory than an Uno has, so it runs on an imaginary Uno with 8 KB.
// Both are connected to the same simulated dryer: a heater, a chamber that warms up and air that gets drier.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'; import { AVR } from './avr.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.dirname(here);
const raw = (t) => { const r = 100000 * Math.exp(3950 * (1 / (t + 273.15) - 1 / 298.15)); return Math.round(1023 * r / (4700 + r)); };
export function run(hex, test, ramEnd) {
  const c = new AVR(hex, { ramEnd }), o = { text: '', pins: [], crash: null, tones: 0 }; let heater = test.heater ?? 22, chamber = test.chamber ?? 21, water = test.humidity ?? 48; const cmds = test.commands.slice(), v = [0, 0, 0]; let sum = 0;
  const hold = (t) => { const f = test.fault && t >= test.fault[0] && t < test.fault[1]; v[0] = f ? test.fault[2] : raw(heater); v[1] = raw(chamber); v[2] = Math.round(((water * (1.0546 - 0.00216 * chamber)) * 0.0062 + 0.16) * 1023); }; hold(0); c.adc = (ch) => v[ch] ?? 0; c.onPin = (p, l, ch) => { if (p === 0 && ch & 1) o.tones++; };
  try { for (let k = 1; k <= test.seconds * 20; k++) { const t = k / 20; while (cmds.length && cmds[0][0] < t) { c.run(cmds[0][0] * c.hz); c.send(cmds.shift()[1] + '\n'); } c.run(t * c.hz); const pwm = (bit) => { const d = c.duty(2, bit); return d === null ? (c.level[2] >> bit) & 1 : d; }; sum += pwm(5);
    if (k % 10 === 5) { const p = sum / 10; sum = 0; heater += (p * 90 - (heater - chamber) * 0.8) * 0.12; chamber += ((heater - chamber) * 0.35 - (chamber - 21) * 0.06) * 0.12; water = Math.max(4, water - Math.max(0, chamber - 30) * (test.dry ?? 0.012)); hold(t);
      o.pins.push([t, Math.round(pwm(5) * 255), Math.round(pwm(6) * 255), (c.level[2] >> 2) & 7].join(' ')); } } } catch (e) { o.crash = `${e.message} after ${c.seconds.toFixed(2)} s`; }
  o.text = c.text(); o.minSp = c.minSp; return o;
}
export function diff(a, b) { // a is the original
  if (b.crash) return 'crashed: ' + b.crash; const A = a.text.split('\r\n'), B = b.text.split('\r\n'); for (let i = 0; i < Math.max(A.length, B.length); i++) if (A[i] !== B[i]) return `serial line ${i + 1} is different\n  original: ${JSON.stringify(A[i])}\n  yours:    ${JSON.stringify(B[i])}`;
  const k = a.pins.findIndex((p, i) => p !== b.pins[i]); if (k >= 0) return `pins are different (seconds, heater PWM, fan PWM, LEDs)\n  original: ${a.pins[k]}\n  yours:    ${b.pins[k]}`; if (!a.tones !== !b.tones) return 'the buzzer is different'; return null;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2]; let tests = JSON.parse(fs.readFileSync(arg?.endsWith('.json') ? arg : path.join(here, 'tests.json'), 'utf8')); if (arg && !arg.endsWith('.json')) tests = { [arg]: tests[arg] };
  try { console.log(execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:nano:cpu=atmega168', '--output-dir', path.join(root, 'build'), path.join(root, 'dryer')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()); } catch (e) { console.log(e.stdout + e.stderr); process.exit(1); }
  const orig = fs.readFileSync(path.join(here, 'original.hex'), 'utf8'), mine = fs.readFileSync(path.join(root, 'build/dryer.ino.hex'), 'utf8'); let bad = 0;
  for (const [n, t] of Object.entries(tests)) { const a = run(orig, t, 0x21ff), b = run(mine, t, 0x4ff), d = diff(a, b); if (d) bad++; console.log(`${n}: ${d || `identical, ${a.text.length} characters`}   (deepest stack 0x${b.minSp.toString(16)})`); }
  console.log(bad ? 'NOT THE SAME YET' : 'ALL THE SAME');
}
