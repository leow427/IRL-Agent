// What the chip and the parts around it draw, on top of the cycle-counted simulator in avr.mjs.
// Adds the sleep modes, the watchdog timer and the parts on the board. Currents are round numbers close to the typical
// values in the ATmega328P datasheet at 3 V and 8 MHz; the parts are typical for cheap modules.
import { AVR } from './avr.mjs';
export const HZ = 8e6;
export const MA = { 'chip running': 3.3, 'chip in idle sleep': 0.8, 'chip in deep sleep': 0.0001, 'watchdog timer': 0.0041, 'brown-out detector in deep sleep': 0.018, 'analog converter': 0.2, 'status LED': 3, 'sensors': 5, 'radio, waiting': 2, 'radio, sending a 1': 12 };
const WAKE = 16384; // the crystal needs this many cycles to start again after deep sleep

export class Node extends AVR {
  // wdtError 0.08 means that the watchdog's own clock runs 8 % slow. Real ones are off by up to 10 % and change with temperature.
  constructor(hex, { wdtError = 0.08, soil = () => 512, ntc = () => 540, volts = () => 2.95 } = {}) {
    super(hex, { hz: HZ }); this.off = 0; this.wdtError = wdtError; this.wdtAt = Infinity; this.plan(); this.wdFlag = false; this.wdOpen = -99; this.bodOff = -99; this.resets = 0; this.wakes = 0;
    this.mAs = Object.fromEntries(Object.keys(MA).map((k) => [k, 0])); this.on = {}; this.since = {}; this.edges = []; this.led = []; this.railOn = null; this.radioOn = null; this.muxAt = 0; this.setPin(2, 2, 1);
    this.onPin = (p, l, ch, t) => { t += this.off; if (p === 2 && ch & 0x80) { this.load('sensors', l & 0x80, t); this.railOn = l & 0x80 ? t : null; }
      if (p === 2 && ch & 0x10) this.edges.push([t, l & 0x10 ? 1 : 0]); if (p === 0 && ch & 1) { this.load('radio, waiting', l & 1, t); this.radioOn = l & 1 ? t : null; this.edges.push([t, 'power', l & 1]); }
      this.load('radio, sending a 1', this.level[2] & 0x10 && this.level[0] & 1, t); if (p === 0 && ch & 0x20) { this.load('status LED', l & 0x20, t); this.led.push([t, l & 0x20 ? 1 : 0]); } };
    this.adc = (ch) => { const t = this.now(), on = this.railOn === null ? 0 : 1 - Math.exp(-(t - this.railOn) / HZ / 0.006); // the sensors need a moment after power on
      if (ch === 0) return Math.round(soil(t / HZ) * on); if (ch === 1) return Math.round(ntc(t / HZ) * on); if (ch === 14) return Math.min(1023, Math.round(1023 * 1.1 / volts(t / HZ) * (1 - Math.exp(-(t - this.muxAt) / HZ / 0.0002)))); return 0; };
    this.onSleep = () => { const m = (this.d[0x53] >> 1) & 7; this.deep = m >= 2; };
  }
  now() { return this.cyc + this.off; }
  load(k, on, t = this.now()) { on = !!on; if (on === !!this.on[k]) return; if (this.on[k]) this.mAs[k] += MA[k] * (t - this.since[k]) / HZ; this.on[k] = on; this.since[k] = t; }
  flush() { const t = this.now(); for (const k in this.on) if (this.on[k]) { this.mAs[k] += MA[k] * (t - this.since[k]) / HZ; this.since[k] = t; } }
  wdtStart() { const v = this.d[0x60], p = (v & 7) | (v & 0x20 ? 8 : 0), on = v & 0x48; this.load('watchdog timer', on); this.wdtAt = on ? this.now() + (2048 * 2 ** Math.min(p, 9)) / 128000 * (1 + this.wdtError) * HZ : Infinity; this.plan(); }
  plan() { super.plan(); this.next = Math.min(this.next, this.wdtAt - this.off); }
  events() { super.events(); if (this.now() >= this.wdtAt) this.bark(); }
  wr(a, v) {
    if (a === 0x60) { const old = this.d[0x60], open = this.cyc - this.wdOpen <= 4; if (v & 0x80) this.wdFlag = false; if ((v & 0x18) === 0x18) { this.wdOpen = this.cyc; this.d[0x60] = (old & 0x2f) | (v & 0x40) | 8; } else this.d[0x60] = open ? v & 0x6f : (old & 0x2f) | (v & 0x40) | (old & 8);
      if ((this.d[0x60] ^ old) & 0x6f) this.wdtStart(); this.pend = true; return; }
    if (a === 0x55 && v & 0x40) { this.bodOff = this.cyc; v &= ~0x60; }
    if (a === 0x7a) this.load('analog converter', v & 0x80); if (a === 0x7c && (v & 15) !== (this.d[0x7c] & 15)) this.muxAt = this.now(); if (a === 0x7a && v & 0x80 && !(this.d[0x7a] & 0x80)) this.muxAt = this.now();
    super.wr(a, v);
  }
  irq() {
    const d = this.d; for (let i = 0; i < 2; i++) if (d[0x3d] & (1 << i) && !((d[0x69] >> (2 * i)) & 3) && !(this.level[2] & (4 << i))) d[0x3c] |= 1 << i;
    if (this.wdFlag && d[0x60] & 0x40 && !(d[0x3c] & d[0x3d]) && !(d[0x3b] & d[0x68])) { this.wdFlag = false; if (d[0x60] & 8) d[0x60] &= ~0x40; this.push(this.pc); this.sreg &= ~128; this.pc = 12; this.cyc += 4; this.sleeping = false; return; }
    super.irq(); if (this.wdFlag) this.pend = true;
  }
  bark() { const v = this.d[0x60]; if (v & 0x40) { this.wdFlag = true; this.pend = true; } else if (v & 8) { this.resets++; this.pc = 0; this.sreg = 0; this.sleeping = this.deep = false; this.d.fill(0, 0x20, 0x100); this.d[0xc0] = 0x20; this.wdtAt = Infinity; this.port(0); this.port(1); this.port(2); return; } this.wdtStart(); }
  to(seconds) { // runs until this moment, in seconds of real time
    const until = seconds * HZ; const wdr = this.flash.includes(0x95a8); if (wdr) this.onInstr = (p) => { if (this.flash[p] === 0x95a8 && this.wdtAt < Infinity) this.wdtStart(); };
    while (this.now() < until) {
      if (this.sleeping && this.deep) {
        if (this.pend && this.sreg & 128) { this.irqDelay = 0; this.irq(); if (!this.sleeping) { this.deep = false; this.wakes++; this.off += WAKE; this.mAs['chip in idle sleep'] += MA['chip in idle sleep'] * WAKE / HZ; continue; } }
        const t = Math.max(this.now(), Math.min(until, this.wdtAt)), s = (t - this.now()) / HZ; this.mAs['chip in deep sleep'] += s * MA['chip in deep sleep']; if (this.cyc - this.bodOff > 6) this.mAs['brown-out detector in deep sleep'] += s * MA['brown-out detector in deep sleep']; this.off += t - this.now();
      } else { this.deep = false; const c0 = this.cyc, i0 = this.idle; this.run(Math.min(until, this.wdtAt) - this.off); const idle = this.idle - i0; this.mAs['chip in idle sleep'] += MA['chip in idle sleep'] * idle / HZ; this.mAs['chip running'] += MA['chip running'] * (this.cyc - c0 - idle) / HZ; }
      if (this.now() >= this.wdtAt) this.bark();
    }
    this.flush();
  }
  messages() { // what a receiver hears: it needs the four 0xAA bytes, 1200 bits per second and a transmitter that had power for 5 ms
    const E = this.edges.filter((e) => e.length === 2), P = this.edges.filter((e) => e.length === 3), bit = HZ / 1200, out = []; const at = (() => { let i = 0; return (t) => { while (i > 0 && E[i - 1] && E[i - 1][0] > t) i--; while (i < E.length && E[i][0] <= t) i++; return i ? E[i - 1][1] : 0; }; })();
    const powered = (t) => { let on = null; for (const p of P) { if (p[0] > t) break; on = p[2] ? p[0] : null; } return on !== null && t - on >= HZ * 0.005; };
    for (let i = 0; i < E.length; i++) { if (!E[i][1]) continue; let t = E[i][0], bytes = [], start = t, ok = true; for (;;) { let b = 0; for (let k = 0; k < 8; k++) b |= at(t + bit * (k + 1.5)) << k; if (at(t + bit * 9.5)) { ok = false; break; } bytes.push(b); let j = i; while (j < E.length && E[j][0] < t + bit * 9.5) j++; i = j; if (b === 10 && bytes.length > 4) { i--; break; } if (j >= E.length || !E[j][1] || E[j][0] - t > bit * 14) { i--; break; } t = E[j][0]; }
      if (ok && bytes.length > 5 && bytes.slice(0, 4).every((b) => b === 0xaa) && bytes.at(-1) === 10 && powered(start)) out.push({ at: start / HZ, text: String.fromCharCode(...bytes.slice(4, -1)) }); else out.push({ at: start / HZ, text: null }); }
    return out;
  }
  report(seconds) { const all = Object.values(this.mAs).reduce((a, b) => a + b, 0) / seconds; return { averageMilliamps: all, days: 2500 / all / 24, parts: Object.fromEntries(Object.entries(this.mAs).map(([k, v]) => [k, v / seconds])) }; }
}
