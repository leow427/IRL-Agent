// 433 MHz weather-sensor receiver for Arduino Uno.
//
// Receiver module output on pin 2 (idle LOW, HIGH during a pulse).
// Prints one line per transmission over Serial at 115200 baud:
//     ch=2 temp=-3.4 hum=67 batt=ok
//
// The signal is decoded live, pulse by pulse, in an interrupt
// handler.  Nothing is buffered except the 48 bits of the frame
// currently being received.  Repeats of one transmission (identical
// frames ~47 ms apart) are printed once.
//
// Acceptance is based on the CRC-8, which covers all 40 data
// bits.  Fixed-bit patterns, header redundancy and BCD digit
// ranges observed in the first sensor's captures are *not*
// required: those bits are already covered by the CRC, and a
// second sensor of the same model may legitimately use different
// values there.  Data pulses are classified relative to each
// frame's own preamble and sync pulses, so a unit whose clock is
// somewhat faster or slower still decodes, and any preamble of
// at least 4 short pulses is accepted.  Frames that fail the
// timing shape or the CRC are discarded, so damaged messages
// are never printed.  See PROTOCOL.md for the full description.

const int RX_PIN = 2;

// Broad absolute timing windows in microseconds.  The nominal
// widths are short HIGH 280 / LOW 220, long HIGH 530 / LOW 470
// and sync HIGH 780 / LOW 720, but classification of data pulses
// is relative to the preamble and sync measured in the same
// frame (see on_rx_change), so these windows only need to keep
// the pulse classes roughly apart.
const unsigned long PRE_HIGH_MIN = 120;
const unsigned long PRE_HIGH_MAX = 450;
const unsigned long PRE_LOW_MIN = 100;
const unsigned long PRE_LOW_MAX = 400;
const unsigned long PRE_TOTAL_MIN = 350;
const unsigned long PRE_TOTAL_MAX = 700;
const unsigned long SYNC_HIGH_MIN = 550;
const unsigned long SYNC_HIGH_MAX = 1050;
const unsigned long SYNC_LOW_MIN = 500;
const unsigned long SYNC_LOW_MAX = 1000;
const unsigned long SYNC_TOTAL_MIN = 1000;
const unsigned long SYNC_TOTAL_MAX = 2000;
const unsigned long DATA_HIGH_MIN = 100;
const unsigned long DATA_HIGH_MAX = 750;
const unsigned long DATA_LOW_MIN = 80;
const unsigned long DATA_LOW_MAX = 900;

// Receiver state machine states.
const uint8_t ST_SEEK = 0;  // looking for a preamble pulse
const uint8_t ST_PRE = 1;   // collecting preamble pulses
const uint8_t ST_DATA = 2;  // sync seen, collecting the 48 data bits

// Kind of high pulse whose following low still has to be validated.
const uint8_t P_NONE = 0;
const uint8_t P_PRE = 1;
const uint8_t P_SYNC = 2;
const uint8_t P_DATA0 = 3;
const uint8_t P_DATA1 = 4;

volatile uint8_t rx_state = ST_SEEK;
volatile uint8_t rx_pre_count = 0;
volatile unsigned long rx_pre_high_sum = 0;
volatile unsigned long rx_pre_total_sum = 0;
volatile unsigned long rx_pre_total_mean = 500;
volatile unsigned long rx_sync_high = 0;
volatile unsigned long rx_sync_total = 1500;
volatile unsigned long rx_data_threshold = 405;
volatile unsigned long rx_last_high = 0;
volatile uint8_t rx_bit_count = 0;
volatile uint8_t rx_pending = P_NONE;
volatile bool rx_suppress_next_low = false;
volatile unsigned long rx_last_us = 0;
volatile uint8_t rx_last_level = LOW;
volatile unsigned long rx_frame_start_us = 0;

volatile uint8_t rx_bits[48];
volatile uint8_t rx_ready_bits[48];
volatile unsigned long rx_ready_start_us = 0;
volatile bool rx_frame_ready = false;

bool in_range(unsigned long value, unsigned long lo, unsigned long hi) {
    return value >= lo && value <= hi;
}

void rx_reset() {
    rx_state = ST_SEEK;
    rx_pre_count = 0;
    rx_pre_high_sum = 0;
    rx_pre_total_sum = 0;
    rx_bit_count = 0;
    rx_pending = P_NONE;
}

void rx_start_preamble(unsigned long duration, unsigned long now) {
    rx_state = ST_PRE;
    rx_pre_count = 1;
    rx_pre_high_sum = duration;
    rx_pre_total_sum = 0;
    rx_pending = P_PRE;
    rx_last_high = duration;
    rx_frame_start_us = now - duration;
}

