// node sim/listen.mjs [seconds]   Compiles synth/synth.ino for the Uno, runs the real machine code in a cycle-counted simulator,
// records the voltage on pin 3 through the RC filter (1 k and 10 nF, twice), writes song.wav and prints what it hears.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'; import { AVR } from './avr.mjs';
export const RATE = 32000;
export function record(hex, seconds) {
  const c = new AVR(hex), n = Math.floor(seconds * RATE), out = new Float32Array(n), per = c.hz / RATE; let lv = 0, last = 0, acc = 0, edges = 0;
  c.onPin = (p, l, ch, t) => { if (p === 2 && ch & 8) { acc += lv * (t - last); last = t; lv = l & 8 ? 1 : 0; edges++; } };
  let a = 0, b = 0; const k = 1 - Math.exp(-1 / (RATE * 1e-5)); for (let i = 0; i < n; i++) { const e = (i + 1) * per; c.run(e); acc += lv * (e - last); last = e; const x = acc / per; acc = 0; a += k * (x - a); b += k * (a - b); out[i] = b; }
  const m = out.subarray(n >> 1).reduce((s, x) => s + x, 0) / (n - (n >> 1)); let hp = 0; for (let i = 0; i < n; i++) { hp += (out[i] - hp) * 0.002; out[i] -= hp; } return { pcm: out, edges, cpu: c };
}
export function wav(pcm) { const pk = pcm.reduce((m, x) => Math.max(m, Math.abs(x)), 1e-6), b = Buffer.alloc(44 + pcm.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + pcm.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(pcm.length * 2, 40); for (let i = 0; i < pcm.length; i++) b.writeInt16LE(Math.round(pcm[i] / pk * 30000), 44 + 2 * i); return b; }
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']; export const name = (f) => { const m = Math.round(69 + 12 * Math.log2(f / 440)); return NAMES[m % 12] + (Math.floor(m / 12) - 1); }; export const cents = (f) => { const m = 69 + 12 * Math.log2(f / 440); return Math.round((m - Math.round(m)) * 100); };
export function peaks(pcm, at, len = 8192, count = 6) { // strongest partials in a window, from a plain FFT with a Hann window
  const re = new Float64Array(len), im = new Float64Array(len); for (let i = 0; i < len; i++) re[i] = (pcm[at + i] || 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / len));
  for (let i = 1, j = 0; i < len; i++) { let b = len >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) [re[i], re[j]] = [re[j], re[i]]; }
  for (let s = 2; s <= len; s <<= 1) for (let i = 0; i < len; i += s) for (let k = 0; k < s / 2; k++) { const w = -2 * Math.PI * k / s, c = Math.cos(w), d = Math.sin(w), p = i + k, q = p + s / 2, x = re[q] * c - im[q] * d, y = re[q] * d + im[q] * c; re[q] = re[p] - x; im[q] = im[p] - y; re[p] += x; im[p] += y; }
  const m = new Float64Array(len / 2); for (let i = 0; i < len / 2; i++) m[i] = Math.hypot(re[i], im[i]); const P = []; for (let i = 6; i < len / 2 - 1; i++) if (m[i] > m[i - 1] && m[i] >= m[i + 1]) { const a = Math.log(m[i - 1] + 1e-12), b = Math.log(m[i] + 1e-12), c = Math.log(m[i + 1] + 1e-12); P.push([(i + 0.5 * (a - c) / (a - 2 * b + c)) * RATE / len, m[i] / len * 4]); } return P.sort((a, b) => b[1] - a[1]).slice(0, count);
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), sec = +(process.argv[2] || 20);
  console.log(execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:uno', '--output-dir', path.join(root, 'build'), path.join(root, 'synth')], { encoding: 'utf8' }).trim());
  const r = record(fs.readFileSync(path.join(root, 'build/synth.ino.hex'), 'utf8'), sec); fs.writeFileSync(path.join(root, 'song.wav'), wav(r.pcm)); console.log(`\npin 3 switches ${(r.edges / 2 / sec).toFixed(0)} times per second (should be above 20000 so you can't hear it)`);
  for (let t = 0; t < sec - 0.3; t += 0.5) { const at = Math.floor(t * RATE), w = r.pcm.subarray(at, at + RATE / 2), rms = Math.sqrt(w.reduce((s, x) => s + x * x, 0) / w.length); console.log(`${t.toFixed(1).padStart(5)} s  level ${rms.toFixed(3)}  ` + (rms < 0.002 ? 'silence' : peaks(r.pcm, at).filter((p, i, a) => p[1] > a[0][1] * 0.12).map((p) => `${name(p[0])} ${p[0].toFixed(0)}Hz${Math.abs(cents(p[0])) > 12 ? ' (' + cents(p[0]) + ' cents off)' : ''}`).join(', '))); }
}
