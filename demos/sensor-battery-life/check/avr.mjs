// Cycle-counted ATmega328P simulator, used to check compiled firmware. Runs in Node and in a browser.
// Core: AVRe+ instruction set with datasheet cycle counts. Peripherals: ports, timers 0-2, USART0, SPI master, TWI master,
// ADC, INT0/1, pin change, input capture, EEPROM. Not modelled: watchdog, analog comparator, bootloader writes, TWI/SPI slave.
const C = 1, Z = 2, N = 4, V = 8, S = 16, H = 32, T = 64, I = 128;
const FLASH = 0x4000, RAMEND = 0x8ff;
const PINB = 0x23, DDRB = 0x24, PORTB = 0x25;
const DIV01 = [0, 1, 8, 64, 256, 1024, 0, 0], DIV2 = [0, 1, 8, 32, 64, 128, 256, 1024];

export function parseHex(text) {
  const bytes = new Uint8Array(FLASH * 2).fill(255); let base = 0, end = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line[0] !== ':') continue;
    const b = line.slice(1).match(/../g).map((h) => parseInt(h, 16));
    if (b.reduce((a, x) => a + x, 0) & 255) throw new Error('hex checksum');
    const addr = base + b[1] * 256 + b[2];
    if (b[3] === 0) for (let i = 0; i < b[0]; i++) { bytes[addr + i] = b[4 + i]; end = Math.max(end, addr + i + 1); }
    else if (b[3] === 2) base = (b[4] * 256 + b[5]) * 16;
    else if (b[3] === 4) base = (b[4] * 256 + b[5]) * 65536;
  }
  const w = new Uint16Array(FLASH); for (let i = 0; i < FLASH; i++) w[i] = bytes[2 * i] | (bytes[2 * i + 1] << 8);
  return { words: w, size: end };
}