void on_rx_change() {
    unsigned long now = micros();
    unsigned long duration = now - rx_last_us;
    uint8_t ended_level = rx_last_level;
    rx_last_us = now;
    rx_last_level = (uint8_t)(rx_last_level ^ 1);

    if (ended_level == HIGH) {
        bool is_pre = in_range(duration, PRE_HIGH_MIN, PRE_HIGH_MAX);
        bool is_sync = in_range(duration, SYNC_HIGH_MIN, SYNC_HIGH_MAX);
        bool is_data = in_range(duration, DATA_HIGH_MIN, DATA_HIGH_MAX);

        bool accepted = false;
        if (rx_state == ST_SEEK) {
            if (is_pre) {
                rx_start_preamble(duration, now);
                accepted = true;
            }
        } else if (rx_state == ST_PRE) {
            if (is_pre) {
                rx_pre_count++;
                rx_pre_high_sum += duration;
                rx_last_high = duration;
                rx_pending = P_PRE;
                accepted = true;
            } else if (is_sync && rx_pre_count >= 4) {
                rx_state = ST_DATA;
                rx_bit_count = 0;
                rx_sync_high = duration;
                rx_last_high = duration;
                rx_pending = P_SYNC;
                accepted = true;
            }
        } else if (rx_state == ST_DATA) {
            if (is_data) {
                uint8_t bit = (duration >= rx_data_threshold) ? 1 : 0;
                rx_bits[rx_bit_count] = bit;
                rx_bit_count++;
                rx_last_high = duration;
                if (rx_bit_count >= 48) {
                    // Complete frame: hand it to loop() without
                    // waiting for the following (long) low gap.
                    for (int i = 0; i < 48; i++) {
                        rx_ready_bits[i] = rx_bits[i];
                    }
                    rx_ready_start_us = rx_frame_start_us;
                    rx_frame_ready = true;
                    rx_state = ST_SEEK;
                    rx_pre_count = 0;
                    rx_pre_high_sum = 0;
                    rx_pre_total_sum = 0;
                    rx_bit_count = 0;
                    rx_pending = P_NONE;
                    rx_suppress_next_low = true;
                    accepted = true;
                } else {
                    rx_pending = (bit == 1) ? P_DATA1 : P_DATA0;
                    accepted = true;
                }
            }
        }

        if (!accepted) {
            // Not the pulse this state expects.  A short pulse may
            // be the start of a new preamble, so re-evaluate it.
            rx_reset();
            if (is_pre) {
                rx_start_preamble(duration, now);
            }
        }
        return;
    }

    // A low segment has ended.  Validate the low of the high pulse
    // that preceded it (except the low after a completed frame,
    // which is the inter-frame gap and is not a data low).
    if (rx_suppress_next_low) {
        rx_suppress_next_low = false;
        return;
    }
    if (rx_pending == P_NONE) {
        return;
    }
    bool ok = false;
    if (rx_pending == P_PRE) {
        ok = in_range(duration, PRE_LOW_MIN, PRE_LOW_MAX)
             && in_range(rx_last_high + duration, PRE_TOTAL_MIN, PRE_TOTAL_MAX);
        if (ok) {
            rx_pre_total_sum += rx_last_high + duration;
        }
    } else if (rx_pending == P_SYNC) {
        // Sync HIGH must be clearly longer than the preamble HIGHs.
        ok = in_range(duration, SYNC_LOW_MIN, SYNC_LOW_MAX)
             && in_range(rx_sync_high + duration, SYNC_TOTAL_MIN, SYNC_TOTAL_MAX)
             && (rx_sync_high * rx_pre_count * 10UL > rx_pre_high_sum * 18UL);
        if (ok) {
            rx_pre_total_mean = rx_pre_total_sum / rx_pre_count;
            rx_sync_total = rx_sync_high + duration;
            unsigned long pre_high_mean = rx_pre_high_sum / rx_pre_count;
            rx_data_threshold = (3UL * pre_high_mean + rx_sync_high) / 4UL;
        }
    } else if (rx_pending == P_DATA0 || rx_pending == P_DATA1) {
        unsigned long total = rx_last_high + duration;
        ok = in_range(duration, DATA_LOW_MIN, DATA_LOW_MAX)
             && total * 100UL >= 115UL * rx_pre_total_mean
             && total * 100UL <= 185UL * rx_pre_total_mean
             && total * 100UL >= 35UL * rx_sync_total
             && total * 100UL <= 65UL * rx_sync_total
             && ((rx_pending == P_DATA0 && duration > rx_last_high)
                 || (rx_pending == P_DATA1 && duration < rx_last_high));
    }
    if (!ok) {
        rx_reset();
    } else {
        rx_pending = P_NONE;
    }
}

