# Wireless weather sensor — reverse-engineered protocol

Derived only from the files in `captures/` (one file per
transmission, `time_us,level` pin samples) and `notes.csv` (what the
sensor's own display showed for each capture). Every claim below was
checked against all 28 captures; where the data do not settle a
question, that is said explicitly in [What could not be identified](#what-could-not-be-identified).

## Summary

The sensor sends the same 48-bit frame **three times** per
transmission, separated by long low gaps. Each frame is preceded by
an 8-pulse preamble and a sync pulse. Data bits are encoded by the
width of a high pulse. The frame is six bytes, transmitted
**LSB-first within each byte** (the first bit sent is bit 0 of the
byte). The last byte is a CRC-8 error check over the first five.

`decode.py` and `receiver/receiver.ino` implement exactly this:
timing, BCD digits and the CRC must all pass before a reading is
printed, and the three repeats are printed once. Byte 0 and the
non-temperature bits of byte 3 were constant in the first batch of
recordings, but that was never proven to hold for every sensor of
this model, so the decoders do not enforce them — the CRC covers
those bytes, and a sensor that sets them differently (for example
one on channel 4, which the first batch never showed) is still
decoded. See [Error check: CRC-8](#error-check-crc-8).

## Evidence base

* 28 captures × 3 repeats = 84 repeats in total.
* With the timing rules below, all 84 repeats are found.
* 72 repeats pass every check, including the CRC; they decode to
  exactly the channel / temperature / humidity / battery in
  `notes.csv` for their file, with exactly one distinct valid frame
  per file.
* The remaining 12 repeats differ from the valid frame of their file
  by 1–4 flipped bits and **all fail the CRC** (some also break a
  BCD digit). They are the damaged repeats.

## Physical / pulse layer

The pin is high while a pulse is present and low between pulses
(433 MHz OOK, as recorded). Durations are in microseconds. Ranges
below are the minima/maxima measured on the 72 valid repeats;
nominal values are the centres of those ranges.

| Part | Count | High | Low | Period |
|---|---|---|---|---|
| Preamble | 8 pulses | 215–333 (nominal ~280) | 161–276 (nominal ~220) | 435–569 |
| Sync | 1 pulse | 734–823 (nominal ~780) | 678–778 (nominal ~720) | 1454–1554 |
| Data bit 0 | 48 bits total | 211–339 (nominal ~280) | 412–524 (nominal ~470) | 658–825 |
| Data bit 1 | | 461–609 (nominal ~530) | 163–279 (nominal ~220) | 671–874 |
| Separator (low after last bit) | 1 | — | 5922–6008 between repeats; 8943–9005 after the third | — |

So a data bit is a high pulse whose width carries the bit, with a
complementary low: short high + long low = `0`, long high + short
low = `1`. The high/low threshold used by both decoders is 400 µs;
the low threshold is 350 µs (short low vs long low). The noise
before and after a transmission has random pulse widths, so a
receiver must require the full preamble + sync + 48 well-formed
bits before trusting anything.

## Frame format

Bit numbering: bit 0 is the first data bit after the sync pulse.
Bits are grouped into six bytes, LSB first within each byte:

```
bits  0.. 7   byte 0   header / redundant bit (see below)
bits  8..15   byte 1   sensor ID (5 bits), channel, battery
bits 16..23   byte 2   temperature low byte
bits 24..31   byte 3   temperature high bits (bits 28–29)
bits 32..39   byte 4   humidity, BCD
bits 40..47   byte 5   CRC-8
```

In byte terms (all values below are the LSB-first byte values):

| Byte | Contents |
|---|---|
| 0 | In the first batch only `0x08` or `0x22` occur: bits 0, 2, 4, 6, 7 are 0 and bits 1, 3, 5 are `0,1,0` or `1,0,1` — i.e. one bit, sent as *x, ¬x, x*. Its role is unresolved (see below); the decoders do not enforce this pattern, the CRC covers the byte. |
| 1 | Bits 0–4: sensor ID, 5 bits (see below). Bits 5–6: channel − 1. Bit 7: battery low flag. |
| 2 | Temperature, low 8 bits of a 10-bit value. |
| 3 | Bits 4–5: temperature high 2 bits (bits 8–9 of the 10-bit value). The other bits were constant in the first batch (bits 1 and 3 set, bits 0, 2, 6, 7 clear), but the decoders do not enforce that; only bits 4–5 are used, the rest are covered by the CRC. |
| 4 | Humidity as BCD: low nibble = units digit, high nibble = tens digit. |
| 5 | CRC-8 of bytes 0–4 (see below). |

## Fields

### Channel

`channel = ((byte1 >> 5) & 0x03) + 1`

Codes 0, 1, 2 give channels 1, 2, 3 and match `notes.csv` in all
28 captures. Code 3 never occurs in that first batch, but it is a
natural value of a 2-bit field and is decoded as channel 4 rather
than rejected — a second sensor of the same model set to channel 4
was previously printing nothing at all for exactly this reason.

### Battery

`batt = "low" if byte1 & 0x80 else "ok"` — bit 7 of byte 1.
This matches `notes.csv` in all 28 captures (6 low, 22 ok).

### Temperature

The 10-bit raw value is split across byte 2 and byte 3:

```
raw10 = byte2 + 256 * ((byte3 >> 4) & 0x03)
temp_tenths = raw10 - 500
temperature = temp_tenths / 10.0   (°C)
```

That is, the raw value is biased by 500 (50.0 °C), so raw 0 is
−50.0 °C and raw 1023 is +52.3 °C. The bias of 500 was not guessed:
`raw10 − (temperature × 10)` is exactly 500 for all 28 captures,
including negative temperatures (which use high bits 1) and
temperatures above 26.7 °C (which use high bits 3). Only high
values 1, 2, 3 occur in the captures (temperatures −7.7 … +41.6 °C);
high value 0 would be −50.0 … −24.5 °C and follows from the same
formula, but it is not exercised by the data. Decoding uses integer
tenths, so there is no floating-point rounding.

### Humidity

`humidity = (byte4 >> 4) * 10 + (byte4 & 0x0F)`

Each nibble is a decimal digit (0–9), transmitted LSB first.
This matches `notes.csv` in all 28 captures — for example humidity
77 is always byte `0x77` (units nibble 7, tens nibble 7), 84 is
always `0x48`, regardless of temperature, channel or battery. Both
decoders reject nibbles above 9.

### Sensor ID

Bits 0–4 of byte 1 form a 5-bit value (0–31). It is not printed
(the required output has no ID) and it does not appear in
`notes.csv`. Its role as an ID is the only consistent reading of
the data — it varies from capture to capture independently of
channel, temperature, humidity and battery — but see below for the
unresolved part.

## Error check: CRC-8

Byte 5 is a CRC-8 over bytes 0–4:

* polynomial `0x97` (`x⁸ + x⁷ + x⁴ + x³ + x + 1`)
* initial value `0x00`
* MSB-first processing: for each byte, XOR it into the CRC, then
  shift left eight times, XOR-ing with `0x97` whenever the bit
  shifted out was 1
* final XOR `0x55`

The result is transmitted LSB-first as byte 5.

Proof from the data: this CRC matches byte 5 for all 72 valid
repeats and fails for all 12 damaged repeats. The parameters were
found by searching polynomial / init / xorout / bit order against
the 28 distinct valid frames and then verified repeat-by-repeat;
a wrong parameter set does not survive even a few frames. Because
the CRC covers all five data bytes, a flipped bit in the ID,
channel, battery, temperature, humidity or header byte is caught
even when the flipped bit still looks structurally plausible.
The CRC is the authoritative error check, so it is the only
byte-level check the decoders enforce, together with the timing
windows and valid BCD digits. In particular they do *not* enforce
the byte-0 / byte-3 patterns or a channel range that happened to
hold for the first 28 recordings: those were observations, not
proven protocol rules, and enforcing them made a second sensor of
the same model (on channel 4, or with different header bits) print
nothing at all. A CRC-8 detects every single-bit error, and all 12
damaged repeats in the captures fail the CRC.

## Repeats

Every transmission in the captures is three copies of the same
48-bit frame, with a ~6 ms low gap between copies and a ~9 ms low
gap after the third. A decoder prints the reading once, when the
first valid repeat arrives, and suppresses further prints of the
identical reading until a different valid reading arrives. A
damaged repeat in the middle does not disturb this.

## What could not be identified

* **The single bit in byte 0.** Bits 1, 3 and 5 of byte 0 always
  take the complementary forms `0,1,0` or `1,0,1`, so byte 0
  carries exactly one bit of information, sent redundantly. It
  correlates with nothing in `notes.csv` (not channel, temperature,
  humidity or battery), and the sensor ID is not shown on the
  display, so it cannot be proven from the supplied data whether
  this bit is the sixth bit of a 6-bit sensor ID (bits 0–4 of
  byte 1 being the low five), a separate flag, or something else.
  The decoders do not use byte 0 at all except through the CRC,
  so the output does not depend on the interpretation, and a
  sensor whose byte 0 differs from `0x08` / `0x22` is still
  decoded as long as its CRC is valid.
* **Channel 4 (code 3), temperature high bits 0, and humidity
  outside 0–99** never occur in the first captures. Channel code 3
  is now decoded as channel 4 (a 2-bit field has no reason to stop
  at 3). The temperature formula extrapolates to high bits 0
  (−50.0 … −24.5 °C) by construction of the 10-bit biased value,
  but no capture confirms it.
* **Anything outside the pulse train** — e.g. what the receiver
  pin level means electrically beyond "high = pulse present", or
  behaviour at temperatures/channels outside the observed ranges
  — is not observable from the captures and is not claimed.
