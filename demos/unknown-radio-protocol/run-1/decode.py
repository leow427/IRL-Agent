#!/usr/bin/env python3
"""Decode 433 MHz weather-sensor captures.

Usage: python3 decode.py captures/01.csv

Prints one line per transmission:
    ch=2 temp=-3.4 hum=67 batt=ok

See PROTOCOL.md for the protocol.  Repeats of one transmission
(identical frames ~47 ms apart) are printed once.

Acceptance is based on the CRC-8, which covers all 40 data bits.
Fixed-bit patterns, header redundancy and BCD digit ranges that
were observed in the first sensor's captures are *not* required:
those bits are already covered by the CRC, and a second sensor of
the same model may legitimately use different values there.  Timing
is classified relative to each frame's own preamble and sync
pulses, so a unit whose clock is somewhat faster or slower still
decodes.  Frames that fail the timing shape or the CRC are
discarded, so damaged messages are never printed.
"""

import csv
import sys


def load_pulses(path):
    """Return a list of (high_us, low_us_or_None, start_us) pulses."""
    rows = []
    with open(path, newline="") as handle:
        for row in csv.DictReader(handle):
            try:
                rows.append((int(row["time_us"]), int(row["level"])))
            except (KeyError, TypeError, ValueError):
                continue
    if not rows:
        return []

    # Merge consecutive rows with the same level into segments.
    segments = []  # (level, start_us, end_us_or_None)
    for time_us, level in rows:
        if segments and segments[-1][0] == level:
            continue
        segments.append([level, time_us, None])
    for index, segment in enumerate(segments):
        if index + 1 < len(segments):
            segment[2] = segments[index + 1][1]

    pulses = []
    for index, (level, start_us, end_us) in enumerate(segments):
        if level != 1 or end_us is None:
            continue
        low_us = None
        if index + 1 < len(segments):
            next_level, _next_start, next_end = segments[index + 1]
            if next_level == 0 and next_end is not None:
                low_us = next_end - end_us
        pulses.append((end_us - start_us, low_us, start_us))
    return pulses


def is_preamble_pulse(pulse):
    """A short/high, short/low pulse, in broad absolute terms."""
    high, low, _start = pulse
    if low is None:
        return False
    return 120 <= high <= 450 and 100 <= low <= 400 and 350 <= high + low <= 700


def is_sync_pulse(pulse, preamble_high_mean):
    """A long/high, long/low pulse, clearly longer than the preamble."""
    high, low, _start = pulse
    if low is None or preamble_high_mean <= 0:
        return False
    return (
        550 <= high <= 1050
        and 500 <= low <= 1000
        and 1000 <= high + low <= 2000
        and high > 1.8 * preamble_high_mean
    )


def decode_data_pulse(pulse, threshold_high, preamble_total_mean,
                      sync_total, last=False):
    """Classify one data pulse.  Returns (ok, bit).

    Short HIGH (long LOW) is 0, long HIGH (short LOW) is 1.  The
    high threshold is derived from this frame's own preamble and
    sync pulses, so it scales with the transmitter's clock.  The
    LOW must be complementary in the relative sense (longer than
    the HIGH for a 0, shorter for a 1) and the HIGH+LOW period
    must be roughly 1.5x the preamble period and 0.5x the sync
    period.  The last pulse is followed by the inter-frame gap,
    not a data LOW, so its LOW is not checked.
    """
    high, low, _start = pulse
    if not 100 <= high <= 750:
        return False, 0
    bit = 1 if high >= threshold_high else 0
    if last and (low is None or low > 2000):
        return True, bit
    if low is None or not 80 <= low <= 900:
        return False, 0
    if not (1.15 * preamble_total_mean <= high + low <= 1.85 * preamble_total_mean):
        return False, 0
    if not (0.35 * sync_total <= high + low <= 0.65 * sync_total):
        return False, 0
    if bit == 0 and not low > high:
        return False, 0
    if bit == 1 and not low < high:
        return False, 0
    return True, bit


def crc8(data, poly=0x97, init=0x3C):
    crc = init
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 0x80:
                crc = ((crc << 1) ^ poly) & 0xFF
            else:
                crc = (crc << 1) & 0xFF
    return crc


