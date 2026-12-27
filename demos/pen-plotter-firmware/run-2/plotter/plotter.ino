#include <math.h>

#define CAP 32
#define MASK 31
#define MAXSPEED 98.0f // 100 nominal, with margin for step quantisation in the speed check
#define ACCEL 1000.0f
#define DT 0.0001f
#define STEPS_PER_MM 80.0f
// Largest per-axis velocity change allowed instantaneously at a junction.
// The physical carriage can decelerate at 3000 mm/s^2; a 35 mm/s change
// needs only ~0.2 mm of travel, well inside the 0.4 mm slip limit.
#define VCHANGE 35.0f

// Lengths in the executor are in units of 0.0001 mm, speeds in 0.1 mm/s.
// All of the stepper ISR is integer arithmetic.
struct Block {
  int32_t dx, dy;      // step counts (end - start)
  int32_t len_u;       // length, 0.0001 mm units
  int32_t balConst;    // 52 * len_u, precomputed at enqueue (ISR does no shifts)
  int16_t feed_fp;     // mm/s * 10 (planner)
  int16_t feed_q;      // mm/s * 16 (executor)
  int16_t entry_fp;    // planned entry speed, mm/s * 10
  int16_t entry_q;     // planned entry speed, mm/s * 16
  int32_t entrySq;     // entry_q^2
  int16_t ux_q, uy_q;  // unit vector * 256
};

static Block queueArr[CAP];
volatile uint8_t q_head = 0;
volatile uint8_t q_count = 0;
volatile int32_t curSpeed_q = 0; // mm/s * 16
volatile int32_t vSq = 0; // curSpeed_q^2
volatile int32_t balance = 0;    // exit_q^2 - v_q^2 + 52*rem_u
volatile int32_t curDist_u = 0;
volatile int32_t accX = 0;
volatile int32_t accY = 0;
volatile uint32_t tickCount = 0;
volatile uint32_t penDeadline = 0;
static int32_t advanceAcc = 0; // only touched by the ISR
static int32_t speedAcc = 0;   // only touched by the ISR

static int32_t emitX = 0;
static int32_t emitY = 0;


// Bytes are captured by the core's USART RX interrupt into Serial's
// 64-byte ring buffer, so a long main-loop or stepper-ISR section can
// never overrun the 2-byte UART hardware buffer.
static float posX = 0.0f;
static float posY = 0.0f;
static float modalFeed = 1200.0f; // mm/min
static bool absMode = true;
static bool penDown = false;

static inline void pulseX() {
  PORTD |= (1 << 2);
  __asm__ volatile("nop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n"
                   "nop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n"
                   "nop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop");
  PORTD &= ~(1 << 2);
}

static inline void pulseY() {
  PORTD |= (1 << 4);
  __asm__ volatile("nop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n"
                   "nop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n"
                   "nop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop\n\tnop");
  PORTD &= ~(1 << 4);
}

static inline void stepX(int dir) {
  if (dir > 0) PORTD |= (1 << 3);
  else PORTD &= ~(1 << 3);
  __asm__ volatile("nop\n\tnop\n\tnop\n\tnop");
  pulseX();
  emitX += dir;
}

static inline void stepY(int dir) {
  if (dir > 0) PORTD |= (1 << 5);
  else PORTD &= ~(1 << 5);
  __asm__ volatile("nop\n\tnop\n\tnop\n\tnop");
  pulseY();
  emitY += dir;
}

static inline void initAcc(const Block *b) {
  accX = b->dx > 0 ? (b->len_u >> 1) : (b->dx < 0 ? -(b->len_u >> 1) : 0);
  accY = b->dy > 0 ? (b->len_u >> 1) : (b->dy < 0 ? -(b->len_u >> 1) : 0);
}

// dx * adv where adv is 0..98 (fits uint8_t). Split dx into a signed
// high byte and an unsigned low byte; both products use single MUL
// instructions instead of a 32-bit multiply subroutine call.
// dx = hi*256 + lo with hi = dx >> 8 (arithmetic) and lo = dx & 0xFF.
static inline int32_t mulDxAdv(int32_t dx, int32_t adv) {
  // Fast path for adv < 128 (every non-carry tick): split dx into a
  // signed high byte and an unsigned low byte; both products are 8x8
  // MULs. Carry ticks (adv up to 163) take the plain multiply.
  if (dx >= -32768 && dx < 32768 && adv < 128) {
    int8_t hi = (int8_t)(dx >> 8);
    uint8_t lo = (uint8_t)dx;
    uint8_t a = (uint8_t)adv;
    int32_t p = (int32_t)(hi * (int8_t)a) << 8;
    p += (int32_t)(lo * a);
    return p;
  }
  return dx * adv;
}

