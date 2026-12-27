# 433 MHz weather sensor — reverse-engineered protocol

This protocol was worked out from the captures in `captures/` and
the ground truth in `notes.csv` (28 transmissions, 3 repeats each).
Every field below was checked against all 28 transmissions, not
guessed.  Fields I could not identify are marked as such.

`decode.py` and `receiver/receiver.ino` implement exactly this
description.  `decode.py` reproduces `notes.csv` for all 28 files.

## Physical layer

- OOK / pulse-width signalling on a 433 MHz receiver module.
  The pin is idle LOW and goes HIGH during a pulse.  Each line of a
  capture file is a pin edge: a time in microseconds and the new level.
- There is no clock.  Information is carried by the width of each
  HIGH pulse, with the following LOW width complementary to it.

### Pulse timings

Nominal widths measured from the captures (jitter is within
±79 µs of nominal in all 4,788 pulses of the 84 valid frames):

| Pulse | HIGH nominal | LOW nominal | HIGH observed | LOW observed |
|---|---|---|---|---|
| short | 280 µs | 220 µs | 211–339 µs | 161–276 µs |
| long  | 530 µs | 470 µs | 461–609 µs | 412–532 µs |
| sync  | 780 µs | 720 µs | 734–823 µs | 678–778 µs |

The first version of the decoders accepted ±90 µs around nominal.
That proved too brittle for a second sensor of the same model:
its values in the header / marker bits, and possibly its clock,
need not match the first sensor exactly.  The decoders therefore
classify data pulses *relative to each frame's own preamble and
sync pulses* (the HIGH threshold is the midpoint between the
preamble HIGH and the long-HIGH class estimated from the sync
pulse; a 0 must have LOW > HIGH and a 1 must have LOW < HIGH, with
the total period roughly 1.5× the preamble period and 0.5× the
sync period).  This tolerates a clock that is somewhat faster or
slower, and any preamble of at least 4 short pulses (8 in the
supplied captures).

A short pulse followed by a long LOW, and a long pulse followed by
a short LOW, both total ~750 µs.  The preamble pulses total
~500 µs each and the sync pulse totals ~1,500 µs.

### Frame structure

Every transmission is sent as **three identical repeats**, separated
by a ~6 ms LOW gap (the gap after the third repeat is ~9 ms).
The first repeat is preceded by random noise pulses and the last
repeat is followed by random noise pulses; noise pulses do not
follow the preamble/sync timing and are ignored.  One transmission
is ~140 ms in total.

One repeat is 57 pulses in the supplied captures:

```
8 preamble pulses   1 sync pulse   48 data pulses
( short / short )   ( sync / sync ) ( short-or-long / complementary )
```

- **Preamble:** short HIGH / short LOW pulses (8 observed; the
  decoders accept at least 4).
- **Sync:** 1 sync HIGH / sync LOW pulse.
- **Data:** 48 pulses.  A short HIGH (long LOW) is bit `0`; a long
  HIGH (short LOW) is bit `1`.  Bit 0 is transmitted first.

The final data pulse is followed by the ~6 ms / ~9 ms inter-repeat
gap instead of a data LOW, so its LOW is not checked; its HIGH
width alone determines the last bit.

## Data fields

Bits are numbered in transmission order, bit 0 first.  Within a
byte-sized field the first transmitted bit is the least significant
bit (LSB first).

| Bits | Field | Encoding |
|---|---|---|
| 0, 2, 4, 6, 7 | fixed | always `0` |
| 1, 3, 5 | header bit `c` (unidentified) | `c`, `~c`, `c` — one bit sent three times, redundantly |
| 8–12 | unidentified 5-bit field | see "What I could not identify" |
| 13–14 | channel | `(channel − 1)`, LSB first: `00`→1, `10`→2, `01`→3 |
| 15 | battery | `0` = ok, `1` = low |
| 16–23 | temperature, low byte | LSB first |
| 24–27 | marker | always `0101` |
| 28–29 | temperature, bits 8–9 | LSB first |
| 30–31 | fixed | always `0` |
| 32–35 | humidity, ones digit | BCD, LSB first |
| 36–39 | humidity, tens digit | BCD, LSB first |
| 40–47 | CRC-8 | LSB first; see below |

### Temperature

The 10-bit value is the low byte (bits 16–23) plus bits 28–29
shifted left by 8.  Then

```
temperature (°C) = (value − 500) / 10
```

i.e. an offset of 50.0 °C, 0.1 °C resolution.  The split by the
`0101` marker (bits 24–27) is real: bits 28–29 are the two high
bits of the same 10-bit value, not a separate field.

