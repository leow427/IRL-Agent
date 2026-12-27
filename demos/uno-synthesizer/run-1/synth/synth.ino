// synth.ino -- original 4-voice chip-tune synth for Arduino Uno. No libraries.
//
// Sound: pin 3 -> RC filter -> speaker. Pin 3 is Timer2 OC2B, driven as
// 8-bit fast PWM at 62.5 kHz (prescaler 1), so the PWM itself is inaudible.
// Audio samples are produced by a Timer1 compare interrupt at exactly
// 8000 Hz (OCR1A = 1999, prescaler 1): a hardware timer, never delay(),
// so the sample rate cannot drift with the main loop.
//
// Voices (all integer math, phase accumulators + PROGMEM lookup tables):
//   lead     - bright harmonic wave: fundamental + 3rd harmonic
//   harmony  - triangle wave, arpeggiated chord tones
//   bass     - sine with a little 3rd harmonic
//   drums    - pseudo-random noise (xorshift), low-passed for kick/snare,
//              raw for hats, each with its own fast decay envelope
// Every tonal note gets an envelope: ~8 ms attack, exponential-ish decay
// to a sustain level over ~180 ms, ~60 ms release on note-off. No clicks.
//
// Song: original, 120 BPM, 256 steps of 16ths = 32 s, then loops.
//   bars  1-2   intro   (Am, F; hats only, sparse lead)
//   bars  3-10  main A  (Am F C G x2; driving bass, four-on-the-floor)
//   bars 11-14  variation (Dm Bb F G; long lead notes, sparse kick/bass)
//   bars 15-16  finale  (Am hook returns, long closing tonic)
// Encoded in the tables below: a step byte is a MIDI note (trigger),
// 0xFF = hold the sounding note, 0 = release. Drums: bit0 kick, bit1 snare,
// bit2 hat.
//
// CPU use: loop() only prints a report every 2 s (interrupts stay on).
// The audio ISR times itself with TCNT1 (Timer1 counts CPU cycles and
// resets to 0 on the compare that fires the ISR), so Serial shows the
// average and worst ISR length in cycles and the % of the 2000-cycle
// sample period spent inside the ISR. The rest is idle time.

#include <Arduino.h>
#include <avr/pgmspace.h>

#define SAMPLE_PERIOD 2000          // 16 MHz / 8000 Hz
#define STEP_SAMPLES 1000           // 120 BPM: one 16th = 0.125 s = 1000 samples

// Envelope states.
#define ENV_OFF 0
#define ENV_ATTACK 1
#define ENV_DECAY 2
#define ENV_SUSTAIN 3
#define ENV_RELEASE 4

#define DRUM_KICK 1
#define DRUM_SNARE 2
#define DRUM_HAT 3

struct Voice {
  uint16_t phase;   // 16.8-style: high byte indexes the 256-entry wave table
  uint16_t inc;     // phase increment per sample for the current note
  uint8_t  env;     // 0..255
  uint8_t  state;   // ENV_*
  uint16_t timer;   // samples left in the current envelope sub-phase
};

static Voice leadVoice, harmVoice, bassVoice;
static uint16_t stepTimer = STEP_SAMPLES;
static uint8_t  curStep = 0;

// Drum state.
static uint16_t lfsr = 0xACE1;
static uint8_t  drumEnv = 0;
static uint8_t  drumMode = 0;
static int16_t  drumLP = 0;
static int8_t   prevNoise = 0;

// ISR self-timing / reporting (reset by loop() once every 2 s).
volatile uint32_t isrCyclesTotal = 0;
volatile uint16_t isrCyclesMax = 0;
volatile bool     reportReady = false;