export class AVR {
  constructor(hexText, { hz = 16e6, ramEnd = RAMEND } = {}) {
    this.ramEnd = ramEnd;
    const { words, size } = parseHex(hexText);
    this.flash = words; this.progSize = size; this.hz = hz;
    this.d = new Uint8Array(Math.max(0x900, ramEnd + 1)); this.pc = 0; this.cyc = 0; this.sreg = 0; this.sp = RAMEND;
    this.minSp = this.sp = ramEnd; this.irqDelay = 0; this.sleeping = false; this.deep = false; this.idle = 0; this.next = Infinity; this.pend = false;
    this.ext = new Uint8Array(3); this.extDrive = new Uint8Array(3); // level and "driven from outside" per port B,C,D
    this.level = new Uint8Array(3);
    this.onPin = null; this.onSerial = null; this.onSpi = null; this.adc = () => 0; this.twiDev = new Map(); this.onInstr = null;
    this.serial = []; this.eeprom = new Uint8Array(1024).fill(255);
    this.uart = { shiftEnd: 0, busy: false, buf: -1, rxq: [], rxAt: 0, rx: [] };
    this.spi = { at: 0, busy: false, out: 0, armed: false };
    this.twi = { at: 0, op: null, dev: null, mode: 0 };
    this.adcAt = 0; this.adcFirst = true; this.eeAt = 0;
    this.t = [this.mkTimer(0), this.mkTimer(1), this.mkTimer(2)];
    this.d[0xc0] = 0x20; this.d[0xf8] = 0xf8; this.d[0xc2] = 6; this.d[0xb9] = 0xf8; this.d[0xbb] = 0xff;
    this.dec = new Uint8Array(FLASH); this.a = new Uint16Array(FLASH); this.b = new Uint16Array(FLASH);
    for (let i = 0; i < FLASH; i++) this.decode(i);
  }
  mkTimer(n) {
    return n === 1
      ? { n, bits: 16, A: 0x80, B: 0x81, tifr: 0x36, timsk: 0x6f, cnt: 0, last: 0, div: 0, mode: 0, top: 0xffff, ocA: 0, ocB: 0, down: false, pinA: [0, 1], pinB: [0, 2], lvA: 0, lvB: 0 }
      : n === 0
        ? { n, bits: 8, A: 0x44, B: 0x45, tifr: 0x35, timsk: 0x6e, cnt: 0, last: 0, div: 0, mode: 0, top: 255, ocA: 0, ocB: 0, down: false, pinA: [2, 6], pinB: [2, 5], lvA: 0, lvB: 0 }
        : { n, bits: 8, A: 0xb0, B: 0xb1, tifr: 0x37, timsk: 0x70, cnt: 0, last: 0, div: 0, mode: 0, top: 255, ocA: 0, ocB: 0, down: false, pinA: [0, 3], pinB: [2, 3], lvA: 0, lvB: 0 };
  }
  // ---- decoding -------------------------------------------------------------------------------------------------
  decode(p) {
    const w = this.flash[p], d = (w >> 4) & 31, r = (w & 15) | ((w >> 5) & 16), set = (o, a = 0, b = 0) => { this.dec[p] = o; this.a[p] = a; this.b[p] = b; };
    const dh = 16 + ((w >> 4) & 15), K = (w & 15) | ((w >> 4) & 0xf0), q = (w & 7) | ((w >> 7) & 0x18) | ((w >> 8) & 0x20);
    const hi = w >> 12;
    if (w === 0) return set(1);
    if (hi === 0) {
      const k = (w >> 8) & 15;
      if (k === 1) return set(2, ((w >> 4) & 15) * 2, (w & 15) * 2);
      if (k === 2) return set(3, dh, 16 + (w & 15));
      if (k === 3) return set(4 + (((w >> 7) & 1) << 1 | ((w >> 3) & 1)), 16 + ((w >> 4) & 7), 16 + (w & 7));
      return set([0, 8, 9, 10][k >> 2], d, r); // CPC SBC ADD
    }
    if (hi === 1) return set([11, 12, 13, 14][(w >> 10) & 3], d, r); // CPSE CP SUB ADC
    if (hi === 2) return set([15, 16, 17, 18][(w >> 10) & 3], d, r); // AND EOR OR MOV
    if (hi === 3) return set(19, dh, K); // CPI
    if (hi === 4) return set(20, dh, K); // SBCI
    if (hi === 5) return set(21, dh, K); // SUBI
    if (hi === 6) return set(22, dh, K); // ORI
    if (hi === 7) return set(23, dh, K); // ANDI
    if (hi === 8 || hi === 10) return set((w & 0x200 ? 26 : 24) + (w & 8 ? 1 : 0), d, q); // LDDZ LDDY STDZ STDY
    if (hi === 9) {
      const k = (w >> 9) & 7;
      if (k === 0) { // loads
        const m = { 0: 28, 1: 29, 2: 30, 4: 31, 5: 32, 9: 33, 10: 34, 12: 35, 13: 36, 14: 37, 15: 38 }[w & 15];
        return m ? set(m, d, this.flash[(p + 1) & 0x3fff]) : set(0);
      }
      if (k === 1) {
        const m = { 0: 39, 1: 40, 2: 41, 9: 42, 10: 43, 12: 44, 13: 45, 14: 46, 15: 47 }[w & 15];
        return m ? set(m, d, this.flash[(p + 1) & 0x3fff]) : set(0);
      }
      if (k === 2) {
        const m = { 0: 48, 1: 49, 2: 50, 3: 51, 5: 52, 6: 53, 7: 54, 10: 55 }[w & 15];
        if (m) return set(m, d);
        if ((w & 0xff8f) === 0x9408) return set(56, 1 << ((w >> 4) & 7));
        if ((w & 0xff8f) === 0x9488) return set(57, 1 << ((w >> 4) & 7));
        if (w === 0x9508) return set(58); if (w === 0x9518) return set(59); if (w === 0x9588) return set(60);
        if (w === 0x95a8 || w === 0x9598) return set(1);
        if (w === 0x95c8) return set(31, 0);
        if (w === 0x9409) return set(62); if (w === 0x9509) return set(63);
        if ((w & 0xfe0e) === 0x940c) return set(64, this.flash[(p + 1) & 0x3fff]);
        if ((w & 0xfe0e) === 0x940e) return set(65, this.flash[(p + 1) & 0x3fff]);
        return set(0);
      }
      if (k === 3) return set(w & 0x100 ? 67 : 66, 24 + ((w >> 3) & 6), (w & 15) | ((w >> 2) & 0x30));
      if (k === 4 || k === 5) return set(68 + ((w >> 8) & 3), 0x20 + ((w >> 3) & 31), 1 << (w & 7)); // CBI SBIC SBI SBIS
      return set(72, d, r); // MUL
    }
    if (hi === 11) return set(w & 0x800 ? 74 : 73, d, 0x20 + ((w & 15) | ((w >> 5) & 0x30)));
    if (hi === 12) return set(75, (p + 1 + (((w & 0xfff) << 20) >> 20)) & 0x3fff);
    if (hi === 13) return set(76, (p + 1 + (((w & 0xfff) << 20) >> 20)) & 0x3fff);
    if (hi === 14) return set(77, dh, K);
    const k7 = (((w >> 3) & 127) << 25) >> 25, m = 1 << (w & 7);
    if ((w & 0xc00) === 0) return set(78, (p + 1 + k7) & 0x3fff, m);
    if ((w & 0xc00) === 0x400) return set(79, (p + 1 + k7) & 0x3fff, m);
    return set([80, 81, 82, 83][(w >> 9) & 3], d, m); // BLD BST SBRC SBRS
  }
  // ---- data space -----------------------------------------------------------------------------------------------
  rd(a) {
    if (a < 0x20 || a > 0xff) return this.d[a];
    switch (a) {
      case 0x23: case 0x26: case 0x29: return this.level[(a - 0x23) / 3];
      case 0x5d: return this.sp & 255; case 0x5e: return this.sp >> 8; case 0x5f: return this.sreg;
      case 0x46: this.sync(this.t[0]); return this.t[0].cnt;
      case 0xb2: this.sync(this.t[2]); return this.t[2].cnt;
      case 0x84: this.sync(this.t[1]); this.tmp = this.t[1].cnt >> 8; return this.t[1].cnt & 255;
      case 0x86: this.tmp = this.d[0x87]; return this.d[0x86];
      case 0x85: case 0x87: return this.tmp;
      case 0x35: case 0x36: case 0x37: this.syncAll(); return this.d[a];
      case 0xc6: { const v = this.uart.rx.length ? this.uart.rx.shift() : 0; if (!this.uart.rx.length) this.d[0xc0] &= ~0x80; return v; }
      case 0x4d: this.spi.armed = !!(this.d[0x4d] & 0x80); return this.d[0x4d];
      case 0x4e: if (this.spi.armed) { this.d[0x4d] &= 0x7f; this.spi.armed = false; } return this.d[0x4e];
    }
    return this.d[a];
  }
  wr(a, v) {
    if (a < 0x20 || a > 0xff) { if (a > this.ramEnd) throw new Error('write outside RAM at ' + a.toString(16)); this.d[a] = v; return; }
    const d = this.d;
    switch (a) {
      case 0x23: case 0x26: case 0x29: d[a + 2] ^= v; this.port((a - 0x23) / 3); return;
      case 0x24: case 0x25: case 0x27: case 0x28: case 0x2a: case 0x2b: d[a] = v; this.port(((a - 0x23) / 3) | 0); return;
      case 0x5d: this.sp = (this.sp & 0xff00) | v; return; case 0x5e: this.sp = (this.sp & 255) | (v << 8); return;
      case 0x5f: if (v & I && !(this.sreg & I)) this.irqDelay = 1; this.sreg = v; if (v & I) this.pend = true; return;
      case 0x35: case 0x36: case 0x37: this.syncAll(); d[a] &= ~v; this.pend = true; return;
      case 0x3b: case 0x3c: d[a] &= ~v; return;
      case 0x44: case 0x45: this.timer(0, a, v); return; case 0x80: case 0x81: this.timer(1, a, v); return; case 0xb0: case 0xb1: this.timer(2, a, v); return;
      case 0x46: this.sync(this.t[0]); this.t[0].cnt = v; this.plan(); return;
      case 0xb2: this.sync(this.t[2]); this.t[2].cnt = v; this.plan(); return;
      case 0x47: case 0x48: this.oc(0, a - 0x47, v); return; case 0xb3: case 0xb4: this.oc(2, a - 0xb3, v); return;
      case 0x85: case 0x87: case 0x89: case 0x8b: this.tmp = v; return;
      case 0x84: this.sync(this.t[1]); this.t[1].cnt = (this.tmp << 8) | v; this.plan(); return;
      case 0x86: this.sync(this.t[1]); d[0x86] = v; d[0x87] = this.tmp; this.setup(this.t[1]); this.plan(); return;
      case 0x88: this.oc(1, 0, (this.tmp << 8) | v); return; case 0x8a: this.oc(1, 1, (this.tmp << 8) | v); return;
      case 0x6e: case 0x6f: case 0x70: case 0x68: case 0x3d: this.syncAll(); d[a] = v; this.pend = true; this.plan(); return;
      case 0xc6: { const u = this.uart; if (!(d[0xc1] & 8)) return; d[0xc0] &= ~0x40;
        if (!u.busy) { u.busy = true; u.byte = v; u.shiftEnd = this.cyc + this.uartBits(); } else { u.buf = v; d[0xc0] &= ~0x20; } this.plan(); return; }
      case 0xc0: d[a] = (d[a] & 0xfc) | (v & 3); if (v & 0x40) d[a] &= ~0x40; return;
      case 0xc1: d[a] = v; this.pend = true; return;
      case 0x4e: if (!(d[0x4c] & 0x40)) return; d[0x4d] &= 0x7f; this.spi.out = v; this.spi.busy = true;
        this.spi.at = this.cyc + 8 * [4, 16, 64, 128][d[0x4c] & 3] / (d[0x4d] & 1 ? 2 : 1) + 1; this.plan(); return;
      case 0x4d: d[a] = (d[a] & 0xfe) | (v & 1); return; case 0x4c: d[a] = v; this.pend = true; return;
      case 0xbc: this.twiCtl(v); return; case 0xb9: d[a] = (d[a] & 0xf8) | (v & 3); return;
      case 0x7a: { const start = v & 0x40; let n = (d[a] & 0x10) & ~(v & 0x10); d[a] = (v & 0xef) | n;
        if (start && !this.adcAt) { const div = [2, 2, 4, 8, 16, 32, 64, 128][v & 7]; this.adcAt = this.cyc + (this.adcFirst ? 25 : 13) * div; this.adcFirst = false; this.adcCh = d[0x7c] & 15; }
        if (!(v & 0x80)) { this.adcAt = 0; this.adcFirst = true; d[a] &= ~0x40; } this.pend = true; this.plan(); return; }
      case 0x3f: { if (v & 1) d[0x40] = this.eeprom[(d[0x41] | (d[0x42] << 8)) & 1023];
        if (v & 2 && this.eeArmed > this.cyc - 6) { this.eeprom[(d[0x41] | (d[0x42] << 8)) & 1023] = d[0x40]; this.eeAt = this.cyc + Math.round(0.0034 * this.hz); d[a] = (v & 0x3c) | 2; this.plan(); return; }
        if (v & 4) this.eeArmed = this.cyc; d[a] = (v & 0x3c) | (this.eeAt ? 2 : 0); this.pend = true; return; }
    }
    d[a] = v;
  }
  uartBits() { const d = this.d; return 10 * ((d[0xc4] | (d[0xc5] << 8)) + 1) * (d[0xc0] & 2 ? 8 : 16); }
  // ---- pins -----------------------------------------------------------------------------------------------------
  port(p, why) {
    const b = PINB + p * 3, ddr = this.d[b + 1], port = this.d[b + 2];
    let out = port;
    for (const t of this.t) for (const [pin, lv, com] of [[t.pinA, t.lvA, t.comA], [t.pinB, t.lvB, t.comB]])
      if (com && pin[0] === p) out = (out & ~(1 << pin[1])) | (lv << pin[1]);
    const inp = (this.extDrive[p] & this.ext[p]) | (~this.extDrive[p] & port); // an undriven input reads its pull-up
    const lv = ((ddr & out) | (~ddr & inp)) & 255, old = this.level[p];
    if (lv === old) return;
    this.level[p] = lv; const ch = lv ^ old;
    const pcm = this.d[0x6b + p]; if (ch & pcm) { this.d[0x3b] |= 1 << p; this.pend = true; }
    if (p === 2) for (let i = 0; i < 2; i++) if (ch & (4 << i)) { const m = (this.d[0x69] >> (2 * i)) & 3, up = lv & (4 << i); if (m === 1 || (m === 2 && !up) || (m === 3 && up)) { this.d[0x3c] |= 1 << i; this.pend = true; } }
    if (p === 0 && ch & 1) { const up = lv & 1; if (!!(this.d[0x81] & 0x40) === !!up) { this.sync(this.t[1]); this.d[0x86] = this.t[1].cnt & 255; this.d[0x87] = this.t[1].cnt >> 8; this.d[0x36] |= 0x20; this.pend = true; } }
    if (this.onPin) this.onPin(p, lv, ch, this.cyc);
  }
  /** Drive a pin from outside: port 0=B 1=C 2=D; level 0/1, or null to let go. */
  setPin(p, bit, v) { const m = 1 << bit; if (v === null) this.extDrive[p] &= ~m; else { this.extDrive[p] |= m; if (v) this.ext[p] |= m; else this.ext[p] &= ~m; } this.port(p); }
  // ---- timers ---------------------------------------------------------------------------------------------------
  timer(n, a, v) { const t = this.t[n]; this.sync(t); this.d[a] = v; this.setup(t); if (n < 1 ? a === 0x45 : 0) this.force(t, v); this.port(t.pinA[0]); if (t.pinB[0] !== t.pinA[0]) this.port(t.pinB[0]); this.plan(); }
  force() {}
  setup(t) {
    const A = this.d[t.A], B = this.d[t.B], div = (t.n === 2 ? DIV2 : DIV01)[B & 7];
    if (div !== t.div) { t.div = div; t.last = div ? this.cyc - (this.cyc % div) : this.cyc; }
    let kind, top, buf;
    if (t.n === 1) {
      const w = (A & 3) | ((B >> 1) & 12), icr = this.d[0x86] | (this.d[0x87] << 8);
      kind = [0, 2, 2, 2, 0, 1, 1, 1, 2, 2, 2, 2, 0, 0, 1, 1][w];
      top = [0xffff, 0xff, 0x1ff, 0x3ff, -1, 0xff, 0x1ff, 0x3ff, icr, -1, icr, -1, icr, 0xffff, icr, -1][w]; t.icrTop = w === 8 || w === 10 || w === 12 || w === 14;
    } else { const w = (A & 3) | ((B >> 1) & 4); kind = [0, 2, 0, 1, 0, 2, 0, 1][w]; top = [255, 255, -1, 255, 255, -1, 255, -1][w]; }
    t.kind = kind; t.topA = top === -1; t.fix = top; t.comA = A >> 6; t.comB = (A >> 4) & 3;
    if (!kind) { t.ocA = this.ocr(t, 0); t.ocB = this.ocr(t, 1); t.down = false; }
  }
  ocr(t, i) { const d = this.d; return t.n === 1 ? d[0x88 + 2 * i] | (d[0x89 + 2 * i] << 8) : t.n === 0 ? d[0x47 + i] : d[0xb3 + i]; }
  oc(n, i, v) {
    const t = this.t[n]; this.sync(t);
    if (n === 1) { this.d[0x88 + 2 * i] = v & 255; this.d[0x89 + 2 * i] = v >> 8; } else this.d[(n ? 0xb3 : 0x47) + i] = v;
    if (!t.kind) { if (i) t.ocB = v; else t.ocA = v; } this.plan();
  }
  latch(t) { t.ocA = this.ocr(t, 0); t.ocB = this.ocr(t, 1); }
  sync(t) {
    if (!t.div) { t.last = this.cyc; return; }
    let ticks = Math.floor((this.cyc - t.last) / t.div); if (ticks <= 0) return; t.last += ticks * t.div;
    while (ticks > 0) {
      const top = t.topA ? t.ocA : t.fix, max = t.bits === 16 ? 0xffff : 255, c = t.cnt;
      if (t.kind < 2) {
        // jump to the next count at which something happens
        let goal = max; for (const x of [t.ocA, t.ocB, top]) if (x >= c && x < goal) goal = x;
        const step = goal - c; if (step >= ticks) { t.cnt = c + ticks; return; }
        t.cnt = goal; ticks -= step + 1; this.match(t, goal, false);
        if (goal === top || goal === max) {
          t.cnt = 0; if (goal === max || (t.kind === 1 && goal === top)) this.d[t.tifr] |= 1; if (t.icrTop && goal === top) this.d[t.tifr] |= 0x20;
          if (t.kind === 1) { this.latch(t); if (t.comA > 1) this.setOc(t, 0, t.comA === 2 ? 1 : 0); if (t.comB > 1) this.setOc(t, 1, t.comB === 2 ? 1 : 0); }
        } else t.cnt = goal + 1;
        this.pend = true;
      } else { // phase correct: one tick at a time
        if (c === t.ocA || c === t.ocB) this.match(t, c, t.down);
        if (!t.down) { if (c >= top) { t.down = true; this.latch(t); t.cnt = Math.max(0, c - 1); } else t.cnt = c + 1; }
        else if (c === 0) { t.down = false; this.d[t.tifr] |= 1; this.pend = true; t.cnt = 1; } else t.cnt = c - 1;
        ticks--;
      }
    }
  }
  setOc(t, i, v) { if (i) t.lvB = v; else t.lvA = v; this.port((i ? t.pinB : t.pinA)[0]); }
  match(t, c, down) {
    for (let i = 0; i < 2; i++) {
      if (c !== (i ? t.ocB : t.ocA)) continue;
      this.d[t.tifr] |= 2 << i; this.pend = true; const com = i ? t.comB : t.comA; if (!com) continue;
      if (com === 1) { if (t.kind === 0 || !i) this.setOc(t, i, (i ? t.lvB : t.lvA) ^ 1); }
      else if (t.kind === 2) this.setOc(t, i, (com === 2) === down ? 1 : 0);
      else this.setOc(t, i, com === 2 ? 0 : 1);
    }
  }
  syncAll() { this.sync(this.t[0]); this.sync(this.t[1]); this.sync(this.t[2]); }
  /** Level of time a PWM pin is high, 0..1, from its timer registers; null when the pin is not under timer control. */
  duty(p, bit) {
    for (const t of this.t) for (let i = 0; i < 2; i++) { const pin = i ? t.pinB : t.pinA, com = i ? t.comB : t.comA; if (pin[0] !== p || pin[1] !== bit || com < 2 || !t.div) continue;
      const top = t.topA ? t.ocA : t.fix, o = this.ocr(t, i); let x = t.kind === 2 ? o / top : (o + 1) / (top + 1); x = Math.min(1, x); return com === 2 ? x : 1 - x; }
    return null;
  }
  // ---- when does something happen next ----------------------------------------------------------------------------
  plan() {
    let n = Infinity;
    for (const t of this.t) if (t.div) {
      const top = t.topA ? t.ocA : t.fix, max = t.bits === 16 ? 0xffff : 255; let k;
      const pins = t.comA || t.comB, mask = this.d[t.timsk] & 0x27;
      if (!pins && !mask) continue;
      if (t.kind < 2) { let g = max; for (const x of [t.ocA, t.ocB, top]) if (x >= t.cnt && x < g) g = x; k = g - t.cnt + 1; }
      else k = pins ? 1 : Math.max(1, Math.min(...[t.ocA, t.ocB, 0, top].map((x) => (t.down ? (x <= t.cnt ? t.cnt - x + 1 : 1e9) : (x >= t.cnt ? x - t.cnt + 1 : 1e9)))));
      n = Math.min(n, t.last + k * t.div);
    }
    const u = this.uart; if (u.busy) n = Math.min(n, u.shiftEnd); if (u.rxq.length) n = Math.min(n, u.rxAt);
    if (this.spi.busy) n = Math.min(n, this.spi.at); if (this.twi.op) n = Math.min(n, this.twi.at);
    if (this.adcAt) n = Math.min(n, this.adcAt); if (this.eeAt) n = Math.min(n, this.eeAt);
    this.next = n;
  }
  events() {
    const d = this.d, u = this.uart; this.syncAll();
    if (u.busy && this.cyc >= u.shiftEnd) {
      this.serial.push(u.byte); if (this.onSerial) this.onSerial(u.byte, u.shiftEnd);
      if (u.buf >= 0) { u.byte = u.buf; u.buf = -1; u.shiftEnd += this.uartBits(); d[0xc0] |= 0x20; } else { u.busy = false; d[0xc0] |= 0x60; } this.pend = true;
    }
    if (u.rxq.length && this.cyc >= u.rxAt) { if (d[0xc1] & 0x10) { if (u.rx.length < 2) { u.rx.push(u.rxq.shift()); } else { u.rxq.shift(); d[0xc0] |= 8; u.lost = (u.lost || 0) + 1; } d[0xc0] |= 0x80; this.pend = true; } else u.rxq.shift(); u.rxAt += this.uartBits(); }
    if (this.spi.busy && this.cyc >= this.spi.at) { this.spi.busy = false; const r = this.onSpi ? this.onSpi(this.spi.out, this.cyc) : 255; d[0x4e] = r === undefined ? 255 : r; d[0x4d] |= 0x80; this.pend = true; }
    if (this.twi.op && this.cyc >= this.twi.at) { const f = this.twi.op; this.twi.op = null; f(); }
    if (this.adcAt && this.cyc >= this.adcAt) { let v = this.adc(this.adcCh, this.cyc) & 1023; if (d[0x7c] & 0x20) v <<= 6; d[0x78] = v & 255; d[0x79] = v >> 8; d[0x7a] |= 0x10;
      if (d[0x7a] & 0x20 && !(d[0x7b] & 7)) { this.adcAt = this.cyc + 13 * [2, 2, 4, 8, 16, 32, 64, 128][d[0x7a] & 7]; this.adcCh = d[0x7c] & 15; } else { this.adcAt = 0; d[0x7a] &= ~0x40; } this.pend = true; }
    if (this.eeAt && this.cyc >= this.eeAt) { this.eeAt = 0; d[0x3f] &= ~2; this.pend = true; }
    this.plan();
  }
  /** Queue bytes to arrive on RX at the configured baud rate. */
  send(bytes) { const u = this.uart; if (typeof bytes === 'string') bytes = [...bytes].map((c) => c.charCodeAt(0)); if (!u.rxq.length) u.rxAt = this.cyc + this.uartBits(); u.rxq.push(...bytes); this.plan(); }
  // ---- two-wire interface -----------------------------------------------------------------------------------------
  twiCtl(v) {
    const d = this.d, tw = this.twi, was = d[0xbc]; d[0xbc] = (v & 0x7f) | ((v & 0x80) ? 0 : was & 0x80); if (!(v & 4)) { d[0xbc] = v & 0x7f; return; } if (!(v & 0x80)) { this.pend = true; return; }
    const bit = 16 + 2 * d[0xb8] * [1, 4, 16, 64][d[0xb9] & 3], done = (st) => { d[0xb9] = (d[0xb9] & 7) | st; d[0xbc] |= 0x80; this.pend = true; };
    if (v & 0x10) { if (tw.dev?.stop) tw.dev.stop(); tw.dev = null; tw.mode = 0; d[0xb9] = (d[0xb9] & 7) | 0xf8; d[0xbc] &= ~0x10; if (!(v & 0x20)) return; }
    if (v & 0x20) { const rep = tw.mode !== 0; tw.at = this.cyc + bit; tw.op = () => { tw.mode = 1; done(rep ? 0x10 : 0x08); }; }
    else if (tw.mode === 1) { const x = d[0xbb]; tw.at = this.cyc + 9 * bit; tw.op = () => { tw.dev = this.twiDev.get(x >> 1) || null; if (tw.dev?.start) tw.dev.start(x & 1); tw.mode = x & 1 ? 3 : 2; done(x & 1 ? (tw.dev ? 0x40 : 0x48) : (tw.dev ? 0x18 : 0x20)); }; }
    else if (tw.mode === 2) { const x = d[0xbb]; tw.at = this.cyc + 9 * bit; tw.op = () => { if (tw.dev) tw.dev.write(x, this.cyc); done(tw.dev ? 0x28 : 0x30); }; }
    else if (tw.mode === 3) { tw.at = this.cyc + 9 * bit; tw.op = () => { d[0xbb] = tw.dev ? tw.dev.read() : 255; done(v & 0x40 ? 0x50 : 0x58); }; }
    this.plan();
  }
  // ---- interrupts -------------------------------------------------------------------------------------------------
  irq() {
    const d = this.d; let vec = 0, clr = null; const f0 = d[0x35] & d[0x6e], f1 = d[0x36] & d[0x6f], f2 = d[0x37] & d[0x70], u = d[0xc0] & d[0xc1], ei = d[0x3c] & d[0x3d], pc = d[0x3b] & d[0x68];
    if (ei & 1) (vec = 1), (clr = [0x3c, 1]); else if (ei & 2) (vec = 2), (clr = [0x3c, 2]);
    else if (pc) { const b = pc & 1 ? 0 : pc & 2 ? 1 : 2; vec = 3 + b; clr = [0x3b, 1 << b]; }
    else if (f2 & 2) (vec = 7), (clr = [0x37, 2]); else if (f2 & 4) (vec = 8), (clr = [0x37, 4]); else if (f2 & 1) (vec = 9), (clr = [0x37, 1]);
    else if (f1 & 0x20) (vec = 10), (clr = [0x36, 0x20]); else if (f1 & 2) (vec = 11), (clr = [0x36, 2]); else if (f1 & 4) (vec = 12), (clr = [0x36, 4]); else if (f1 & 1) (vec = 13), (clr = [0x36, 1]);
    else if (f0 & 2) (vec = 14), (clr = [0x35, 2]); else if (f0 & 4) (vec = 15), (clr = [0x35, 4]); else if (f0 & 1) (vec = 16), (clr = [0x35, 1]);
    else if (d[0x4d] & 0x80 && d[0x4c] & 0x80) (vec = 17), (clr = [0x4d, 0x80]);
    else if (u & 0x80) vec = 18; else if (u & 0x20) vec = 19; else if (u & 0x40) (vec = 20), (clr = [0xc0, 0x40]);
    else if ((d[0x7a] & 0x18) === 0x18) (vec = 21), (clr = [0x7a, 0x10]);
    else if (d[0x3f] & 8 && !(d[0x3f] & 2)) vec = 22;
    else if ((d[0xbc] & 0x81) === 0x81) vec = 24;
    if (!vec) { this.pend = false; return; }
    if (clr) d[clr[0]] &= ~clr[1];
    this.push(this.pc); this.sreg &= ~I; this.pc = vec * 2; this.cyc += 4; this.sleeping = false; if (this.onIrq) this.onIrq(vec, this.cyc);
  }
  push(pc) { this.d[this.sp--] = pc & 255; this.d[this.sp--] = pc >> 8; if (this.sp < this.minSp) this.minSp = this.sp; }
  popPc() { const h = this.d[++this.sp]; return ((h << 8) | this.d[++this.sp]) & 0x3fff; }
  // ---- running ----------------------------------------------------------------------------------------------------
  run(until) {
    const R = this.d, dec = this.dec, A = this.a, B = this.b;
    while (this.cyc < until) {
      if (this.cyc >= this.next) this.events();
      if (this.pend && this.sreg & I) { if (this.irqDelay) this.irqDelay = 0; else this.irq(); }
      if (this.sleeping) { if (this.deep) return; const w = Math.min(until, Math.max(this.cyc + 1, this.next)); this.idle += w - this.cyc; this.cyc = w; continue; }
      const p = this.pc, op = dec[p], a = A[p], b = B[p]; if (this.onInstr) this.onInstr(p, this.cyc);
      let pc = p + 1, cy = 1, x, y, r, s, f;
      switch (op) {
        case 1: break;
        case 2: R[a] = R[b]; R[a + 1] = R[b + 1]; break;
        case 3: r = (((R[a] << 24) >> 24) * ((R[b] << 24) >> 24)) & 0xffff; R[0] = r; R[1] = r >> 8; this.sreg = (this.sreg & ~3) | (r >> 15) | (r ? 0 : Z); cy = 2; break;
        case 4: case 5: case 6: case 7: { x = op >= 6 ? (R[a] << 24) >> 24 : (op === 4 ? (R[a] << 24) >> 24 : R[a]); y = op === 6 ? (R[b] << 24) >> 24 : R[b];
          r = (x * y) & 0xffff; const c = r >> 15; if (op !== 4) r = (r << 1) & 0xffff; R[0] = r; R[1] = r >> 8; this.sreg = (this.sreg & ~3) | c | (r ? 0 : Z); cy = 2; break; }
        case 8: this.sreg = this.sbcf(R[a], R[b], this.sreg & 1, true); break;
        case 9: x = R[a]; y = R[b]; s = this.sreg & 1; R[a] = x - y - s; this.sreg = this.sbcf(x, y, s, true); break;
        case 10: x = R[a]; y = R[b]; r = x + y; R[a] = r; this.sreg = this.addf(x, y, r); break;
        case 14: x = R[a]; y = R[b]; r = x + y + (this.sreg & 1); R[a] = r; this.sreg = this.addf(x, y, r); break;
        case 11: if (R[a] === R[b]) { s = this.two(pc); pc += s; cy += s; } break;
        case 12: this.sreg = this.sbcf(R[a], R[b], 0, false); break;
        case 13: x = R[a]; y = R[b]; R[a] = x - y; this.sreg = this.sbcf(x, y, 0, false); break;
        case 15: this.logic((R[a] &= R[b])); break; case 16: this.logic((R[a] ^= R[b])); break; case 17: this.logic((R[a] |= R[b])); break;
        case 18: R[a] = R[b]; break;
        case 19: this.sreg = this.sbcf(R[a], b, 0, false); break;
        case 20: x = R[a]; s = this.sreg & 1; R[a] = x - b - s; this.sreg = this.sbcf(x, b, s, true); break;
        case 21: x = R[a]; R[a] = x - b; this.sreg = this.sbcf(x, b, 0, false); break;
        case 22: this.logic((R[a] |= b)); break; case 23: this.logic((R[a] &= b)); break;
        case 24: x = (R[30] | (R[31] << 8)) + b; cy = 2; R[a] = this.rd(x); break;
        case 25: x = (R[28] | (R[29] << 8)) + b; cy = 2; R[a] = this.rd(x); break;
        case 26: x = (R[30] | (R[31] << 8)) + b; cy = 2; this.wr(x, R[a]); break;
        case 27: x = (R[28] | (R[29] << 8)) + b; cy = 2; this.wr(x, R[a]); break;
        case 28: pc++; cy = 2; R[a] = this.rd(b); break;
        case 29: x = R[30] | (R[31] << 8); cy = 2; y = this.rd(x); this.w16(30, x + 1); R[a] = y; break;
        case 30: x = ((R[30] | (R[31] << 8)) - 1) & 0xffff; cy = 2; this.w16(30, x); R[a] = this.rd(x); break;
        case 31: x = R[30] | (R[31] << 8); cy = 3; R[a] = this.flash[x >> 1] >> (x & 1 ? 8 : 0); break;
        case 32: x = R[30] | (R[31] << 8); cy = 3; y = this.flash[x >> 1] >> (x & 1 ? 8 : 0); this.w16(30, x + 1); R[a] = y; break;
        case 33: x = R[28] | (R[29] << 8); cy = 2; y = this.rd(x); this.w16(28, x + 1); R[a] = y; break;
        case 34: x = ((R[28] | (R[29] << 8)) - 1) & 0xffff; cy = 2; this.w16(28, x); R[a] = this.rd(x); break;
        case 35: cy = 2; R[a] = this.rd(R[26] | (R[27] << 8)); break;
        case 36: x = R[26] | (R[27] << 8); cy = 2; y = this.rd(x); this.w16(26, x + 1); R[a] = y; break;
        case 37: x = ((R[26] | (R[27] << 8)) - 1) & 0xffff; cy = 2; this.w16(26, x); R[a] = this.rd(x); break;
        case 38: cy = 2; R[a] = R[++this.sp]; break;
        case 39: pc++; cy = 2; this.wr(b, R[a]); break;
        case 40: x = R[30] | (R[31] << 8); cy = 2; this.wr(x, R[a]); this.w16(30, x + 1); break;
        case 41: x = ((R[30] | (R[31] << 8)) - 1) & 0xffff; cy = 2; this.wr(x, R[a]); this.w16(30, x); break;
        case 42: x = R[28] | (R[29] << 8); cy = 2; this.wr(x, R[a]); this.w16(28, x + 1); break;
        case 43: x = ((R[28] | (R[29] << 8)) - 1) & 0xffff; cy = 2; this.wr(x, R[a]); this.w16(28, x); break;
        case 44: cy = 2; this.wr(R[26] | (R[27] << 8), R[a]); break;
        case 45: x = R[26] | (R[27] << 8); cy = 2; this.wr(x, R[a]); this.w16(26, x + 1); break;
        case 46: x = ((R[26] | (R[27] << 8)) - 1) & 0xffff; cy = 2; this.wr(x, R[a]); this.w16(26, x); break;
        case 47: cy = 2; R[this.sp--] = R[a]; if (this.sp < this.minSp) this.minSp = this.sp; if (this.sp < 0x100) throw new Error('stack ran out of RAM'); break;
        case 48: r = R[a] = ~R[a]; r &= 255; this.sreg = (this.sreg & 0xe0) | C | this.nzs(r, 0); break;
        case 49: x = R[a]; r = -x & 255; R[a] = r; this.sreg = (this.sreg & 0xc0) | (r ? C : 0) | ((r | x) & 8 ? H : 0) | this.nzs(r, r === 0x80); break;
        case 50: x = R[a]; R[a] = (x << 4) | (x >> 4); break;
        case 51: r = (R[a] + 1) & 255; R[a] = r; this.sreg = (this.sreg & 0xe1) | this.nzs(r, r === 0x80); break;
        case 55: r = (R[a] - 1) & 255; R[a] = r; this.sreg = (this.sreg & 0xe1) | this.nzs(r, r === 0x7f); break;
        case 52: x = R[a]; r = (x >> 1) | (x & 128); this.shr(a, x, r); break;
        case 53: x = R[a]; this.shr(a, x, x >> 1); break;
        case 54: x = R[a]; this.shr(a, x, (x >> 1) | ((this.sreg & 1) << 7)); break;
        case 56: if (a === I && !(this.sreg & I)) this.irqDelay = 1; this.sreg |= a; if (a === I) this.pend = true; break;
        case 57: this.sreg &= ~a; break;
        case 58: pc = this.popPc(); cy = 4; break;
        case 59: pc = this.popPc(); cy = 4; this.sreg |= I; this.irqDelay = 1; this.pend = true; if (this.onReti) this.onReti(this.cyc + 4); break;
        case 60: if (R[0x53] & 1) { this.sleeping = true; if (this.onSleep) this.onSleep(); } break;
        case 62: pc = R[30] | (R[31] << 8); cy = 2; break;
        case 63: this.push(pc); pc = R[30] | (R[31] << 8); cy = 3; break;
        case 64: pc = a; cy = 3; break;
        case 65: this.push(pc + 1); pc = a; cy = 4; break;
        case 66: x = R[a] | (R[a + 1] << 8); r = (x + b) & 0xffff; this.w16(a, r); this.adiwf(r, ~x & r & 0x8000, ~r & x & 0x8000); cy = 2; break;
        case 67: x = R[a] | (R[a + 1] << 8); r = (x - b) & 0xffff; this.w16(a, r); this.adiwf(r, x & ~r & 0x8000, r & ~x & 0x8000); cy = 2; break;
        case 68: cy = 2; this.bitio(a, b, false); break; case 70: cy = 2; this.bitio(a, b, true); break;
        case 69: if (!(this.rd(a) & b)) { s = this.two(pc); pc += s; cy += s; } break;
        case 71: if (this.rd(a) & b) { s = this.two(pc); pc += s; cy += s; } break;
        case 72: r = R[a] * R[b]; R[0] = r; R[1] = r >> 8; this.sreg = (this.sreg & ~3) | (r >> 15) | (r ? 0 : Z); cy = 2; break;
        case 73: R[a] = this.rd(b); break; case 74: this.wr(b, R[a]); break;
        case 75: pc = a; cy = 2; break;
        case 76: this.push(pc); pc = a; cy = 3; break;
        case 77: R[a] = b; break;
        case 78: if (this.sreg & b) { pc = a; cy = 2; } break; case 79: if (!(this.sreg & b)) { pc = a; cy = 2; } break;
        case 80: if (this.sreg & T) R[a] |= b; else R[a] &= ~b; break;
        case 81: this.sreg = R[a] & b ? this.sreg | T : this.sreg & ~T; break;
        case 82: if (!(R[a] & b)) { s = this.two(pc); pc += s; cy += s; } break;
        case 83: if (R[a] & b) { s = this.two(pc); pc += s; cy += s; } break;
        default: throw new Error('illegal instruction ' + this.flash[p].toString(16) + ' at ' + (p * 2).toString(16));
      }
      this.pc = pc & 0x3fff; this.cyc += cy;
    }
    return this;
  }
  bitio(a, b, on) { if (a === 0x35 || a === 0x36 || a === 0x37 || a === 0x3b || a === 0x3c || a === 0x23 || a === 0x26 || a === 0x29) { if (on) this.wr(a, b); return; } const v = this.d[a]; this.wr(a, on ? v | b : v & ~b); }
  two(pc) { const o = this.dec[pc & 0x3fff]; return o === 28 || o === 39 || o === 64 || o === 65 ? 2 : 1; }
  w16(r, v) { this.d[r] = v; this.d[r + 1] = v >> 8; }
  nzs(r, v) { return (r ? 0 : Z) | (r & 128 ? N : 0) | (v ? V : 0) | (!!(r & 128) !== !!v ? S : 0); }
  logic(r) { this.sreg = (this.sreg & 0xe1) | this.nzs(r & 255, 0); }
  addf(x, y, r) { const q = r & 255; return (this.sreg & 0xc0) | (r > 255 ? C : 0) | (((x & y) | (y & ~q) | (~q & x)) & 8 ? H : 0) | this.nzs(q, (x & y & ~q) | (~x & ~y & q) ? ((x & y & ~q) | (~x & ~y & q)) & 128 : 0); }
  sbcf(x, y, c, keepZ) { const r = x - y - c, q = r & 255, v = ((x & ~y & ~q) | (~x & y & q)) & 128; let f = (this.sreg & 0xc0) | (r < 0 ? C : 0) | (((~x & y) | (y & q) | (q & ~x)) & 8 ? H : 0) | this.nzs(q, v); if (keepZ && !(this.sreg & Z)) f &= ~Z; return f; }
  shr(a, x, r) { this.d[a] = r; const c = x & 1, n = r & 128 ? 1 : 0; this.sreg = (this.sreg & 0xe0) | c | (r ? 0 : Z) | (n ? N : 0) | (n ^ c ? V : 0) | (c ? S : 0); }
  adiwf(r, v, c) { this.sreg = (this.sreg & 0xe0) | (c ? C : 0) | (r ? 0 : Z) | (r & 0x8000 ? N : 0) | (v ? V : 0) | (!!(r & 0x8000) !== !!v ? S : 0); }
  text() { return String.fromCharCode(...this.serial); }
  get seconds() { return this.cyc / this.hz; }
}