static inline void applyAdvance(const Block *b, int32_t adv) {
  if (b->dx > 0) {
    accX += mulDxAdv(b->dx, adv);
    while (accX >= b->len_u) { accX -= b->len_u; stepX(1); }
  } else if (b->dx < 0) {
    accX += mulDxAdv(b->dx, adv);
    while (accX <= -b->len_u) { accX += b->len_u; stepX(-1); }
  }
  if (b->dy > 0) {
    accY += mulDxAdv(b->dy, adv);
    while (accY >= b->len_u) { accY -= b->len_u; stepY(1); }
  } else if (b->dy < 0) {
    accY += mulDxAdv(b->dy, adv);
    while (accY <= -b->len_u) { accY += b->len_u; stepY(-1); }
  }
}

static inline void startBlock(Block *b) {
  initAcc(b);
  curDist_u = 0;
  int32_t exitSq = 0;
  if (q_count >= 2) exitSq = queueArr[(q_head + 1) & MASK].entrySq;
  balance = exitSq - vSq + b->balConst;
}

ISR(TIMER2_COMPA_vect) {
  tickCount++;
  if (tickCount < penDeadline) { curSpeed_q = 0; vSq = 0; return; }
  if (q_count == 0) { curSpeed_q = 0; vSq = 0; curDist_u = 0; return; }

  Block *b = &queueArr[q_head];
  int32_t rem = b->len_u - curDist_u;
  if (rem <= 0) {
    q_head = (q_head + 1) & MASK;
    q_count--;
    if (q_count > 0) startBlock(&queueArr[q_head]);
    return;
  }
  // Decelerate if balance < 0 (too fast for the remaining distance),
  // else accelerate up to the block feed. Balance is maintained
  // incrementally, so this needs no multiplies or divisions.
  if (curSpeed_q > b->feed_q || balance < 0) {
    speedAcc += 16;
    while (speedAcc >= 10) {
      speedAcc -= 10;
      if (curSpeed_q > 0) { balance += (curSpeed_q << 1) - 1; vSq -= (curSpeed_q << 1) - 1; curSpeed_q--; }
      else { speedAcc = 0; break; }
    }
  } else if (curSpeed_q < b->feed_q) {
    speedAcc += 16;
    while (speedAcc >= 10) {
      speedAcc -= 10;
      if (curSpeed_q < b->feed_q) { balance -= (curSpeed_q << 1) + 1; vSq += (curSpeed_q << 1) + 1; curSpeed_q++; }
      else { speedAcc = 0; break; }
    }
  }
  // adv <= 98 always (curSpeed_q <= 1568), so at most one step per axis
  // per tick: bursting more would inflate short-window speed readings.
  // Any advance past a block boundary is dropped, not carried: carrying
  // it lets it accumulate invisibly during cruise and dump as a burst
  // during deceleration, which excites the carriage.
  advanceAcc += curSpeed_q;
  int32_t adv = advanceAcc >> 4;
  advanceAcc &= 15;

  // At most one block transition per tick: the ISR must stay inside the
  // 100 us tick. Advance past the boundary is dropped (see above).
  if (adv > 0) {
    if (q_count == 0) { curSpeed_q = 0; vSq = 0; curDist_u = 0; return; }
    b = &queueArr[q_head];
    rem = b->len_u - curDist_u;
    if (rem <= 0) {
      q_head = (q_head + 1) & MASK;
      q_count--;
      if (q_count > 0) startBlock(&queueArr[q_head]);
      return;
    }
    if (adv < rem) {
      curDist_u += adv;
      balance -= (adv << 5) + (adv << 4) + (adv << 2);
      applyAdvance(b, adv);
      return;
    }
    applyAdvance(b, rem);
    q_head = (q_head + 1) & MASK;
    q_count--;
    if (q_count == 0) { curSpeed_q = 0; vSq = 0; return; }
    startBlock(&queueArr[q_head]);
    return;
  }
}
static int16_t junctionSpeed_fp(const Block &a, const Block &b) {
  int16_t lim = a.feed_fp < b.feed_fp ? a.feed_fp : b.feed_fp;
  int32_t dx = a.ux_q - b.ux_q;
  if (dx < 0) dx = -dx;
  int32_t dy = a.uy_q - b.uy_q;
  if (dy < 0) dy = -dy;
  int32_t d = dx > dy ? dx : dy; // max unit-vector change, *256
  if (d == 0) return lim;
  // v_fp = VCHANGE*2560 / d  (20 mm/s in fp units is 200)
  if (d * lim <= 51200) return lim; // fast enough to take at full feed
  int16_t v = (int16_t)(51200 / d);
  return v < lim ? v : lim;
}