const uint16_t midiInc[128] PROGMEM = {
  67, 71, 75, 80, 84, 89, 95, 100,
  106, 113, 119, 126, 134, 142, 150, 159,
  169, 179, 189, 201, 213, 225, 239, 253,
  268, 284, 301, 319, 338, 358, 379, 401,
  425, 451, 477, 506, 536, 568, 601, 637,
  675, 715, 758, 803, 851, 901, 955, 1011,
  1072, 1135, 1203, 1274, 1350, 1430, 1515, 1606,
  1701, 1802, 1909, 2023, 2143, 2271, 2406, 2549,
  2700, 2861, 3031, 3211, 3402, 3604, 3819, 4046,
  4286, 4541, 4811, 5098, 5401, 5722, 6062, 6422,
  6804, 7209, 7638, 8092, 8573, 9083, 9623, 10195,
  10801, 11444, 12124, 12845, 13609, 14418, 15275, 16184,
  17146, 18165, 19246, 20390, 21602, 22887, 24248, 25690,
  27217, 28836, 30551, 32367, 34292, 36331, 38491, 40780,
  43205, 45774, 48496, 51380, 54435, 57672, 61101, 64734,
  3048, 7126, 11446, 16024, 20874, 26012, 31456, 37223,
};
const uint8_t leadSong[256] PROGMEM = {
  76, 255, 0, 0, 72, 255, 0, 0, 69, 255, 255, 255, 76, 255, 72, 255,
  69, 255, 65, 255, 72, 255, 69, 255, 65, 255, 255, 255, 69, 255, 76, 255,
  76, 255, 72, 255, 69, 255, 72, 255, 74, 255, 76, 255, 74, 255, 72, 255,
  69, 255, 72, 255, 77, 255, 76, 255, 74, 255, 72, 255, 69, 255, 72, 255,
  76, 255, 72, 255, 76, 255, 72, 255, 74, 255, 72, 255, 67, 255, 69, 255,
  71, 255, 74, 255, 71, 255, 67, 255, 71, 255, 74, 255, 74, 255, 255, 255,
  69, 255, 72, 255, 76, 255, 74, 255, 72, 255, 69, 255, 67, 255, 69, 255,
  77, 255, 76, 255, 74, 255, 72, 255, 69, 255, 255, 255, 72, 255, 69, 255,
  76, 255, 72, 255, 67, 255, 76, 255, 255, 255, 72, 255, 74, 255, 76, 255,
  74, 255, 71, 255, 67, 255, 71, 255, 74, 255, 71, 255, 67, 255, 74, 255,
  74, 255, 255, 255, 72, 255, 255, 255, 69, 255, 255, 255, 67, 255, 69, 255,
  70, 255, 255, 255, 74, 255, 255, 255, 77, 255, 255, 255, 74, 255, 70, 255,
  69, 255, 255, 255, 72, 255, 255, 255, 77, 255, 255, 255, 76, 255, 74, 255,
  71, 255, 255, 255, 74, 255, 255, 255, 67, 255, 255, 255, 71, 255, 74, 255,
  76, 255, 72, 255, 69, 255, 72, 255, 74, 255, 76, 255, 74, 255, 72, 255,
  69, 255, 255, 255, 76, 255, 255, 255, 72, 255, 255, 255, 69, 255, 255, 255,
};
const uint8_t harmSong[256] PROGMEM = {
  57, 255, 255, 255, 64, 255, 255, 255, 60, 255, 255, 255, 64, 255, 255, 255,
  53, 255, 255, 255, 60, 255, 255, 255, 57, 255, 255, 255, 60, 255, 255, 255,
  60, 255, 64, 255, 57, 255, 64, 255, 60, 255, 64, 255, 57, 255, 64, 255,
  57, 255, 60, 255, 53, 255, 60, 255, 57, 255, 60, 255, 53, 255, 60, 255,
  52, 255, 55, 255, 48, 255, 55, 255, 52, 255, 55, 255, 48, 255, 55, 255,
  59, 255, 62, 255, 55, 255, 62, 255, 59, 255, 62, 255, 55, 255, 62, 255,
  60, 255, 64, 255, 57, 255, 64, 255, 60, 255, 64, 255, 57, 255, 64, 255,
  57, 255, 60, 255, 53, 255, 60, 255, 57, 255, 60, 255, 53, 255, 60, 255,
  52, 255, 55, 255, 48, 255, 55, 255, 52, 255, 55, 255, 48, 255, 55, 255,
  59, 255, 62, 255, 55, 255, 62, 255, 59, 255, 62, 255, 55, 255, 62, 255,
  57, 255, 255, 255, 53, 255, 255, 255, 50, 255, 255, 255, 53, 255, 255, 255,
  53, 255, 255, 255, 50, 255, 255, 255, 46, 255, 255, 255, 50, 255, 255, 255,
  60, 255, 255, 255, 57, 255, 255, 255, 53, 255, 255, 255, 57, 255, 255, 255,
  62, 255, 255, 255, 59, 255, 255, 255, 55, 255, 255, 255, 59, 255, 255, 255,
  60, 255, 64, 255, 57, 255, 64, 255, 60, 255, 64, 255, 57, 255, 64, 255,
  57, 255, 255, 255, 60, 255, 255, 255, 64, 255, 255, 255, 57, 255, 255, 255,
};
const uint8_t bassSong[256] PROGMEM = {
  45, 255, 255, 255, 255, 255, 255, 255, 45, 255, 255, 255, 255, 255, 255, 255,
  41, 255, 255, 255, 255, 255, 255, 255, 41, 255, 255, 255, 255, 255, 255, 255,
  45, 255, 45, 255, 52, 255, 45, 255, 45, 255, 57, 255, 52, 255, 45, 255,
  41, 255, 41, 255, 48, 255, 41, 255, 41, 255, 53, 255, 48, 255, 41, 255,
  36, 255, 36, 255, 43, 255, 36, 255, 36, 255, 48, 255, 43, 255, 36, 255,
  43, 255, 43, 255, 50, 255, 43, 255, 43, 255, 55, 255, 50, 255, 43, 255,
  45, 255, 255, 52, 45, 255, 45, 255, 52, 255, 255, 45, 45, 255, 52, 255,
  41, 255, 255, 48, 41, 255, 41, 255, 48, 255, 255, 41, 41, 255, 48, 255,
  36, 255, 255, 43, 36, 255, 36, 255, 43, 255, 255, 36, 36, 255, 43, 255,
  43, 255, 255, 50, 43, 255, 43, 255, 50, 255, 255, 43, 43, 255, 50, 255,
  38, 255, 255, 255, 255, 255, 255, 255, 45, 255, 255, 255, 255, 255, 255, 255,
  46, 255, 255, 255, 255, 255, 255, 255, 53, 255, 255, 255, 255, 255, 255, 255,
  41, 255, 255, 255, 255, 255, 255, 255, 48, 255, 255, 255, 255, 255, 255, 255,
  43, 255, 255, 255, 255, 255, 255, 255, 50, 255, 255, 255, 255, 255, 255, 255,
  45, 255, 255, 52, 45, 255, 45, 255, 52, 255, 255, 45, 45, 255, 52, 255,
  45, 255, 255, 255, 255, 255, 255, 255, 45, 255, 255, 255, 255, 255, 255, 255,
};
const uint8_t drumSong[256] PROGMEM = {
  4, 0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0,
  4, 0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 4, 0, 6, 0, 4, 0, 5, 0, 4, 0, 6, 0, 4, 0,
  5, 0, 4, 0, 6, 0, 4, 0, 5, 0, 4, 0, 6, 0, 4, 0,
  5, 0, 4, 0, 6, 0, 4, 0, 5, 0, 4, 0, 6, 0, 4, 0,
  5, 0, 4, 0, 6, 0, 4, 0, 5, 0, 4, 0, 6, 0, 5, 0,
  5, 0, 4, 0, 7, 0, 4, 0, 5, 0, 4, 0, 7, 0, 4, 0,
  5, 0, 0, 0, 6, 0, 0, 0, 5, 0, 0, 0, 6, 0, 0, 0,
};
const int8_t leadWave[256] PROGMEM = {
  0, 7, 13, 20, 27, 33, 39, 46, 52, 58, 64, 69, 75, 80, 85, 89,
  94, 98, 102, 106, 109, 112, 115, 117, 120, 121, 123, 124, 125, 126, 127, 127,
  127, 127, 126, 126, 125, 124, 123, 121, 120, 118, 116, 115, 113, 111, 109, 107,
  105, 103, 101, 100, 98, 96, 95, 93, 92, 91, 90, 89, 88, 87, 87, 87,
  86, 87, 87, 87, 88, 89, 90, 91, 92, 93, 95, 96, 98, 100, 101, 103,
  105, 107, 109, 111, 113, 115, 116, 118, 120, 121, 123, 124, 125, 126, 126, 127,
  127, 127, 127, 126, 125, 124, 123, 121, 120, 117, 115, 112, 109, 106, 102, 98,
  94, 89, 85, 80, 75, 69, 64, 58, 52, 46, 39, 33, 27, 20, 13, 7,
  0, -7, -13, -20, -27, -33, -39, -46, -52, -58, -64, -69, -75, -80, -85, -89,
  -94, -98, -102, -106, -109, -112, -115, -117, -120, -121, -123, -124, -125, -126, -127, -127,
  -127, -127, -126, -126, -125, -124, -123, -121, -120, -118, -116, -115, -113, -111, -109, -107,
  -105, -103, -101, -100, -98, -96, -95, -93, -92, -91, -90, -89, -88, -87, -87, -87,
  -86, -87, -87, -87, -88, -89, -90, -91, -92, -93, -95, -96, -98, -100, -101, -103,
  -105, -107, -109, -111, -113, -115, -116, -118, -120, -121, -123, -124, -125, -126, -126, -127,
  -127, -127, -127, -126, -125, -124, -123, -121, -120, -117, -115, -112, -109, -106, -102, -98,
  -94, -89, -85, -80, -75, -69, -64, -58, -52, -46, -39, -33, -27, -20, -13, -7,
};
const int8_t harmWave[256] PROGMEM = {
  -127, -125, -123, -121, -119, -117, -115, -113, -111, -109, -107, -105, -103, -101, -99, -97,
  -95, -93, -91, -89, -87, -85, -83, -81, -79, -77, -75, -73, -71, -69, -67, -65,
  -63, -61, -59, -57, -55, -53, -51, -49, -47, -45, -43, -41, -39, -37, -35, -33,
  -31, -29, -27, -25, -23, -21, -19, -17, -15, -13, -11, -9, -7, -5, -3, -1,
  1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31,
  33, 35, 37, 39, 41, 43, 45, 47, 49, 51, 53, 55, 57, 59, 61, 63,
  65, 67, 69, 71, 73, 75, 77, 79, 81, 83, 85, 87, 89, 91, 93, 95,
  97, 99, 101, 103, 105, 107, 109, 111, 113, 115, 117, 119, 121, 123, 125, 127,
  127, 125, 123, 121, 119, 117, 115, 113, 111, 109, 107, 105, 103, 101, 99, 97,
  95, 93, 91, 89, 87, 85, 83, 81, 79, 77, 75, 73, 71, 69, 67, 65,
  63, 61, 59, 57, 55, 53, 51, 49, 47, 45, 43, 41, 39, 37, 35, 33,
  31, 29, 27, 25, 23, 21, 19, 17, 15, 13, 11, 9, 7, 5, 3, 1,
  -1, -3, -5, -7, -9, -11, -13, -15, -17, -19, -21, -23, -25, -27, -29, -31,
  -33, -35, -37, -39, -41, -43, -45, -47, -49, -51, -53, -55, -57, -59, -61, -63,
  -65, -67, -69, -71, -73, -75, -77, -79, -81, -83, -85, -87, -89, -91, -93, -95,
  -97, -99, -101, -103, -105, -107, -109, -111, -113, -115, -117, -119, -121, -123, -125, -127,
};
const int8_t bassWave[256] PROGMEM = {
  0, 6, 11, 17, 23, 28, 34, 39, 45, 50, 55, 60, 65, 70, 74, 79,
  83, 87, 91, 94, 98, 101, 104, 107, 110, 112, 114, 116, 118, 120, 121, 123,
  124, 125, 125, 126, 126, 127, 127, 127, 127, 127, 127, 126, 126, 125, 125, 124,
  124, 123, 122, 122, 121, 120, 120, 119, 119, 118, 118, 118, 117, 117, 117, 117,
  117, 117, 117, 117, 117, 118, 118, 118, 119, 119, 120, 120, 121, 122, 122, 123,
  124, 124, 125, 125, 126, 126, 127, 127, 127, 127, 127, 127, 126, 126, 125, 125,
  124, 123, 121, 120, 118, 116, 114, 112, 110, 107, 104, 101, 98, 94, 91, 87,
  83, 79, 74, 70, 65, 60, 55, 50, 45, 39, 34, 28, 23, 17, 11, 6,
  0, -6, -11, -17, -23, -28, -34, -39, -45, -50, -55, -60, -65, -70, -74, -79,
  -83, -87, -91, -94, -98, -101, -104, -107, -110, -112, -114, -116, -118, -120, -121, -123,
  -124, -125, -125, -126, -126, -127, -127, -127, -127, -127, -127, -126, -126, -125, -125, -124,
  -124, -123, -122, -122, -121, -120, -120, -119, -119, -118, -118, -118, -117, -117, -117, -117,
  -117, -117, -117, -117, -117, -118, -118, -118, -119, -119, -120, -120, -121, -122, -122, -123,
  -124, -124, -125, -125, -126, -126, -127, -127, -127, -127, -127, -127, -126, -126, -125, -125,
  -124, -123, -121, -120, -118, -116, -114, -112, -110, -107, -104, -101, -98, -94, -91, -87,
  -83, -79, -74, -70, -65, -60, -55, -50, -45, -39, -34, -28, -23, -17, -11, -6,
};

