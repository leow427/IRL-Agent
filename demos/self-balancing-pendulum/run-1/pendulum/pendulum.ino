// Cart + inverted pendulum: swing up from hanging, then balance.
//
// Swing-up: watch the pendulum at the bottom of each swing. Its energy
// is read off the previous swing's highest point (there the speed is
// zero, so E = m g l cos(theta)). The cart then makes one smooth
// cosine move to a position sized by the energy still missing, in the
// direction that makes the pendulum gain energy. Repeating this pumps
// the swing up while the cart stays within +/-13 cm. If the pendulum
// starts turning full circles (two down-crossings in the same
// direction) the cart brakes it instead.
//
// Balance: linearised model about upright, state feedback designed
// with LQR (plus an integral term on cart position so dry friction
// cannot leave the cart stuck off-centre). The force is converted
// back through the motor model: u = F/stall + v/free_speed.
//
// No libraries. Encoders: pendulum pins 2,3 (2000 counts/rev),
// cart pins 4,5 (5 counts/mm), all four edges. Motor: pin 8
// direction (high = positive), pin 9 PWM.

#include <math.h>

// --- nominal plant (design values) -------------------------------------
const float M_CART = 0.5f;    // kg
const float M_PEND = 0.1f;    // kg
const float LEN    = 0.3f;    // m
const float GRAV   = 9.81f;
const float STALL  = 8.0f;    // N at full PWM, standing still
const float FREE_V = 2.0f;    // m/s at full PWM

// --- swing-up tuning ----------------------------------------------------
const float SWING_AMAX = 0.13f;   // m, largest cart shift
const float SWING_AMIN = 0.08f;   // m, smallest useful shift
const float SWING_GAIN = 0.30f;   // shift size per joule of missing energy
const float SWING_T    = 0.35f;   // s, duration of one cart shift
const float EDES       = M_PEND * GRAV * LEN;  // energy of upright at rest

// --- balance (LQR, integral) -------------------------------------------
// F = KX*x + KV*v + KTH*theta + KW*omega + KI*integral(x)
const float KX  = 23.654f;
const float KV  = 16.246f;
const float KTH = 63.556f;
const float KW  = 11.855f;
const float KI  = 14.142f;

// --- state ---------------------------------------------------------------
volatile int32_t pend_counts = 0;
volatile int32_t cart_counts = 0;
static uint8_t pend_state = 0;
static uint8_t cart_state = 0;

// quadrature delta[previous][current], state = (A<<1)|B
static const int8_t QDELTA[4][4] = {
  { 0,  1, -1,  0},
  {-1,  0,  0,  1},
  { 1,  0,  0, -1},
  { 0, -1,  1,  0}
};

