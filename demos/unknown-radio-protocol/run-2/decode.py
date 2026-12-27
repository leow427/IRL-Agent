#!/usr/bin/env python3
"""Decode captures of the undocumented 433 MHz weather sensor.

Usage:  python3 decode.py captures/01.csv

Prints one line per transmission, e.g.
    ch=2 temp=-3.4 hum=67 batt=ok

The sensor sends each transmission three times (identical repeats).
Repeats are collapsed to one line.  Frames that fail the timing,
BCD-digit or CRC-8 checks are discarded silently, so a damaged
repeat never produces a (wrong) reading.

See PROTOCOL.md for the reverse-engineered protocol.
"""

import csv
import sys


# ---------------------------------------------------------------- timing
# Ranges measured on the 72 valid repeats in captures/ (nominal values
# in parentheses).  Thresholds keep a margin on both sides of the
# observed ranges while still separating short/long pulses cleanly.
PREAMBLE_HIGH = (180, 380)   # nominal 280 us
PREAMBLE_LOW = (130, 320)    # nominal 220 us
SYNC_HIGH = (650, 900)       # nominal 780 us
SYNC_LOW = (600, 850)        # nominal 720 us
DATA_SHORT_HIGH = (180, 400)  # nominal 280 us, bit 0
DATA_LONG_HIGH = (400, 650)   # nominal 530 us, bit 1
DATA_SHORT_LOW = (130, 330)   # low following a long high, nominal 220 us
DATA_LONG_LOW = (380, 560)    # low following a short high, nominal 470 us
DATA_PERIOD = (550, 950)      # nominal 750 us
SEPARATOR_LOW = 2500          # nominal 6000 us between repeats


def in_range(value, rng):
    return rng[0] <= value <= rng[1]


# ------------------------------------------------------------------ CRC
def crc8(data):
    """CRC-8 over bytes 0..4, poly 0x97, init 0, xorout 0x55, MSB-first."""
    crc = 0
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 0x80:
                crc = ((crc << 1) ^ 0x97) & 0xFF
            else:
                crc = (crc << 1) & 0xFF
    return crc ^ 0x55


# --------------------------------------------------------------- decoding
def decode_frame(bits):
    """Decode 48 bits (0 = short high, 1 = long high).

    Returns (channel, temp_tenths, humidity, batt_low) or None if any
    structural or CRC check fails.  Bytes are LSB-first: the first
    transmitted bit of each byte is its bit 0.
    """
    if len(bits) != 48:
        return None

    by = []
    for i in range(0, 48, 8):
        value = 0
        for j, bit in enumerate(bits[i:i + 8]):
            value |= bit << j
        by.append(value)

    # Humidity is BCD: each nibble must be a decimal digit.
    if (by[4] & 0x0F) > 9 or (by[4] >> 4) > 9:
        return None
    # Error check.  This is the authoritative check: byte 0 and the
    # non-temperature bits of byte 3 were constant in the first
    # batch of recordings, but that was never proven to hold for
    # every sensor of this model, so they are not enforced here --
    # the CRC covers them, and a frame from a sensor that sets
    # those bits differently (e.g. on channel 4) still passes.
    if crc8(by[:5]) != by[5]:
        return None

    channel = ((by[1] >> 5) & 0x03) + 1
    batt_low = bool(by[1] & 0x80)
    temp_raw = by[2] + 256 * ((by[3] >> 4) & 0x03)  # 10-bit, bias 500
    temp_tenths = temp_raw - 500
    humidity = (by[4] >> 4) * 10 + (by[4] & 0x0F)
    return channel, temp_tenths, humidity, batt_low


def format_reading(reading):
    channel, temp_tenths, humidity, batt_low = reading
    sign = "-" if temp_tenths < 0 else ""
    whole, frac = divmod(abs(temp_tenths), 10)
    return (f"ch={channel} temp={sign}{whole}.{frac} "
            f"hum={humidity} batt={'low' if batt_low else 'ok'}")


# ---------------------------------------------------------------- parsing
def load_pulses(path):
    """Return a list of (duration_us, level) for each interval.

    Each entry is the duration for which the pin held `level`,
    ending at the next edge.  The final interval has no known end
    and is dropped.
    """
    events = []
    with open(path, newline="") as handle:
        for row in csv.DictReader(handle):
            try:
                events.append((int(row["time_us"]), int(row["level"])))
            except (KeyError, TypeError, ValueError):
                continue
    pulses = []
    for (t0, level), (t1, _next_level) in zip(events, events[1:]):
        if pulses and pulses[-1][1] == level:
            # Duplicate consecutive level: extend the previous pulse.
            pulses[-1] = (pulses[-1][0] + (t1 - t0), level)
        else:
            pulses.append((t1 - t0, level))
    return pulses


def scan(pulses):
    """Yield decoded readings from every valid frame, in order."""
    n = len(pulses)
    for sync in range(n - 1):
        sync_high, sync_level = pulses[sync]
        if sync_level != 1 or not in_range(sync_high, SYNC_HIGH):
            continue
        sync_low, sync_low_level = pulses[sync + 1]
        if sync_low_level != 0 or not in_range(sync_low, SYNC_LOW):
            continue

        # Preamble: 8 short pulses immediately before the sync pulse.
        if sync < 16:
            continue
        preamble_ok = True
        for k in range(sync - 16, sync, 2):
            if (pulses[k][1] != 1 or not in_range(pulses[k][0], PREAMBLE_HIGH)
                    or pulses[k + 1][1] != 0
                    or not in_range(pulses[k + 1][0], PREAMBLE_LOW)):
                preamble_ok = False
                break
        if not preamble_ok:
            continue

        # 48 data pulses follow the sync pulse.  The low after the
        # last data pulse is the long inter-frame separator, not a
        # data low.
        bits = []
        ok = True
        pos = sync + 2
        for index in range(48):
            if pos + 1 >= n or pulses[pos][1] != 1 or pulses[pos + 1][1] != 0:
                ok = False
                break
            high = pulses[pos][0]
            low = pulses[pos + 1][0]
            if index < 47:
                if in_range(high, DATA_SHORT_HIGH) and in_range(low, DATA_LONG_LOW):
                    bits.append(0)
                elif in_range(high, DATA_LONG_HIGH) and in_range(low, DATA_SHORT_LOW):
                    bits.append(1)
                else:
                    ok = False
                    break
                if not in_range(high + low, DATA_PERIOD):
                    ok = False
                    break
            else:
                if in_range(high, DATA_SHORT_HIGH):
                    bits.append(0)
                elif in_range(high, DATA_LONG_HIGH):
                    bits.append(1)
                else:
                    ok = False
                    break
                if low <= SEPARATOR_LOW:
                    ok = False
                    break
            pos += 2
        if not ok:
            continue

        reading = decode_frame(bits)
        if reading is not None:
            yield reading


def main(argv):
    if len(argv) != 2:
        print(f"usage: python3 {argv[0]} <capture.csv>", file=sys.stderr)
        return 2
    last = None
    for reading in scan(load_pulses(argv[1])):
        if reading != last:  # collapse the repeats of one transmission
            print(format_reading(reading))
            last = reading
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