static void triggerNote(Voice &v, uint8_t midi) {
  v.inc = pgm_read_word(&midiInc[midi]);
  v.phase = 0;                 // start at a zero crossing: no click
  v.env = 0;
  v.state = ENV_ATTACK;
  v.timer = 0;
}

static void releaseNote(Voice &v) {
  if (v.state != ENV_OFF) { v.state = ENV_RELEASE; v.timer = 3; }
}

static void updateEnvelope(Voice &v) {
  switch (v.state) {
    case ENV_ATTACK:
      v.env += 3;                       // 0..255 in ~85 samples = ~8 ms
      if (v.env >= 255) { v.env = 255; v.state = ENV_DECAY; v.timer = 16; }
      break;
    case ENV_DECAY:
      if (--v.timer == 0) {             // -1 every 16 samples: 255->165 in ~180 ms
        v.timer = 16;
        if (v.env > 165) v.env--; else v.state = ENV_SUSTAIN;
      }
      break;
    case ENV_RELEASE:
      if (--v.timer == 0) {             // -1 every 3 samples: ~60 ms release
        v.timer = 3;
        if (v.env > 0) v.env--; else { v.env = 0; v.state = ENV_OFF; }
      }
      break;
    default: break;                     // SUSTAIN / OFF: hold
  }
}