const int16_t SIN_TBL[256] PROGMEM = {
  0, 245, 491, 736, 980, 1224, 1467, 1710,
  1951, 2191, 2430, 2667, 2903, 3137, 3369, 3599,
  3827, 4052, 4276, 4496, 4714, 4929, 5141, 5350,
  5556, 5758, 5957, 6152, 6344, 6532, 6716, 6895,
  7071, 7242, 7410, 7572, 7730, 7883, 8032, 8176,
  8315, 8449, 8577, 8701, 8819, 8932, 9040, 9142,
  9239, 9330, 9415, 9495, 9569, 9638, 9700, 9757,
  9808, 9853, 9892, 9925, 9952, 9973, 9988, 9997,
  10000, 9997, 9988, 9973, 9952, 9925, 9892, 9853,
  9808, 9757, 9700, 9638, 9569, 9495, 9415, 9330,
  9239, 9142, 9040, 8932, 8819, 8701, 8577, 8449,
  8315, 8176, 8032, 7883, 7730, 7572, 7410, 7242,
  7071, 6895, 6716, 6532, 6344, 6152, 5957, 5758,
  5556, 5350, 5141, 4929, 4714, 4496, 4276, 4052,
  3827, 3599, 3369, 3137, 2903, 2667, 2430, 2191,
  1951, 1710, 1467, 1224, 980, 736, 491, 245,
  0, -245, -491, -736, -980, -1224, -1467, -1710,
  -1951, -2191, -2430, -2667, -2903, -3137, -3369, -3599,
  -3827, -4052, -4276, -4496, -4714, -4929, -5141, -5350,
  -5556, -5758, -5957, -6152, -6344, -6532, -6716, -6895,
  -7071, -7242, -7410, -7572, -7730, -7883, -8032, -8176,
  -8315, -8449, -8577, -8701, -8819, -8932, -9040, -9142,
  -9239, -9330, -9415, -9495, -9569, -9638, -9700, -9757,
  -9808, -9853, -9892, -9925, -9952, -9973, -9988, -9997,
  -10000, -9997, -9988, -9973, -9952, -9925, -9892, -9853,
  -9808, -9757, -9700, -9638, -9569, -9495, -9415, -9330,
  -9239, -9142, -9040, -8932, -8819, -8701, -8577, -8449,
  -8315, -8176, -8032, -7883, -7730, -7572, -7410, -7242,
  -7071, -6895, -6716, -6532, -6344, -6152, -5957, -5758,
  -5556, -5350, -5141, -4929, -4714, -4496, -4276, -4052,
  -3827, -3599, -3369, -3137, -2903, -2667, -2430, -2191,
  -1951, -1710, -1467, -1224, -980, -736, -491, -245,
};
const int16_t COS_TBL[256] PROGMEM = {
  10000, 9997, 9988, 9973, 9952, 9925, 9892, 9853,
  9808, 9757, 9700, 9638, 9569, 9495, 9415, 9330,
  9239, 9142, 9040, 8932, 8819, 8701, 8577, 8449,
  8315, 8176, 8032, 7883, 7730, 7572, 7410, 7242,
  7071, 6895, 6716, 6532, 6344, 6152, 5957, 5758,
  5556, 5350, 5141, 4929, 4714, 4496, 4276, 4052,
  3827, 3599, 3369, 3137, 2903, 2667, 2430, 2191,
  1951, 1710, 1467, 1224, 980, 736, 491, 245,
  0, -245, -491, -736, -980, -1224, -1467, -1710,
  -1951, -2191, -2430, -2667, -2903, -3137, -3369, -3599,
  -3827, -4052, -4276, -4496, -4714, -4929, -5141, -5350,
  -5556, -5758, -5957, -6152, -6344, -6532, -6716, -6895,
  -7071, -7242, -7410, -7572, -7730, -7883, -8032, -8176,
  -8315, -8449, -8577, -8701, -8819, -8932, -9040, -9142,
  -9239, -9330, -9415, -9495, -9569, -9638, -9700, -9757,
  -9808, -9853, -9892, -9925, -9952, -9973, -9988, -9997,
  -10000, -9997, -9988, -9973, -9952, -9925, -9892, -9853,
  -9808, -9757, -9700, -9638, -9569, -9495, -9415, -9330,
  -9239, -9142, -9040, -8932, -8819, -8701, -8577, -8449,
  -8315, -8176, -8032, -7883, -7730, -7572, -7410, -7242,
  -7071, -6895, -6716, -6532, -6344, -6152, -5957, -5758,
  -5556, -5350, -5141, -4929, -4714, -4496, -4276, -4052,
  -3827, -3599, -3369, -3137, -2903, -2667, -2430, -2191,
  -1951, -1710, -1467, -1224, -980, -736, -491, -245,
  0, 245, 491, 736, 980, 1224, 1467, 1710,
  1951, 2191, 2430, 2667, 2903, 3137, 3369, 3599,
  3827, 4052, 4276, 4496, 4714, 4929, 5141, 5350,
  5556, 5758, 5957, 6152, 6344, 6532, 6716, 6895,
  7071, 7242, 7410, 7572, 7730, 7883, 8032, 8176,
  8315, 8449, 8577, 8701, 8819, 8932, 9040, 9142,
  9239, 9330, 9415, 9495, 9569, 9638, 9700, 9757,
  9808, 9853, 9892, 9925, 9952, 9973, 9988, 9997,
};