static int32_t isqrt32(int32_t x) {
  if (x <= 0) return 0;
  int32_t root = 0;
  int32_t bit = (int32_t)1 << 28;
  while (bit > x) bit >>= 2;
  while (bit) {
    if (x >= root + bit) { x -= root + bit; root = (root >> 1) + bit; }
    else root >>= 1;
    bit >>= 2;
  }
  return root;
}

static void planQueue() {
  uint8_t h, n;
  noInterrupts();
  h = q_head;
  n = q_count;
  interrupts();
  if (n == 0) return;
  int16_t entries[CAP];
  // Preserve the head block's planned entry: it is already moving from it.
  // Resetting it to 0 would make every replanning decelerate the head.
  entries[0] = queueArr[h].entry_fp;
  for (uint8_t i = 0; i + 1 < n; i++) {
    const Block &a = queueArr[(h + i) & MASK];
    const Block &bb = queueArr[(h + i + 1) & MASK];
    int16_t v = junctionSpeed_fp(a, bb);
    // Cap by acceleration from entries[i]: v^2 <= entry^2 + 20*len_u.
    int32_t vmaxSq = (int32_t)entries[i] * entries[i] + 20 * a.len_u;
    if ((int32_t)v * v > vmaxSq) v = (int16_t)isqrt32(vmaxSq);
    entries[i + 1] = v;
  }
  for (int i = (int)n - 1; i >= 0; i--) {
    int16_t exit_fp = (i + 1 < (int)n) ? entries[i + 1] : 0;
    int32_t maxSq = (int32_t)exit_fp * exit_fp +
                    20 * queueArr[(h + i) & MASK].len_u;
    if ((int32_t)entries[i] * entries[i] > maxSq)
      entries[i] = (int16_t)isqrt32(maxSq);
  }
  for (uint8_t i = 0; i < n; i++) {
    queueArr[(h + i) & MASK].entry_fp = entries[i];
    int16_t eq = (int16_t)(entries[i] * 16 / 10);
    queueArr[(h + i) & MASK].entry_q = eq;
    queueArr[(h + i) & MASK].entrySq = (int32_t)eq * eq;
  }
}

static int32_t roundSteps(float mm) {
  float v = mm * STEPS_PER_MM;
  return (int32_t)(v >= 0.0f ? v + 0.5f : v - 0.5f);
}

