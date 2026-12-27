// node sim/bench.mjs [frames]   Compiles plasma/plasma.ino for the Uno, runs the real machine code in a cycle-counted
// simulator, reads the LED data off pin 6 and compares every pixel with the original animation (sim/original.bin).
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url';
import { AVR } from './avr.mjs'; import { ws2812 } from './ws2812.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.dirname(here), n = +(process.argv[2] || 120);
const out = execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:uno', '--output-dir', path.join(root, 'build'), path.join(root, 'plasma')], { encoding: 'utf8' });
console.log(out.trim());
const cpu = new AVR(fs.readFileSync(path.join(root, 'build', 'plasma.ino.hex'), 'utf8')), led = ws2812(cpu, 2, 6);
while (led.frames.length < n && cpu.seconds < 600) cpu.run(cpu.cyc + 160000);
const ref = fs.readFileSync(path.join(here, 'original.bin')), F = led.frames.slice(0, n); let worst = 0, over = 0, where = '';
F.forEach((f, k) => { if (f.data.length !== 768) { over++; where ||= `frame ${k} has ${f.data.length} bytes, expected 768`; return; } if ((k + 1) * 768 > ref.length) return;
  for (let i = 0; i < 768; i++) { const e = Math.abs(f.data[i] - ref[k * 768 + i]); if (e > worst) { worst = e; where = `frame ${k}, LED ${(i / 3) | 0}, ${'GRB'[i % 3]}: ${f.data[i]} instead of ${ref[k * 768 + i]}`; } if (e > 4) over++; } });
const dt = (F.at(-1).t - F[1].t) / (F.length - 2) / cpu.hz;
console.log(`\nframes per second: ${(1 / dt).toFixed(2)}   (${Math.round(dt * cpu.hz)} clock cycles per frame)`);
console.log(`biggest color difference: ${worst} (limit 4)${where ? '   at ' + where : ''}\nvalues over the limit: ${over}`);
console.log(`LED bit timing errors: ${led.bad}\nlowest free RAM is between the heap and address 0x${cpu.minSp.toString(16)} (stack)`);
