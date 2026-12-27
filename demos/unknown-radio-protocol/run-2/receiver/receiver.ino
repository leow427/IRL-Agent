// 433 MHz weather sensor receiver for Arduino Uno.
// Receiver output on pin 2 (HIGH = signal present).  Prints one line
// per transmission over Serial at 115200 baud, e.g.
//     ch=2 temp=-3.4 hum=67 batt=ok
//
// Protocol (reverse-engineered, see PROTOCOL.md):
//   8 preamble pulses (high ~280 us, low ~220 us), a sync pulse
//   (high ~780 us, low ~720 us), then 48 data bits.  A bit is a
//   high pulse: short (~280 us, followed by a long low ~470 us)
//   is 0, long (~530 us, followed by a short low ~220 us) is 1.
//   The low after the 48th bit is a long separator (> 2.5 ms).
//   The 48 bits are 6 bytes, LSB first within each byte.
//   Byte 5 is a CRC-8 (poly 0x97, init 0, xorout 0x55) over bytes
//   0..4.  Frames failing timing, BCD or CRC checks are discarded;
//   the three repeats of a transmission are printed once.
//
// Decoding is done live from pin-change edges in an interrupt; only
// the current frame's 6 bytes are buffered, never a whole capture.

const uint8_t PIN_RX = 2;

// Timing windows (us).  Nominal values in the comments; windows
// keep a margin around the ranges measured on real captures while
// still separating short and long pulses cleanly.
const uint16_t PREAMBLE_HIGH_MIN = 180, PREAMBLE_HIGH_MAX = 380;  // ~280
const uint16_t PREAMBLE_LOW_MIN  = 130, PREAMBLE_LOW_MAX  = 320;  // ~220
const uint16_t SYNC_HIGH_MIN     = 650, SYNC_HIGH_MAX     = 900;  // ~780
const uint16_t SYNC_LOW_MIN      = 600, SYNC_LOW_MAX      = 850;  // ~720
const uint16_t DATA_SHORT_HIGH_MIN = 180, DATA_SHORT_HIGH_MAX = 400;  // ~280
const uint16_t DATA_LONG_HIGH_MIN  = 400, DATA_LONG_HIGH_MAX  = 650;  // ~530
const uint16_t DATA_SHORT_LOW_MIN  = 130, DATA_SHORT_LOW_MAX  = 330;  // ~220
const uint16_t DATA_LONG_LOW_MIN   = 380, DATA_LONG_LOW_MAX   = 560;  // ~470
const uint16_t DATA_PERIOD_MIN = 550, DATA_PERIOD_MAX = 950;          // ~750
const uint16_t SEPARATOR_LOW_MIN = 2500;                             // ~6000

enum State {
  STATE_SEARCH,        // waiting for a preamble high pulse
  STATE_PREAMBLE_LOW,  // a preamble high was seen, expecting its low
  STATE_PREAMBLE_HIGH, // expecting the next preamble high
  STATE_SYNC_HIGH,     // preamble done, expecting the sync high
  STATE_SYNC_LOW,      // expecting the sync low
  STATE_DATA_HIGH,     // expecting a data high pulse
  STATE_DATA_LOW       // expecting the low after a data high pulse
};

volatile State state = STATE_SEARCH;
volatile uint8_t preamble_count = 0;
volatile uint8_t bit_index = 0;        // 0..47 while collecting data
volatile uint16_t last_high = 0;       // high duration of current bit
volatile uint8_t frame_bytes[6];       // frame being collected (ISR)
volatile uint8_t complete_bytes[6];    // last complete frame (for loop())
volatile bool frame_ready = false;

volatile uint32_t last_time = 0;
volatile uint8_t last_level = LOW;

bool in_window(uint16_t value, uint16_t lo, uint16_t hi) {
  return value >= lo && value <= hi;
}