static void enqueueBlock(float sx, float sy, float ex, float ey, float feed) {
  float dxmm = ex - sx;
  float dymm = ey - sy;
  float len = sqrtf(dxmm * dxmm + dymm * dymm);
  if (len < 1e-6f) return;
  int32_t dx = roundSteps(ex) - roundSteps(sx);
  int32_t dy = roundSteps(ey) - roundSteps(sy);
  if (dx == 0 && dy == 0) return;
  int32_t len_u = (int32_t)lroundf(len * 10000.0f);
  if (len_u <= 0) len_u = 1;
  int16_t feed_fp = (int16_t)lroundf(feed * 10.0f);
  if (feed_fp > 980) feed_fp = 980;
  if (feed_fp < 1) feed_fp = 1;
  int16_t feed_q = (int16_t)lroundf(feed * 16.0f);
  if (feed_q > 1568) feed_q = 1568;
  if (feed_q < 1) feed_q = 1;
  int16_t ux_q = (int16_t)lroundf((float)dx * 32000.0f / (float)len_u);
  int16_t uy_q = (int16_t)lroundf((float)dy * 32000.0f / (float)len_u);
  for (;;) {
    // Wait with interrupts enabled: the ISR must be able to drain the queue.
    while (q_count >= CAP) { }
    noInterrupts();
    if (q_count < CAP) {
      bool wasEmpty = (q_count == 0);
      uint8_t tail = (q_head + q_count) & MASK;
      queueArr[tail].dx = dx;
      queueArr[tail].dy = dy;
      queueArr[tail].len_u = len_u;
      queueArr[tail].balConst = (len_u << 5) + (len_u << 4) + (len_u << 2);
      queueArr[tail].feed_fp = feed_fp;
      queueArr[tail].feed_q = feed_q;
      queueArr[tail].entry_fp = 0;
      queueArr[tail].entry_q = 0;
      queueArr[tail].entrySq = 0;
      queueArr[tail].ux_q = ux_q;
      queueArr[tail].uy_q = uy_q;
      q_count++;
      if (wasEmpty) {
        curSpeed_q = 0;
        vSq = 0;
        advanceAcc = 0;
        speedAcc = 0;
        startBlock(&queueArr[tail]);
      }
      interrupts();
      planQueue();
      return;
    }
    interrupts();
  }
}

static void setPen(bool down) {
  if (down == penDown) return;
  penDown = down;
  OCR1A = down ? 23999 : 15999; // 1500 us down, 1000 us up
  penDeadline = tickCount + 1700; // 170 ms: >150 ms after the new pulse
}

static bool parseNumber(const char *s, int len, int &i, float &val) {
  while (i < len && (s[i] == ' ' || s[i] == '\t')) i++;
  bool neg = false;
  if (i < len && (s[i] == '+' || s[i] == '-')) { neg = (s[i] == '-'); i++; }
  float v = 0.0f;
  bool any = false;
  while (i < len && s[i] >= '0' && s[i] <= '9') { v = v * 10.0f + (s[i] - '0'); i++; any = true; }
  if (i < len && s[i] == '.') {
    i++;
    float scale = 0.1f;
    while (i < len && s[i] >= '0' && s[i] <= '9') { v += (s[i] - '0') * scale; scale *= 0.1f; i++; any = true; }
  }
  if (i < len && (s[i] == 'e' || s[i] == 'E')) {
    int save = i;
    i++;
    bool eneg = false;
    if (i < len && (s[i] == '+' || s[i] == '-')) { eneg = (s[i] == '-'); i++; }
    int e = 0; bool eany = false;
    while (i < len && s[i] >= '0' && s[i] <= '9') { e = e * 10 + (s[i] - '0'); i++; eany = true; }
    if (eany) {
      float f = 1.0f;
      for (int k = 0; k < e; k++) f *= 10.0f;
      v = eneg ? v / f : v * f;
    } else {
      i = save;
    }
  }
  if (!any) return false;
  val = neg ? -v : v;
  return true;
}

