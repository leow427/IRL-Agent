// Turns the waveform on a data pin into WS2812B frames, and checks the bit timing against the datasheet limits.
export function ws2812(cpu, port, bit) {
  const o = { frames: [], bad: 0, bits: 0 }; let up = 0, down = 0, cur = [], byte = 0, n = 0; const us = cpu.hz / 1e6, m = 1 << bit;
  const flush = (t) => { if (cur.length) o.frames.push({ t, data: Uint8Array.from(cur) }); cur = []; byte = 0; n = 0; };
  cpu.onPin = (p, lv, ch, t) => {
    if (p !== port || !(ch & m)) return;
    if (lv & m) { const low = (t - down) / us; if (low > 50) flush(t); else if (n || cur.length) { if (low < 0.25 || low > 9) o.bad++; } up = t; }
    else { const hi = (t - up) / us; if (hi < 0.2 || hi > 1.0 || (hi > 0.5 && hi < 0.58)) o.bad++; byte = (byte << 1) | (hi > 0.55 ? 1 : 0); o.bits++; if (++n === 8) { cur.push(byte); byte = 0; n = 0; } down = t; }
  };
  return o;
}