static float fast_sin(float a) {
  while (a < 0.0f) a += 2.0f * PI; while (a >= 2.0f * PI) a -= 2.0f * PI;
  float x = a * (256.0f / (2.0f * PI));
  int i = (int)x; float f = x - i;
  float v0 = (int16_t)pgm_read_word(&SIN_TBL[i]);
  float v1 = (int16_t)pgm_read_word(&SIN_TBL[(i + 1) & 255]);
  return (v0 + f * (v1 - v0)) * 0.0001f;
}
static float fast_cos(float a) {
  while (a < 0.0f) a += 2.0f * PI; while (a >= 2.0f * PI) a -= 2.0f * PI;
  float x = a * (256.0f / (2.0f * PI));
  int i = (int)x; float f = x - i;
  float v0 = (int16_t)pgm_read_word(&COS_TBL[i]);
  float v1 = (int16_t)pgm_read_word(&COS_TBL[(i + 1) & 255]);
  return (v0 + f * (v1 - v0)) * 0.0001f;
}
static bool initialized = false;

static float   x_est = 0.0f;        // m
static float   th_cont = PI;        // rad, continuous; starts hanging
static float   v_est = 0.0f;        // m/s
static float   w_est = 0.0f;        // rad/s
static int32_t last_pend_counts = 0;
static int32_t last_cart_counts = 0;

static uint32_t ticks = 0;
static uint32_t skipped_ticks = 0;
static uint8_t  mode = 0;           // 0 = swing, 1 = balance
static float    integ = 0.0f;       // integral of x in balance

// swing-up bookkeeping
static float   prev_thw = -PI;
static int     prev_wsign = 1;
static float   e_pos = -EDES, e_neg = -EDES;  // energy at last +/- peaks
static float   x_target = 0.12f;  // gentle opening shift
static float   shift_from = 0.0f, shift_to = 0.12f;
static uint32_t shift_start = 0;
static bool    shifting = true;
static float   shift_T = 0.42f;    // gentle opening shifts
static bool    weak_mode = true;   // gentle until the opening decision is made
static bool    decided = false;
static int     sat_ticks = 0;
static bool    braking = false;
static int     last_cross = 0, cross_run = 0;

static float wrap_pi(float a) {
  while (a > PI) a -= 2.0f * PI;
  while (a < -PI) a += 2.0f * PI;
  return a;
}

static void set_motor(float u) {  // u in [-1, 1]
  if (u >= 0.0f) PORTB |= 0x01; else PORTB &= ~0x01;
  int pwm = (int)(fabsf(u) * 255.0f + 0.5f);
  if (pwm > 255) pwm = 255;
  OCR1A = (uint8_t)pwm;
}

