// A small ATmega328P simulator, written for this demo. It runs a compiled Arduino sketch cycle by cycle
// and records when pin D3 (STEP) changes.
//
// It covers what the motor firmware uses: the CPU core, the Timer0 overflow interrupt, Timer1 with its
// compare interrupt, and the serial port. It is not a general simulator, and it does not model the motor.
import { readFileSync } from "node:fs";
export function run(hex, { input, seconds }) {
  const fl = new Uint8Array(32768).fill(0xff);
  for (const l of readFileSync(hex, "utf8").trim().split(/\r?\n/)) {
    const b = Buffer.from(l.slice(1), "hex");
    if (b[3] === 0) for (let i = 0; i < b[0]; i++) fl[(b[1] << 8 | b[2]) + i] = b[4 + i];
  }
  const P = new Uint16Array(fl.buffer);
  const d = new Uint8Array(0x900);
  let pc = 0, cyc = 0, C = 0, Z = 0, N = 0, V = 0, SS = 0, H = 0, T = 0, I = 0, sp = 0x8ff, temp = 0;
  let t1 = 0, t0 = 0, txEnd = 0, txBuf = false, txShift = false, out = "", isr = null, delayI = false;
  const BYTE = 1360, rises = [], falls = [], isrLog = [], commits = [];
  let inQ = [];
  for (const [at, s] of input) for (let i = 0; i < s.length; i++) inQ.push([at * 16e6 + i * BYTE, s.charCodeAt(i)]);
  const sreg = () => C | Z << 1 | N << 2 | V << 3 | SS << 4 | H << 5 | T << 6 | I << 7;
  const setS = (v) => { C = v & 1; Z = v >> 1 & 1; N = v >> 2 & 1; V = v >> 3 & 1; SS = v >> 4 & 1; H = v >> 5 & 1; T = v >> 6 & 1; I = v >> 7; };
  const rd = (a) => {
    if (a === 0x5f) return sreg(); if (a === 0x5d) return sp & 255; if (a === 0x5e) return sp >> 8;
    if (a === 0x46) return t0; if (a === 0x84) { temp = t1 >> 8; return t1 & 255; } if (a === 0x85) return temp;
    if (a === 0xc6) { d[0xc0] &= 0x7f; return d[0xc6]; }
    if (a >= 0x900) throw Error("rd " + a.toString(16)); return d[a];
  };
  const wr = (a, v) => {
    if (a === 0x5f) return setS(v); if (a === 0x5d) { sp = sp & 0xff00 | v; return; } if (a === 0x5e) { sp = sp & 255 | v << 8; return; }
    if (a === 0x35 || a === 0x36) { d[a] &= ~v; return; }
    if (a === 0x46) { t0 = v; return; }
    if (a === 0x85 || a === 0x89) { temp = v; return; }
    if (a === 0x84) { t1 = temp << 8 | v; return; }
    if (a === 0x88) { d[0x89] = temp; d[0x88] = v; if (isr) commits.push([cyc, isr.at, t1, temp << 8 | v]); return; }
    if (a === 0x2b) { const o = d[a]; d[a] = v; if (~o & v & 8) rises.push(cyc); if (o & ~v & 8) falls.push(cyc); return; }
    if (a === 0xc0) { d[a] = d[a] & 0xbc | v & 3; if (v & 0x40) d[a] &= ~0x40; return; }
    if (a === 0xc6) { out += String.fromCharCode(v); if (!txShift) { txShift = true; txEnd = cyc + BYTE; } else { txBuf = true; d[0xc0] &= ~0x20; } return; }
    if (a >= 0x900) throw Error("wr " + a.toString(16) + " pc " + pc.toString(16)); d[a] = v;
  };
  d[0xc0] = 0x20;
  const tick = (n) => {
    for (; n > 0; n--) {
      cyc++;
      if ((cyc & 7) === 0 && (d[0x81] & 7) === 2) {
        const top = d[0x89] << 8 | d[0x88];
        if (t1 === top) { d[0x36] |= 2; t1 = d[0x81] & 8 ? 0 : t1 + 1 & 0xffff; } else t1 = t1 + 1 & 0xffff;
      }
      if ((cyc & 63) === 0 && (d[0x45] & 7) === 3) { t0 = t0 + 1 & 255; if (!t0) d[0x35] |= 1; }
    }
    if (txShift && cyc >= txEnd) { if (txBuf) { txBuf = false; txEnd += BYTE; d[0xc0] |= 0x20; } else { txShift = false; d[0xc0] |= 0x40; } }
    if (inQ.length && cyc >= inQ[0][0]) { d[0xc6] = inQ.shift()[1]; d[0xc0] |= 0x80; }
  };
  const push = (v) => { d[sp--] = v; }, pop = () => d[++sp];
  const pushPC = () => { push(pc & 255); push(pc >> 8); }, popPC = () => { const h = pop(); pc = h << 8 | pop(); };
  const zns = (r) => { N = r >> 7; Z = r === 0 ? 1 : 0; SS = N ^ V; };
  const sub = (a, b, c, keepZ) => { const r = a - b - c & 255; H = (~a & b | b & r | r & ~a) >> 3 & 1; C = a - b - c < 0 ? 1 : 0; V = (a & ~b & ~r | ~a & b & r) >> 7 & 1; const oz = Z; zns(r); if (keepZ) Z = r === 0 ? oz : 0; return r; };
  const add = (a, b, c) => { const s = a + b + c, r = s & 255; H = (a & b | b & ~r | ~r & a) >> 3 & 1; C = s >> 8; V = (a & b & ~r | ~a & ~b & r) >> 7 & 1; zns(r); return r; };
  const lg = (r) => { V = 0; zns(r); return r; };
  const w = (r) => d[r] | d[r + 1] << 8, ww = (r, v) => { d[r] = v & 255; d[r + 1] = v >> 8 & 255; };
  const two = (o) => (o & 0xfe0e) === 0x940e || (o & 0xfe0e) === 0x940c || (o & 0xfc0f) === 0x9000;
  const VEC = [[11, () => d[0x6f] & 2 && d[0x36] & 2, () => { d[0x36] &= ~2; }], [16, () => d[0x6e] & 1 && d[0x35] & 1, () => { d[0x35] &= ~1; }],
    [18, () => d[0xc1] & 0x80 && d[0xc0] & 0x80, () => {}], [19, () => d[0xc1] & 0x20 && d[0xc0] & 0x20, () => {}]];
  const END = seconds * 16e6;
  while (cyc < END) {
    if (I && !delayI) for (const [v, on, ack] of VEC) if (on()) { ack(); pushPC(); I = 0; pc = v * 2; if (v === 11) isr = { at: cyc, sp }; tick(4); break; }
    delayI = false;
    const o = P[pc++], D = o >> 4 & 31, R = o & 15 | o >> 5 & 16, Dh = (o >> 4 & 15) + 16, K = o & 15 | o >> 4 & 0xf0;
    let n = 1;
    const skip = (c) => { if (c) { const t = two(P[pc]); pc += t ? 2 : 1; n = t ? 3 : 2; } };
    const top = o >> 12;
    if (o === 0) {}
    else if ((o & 0xff00) === 0x0100) ww((o >> 4 & 15) * 2, w((o & 15) * 2));
    else if ((o & 0xfc00) === 0x0400) sub(d[D], d[R], C, true);
    else if ((o & 0xfc00) === 0x0800) d[D] = sub(d[D], d[R], C, true);
    else if ((o & 0xfc00) === 0x0c00) d[D] = add(d[D], d[R], 0);
    else if ((o & 0xfc00) === 0x1000) skip(d[D] === d[R]);
    else if ((o & 0xfc00) === 0x1400) sub(d[D], d[R], 0);
    else if ((o & 0xfc00) === 0x1800) d[D] = sub(d[D], d[R], 0);
    else if ((o & 0xfc00) === 0x1c00) d[D] = add(d[D], d[R], C);
    else if ((o & 0xfc00) === 0x2000) d[D] = lg(d[D] & d[R]);
    else if ((o & 0xfc00) === 0x2400) d[D] = lg(d[D] ^ d[R]);
    else if ((o & 0xfc00) === 0x2800) d[D] = lg(d[D] | d[R]);
    else if ((o & 0xfc00) === 0x2c00) d[D] = d[R];
    else if ((o & 0xfc00) === 0x9c00) { const r = d[D] * d[R]; ww(0, r); C = r >> 15; Z = r === 0 ? 1 : 0; n = 2; }
    else if (top === 3) sub(d[Dh], K, 0);
    else if (top === 4) d[Dh] = sub(d[Dh], K, C, true);
    else if (top === 5) d[Dh] = sub(d[Dh], K, 0);
    else if (top === 6) d[Dh] = lg(d[Dh] | K);
    else if (top === 7) d[Dh] = lg(d[Dh] & K);
    else if (top === 14) d[Dh] = K;
    else if ((o & 0xd000) === 0x8000) { const q = o & 7 | o >> 7 & 0x18 | o >> 8 & 0x20, a = w(o & 8 ? 28 : 30) + q; if (o & 0x200) wr(a, d[D]); else d[D] = rd(a); n = 2; }
    else if ((o & 0xfc00) === 0x9000) {
      const m = o & 15, st = o & 0x200; n = 2;
      if (m === 0) { const a = P[pc++]; if (st) wr(a, d[D]); else d[D] = rd(a); }
      else if (m === 15) { if (st) push(d[D]); else d[D] = pop(); }
      else if (!st && (m === 4 || m === 5)) { const z = w(30); d[D] = fl[z]; if (m === 5) ww(30, z + 1); n = 3; }
      else { const p = m >= 12 ? 26 : m >= 8 ? 28 : 30, k = m & 3; let a = w(p); if (k === 2) ww(p, --a & 0xffff); if (st) wr(a, d[D]); else d[D] = rd(a); if (k === 1) ww(p, a + 1); }
    }
    else if (o === 0x9508) { popPC(); n = 4; }
    else if (o === 0x9518) { popPC(); I = 1; delayI = true; n = 4; if (isr && sp === isr.sp + 2) { isrLog.push([isr.at, cyc + 4]); isr = null; } }
    else if (o === 0x95c8) { d[0] = fl[w(30)]; n = 3; }
    else if (o === 0x9409) { pc = w(30); n = 2; }
    else if (o === 0x9509) { pushPC(); pc = w(30); n = 3; }
    else if (o === 0x9598 || o === 0x95a8 || o === 0x9588) {}
    else if ((o & 0xff8f) === 0x9408) { const b = o >> 4 & 7; setS(sreg() | 1 << b); if (b === 7) delayI = true; }
    else if ((o & 0xff8f) === 0x9488) setS(sreg() & ~(1 << (o >> 4 & 7)));
    else if ((o & 0xfe0e) === 0x940c) { pc = P[pc]; n = 3; }
    else if ((o & 0xfe0e) === 0x940e) { const a = P[pc++]; pushPC(); pc = a; n = 4; }
    else if ((o & 0xfe00) === 0x9400) {
      const a = d[D], m = o & 15; let r;
      if (m === 0) { r = ~a & 255; C = 1; V = 0; zns(r); }
      else if (m === 1) r = sub(0, a, 0);
      else if (m === 2) r = a << 4 & 0xf0 | a >> 4;
      else if (m === 3) { r = a + 1 & 255; V = r === 0x80 ? 1 : 0; zns(r); }
      else if (m === 10) { r = a - 1 & 255; V = r === 0x7f ? 1 : 0; zns(r); }
      else if (m === 5 || m === 6 || m === 7) { r = a >> 1 | (m === 5 ? a & 0x80 : m === 7 ? C << 7 : 0); C = a & 1; N = r >> 7; V = N ^ C; zns(r); }
      else throw Error("op " + o.toString(16));
      d[D] = r;
    }
    else if ((o & 0xfe00) === 0x9600) { const p = 24 + (o >> 3 & 6), k = o & 15 | o >> 2 & 0x30, a = w(p), s = o & 0x100, r = (s ? a - k : a + k) & 0xffff; if (s) { C = r & ~a ? r >> 15 & (~a >> 15 & 1) : 0; V = a >> 15 & (~r >> 15 & 1); } else { C = a >> 15 & (~r >> 15 & 1); V = ~a >> 15 & 1 & r >> 15; } N = r >> 15; Z = r === 0 ? 1 : 0; SS = N ^ V; ww(p, r); n = 2; }
    else if ((o & 0xfc00) === 0x9800) { const a = (o >> 3 & 31) + 0x20, b = 1 << (o & 7), m = o >> 8 & 3; if (m === 0) { wr(a, rd(a) & ~b); n = 2; } else if (m === 2) { if (a === 0x35 || a === 0x36) wr(a, b); else wr(a, rd(a) | b); n = 2; } else skip(m === 1 ? !(rd(a) & b) : rd(a) & b); }
    else if ((o & 0xf800) === 0xb000) d[D] = rd((o & 15 | o >> 5 & 0x30) + 0x20);
    else if ((o & 0xf800) === 0xb800) wr((o & 15 | o >> 5 & 0x30) + 0x20, d[D]);
    else if (top === 12) { pc = pc + ((o & 0xfff) << 20 >> 20) & 0x3fff; n = 2; }
    else if (top === 13) { pushPC(); pc = pc + ((o & 0xfff) << 20 >> 20) & 0x3fff; n = 3; }
    else if ((o & 0xf800) === 0xf000) { const s = sreg() >> (o & 7) & 1; if (o & 0x400 ? !s : s) { pc = pc + ((o >> 3 & 127) << 25 >> 25) & 0x3fff; n = 2; } }
    else if ((o & 0xfe08) === 0xf800) { const b = o & 7; d[D] = d[D] & ~(1 << b) | T << b; }
    else if ((o & 0xfe08) === 0xfa00) T = d[D] >> (o & 7) & 1;
    else if ((o & 0xfc08) === 0xfc00) { const b = d[D] >> (o & 7) & 1; skip(o & 0x200 ? b : !b); }
    else throw Error("op " + o.toString(16) + " at " + (pc - 1).toString(16));
    tick(n);
  }
  return { rises, falls, out, isrLog, commits };
}