// A pulse that does not fit the current state ends the attempt.
// If the pulse itself is a plausible preamble high, use it as the
// first preamble pulse of a new attempt so resync loses no pulse.
void restart_attempt(uint16_t duration, uint8_t level) {
  if (level == HIGH && in_window(duration, PREAMBLE_HIGH_MIN, PREAMBLE_HIGH_MAX)) {
    last_high = duration;
    preamble_count = 1;
    state = STATE_PREAMBLE_LOW;
  } else {
    state = STATE_SEARCH;
  }
}

void on_pulse(uint16_t duration, uint8_t level) {
  switch (state) {
    case STATE_SEARCH:
      if (level == HIGH && in_window(duration, PREAMBLE_HIGH_MIN, PREAMBLE_HIGH_MAX)) {
        last_high = duration;
        preamble_count = 1;
        state = STATE_PREAMBLE_LOW;
      }
      break;

    case STATE_PREAMBLE_LOW:
      if (level == LOW && in_window(duration, PREAMBLE_LOW_MIN, PREAMBLE_LOW_MAX)
          && in_window(last_high + duration, 400, 600)) {
        if (preamble_count >= 8) {
          state = STATE_SYNC_HIGH;
        } else {
          state = STATE_PREAMBLE_HIGH;
        }
      } else {
        restart_attempt(duration, level);
      }
      break;

    case STATE_PREAMBLE_HIGH:
      if (level == HIGH && in_window(duration, PREAMBLE_HIGH_MIN, PREAMBLE_HIGH_MAX)) {
        last_high = duration;
        preamble_count++;
        state = STATE_PREAMBLE_LOW;
      } else {
        restart_attempt(duration, level);
      }
      break;

    case STATE_SYNC_HIGH:
      if (level == HIGH && in_window(duration, SYNC_HIGH_MIN, SYNC_HIGH_MAX)) {
        last_high = duration;
        state = STATE_SYNC_LOW;
      } else {
        restart_attempt(duration, level);
      }
      break;

    case STATE_SYNC_LOW:
      if (level == LOW && in_window(duration, SYNC_LOW_MIN, SYNC_LOW_MAX)
          && in_window(last_high + duration, 1300, 1700)) {
        bit_index = 0;
        for (uint8_t i = 0; i < 6; i++) frame_bytes[i] = 0;
        state = STATE_DATA_HIGH;
      } else {
        restart_attempt(duration, level);
      }
      break;

    case STATE_DATA_HIGH: {
      uint8_t bit;
      if (in_window(duration, DATA_SHORT_HIGH_MIN, DATA_SHORT_HIGH_MAX)) {
        bit = 0;
      } else if (in_window(duration, DATA_LONG_HIGH_MIN, DATA_LONG_HIGH_MAX)) {
        bit = 1;
      } else {
        restart_attempt(duration, level);
        break;
      }
      if (level != HIGH) {  // DATA_HIGH only ever follows a low pulse
        restart_attempt(duration, level);
        break;
      }
      if (bit) frame_bytes[bit_index >> 3] |= (uint8_t)(1u << (bit_index & 7));
      last_high = duration;
      state = STATE_DATA_LOW;
      break;
    }

    case STATE_DATA_LOW:
      if (level != LOW) {
        restart_attempt(duration, level);
        break;
      }
      if (bit_index < 47) {
        bool bit_set = frame_bytes[bit_index >> 3] & (uint8_t)(1u << (bit_index & 7));
        bool low_ok = bit_set
            ? in_window(duration, DATA_SHORT_LOW_MIN, DATA_SHORT_LOW_MAX)
            : in_window(duration, DATA_LONG_LOW_MIN, DATA_LONG_LOW_MAX);
        if (low_ok && in_window(last_high + duration, DATA_PERIOD_MIN, DATA_PERIOD_MAX)) {
          bit_index++;
          state = STATE_DATA_HIGH;
        } else {
          restart_attempt(duration, level);
        }
      } else {
        // Low after the 48th bit: the long separator.
        if (duration > SEPARATOR_LOW_MIN) {
          for (uint8_t i = 0; i < 6; i++) complete_bytes[i] = frame_bytes[i];
          frame_ready = true;
        }
        state = STATE_SEARCH;
      }
      break;
  }
}