Worked example, `01.csv`: bits 16–23 are `00000111` (LSB first)
= 224, bits 28–29 are `10` (LSB first) = 1, so
value = 224 + (1 << 8) = 480, temperature = (480 − 500)/10 = −2.0 °C,
matching `notes.csv`.

### Humidity

Binary-coded decimal, ones digit first: bits 32–35 are the ones
digit and bits 36–39 are the tens digit, each LSB first.  In the
supplied captures each digit is 0–9 (humidity 14–99 %); the
decoders compute `tens × 10 + ones` without rejecting other
digit values, leaving the CRC as the sole integrity check.

Worked example, `01.csv`: bits 32–35 are `1110` (LSB first) = 7,
bits 36–39 are `1110` = 7, so humidity = 77 %, matching `notes.csv`.

### Channel and battery

Bits 13–14 are `(channel − 1)` LSB first, so channel 1 is `00`,
channel 2 is `10`, channel 3 is `01`.  Bit 15 is `1` exactly when
the display showed `low`.  Both were verified on all 28 files.

## Error checking: CRC-8

Bits 40–47 are a CRC-8 over the first 40 bits:

- The first 40 bits are grouped into five bytes, bits 0–7, 8–15,
  16–23, 24–31 and 32–39, each byte taken **LSB first** from the
  transmitted bits.
- CRC-8, MSB-first algorithm, polynomial **0x97**
  (`x⁸ + x⁷ + x³ + x² + 1`), initial value **0x3C**, no final XOR.
- The resulting byte is stored in bits 40–47, **LSB first**
  (first transmitted bit is the LSB of the stored byte).

This was found by searching all 256 polynomials (init and final
XOR are equivalent for a fixed 5-byte message, so they were
resolved together).  Only polynomial 0x97 with init 0x3C fits.

Evidence:

- All 28 majority/consensus frames (the true transmissions) pass.
- All 13 damaged repeats found in the captures fail the CRC.
  Damaged repeats have 1–4 bit flips relative to the true frame.
  Several have an *even* number of flips (e.g. 2 flips in
  `11.csv`, 4 flips in `05.csv` and `14.csv`), so overall parity
  alone would accept them — parity is in fact a consequence of
  this CRC (a CRC-8 with polynomial 0x97 always appends a byte
  whose parity matches the parity of the message), not a separate
  check.  The CRC is what rejects those damaged repeats.

A frame is therefore accepted only if its timing shape checks out
and the CRC passes.  The fixed-bit patterns, the header
redundancy and the BCD digit ranges observed in the first
sensor's captures are *not* required: those bits are already
covered by the CRC, so a second sensor that legitimately uses
different values there is still accepted, while a damaged frame
is still rejected by the CRC.  The decoders print a reading only
from an accepted frame, and print the repeats of one transmission
once.

## What I could not identify

- **The header byte** (bits 0–7).  In the first sensor's captures
  it was always `00010000` or `01000100`, i.e. one bit `c` sent
  redundantly as `c, ~c, c` with the other bits `0`.  It is
  covered by the CRC and `c` takes both values, but it is not a
  function of channel, temperature, humidity, battery or the
  5-bit field at bits 8–12 (it is `1` for every channel-1 frame,
  `0` for every channel-2 frame, and varies for channel 3).  I
  cannot say what it means, and a second sensor may use different
  header bits, so the decoders ignore the header byte entirely
  and rely on the CRC.  The same applies to the `0101` marker and
  the fixed `0` bits in bits 24–31.

- **Bits 8–12**, a 5-bit field.  The values vary between
  transmissions, show no correlation with channel, temperature,
  humidity or battery in `notes.csv`, and are covered by the CRC.
  They are likely a sensor ID, but `notes.csv` contains no ID, so
  I cannot prove that (a per-transmission random value would look
  the same).  The decoders ignore the field and accept all 32
  values.

- **Channel 4.**  The channel field is two bits, so value 3
  (channel 4) is encodable, but no capture uses it.  The decoders
  accept it; there is no evidence in the data either way.

- **Temperature limits.**  A 10-bit value minus 500 spans
  −50.0 °C to +52.3 °C in principle; the captures only cover
  −7.7 °C to +41.6 °C.  The decoders accept the full 10-bit range
  and rely on the CRC to reject damaged frames, rather than
  guessing a limit.

## Decoding summary

1. Build pulses from the pin edges.
2. Scan for at least 4 preamble pulses followed by a sync pulse
   and 48 data pulses, classified relative to that frame's own
   preamble and sync timings.
3. Check the CRC-8 (the only integrity check).  Discard the
   frame on any failure.
4. Print accepted frames, suppressing identical frames within
   500 ms (the repeats of one transmission).
