// node sim/plot.mjs drawings/square.gcode   Compiles plotter/plotter.ino, runs the real machine code in a cycle-counted Uno
// simulator, sends it the G-code one line at a time (next line after each "ok") and follows the step, direction and pen pins.
// Prints a report and writes what the pen actually drew to <drawing>.svg.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'; import { AVR } from './avr.mjs';
export const SPM = 80;
export function ideal(text) { // what the G-code asks for: list of {pen, pts:[[x,y]...], f}
  let x = 0, y = 0, abs = true, pen = false, f = 1200; const segs = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/\(.*?\)|;.*/g, '').trim().toUpperCase(); if (!line) continue;
    const w = {}, g = []; for (const [, k, v] of line.matchAll(/([A-Z])\s*(-?[\d.]+)/g)) { if (k === 'G' || k === 'M') g.push(k + +v); else w[k] = +v; }
    if (g.includes('G90')) abs = true; if (g.includes('G91')) abs = false; if (g.includes('M3')) pen = true; if (g.includes('M5')) pen = false; if (w.F) f = w.F;
    const mv = g.find((c) => /^G[0123]$/.test(c)); if (!mv) continue;
    const nx = w.X === undefined ? x : abs ? w.X : x + w.X, ny = w.Y === undefined ? y : abs ? w.Y : y + w.Y; const pts = [[x, y]];
    if (mv === 'G2' || mv === 'G3') { const cx = x + (w.I || 0), cy = y + (w.J || 0), r = Math.hypot(x - cx, y - cy); let a = Math.atan2(y - cy, x - cx), b = Math.atan2(ny - cy, nx - cx); if (mv === 'G3') { while (b <= a + 1e-9) b += 2 * Math.PI; } else while (b >= a - 1e-9) b -= 2 * Math.PI;
      const n = Math.max(2, Math.ceil(Math.abs(b - a) * r / 0.05)); for (let i = 1; i <= n; i++) { const q = a + (b - a) * i / n; pts.push([cx + r * Math.cos(q), cy + r * Math.sin(q)]); } } else pts.push([nx, ny]);
    segs.push({ pen, pts, f: mv === 'G0' ? 6000 : Math.min(f, 6000) }); x = nx; y = ny;
  }
  return segs;
}
export function plot(hex, gcode, { maxSeconds = 600 } = {}) {
  const c = new AVR(hex), lines = gcode.split(/\r?\n/).map((l) => l.trim()).filter(Boolean), r = { trace: [], errors: new Set(), log: [] };
  let sent = 0, acks = 0, buf = '', sx = 0, sy = 0, dx = 0, dy = 0, up9 = 0, pulse = 0, penAt = -1e12, pen = null, en = true; const upAt = [0, 0], dirAt = [0, 0];
  c.onSerial = (b) => { if (b === 10) { const l = buf.trim(); if (/^ok/i.test(l)) acks++; else if (l) r.log.push(l); buf = ''; } else buf += String.fromCharCode(b); };
  c.onPin = (p, lv, ch, t) => {
    if (p === 2) {
      if (ch & 8) { dirAt[0] = t; dx = lv & 8 ? 1 : -1; } if (ch & 32) { dirAt[1] = t; dy = lv & 32 ? 1 : -1; }
      for (const [i, m] of [[0, 4], [1, 16]]) if (ch & m) { if (lv & m) { upAt[i] = t; if (t - dirAt[i] < 3 && dirAt[i]) r.errors.add('direction pin changed less than 0.2 us before a step'); if (!en) r.errors.add('step while the drivers are disabled'); if (pen !== null && t - penAt < 0.15 * c.hz) r.errors.add('moved within 150 ms of moving the pen'); if (i) sy += dy; else sx += dx; r.trace.push(t, sx, sy, pen === true ? 1 : 0); } else if (t - upAt[i] < 16) r.errors.add('step pulse shorter than 1 us'); }
    }
    if (p === 0) { if (ch & 1) en = !(lv & 1); if (ch & 2) { if (lv & 2) up9 = t; else { pulse = (t - up9) / 16; if (pulse < 700 || pulse > 2300) r.errors.add('servo pulse of ' + pulse.toFixed(0) + ' us'); const d = pulse > 1250; if (d !== pen) { pen = d; penAt = t; } } } }
  };
  c.run(0.5 * c.hz); let quiet = 0, last = -1, idle = 0; const t0 = c.cyc;
  while (c.seconds < maxSeconds) {
    if (sent < lines.length && acks >= sent) { c.send(lines[sent++] + '\n'); idle = 0; }
    c.run(c.cyc + 1600); if (r.trace.length !== last) { last = r.trace.length; quiet = 0; } else quiet++; if (acks < sent) idle++; else idle = 0;
    if (sent === lines.length && acks >= sent && quiet > 5000) break; if (idle > 100000) { r.errors.add('no ok for line ' + sent + ': ' + lines[sent - 1]); break; }
  }
  r.lost = c.uart.lost || 0; r.minSp = c.minSp; r.hz = c.hz; r.t0 = t0; return r;
}
export function judge(r, gcode) {
  const T = r.trace, n = T.length / 4, segs = ideal(gcode), hz = r.hz, o = { steps: n };
  // distance between what was drawn and what was asked for, in both directions, pen down only
  const cell = 0.5, key = (x, y) => Math.round(x / cell) * 100003 + Math.round(y / cell), mk = (P) => { const m = new Map(); for (const p of P) { const k = key(p[0], p[1]); (m.get(k) || m.set(k, []).get(k)).push(p); } return m; };
  const near = (m, x, y) => { let b = 9; for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const p of m.get(key(x + i * cell, y + j * cell)) || []) b = Math.min(b, Math.hypot(p[0] - x, p[1] - y)); return b; };
  const want = [], got = []; for (const s of segs) if (s.pen) for (let i = 1; i < s.pts.length; i++) { const [a, b] = [s.pts[i - 1], s.pts[i]], L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(L / 0.02)); for (let j = 0; j <= k; j++) want.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]); }
  for (let i = 0; i < n; i++) if (T[4 * i + 3]) got.push([T[4 * i + 1] / SPM, T[4 * i + 2] / SPM]);
  const mw = mk(want), mg = mk(got); let e1 = 0, e2 = 0; for (const p of got) e1 = Math.max(e1, near(mw, p[0], p[1])); for (const p of want) e2 = Math.max(e2, near(mg, p[0], p[1]));
  o.offLineMm = +(want.length ? e1 : 0).toFixed(3); o.missingMm = +(want.length ? (got.length ? e2 : 9) : 0).toFixed(3); // 9 means more than 0.5 mm off
  const E = segs.at(-1)?.pts.at(-1) || [0, 0]; o.endErrorMm = n ? +Math.hypot(T[4 * n - 3] / SPM - E[0], T[4 * n - 2] / SPM - E[1]).toFixed(3) : 9;
  // each axis as a carriage that can accelerate at 3000 mm/s2 at most and loses steps when it falls 0.4 mm (2 full steps) behind
  o.skipped = 0; for (const ax of [1, 2]) { let x = 0, v = 0, t = T[0], cmd = 0, was = 0, vc = 0; const w = 2 * Math.PI * 70; let i = 0; const h = hz / 20000; let skip = false; const end = T[4 * n - 4] || 0; for (; t < end && !skip; t += h) { while (i < n && T[4 * i] <= t) { cmd = T[4 * i + ax] / SPM; i++; } vc += ((cmd - was) * 20000 - vc) / 40; was = cmd; let a = w * w * (cmd - x) + 0.8 * w * (vc - v); a = Math.max(-3000, Math.min(3000, a)); v += a / 20000; x += v / 20000; if (Math.abs(cmd - x) > 0.4) skip = true; } if (skip) { o.skipped++; o.skippedAt = `${'XY'[ax - 1]} axis at ${((t - r.t0) / hz).toFixed(2)} s`; } }
  let vm = 0; const win = 0.004 * hz; for (let i = 0, j = 0; i < n; i++) { while (T[4 * i] - T[4 * j] > win) j++; const dt = (T[4 * i] - T[4 * j]) / hz; if (dt > 0.003) vm = Math.max(vm, Math.hypot(T[4 * i + 1] - T[4 * j + 1], T[4 * i + 2] - T[4 * j + 2]) / SPM / dt); }
  o.topSpeed = +vm.toFixed(1); o.seconds = n ? +((T[4 * n - 4] - T[0]) / hz).toFixed(2) : 0; o.length = +segs.reduce((s, g) => s + g.pts.slice(1).reduce((q, p, i) => q + Math.hypot(p[0] - g.pts[i][0], p[1] - g.pts[i][1]), 0), 0).toFixed(1);
  o.errors = [...r.errors]; if (r.lost) o.errors.push(r.lost + ' serial bytes lost'); o.ok = n > 0 && o.offLineMm <= 0.1 && o.missingMm <= 0.1 && o.endErrorMm <= 0.03 && !o.skipped && vm <= 104 && !o.errors.length; return o;
}
export function svg(r) { let d = '', pen = 0, T = r.trace, xs = [0], ys = [0]; for (let i = 0; i < T.length; i += 4) { const x = T[i + 1] / SPM, y = T[i + 2] / SPM; xs.push(x); ys.push(y); if (T[i + 3]) d += (pen ? 'L' : 'M') + x.toFixed(3) + ' ' + (-y).toFixed(3); pen = T[i + 3]; } const a = Math.min(...minmax(xs)), b = Math.max(...minmax(xs)), p = -Math.max(...minmax(ys)), q = -Math.min(...minmax(ys)); return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${a - 5} ${p - 5} ${b - a + 10} ${q - p + 10}"><rect x="${a - 5}" y="${p - 5}" width="100%" height="100%" fill="#fff"/><path d="${d}" fill="none" stroke="#123" stroke-width="0.35" stroke-linejoin="round"/></svg>`; }
const minmax = (v) => [v.reduce((a, b) => (a < b ? a : b)), v.reduce((a, b) => (a > b ? a : b))];
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), file = process.argv[2];
  console.log(execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:uno', '--output-dir', path.join(root, 'build'), path.join(root, 'plotter')], { encoding: 'utf8' }).trim());
  const g = fs.readFileSync(file, 'utf8'), r = plot(fs.readFileSync(path.join(root, 'build/plotter.ino.hex'), 'utf8'), g), o = judge(r, g); fs.writeFileSync(file.replace(/\.gcode$/, '.svg'), svg(r));
  console.log(o); if (r.log.length) console.log('serial output that was not "ok":', r.log.slice(0, 10)); console.log(o.ok ? 'GOOD' : 'NOT GOOD YET');
}