static void control_tick() {
  if (!initialized) return;
  ticks++;
  const float dt = 0.002f;

  // --- read encoder deltas ---------------------------------------------
  int32_t pc = pend_counts, cc = cart_counts;
  int32_t dpend = pc - last_pend_counts;
  int32_t dcart = cc - last_cart_counts;
  last_pend_counts = pc; last_cart_counts = cc;

  th_cont += dpend * (2.0f * PI / 2000.0f);
  x_est   += dcart * (1.0f / 5000.0f);

  float w_inst = dpend * (2.0f * PI / 2000.0f) / dt;
  float v_inst = dcart * (1.0f / 5000.0f) / dt;
  // first-order velocity filters (tau_w = 8 ms, tau_v = 10 ms)
  w_est += 0.20f * (w_inst - w_est);  // tau_w = 8 ms
  v_est += 0.1667f * (v_inst - v_est);  // tau_v = 10 ms
  sei();  // allow encoder ISRs to nest while we do the math below

  float thw = wrap_pi(th_cont);
  float t = ticks * dt;
  float Fdes;

  if (mode == 0) {  // ---------------- swing up ----------------
    // peak detection: omega changes sign -> pendulum at its extreme
    int wsign = (w_est >= 0.0f) ? 1 : -1;
    if (wsign != prev_wsign && fabsf(w_est) < 1.5f) {
      braking = false;
      float epk = EDES * fast_cos(thw);
      if (thw > 0.0f) e_pos = epk; else e_neg = epk;

    }
    prev_wsign = wsign;
    if (fabsf(w_est) > 12.5f) braking = true;
    if (braking && fabsf(w_est) < 7.0f) braking = false;

    if (braking) {
      float wc = w_est * fast_cos(thw);
      Fdes = (wc > 0.0f ? 7.0f : (wc < 0.0f ? -7.0f : 0.0f)) - 10.0f * x_est;
    } else {
      // down-crossing: wrapped angle jumps from +PI to -PI or back
      int crossed = 0;
      if (prev_thw > 3.0f && thw < -3.0f) crossed = 1;
      else if (prev_thw < -3.0f && thw > 3.0f) crossed = -1;
      prev_thw = thw;
      if (crossed != 0) {
        if (crossed == last_cross) cross_run++; else cross_run = 1;
        last_cross = crossed;
        if (cross_run >= 2) braking = true;  // turning full circles
      }
      if (!braking && crossed != 0 && t > 0.1f) {
        float deficit = EDES - (crossed > 0 ? e_neg : e_pos);
        if (fabsf(deficit) < 0.02f) {
          x_target = 0.0f;
        } else {
          float ae = SWING_GAIN * fabsf(deficit);
          if (ae < SWING_AMIN) ae = SWING_AMIN;
          if (ae > (weak_mode ? 0.12f : SWING_AMAX)) ae = weak_mode ? 0.12f : SWING_AMAX;
          if (crossed > 0) x_target = (deficit > 0.0f) ? ae : -ae;
          else             x_target = (deficit > 0.0f) ? -ae : ae;
        }
        shift_from = x_est; shift_to = x_target;
        shift_start = ticks; shifting = true;
      }

      float ades;
      if (shifting) {
        float el = (ticks - shift_start) * dt;
        if (el >= shift_T) {
          sat_ticks = 0;
          // Decide once, from the first full shift (the second shift
          // overall), whether the motor can keep up: a weak motor is
          // still chasing the target when the shift ends. Capable
          // motors switch to bigger, faster shifts.
          if (!decided && fabsf(shift_to - shift_from) > 0.2f) {
            decided = true;
            if (v_est * (shift_to > shift_from ? 1.0f : -1.0f) < 0.15f) {
              weak_mode = false; shift_T = SWING_T;
            }
          }
          shifting = false;
          ades = -100.0f * (x_est - shift_to) - 20.0f * v_est;
        } else {
          float ph = PI * el / shift_T;
          float dxs = shift_to - shift_from;
          float xref = shift_from + dxs * (0.5f - 0.5f * fast_cos(ph));
          float vref = dxs * (PI / (2.0f * shift_T)) * fast_sin(ph);
          float aref = dxs * (PI * PI / (2.0f * shift_T * shift_T)) * fast_cos(ph);
          ades = 0.6f * aref - 140.0f * (x_est - xref) - 26.0f * (v_est - vref);
        }
      } else {
        ades = -100.0f * (x_est - x_target) - 20.0f * v_est;
      }
      // inverse dynamics: cart acceleration -> motor force
      float s = fast_sin(thw), c = fast_cos(thw);
      Fdes = (M_CART + M_PEND * s * s) * ades
           - M_PEND * LEN * w_est * w_est * s
           + M_PEND * GRAV * s * c;

      // catch it at the top?
      float E = 0.5f * M_PEND * LEN * LEN * w_est * w_est + EDES * fast_cos(thw);
      if (fabsf(thw) < 0.30f && fabsf(w_est) < 2.2f &&
          fabsf(EDES - E) < 0.05f && fabsf(x_est) < 0.22f && t > 0.3f) {
        mode = 1; integ = 0.0f;
      }
    }
  } else {  // ---------------- balance ----------------
    integ += x_est * dt;
    if (integ > 0.5f) integ = 0.5f;
    if (integ < -0.5f) integ = -0.5f;
    Fdes = KX * x_est + KV * v_est + KTH * thw + KW * w_est + KI * integ;
    if (fabsf(thw) > 0.6f || fabsf(w_est) > 3.0f) {
      mode = 0; integ = 0.0f; shifting = false; x_target = 0.0f;
    }
  }

  // keep off the end stops
  if (fabsf(x_est) > 0.25f) Fdes -= 40.0f * (fabsf(x_est) - 0.25f) * (x_est > 0.0f ? 1.0f : -1.0f);
  if (fabsf(x_est) > 0.35f) Fdes = (x_est > 0.0f) ? -8.0f : 8.0f;
  if (Fdes > 8.0f) Fdes = 8.0f;
  if (Fdes < -8.0f) Fdes = -8.0f;

  // invert motor model F = STALL * (u - v / FREE_V)
  float u = Fdes * 0.125f + v_est * 0.5f;
  if (u > 1.0f) u = 1.0f;
  if (u < -1.0f) u = -1.0f;
  set_motor(u);
  if (mode == 0 && shifting) {
    if (u >= 0.99f || u <= -0.99f) sat_ticks++;
  }
}



