// motor_axis.ino
//
// Single-axis stepper controller.
// Arduino Nano (ATmega328P, 16 MHz), A4988 at 1/16 step, NEMA 17, 24 V supply.
//
// Timer1 runs freely, and each step schedules the next one. The speed ramp uses David Austin's integer method,
// c(n) = c(n-1) - 2 * c(n-1) / (4n + 1), in 24.8 fixed point.
//
// Serial commands, 115200 baud, one per line:
//   M<steps>  relative move, for example M32000 or M-32000
//   V<rate>   top speed in steps/s, 200 to 12000, only while idle
//   S         slow down and stop
//   P         print position, speed and phase

#include <util/atomic.h>
#include <util/delay.h>

// Port D bits, the same as the Arduino pin numbers.
const uint8_t DIR_BIT = 2;
const uint8_t STEP_BIT = 3;
const uint8_t ENABLE_BIT = 4;  // active low

const uint32_t TIMER_HZ = F_CPU / 8;       // 0.5 us per tick
const uint32_t ACCEL = 40000;              // steps/s^2
const uint32_t MIN_RATE = 200;             // steps/s
const uint32_t MAX_RATE = 12000;           // steps/s, 225 rpm
const uint16_t REPORT_MS = 100;

enum Phase : uint8_t { IDLE, ACCELERATE, CRUISE, DECELERATE };

volatile Phase phase = IDLE;
volatile int32_t position = 0;     // steps
volatile uint32_t stepsLeft = 0;
volatile uint32_t period = 0;      // ticks between steps, 24.8 fixed point
volatile uint32_t rampSteps = 0;   // steps needed to stop from this speed
volatile int8_t direction = 1;

uint32_t firstPeriod;              // 24.8 fixed point
uint32_t cruisePeriod;             // 24.8 fixed point

char line[16];
uint8_t lineLength = 0;

static inline uint32_t periodForRate(uint32_t rate) {
  return (TIMER_HZ << 8) / rate;
}

// Works out the gap to the next step. Runs in the timer interrupt.
static inline void planNextStep() {
  uint32_t c = period;
  uint32_t n = rampSteps;

  switch (phase) {
    case ACCELERATE:
      ++n;
      c -= (2 * c) / (4 * n + 1);
      if (c <= cruisePeriod) {
        c = cruisePeriod;
        phase = CRUISE;
      }
      if (stepsLeft <= n) phase = DECELERATE;
      break;

    case CRUISE:
      if (stepsLeft <= n) phase = DECELERATE;
      break;

    case DECELERATE:
      if (n > 1) {
        c += (2 * c) / (4 * n - 1);
        --n;
      }
      break;

    case IDLE:
      break;
  }

  period = c;
  rampSteps = n;
}

ISR(TIMER1_COMPA_vect) {
  PORTD |= _BV(STEP_BIT);
  position += direction;
  --stepsLeft;
  _delay_us(1);  // A4988 needs STEP high for at least 1 us
  PORTD &= ~_BV(STEP_BIT);

  if (stepsLeft == 0) {
    TIMSK1 &= ~_BV(OCIE1A);
    phase = IDLE;
    return;
  }

  planNextStep();
  OCR1A = TCNT1 + (uint16_t)(period >> 8);
}

bool startMove(int32_t steps) {
  if (phase != IDLE || steps == 0) return false;

  direction = steps > 0 ? 1 : -1;
  if (steps > 0) PORTD |= _BV(DIR_BIT);
  else PORTD &= ~_BV(DIR_BIT);

  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
    stepsLeft = steps > 0 ? steps : -steps;
    rampSteps = 0;
    period = firstPeriod;
    phase = ACCELERATE;

    OCR1A = TCNT1 + (uint16_t)(firstPeriod >> 8);
    TIFR1 = _BV(OCF1A);  // drop a match left over from the last move
    TIMSK1 |= _BV(OCIE1A);
  }
  return true;
}

void stopMove() {
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
    if (phase == ACCELERATE || phase == CRUISE) {
      if (rampSteps > 0 && stepsLeft > rampSteps) stepsLeft = rampSteps;
      phase = DECELERATE;
    }
  }
}

void printStatus() {
  int32_t p;
  uint32_t c;
  Phase now;
  ATOMIC_BLOCK(ATOMIC_RESTORESTATE) {
    p = position;
    c = period;
    now = phase;
  }

  Serial.print(F("pos="));
  Serial.print(p);
  Serial.print(F(" rate="));
  Serial.print(now == IDLE ? 0 : (TIMER_HZ << 8) / c);
  Serial.print(F(" phase="));
  Serial.println(now);
}

void runCommand() {
  int32_t value = atol(line + 1);
  bool ok = true;

  switch (line[0]) {
    case 'M':
      ok = startMove(value);
      break;
    case 'V':
      ok = phase == IDLE && value >= (int32_t)MIN_RATE && value <= (int32_t)MAX_RATE;
      if (ok) cruisePeriod = periodForRate(value);
      break;
    case 'S':
      stopMove();
      break;
    case 'P':
      printStatus();
      break;
    default:
      ok = false;
  }
  Serial.println(ok ? F("ok") : F("error"));
}

void readSerial() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\r') continue;
    if (ch == '\n') {
      line[lineLength] = '\0';
      if (lineLength > 0) runCommand();
      lineLength = 0;
    } else if (lineLength < sizeof(line) - 1) {
      line[lineLength++] = ch;
    }
  }
}

void setup() {
  DDRD |= _BV(DIR_BIT) | _BV(STEP_BIT) | _BV(ENABLE_BIT);
  PORTD &= ~(_BV(STEP_BIT) | _BV(ENABLE_BIT));

  firstPeriod = (uint32_t)(0.676 * TIMER_HZ * sqrt(2.0 / ACCEL) * 256.0);
  cruisePeriod = periodForRate(MAX_RATE);

  // Timer1: normal mode, clock / 8.
  TCCR1A = 0;
  TCCR1B = _BV(CS11);

  Serial.begin(115200);
  Serial.println(F("ready"));
}

void loop() {
  static uint32_t lastReport = 0;

  readSerial();

  if (phase != IDLE && millis() - lastReport >= REPORT_MS) {
    lastReport = millis();
    printStatus();
  }
}