void on_edge() {
  uint32_t now = micros();
  uint16_t duration = (uint16_t)(now - last_time);
  uint8_t level = last_level;  // level during the pulse that just ended
  last_time = now;
  last_level = (PIND & _BV(PIN_RX)) ? HIGH : LOW;
  on_pulse(duration, level);
}

uint8_t crc8(const uint8_t *data, uint8_t len) {
  uint8_t crc = 0;
  for (uint8_t i = 0; i < len; i++) {
    crc ^= data[i];
    for (uint8_t j = 0; j < 8; j++) {
      if (crc & 0x80) {
        crc = (uint8_t)((crc << 1) ^ 0x97);
      } else {
        crc = (uint8_t)(crc << 1);
      }
    }
  }
  return (uint8_t)(crc ^ 0x55);
}

// Returns true and fills the outputs if the frame is valid.
bool decode_frame(const uint8_t *b, uint8_t &channel, int16_t &temp_tenths,
                  uint8_t &humidity, bool &batt_low) {
  // Humidity is BCD: each nibble must be a decimal digit.
  if ((b[4] & 0x0F) > 9 || (b[4] >> 4) > 9) return false;
  // Error check.  This is the authoritative check: byte 0 and the
  // non-temperature bits of byte 3 were constant in the first
  // batch of recordings, but that was never proven to hold for
  // every sensor of this model, so they are not enforced here --
  // the CRC covers them, and a frame from a sensor that sets
  // those bits differently (e.g. on channel 4) still passes.
  if (crc8(b, 5) != b[5]) return false;

  channel = (uint8_t)(((b[1] >> 5) & 0x03) + 1);
  batt_low = (b[1] & 0x80) != 0;
  temp_tenths = (int16_t)(b[2] + 256 * ((b[3] >> 4) & 0x03)) - 500;
  humidity = (uint8_t)((b[4] >> 4) * 10 + (b[4] & 0x0F));
  return true;
}

void print_reading(uint8_t channel, int16_t temp_tenths, uint8_t humidity,
                   bool batt_low) {
  Serial.print("ch=");
  Serial.print(channel);
  Serial.print(" temp=");
  if (temp_tenths < 0) {
    Serial.print('-');
    temp_tenths = -temp_tenths;
  }
  Serial.print(temp_tenths / 10);
  Serial.print('.');
  Serial.print(temp_tenths % 10);
  Serial.print(" hum=");
  Serial.print(humidity);
  Serial.print(" batt=");
  Serial.println(batt_low ? "low" : "ok");
}

void setup() {
  pinMode(PIN_RX, INPUT);
  Serial.begin(115200);
  last_time = micros();
  last_level = (PIND & _BV(PIN_RX)) ? HIGH : LOW;
  attachInterrupt(digitalPinToInterrupt(PIN_RX), on_edge, CHANGE);
}

void loop() {
  if (!frame_ready) return;
  // Copy the completed frame, then release it for the next one.
  uint8_t b[6];
  noInterrupts();
  for (uint8_t i = 0; i < 6; i++) b[i] = complete_bytes[i];
  frame_ready = false;
  interrupts();

  uint8_t channel, humidity;
  int16_t temp_tenths;
  bool batt_low;
  if (!decode_frame(b, channel, temp_tenths, humidity, batt_low)) return;

  // Collapse the repeats of one transmission into a single line.
  static uint8_t last_channel = 0;
  static int16_t last_temp_tenths = 0;
  static uint8_t last_humidity = 0;
  static bool last_batt_low = false;
  static bool have_last = false;
  if (have_last && channel == last_channel && temp_tenths == last_temp_tenths
      && humidity == last_humidity && batt_low == last_batt_low) {
    return;
  }
  have_last = true;
  last_channel = channel;
  last_temp_tenths = temp_tenths;
  last_humidity = humidity;
  last_batt_low = batt_low;
  print_reading(channel, temp_tenths, humidity, batt_low);
}