uint8_t crc8(const uint8_t *data, uint8_t len) {
    uint8_t crc = 0x3C;
    for (uint8_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (uint8_t bit = 0; bit < 8; bit++) {
            if (crc & 0x80) {
                crc = (uint8_t)(((crc << 1) ^ 0x97) & 0xFF);
            } else {
                crc = (uint8_t)((crc << 1) & 0xFF);
            }
        }
    }
    return crc;
}

// Validate a 48-bit frame and, if valid, print it.  Only the CRC
// is used as an integrity check: it covers all 40 preceding bits,
// including any sensor-specific bits.  Returns true when the
// frame was valid (whether or not it was a repeat).
bool handle_frame(const uint8_t *bits, unsigned long frame_start_us) {
    uint8_t channel = (uint8_t)((bits[13] | (bits[14] << 1)) + 1);
    bool battery_low = (bits[15] == 1);

    // Temperature: 10-bit value, LSB first, low byte in bits 16-23,
    // bits 8 and 9 in bits 28-29.  temp_tenths = value - 500.
    uint16_t value = 0;
    for (uint8_t j = 0; j < 8; j++) {
        value |= (uint16_t)(bits[16 + j] << j);
    }
    value |= (uint16_t)(bits[28] << 8);
    value |= (uint16_t)(bits[29] << 9);
    int16_t tenths = (int16_t)value - 500;

    // Humidity: ones in bits 32-35, tens in bits 36-39, LSB first.
    uint8_t ones = 0;
    uint8_t tens = 0;
    for (uint8_t j = 0; j < 4; j++) {
        ones |= (uint8_t)(bits[32 + j] << j);
        tens |= (uint8_t)(bits[36 + j] << j);
    }
    uint8_t humidity = (uint8_t)(tens * 10 + ones);

    // CRC-8 over the first five bytes (each byte LSB first from the
    // transmitted bits), stored LSB first in bits 40-47.
    uint8_t data_bytes[5];
    for (uint8_t offset = 0; offset < 5; offset++) {
        uint8_t byte = 0;
        for (uint8_t j = 0; j < 8; j++) {
            byte |= (uint8_t)(bits[offset * 8 + j] << j);
        }
        data_bytes[offset] = byte;
    }
    uint8_t stored = 0;
    for (uint8_t j = 0; j < 8; j++) {
        stored |= (uint8_t)(bits[40 + j] << j);
    }
    if (crc8(data_bytes, 5) != stored) {
        return false;
    }

    // Suppress repeats of the transmission just printed.
    static uint8_t last_printed_bits[48];
    static unsigned long last_valid_start_us = 0;
    static bool have_last_printed = false;
    if (have_last_printed) {
        bool same = true;
        for (uint8_t i = 0; i < 48; i++) {
            if (bits[i] != last_printed_bits[i]) {
                same = false;
                break;
            }
        }
        if (same && (unsigned long)(frame_start_us - last_valid_start_us) < 500000UL) {
            last_valid_start_us = frame_start_us;
            return true;
        }
    }

    Serial.print("ch=");
    Serial.print(channel);
    Serial.print(" temp=");
    if (tenths < 0) {
        Serial.print('-');
        tenths = (int16_t)-tenths;
    }
    Serial.print(tenths / 10);
    Serial.print('.');
    Serial.print(tenths % 10);
    Serial.print(" hum=");
    Serial.print(humidity);
    Serial.print(" batt=");
    Serial.println(battery_low ? "low" : "ok");

    for (uint8_t i = 0; i < 48; i++) {
        last_printed_bits[i] = bits[i];
    }
    last_valid_start_us = frame_start_us;
    have_last_printed = true;
    return true;
}

void setup() {
    Serial.begin(115200);
    pinMode(RX_PIN, INPUT);
    rx_last_level = LOW;
    rx_last_us = micros();
    attachInterrupt(digitalPinToInterrupt(RX_PIN), on_rx_change, CHANGE);
}

void loop() {
    if (!rx_frame_ready) {
        return;
    }
    uint8_t bits[48];
    unsigned long frame_start_us;
    noInterrupts();
    for (uint8_t i = 0; i < 48; i++) {
        bits[i] = rx_ready_bits[i];
    }
    frame_start_us = rx_ready_start_us;
    rx_frame_ready = false;
    interrupts();
    handle_frame(bits, frame_start_us);
}