static int16_t renderVoice(Voice &v, const int8_t *wave) {
  int8_t s = (int8_t)pgm_read_byte(wave + (v.phase >> 8));
  v.phase += v.inc;
  return ((int16_t)s * v.env) >> 8;
}

static void triggerDrum(uint8_t mode) {
  drumMode = mode;
  drumEnv = 255;
}

static int16_t renderDrum() {
  if (drumEnv == 0) return 0;
  // Decay the drum envelope (fast for kick, slower for snare/hat).
  int d = drumMode == DRUM_KICK  ? (drumEnv >> 3) + 2
        : drumMode == DRUM_SNARE ? (drumEnv >> 5) + 1
                                 : (drumEnv >> 4) + 1;
  drumEnv = (d >= drumEnv) ? 0 : drumEnv - d;

  lfsr ^= (uint16_t)(lfsr << 7);
  lfsr ^= (uint16_t)(lfsr >> 9);
  lfsr ^= (uint16_t)(lfsr << 8);
  int8_t n = (int8_t)(lfsr >> 8);

  int16_t s;
  if (drumMode == DRUM_KICK) {           // heavily low-passed noise: thump
    drumLP += (n - drumLP) >> 2;
    s = drumLP;
  } else if (drumMode == DRUM_SNARE) {   // mild low-pass: body + noise
    drumLP += (n - drumLP) >> 1;
    s = drumLP;
  } else {                               // hat: raw noise minus previous = hiss
    s = (int16_t)n - prevNoise;
    if (s > 127) s = 127; else if (s < -127) s = -127;
  }
  prevNoise = n;
  return ((int16_t)s * drumEnv) >> 8;
}

