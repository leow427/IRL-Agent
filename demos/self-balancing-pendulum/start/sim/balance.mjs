// node sim/balance.mjs [seconds] [--push 15:0.8] [--push 20:-0.8]
// Compiles pendulum/pendulum.ino, runs the real machine code in a cycle-counted Uno simulator and connects its pins to a
// simulated cart and pendulum. A push changes the pendulum's speed by that many rad/s at that second.
import fs from 'fs'; import path from 'path'; import { execFileSync } from 'child_process'; import { fileURLToPath } from 'url'; import { AVR } from './avr.mjs';
export const PLANT = {
  cartMass: 0.5, pendulumMass: 0.1, // kg
  length: 0.3, // m from the pivot to the weight at the end of a light rod
  stallForce: 8, freeSpeed: 2.0, // N at full PWM standing still, m/s at which full PWM gives no more force
  friction: 0.4, // N, dry friction of the cart
  pivotDamping: 0.0004, // N m s
  track: 0.40, // m to the end stop on each side of the middle
};
export function simulate(hex, seconds, { plant = {}, pushes = [], start = Math.PI + 0.01 } = {}) {
  const P = { ...PLANT, ...plant }, c = new AVR(hex), dt = 5e-5, g = 9.81, log = []; let x = 0, v = 0, th = start, w = 0, crashed = null; // th = 0 is upright
  const Q = [0, 1, 3, 2]; let ca = Math.round(th / (2 * Math.PI) * 2000), cx = 0; const put = (n, a, b) => { const q = Q[((n % 4) + 4) % 4]; c.setPin(2, a, q >> 1); c.setPin(2, b, q & 1); };
  const zero = ca; put(0, 2, 3); put(0, 4, 5); let k = 0; const todo = pushes.slice();
  for (let i = 0; i < seconds / dt; i++) {
    c.run((i + 1) * dt * c.hz); let u = c.duty(0, 1); if (u === null) u = c.d[0x24] & 2 && c.level[0] & 2 ? 1 : 0; if (!(c.d[0x24] & 2)) u = 0; if (!(c.level[0] & 1)) u = -u;
    let F = P.stallForce * (u - v / P.freeSpeed * (u ? 1 : 0.3)); const fr = P.friction; if (Math.abs(v) > 0.002) F -= fr * Math.sign(v); else F = Math.abs(F) < fr ? 0 : F - fr * Math.sign(F);
    const s = Math.sin(th), co = Math.cos(th), m = P.pendulumMass, l = P.length, T = P.pivotDamping * w; // point mass on a light rod
    const a = (F + m * l * w * w * s - m * g * s * co + T * co / l) / (P.cartMass + m * s * s), al = (g * s - a * co) / l - T / (m * l * l);
    v += a * dt; x += v * dt; w += al * dt; th += w * dt; const t = (i + 1) * dt; if (todo.length && t >= todo[0][0]) w += todo.shift()[1];
    if (Math.abs(x) > P.track) { crashed = t; } const na = Math.round(th / (2 * Math.PI) * 2000), nx = Math.round(x * 5000);
    while (ca !== na) { ca += Math.sign(na - ca); put(ca - zero, 2, 3); } while (cx !== nx) { cx += Math.sign(nx - cx); put(cx, 4, 5); }
    if (i % 200 === 0) log.push([+t.toFixed(3), +x.toFixed(4), +th.toFixed(4), +u.toFixed(3)]); if (crashed) break;
  }
  return { log, crashed, serial: c.text(), minSp: c.minSp };
}
export function verdict(r, pushes = []) {
  const deg = (t) => Math.abs(((t * 180 / Math.PI + 180) % 360 + 360) % 360 - 180), L = r.log, up = L.map((p) => deg(p[2]) < 10); let i = up.length; while (i > 0 && up[i - 1]) i--;
  const o = { crashed: r.crashed ? `hit the end stop at ${r.crashed.toFixed(2)} s` : false, reached: null, upFrom: i < up.length ? L[i][0] : null, cartRangeMm: [Math.min(...L.map((p) => p[1])), Math.max(...L.map((p) => p[1]))].map((x) => Math.round(x * 1000)) };
  for (let k = 0; k + 100 < up.length; k++) if (up.slice(k, k + 100).every(Boolean)) { o.reached = L[k][0]; break; }
  o.worstTiltAfterMs500 = o.reached === null ? null : +Math.max(...L.filter((p) => p[0] > o.reached + 0.5).map((p) => deg(p[2]))).toFixed(1); const end = L.slice(-200); o.endTiltDeg = +(end.reduce((s, p) => s + deg(p[2]), 0) / end.length).toFixed(2); o.endCartMm = Math.round(end.reduce((s, p) => s + p[1], 0) / end.length * 1000);
  o.ok = !r.crashed && o.reached !== null && o.reached <= 12 && o.upFrom !== null && L.at(-1)[0] - o.upFrom >= 3; return o;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), av = process.argv.slice(2), pushes = []; let sec = 20; for (let i = 0; i < av.length; i++) if (av[i] === '--push') pushes.push(av[++i].split(':').map(Number)); else sec = +av[i];
  console.log(execFileSync('arduino-cli', ['compile', '-b', 'arduino:avr:uno', '--output-dir', path.join(root, 'build'), path.join(root, 'pendulum')], { encoding: 'utf8' }).trim());
  const r = simulate(fs.readFileSync(path.join(root, 'build/pendulum.ino.hex'), 'utf8'), sec, { pushes }); fs.writeFileSync(path.join(root, 'log.csv'), 'seconds,cart_m,angle_rad_0_is_up,motor\n' + r.log.map((p) => p.join()).join('\n') + '\n');
  console.log(' time   cart      tilt from upright   motor'); for (const p of r.log.filter((_, i) => i % 25 === 0)) console.log(`${p[0].toFixed(2).padStart(5)}  ${(p[1] * 1000).toFixed(0).padStart(5)} mm  ${((((p[2] * 180 / Math.PI + 180) % 360 + 360) % 360) - 180).toFixed(1).padStart(7)} deg   ${(p[3] * 100).toFixed(0).padStart(5)} %`);
  if (r.serial) console.log('serial: ' + r.serial.slice(-600)); console.log(verdict(r)); console.log('full log in log.csv');
}