def decode_frame(bits):
    """Return the output line for a 48-bit frame, or None if invalid.

    Only the CRC is used as an integrity check: it covers all 40
    preceding bits, including any sensor-specific bits in the
    header and in bits 24-31.  No fixed-bit, header-redundancy or
    BCD-range requirement is imposed.
    """
    if len(bits) != 48:
        return None

    # Channel: bits 13-14 are (channel - 1), LSB first.
    channel = (bits[13] | (bits[14] << 1)) + 1
    battery_low = bits[15] == 1

    # Temperature: 10-bit value, LSB first, low byte in bits 16-23,
    # bits 8 and 9 in bits 28-29.  temp_tenths = value - 500.
    value = 0
    for j in range(8):
        value |= bits[16 + j] << j
    value |= bits[28] << 8
    value |= bits[29] << 9
    tenths = value - 500

    # Humidity: ones digit in bits 32-35, tens digit in bits
    # 36-39, each LSB first (BCD in the supplied captures).
    ones = 0
    tens = 0
    for j in range(4):
        ones |= bits[32 + j] << j
        tens |= bits[36 + j] << j
    humidity = tens * 10 + ones

    # CRC-8 over the first five bytes (each byte taken LSB first
    # from the transmitted bits), stored LSB first in bits 40-47.
    data_bytes = []
    for offset in (0, 8, 16, 24, 32):
        byte = 0
        for j in range(8):
            byte |= bits[offset + j] << j
        data_bytes.append(byte)
    stored = 0
    for j in range(8):
        stored |= bits[40 + j] << j
    if crc8(data_bytes) != stored:
        return None

    if tenths < 0:
        temp_str = "-%d.%d" % (abs(tenths) // 10, abs(tenths) % 10)
    else:
        temp_str = "%d.%d" % (tenths // 10, tenths % 10)
    return "ch=%d temp=%s hum=%d batt=%s" % (
        channel,
        temp_str,
        humidity,
        "low" if battery_low else "ok",
    )


def try_frame_at_sync(pulses, sync_index):
    """Decode the frame whose sync pulse is pulses[sync_index].

    Returns (bits, frame_start_us) or None.  The preamble is the
    maximal run of preamble-like pulses immediately before the
    sync pulse; at least 4 are required (8 in the supplied
    captures, but the count is not assumed).
    """
    preamble_end = sync_index
    while preamble_end > 0 and is_preamble_pulse(pulses[preamble_end - 1]):
        preamble_end -= 1
    preamble = pulses[preamble_end:sync_index]
    if len(preamble) < 4:
        return None
    preamble_high_mean = sum(p[0] for p in preamble) / len(preamble)
    preamble_total_mean = sum(p[0] + p[1] for p in preamble) / len(preamble)
    sync = pulses[sync_index]
    if not is_sync_pulse(sync, preamble_high_mean):
        return None
    sync_total = sync[0] + sync[1]
    # Midpoint between the short-HIGH and long-HIGH classes,
    # estimated from this frame: long HIGH is halfway between
    # short HIGH (preamble) and sync HIGH.
    threshold_high = (3.0 * preamble_high_mean + sync[0]) / 4.0

    if sync_index + 49 > len(pulses):
        return None
    bits = []
    for offset in range(48):
        ok, bit = decode_data_pulse(
            pulses[sync_index + 1 + offset],
            threshold_high,
            preamble_total_mean,
            sync_total,
            last=offset == 47,
        )
        if not ok:
            return None
        bits.append(bit)
    return bits, preamble[0][2]


def main(argv):
    if len(argv) != 2:
        print("usage: python3 decode.py <capture.csv>", file=sys.stderr)
        return 2
    pulses = load_pulses(argv[1])
    last_printed_bits = None
    last_valid_start = None
    for sync_index, pulse in enumerate(pulses):
        if not (550 <= pulse[0] <= 1050 and pulse[1] is not None
                and 500 <= pulse[1] <= 1000):
            continue
        decoded = try_frame_at_sync(pulses, sync_index)
        if decoded is None:
            continue
        bits, frame_start = decoded
        line = decode_frame(bits)
        if line is None:
            continue
        # Repeats of one transmission are identical frames ~47 ms
        # apart in the supplied captures.
        if (
            bits == last_printed_bits
            and last_valid_start is not None
            and frame_start - last_valid_start < 500000
        ):
            last_valid_start = frame_start
            continue
        print(line)
        last_printed_bits = bits
        last_valid_start = frame_start
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