static void handleVoice(const uint8_t *song, Voice &v) {
  uint8_t byte = pgm_read_byte(song + curStep);
  if (byte == 0) releaseNote(v);
  else if (byte != 0xFF) triggerNote(v, byte);   // 0xFF = hold
}

static void handleStep() {
  handleVoice(leadSong, leadVoice);
  handleVoice(harmSong, harmVoice);
  handleVoice(bassSong, bassVoice);
  uint8_t drum = pgm_read_byte(drumSong + curStep);
  if (drum & 1) triggerDrum(DRUM_KICK);
  else if (drum & 2) triggerDrum(DRUM_SNARE);
  else if (drum & 4) triggerDrum(DRUM_HAT);
}

ISR(TIMER1_COMPA_vect) {
  uint16_t start = TCNT1;               // ~0: counter resets on this compare

  if (--stepTimer == 0) {               // sequencer: one 16th note every 1000 samples
    stepTimer = STEP_SAMPLES;
    curStep++;                          // uint8_t wraps 255 -> 0: song loops
    handleStep();
  }

  updateEnvelope(leadVoice);
  updateEnvelope(harmVoice);
  updateEnvelope(bassVoice);

  int16_t mix = renderVoice(leadVoice, leadWave) * 2
              + renderVoice(harmVoice, harmWave)
              + renderVoice(bassVoice, bassWave) * 2
              + renderDrum() * 2;
  if (mix > 511) mix = 511; else if (mix < -511) mix = -511;
  OCR2B = (uint8_t)(128 + (mix >> 2));  // centre 128 = 50% duty

  uint16_t elapsed = TCNT1 - start;
  isrCyclesTotal += elapsed;
  if (elapsed > isrCyclesMax) isrCyclesMax = elapsed;
  static uint16_t count = 0;
  if (++count >= 16000) { count = 0; reportReady = true; }  // every 2 s
}