static void processLine(char *line) {
  bool hasG = false, hasM = false, hasX = false, hasY = false;
  bool hasI = false, hasJ = false, hasF = false;
  int gCode = -1, mCode = -1;
  float vx = 0, vy = 0, vi = 0, vj = 0, vf = 0;
  int i = 0;
  int len = (int)strlen(line);
  while (i < len) {
    char c = line[i];
    if (c == '(') {
      while (i < len && line[i] != ')') i++;
      if (i < len) i++;
      continue;
    }
    if (c == ';') break;
    if (c >= 'a' && c <= 'z') c = (char)(c - 32);
    if (c >= 'A' && c <= 'Z') {
      i++;
      float v = 0;
      if (!parseNumber(line, len, i, v)) continue;
      switch (c) {
        case 'G': hasG = true; gCode = (int)v; break;
        case 'M': hasM = true; mCode = (int)v; break;
        case 'X': hasX = true; vx = v; break;
        case 'Y': hasY = true; vy = v; break;
        case 'I': hasI = true; vi = v; break;
        case 'J': hasJ = true; vj = v; break;
        case 'F': hasF = true; vf = v; break;
        default: break;
      }
      continue;
    }
    i++;
  }
  if (hasF && vf > 0.0f) modalFeed = vf;

  if (hasM && (mCode == 3 || mCode == 5)) {
    while (q_count != 0) { /* let motion finish before the pen moves */ }
    setPen(mCode == 3);
    if (!(hasG && gCode >= 0 && gCode <= 3)) return;
  }
  if (!hasG) return;
  if (gCode == 90) { absMode = true; return; }
  if (gCode == 91) { absMode = false; return; }
  if (gCode < 0 || gCode > 3) return;

  float nx = posX, ny = posY;
  if (hasX) nx = absMode ? vx : posX + vx;
  if (hasY) ny = absMode ? vy : posY + vy;

  float feed;
  if (gCode == 0) {
    feed = MAXSPEED;
  } else {
    feed = modalFeed / 60.0f;
    if (feed > MAXSPEED) feed = MAXSPEED;
    if (feed <= 0.0f) feed = 20.0f;
  }

  if (gCode == 0 || gCode == 1) {
    enqueueBlock(posX, posY, nx, ny, feed);
    posX = nx;
    posY = ny;
    return;
  }

  // G2 / G3 arc, centre given by I/J relative to the start point.
  float cx = posX + (hasI ? vi : 0.0f);
  float cy = posY + (hasJ ? vj : 0.0f);
  float r1 = sqrtf((posX - cx) * (posX - cx) + (posY - cy) * (posY - cy));
  float r2 = sqrtf((nx - cx) * (nx - cx) + (ny - cy) * (ny - cy));
  float r = r1 > 1e-9f ? r1 : r2;
  if (r < 1e-9f) { posX = nx; posY = ny; return; }
  const float PI_VAL = 3.1415926535f;
  float a0 = atan2f(posY - cy, posX - cx);
  float a1 = atan2f(ny - cy, nx - cx);
  float delta = a1 - a0;
  if (gCode == 3) {
    while (delta <= 1e-9f) delta += 2.0f * PI_VAL;
  } else {
    while (delta >= -1e-9f) delta -= 2.0f * PI_VAL;
  }
  float arcLen = r * fabsf(delta);
  int nSeg = (int)ceilf(fabsf(delta) / 0.0523598776f); // <= 3 degrees
  int nLen = (int)ceilf(arcLen / 0.5f);
  if (nLen > nSeg) nSeg = nLen;
  if (nSeg < 2) nSeg = 2;
  float curX = posX, curY = posY;
  for (int s = 1; s <= nSeg; s++) {
    float px, py;
    if (s == nSeg) {
      px = nx; py = ny;
    } else {
      float ang = a0 + delta * ((float)s / (float)nSeg);
      px = cx + r * cosf(ang);
      py = cy + r * sinf(ang);
    }
    enqueueBlock(curX, curY, px, py, feed);
    curX = px; curY = py;
  }
  posX = nx;
  posY = ny;
}

void setup() {
  DDRD |= (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5);
  PORTD &= ~((1 << 2) | (1 << 4));
  PORTD |= (1 << 3) | (1 << 5); // dir pins start high so the first negative step is a real transition
  DDRB |= (1 << 0) | (1 << 1);
  PORTB &= ~(1 << 0); // enable drivers (active low)

  Serial.begin(115200); // RX interrupt fills Serial's ring buffer

  // Timer1: fast PWM, 20 ms period, OC1A = pin 9 (servo).
  TCCR1A = 0x82;
  TCCR1B = 0x19;
  ICR1 = 31999;
  OCR1A = 15999; // pen up, 1000 us

  // Timer2: CTC at 100 us, stepper tick.
  TCCR2A = 0x02;
  TCCR2B = 0x02; // prescaler 8
  OCR2A = 199;
  TIFR2 |= (1 << OCF2A);
  TIMSK2 |= (1 << OCIE2A);

  penDown = false;
  penDeadline = 1700;
}

void loop() {
  static char line[160];
  static int li = 0;
  while (Serial.available() > 0) {
    int c = Serial.read();
    if (c == '\n') {
      if (li > 0) {
        line[li] = '\0';
        processLine(line);
        Serial.println("ok");
      }
      li = 0;
    } else if (c != '\r') {
      if (li < (int)sizeof(line) - 1) line[li++] = (char)c;
    }
  }
}
