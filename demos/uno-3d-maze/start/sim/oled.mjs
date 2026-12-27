// A 128x64 SSD1306 on I2C address 0x3C. Counts a new frame each time a byte of the picture is written again.
export class Oled {
  constructor(cpu) { this.cpu = cpu; this.ram = new Uint8Array(1024); this.seen = new Uint32Array(1024); this.n = 1; this.frames = []; this.keep = 0; this.on = false; this.mode = 2; this.c = 0; this.p = 0; this.c0 = 0; this.c1 = 127; this.p0 = 0; this.p1 = 7; this.seg = 0; this.com = 0; this.inv = 0; this.cmd = []; this.unknown = new Set(); this.onFrame = null; cpu.twiDev.set(0x3c, this); }
  start() { this.st = 0; } stop() {} read() { return 0; }
  write(b, t) {
    if (this.st === 0 || this.st === 3) { this.data = b & 0x40; this.st = b & 0x80 ? 2 : 1; return; } if (this.st === 2) this.st = 3;
    if (!this.data) return this.command(b);
    const a = this.p * 128 + this.c; if (this.seen[a] === this.n) { this.n++; this.frames.push(t); if (this.onFrame) this.onFrame(t, this); } this.seen[a] = this.n; this.ram[a] = b;
    if (this.mode === 0) { if (++this.c > this.c1) { this.c = this.c0; if (++this.p > this.p1) this.p = this.p0; } } else if (this.mode === 1) { if (++this.p > this.p1) { this.p = this.p0; if (++this.c > this.c1) this.c = this.c0; } } else this.c = (this.c + 1) & 127;
  }
  command(b) {
    const q = this.cmd; q.push(b); const k = q[0], len = { 0x20: 2, 0x21: 3, 0x22: 3, 0x81: 2, 0x8d: 2, 0xa8: 2, 0xd3: 2, 0xd5: 2, 0xd9: 2, 0xda: 2, 0xdb: 2, 0x26: 7, 0x27: 7, 0x29: 6, 0x2a: 6, 0xa3: 3 }[k] || 1; if (q.length < len) return; this.cmd = [];
    if (k === 0x20) this.mode = q[1] & 3; else if (k === 0x21) { this.c0 = this.c = q[1] & 127; this.c1 = q[2] & 127; } else if (k === 0x22) { this.p0 = this.p = q[1] & 7; this.p1 = q[2] & 7; } else if (k < 0x10) this.c = (this.c & 0xf0) | k; else if (k < 0x20) this.c = (this.c & 15) | ((k & 7) << 4);
    else if (k >= 0xb0 && k < 0xb8) this.p = k & 7; else if (k === 0xaf) this.on = true; else if (k === 0xae) this.on = false; else if (k === 0xa0 || k === 0xa1) this.seg = k & 1; else if (k === 0xc0 || k === 0xc8) this.com = k >> 3 & 1; else if (k === 0xa6 || k === 0xa7) this.inv = k & 1;
    else if (!(len > 1 || k === 0xa4 || k === 0xe3 || k === 0x2e || k === 0x2f || (k >= 0x40 && k < 0x80))) this.unknown.add(k.toString(16));
  }
  /** 128x64 array of 0/1 the way a person sees it on a normal module (which is upright with commands A1 and C8). */
  picture() { const o = new Uint8Array(8192); if (this.on) for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) { const X = this.seg ? x : 127 - x, Y = this.com ? y : 63 - y; o[y * 128 + x] = ((this.ram[(Y >> 3) * 128 + X] >> (Y & 7)) & 1) ^ this.inv; } return o; }
  text() { const p = this.picture(), out = []; for (let y = 0; y < 64; y += 2) { let s = ''; for (let x = 0; x < 128; x++) s += ' ▀▄█'[p[y * 128 + x] + 2 * p[(y + 1) * 128 + x]]; out.push('|' + s + '|'); } return out.join('\n'); }
}