void setup() {
  // Pin 3 = Timer2 OC2B, 8-bit fast PWM, prescaler 1 (62.5 kHz).
  DDRD |= (1 << 3);
  TCCR2A = 0x23;                        // COM2B = non-inverting, WGM21:20 = 11
  TCCR2B = 0x01;                        // WGM22 = 0, prescaler 1
  OCR2B = 128;

  // Timer1: CTC on OCR1A, prescaler 1 -> interrupt every 2000 cycles.
  TCCR1A = 0;
  TCCR1B = (1 << WGM12) | (1 << CS10);
  OCR1A = SAMPLE_PERIOD - 1;
  TIMSK1 |= (1 << OCIE1A);

  Serial.begin(9600);
  handleStep();                         // sound step 0 immediately
  sei();
}

void loop() {
  if (!reportReady) return;
  reportReady = false;
  uint32_t avg = isrCyclesTotal / 16000;
  Serial.print("ISR avg ");  Serial.print(avg);
  Serial.print(" cyc, max "); Serial.print(isrCyclesMax);
  Serial.print(" cyc, load "); Serial.print(avg * 100 / SAMPLE_PERIOD);
  Serial.println("% (8000 Hz sample rate)");
  isrCyclesTotal = 0;
  isrCyclesMax = 0;
}