// --- encoder interrupts ----------------------------------------------------
ISR(INT0_vect) {  // pendulum pin 2
  uint8_t s = (((PIND >> 2) & 1) << 1) | ((PIND >> 3) & 1);  // (pin2<<1)|pin3
  pend_counts += QDELTA[pend_state][s];
  pend_state = s;
}
ISR(INT1_vect) {  // pendulum pin 3
  uint8_t s = (((PIND >> 2) & 1) << 1) | ((PIND >> 3) & 1);
  pend_counts += QDELTA[pend_state][s];
  pend_state = s;
}
ISR(PCINT2_vect) {  // cart pins 4,5
  uint8_t s = (((PIND >> 4) & 1) << 1) | ((PIND >> 5) & 1);
  cart_counts += QDELTA[cart_state][s];
  cart_state = s;
}
static bool control_busy = false;
ISR(TIMER2_COMPA_vect) {
  if (!control_busy) { control_busy = true; control_tick(); control_busy = false; } else skipped_ticks++;
}

void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(3, INPUT_PULLUP);
  pinMode(4, INPUT_PULLUP);
  pinMode(5, INPUT_PULLUP);
  pinMode(8, OUTPUT);
  pinMode(9, OUTPUT);

  pend_state = (((PIND >> 2) & 1) << 1) | ((PIND >> 3) & 1);
  cart_state = (((PIND >> 4) & 1) << 1) | ((PIND >> 5) & 1);

  // Timer1: fast PWM, 8-bit, prescaler 1 -> pin 9
  TCCR1A = (1 << COM1A1) | (1 << WGM10);
  TCCR1B = (1 << WGM12) | (1 << CS10);
  OCR1A = 0;

  // Timer2: CTC at 500 Hz (prescaler 128)
  TCCR2A = (1 << WGM21);
  TCCR2B = (1 << CS22) | (1 << CS20);  // prescaler 128
  OCR2A = 249;
  TIMSK2 = (1 << OCIE2A);
  TCNT2 = 0;

  // external interrupts on both edges of pins 2 and 3
  EICRA = (1 << ISC00) | (1 << ISC10);
  EIMSK = (1 << INT0) | (1 << INT1);
  // pin-change interrupt for port D, pins 4 and 5 only
  PCICR = (1 << PCIE2);
  PCMSK2 = (1 << PCINT4) | (1 << PCINT5);

  initialized = true;
  sei();
}

void loop() {
  // all control runs in the 500 Hz timer interrupt
}
