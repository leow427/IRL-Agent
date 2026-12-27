// Soil sensor for the greenhouse. A bare ATmega328P with an 8 MHz crystal, running on two AA batteries.
//
// D2  button to GND, press it to send a reading right away
// D4  data pin of the 433 MHz transmitter       D8  power for the transmitter
// D7  power for the soil and temperature sensor D13 status LED
// A0  soil sensor                               A1  10k NTC with a 10k resistor to GND
//
// Message: four bytes 0xAA so the receiver can lock on, then text like  "soil=512 temp=21.4 batt=2.95 n=12\n"
// 1200 bits per second. A byte is a 1 as start bit, 8 bits with the lowest first, and a 0 as stop bit.
//
// Power: the chip spends almost all of its time in power-down sleep, woken by the
// watchdog. The sensors and the radio are powered only while they are used, the
// ADC is off while sleeping, the LED blinks for 2 ms every ~7 s, and the brown-out
// detector is switched off for each sleep. While a reading is transmitted, Timer 1
// generates the bits and the chip sleeps in idle between bits. The watchdog
// oscillator is up to 10%
// fast or slow, so it is measured once against the crystal at startup and every
// sleep is scaled by the measured error. That keeps the 60 s interval accurate
// on any chip. Sleeps are at most ~2 s, so a button wake in the middle of a
// sleep can only shift the next periodic reading by about half a chunk.

#include <avr/io.h>
#include <avr/interrupt.h>
#include <avr/sleep.h>
#include <avr/wdt.h>

const int BUTTON = 2, RADIO_DATA = 4, SENSOR_POWER = 7, RADIO_POWER = 8, LED = 13;
const unsigned long SEND_EVERY = 60000UL;

unsigned long lastSend = 0;
unsigned int number = 0;

// Watchdog state
volatile bool wdtFlag = false;
volatile bool buttonFlag = false;
volatile bool calibrating = false;
volatile uint16_t calFirst = 0, calLast = 0;
volatile uint8_t calCount = 0;
float wdtFactor = 1.0f;      // true watchdog period / nominal period, measured at startup
unsigned long elapsedMs = 0; // estimated ms since the last periodic reading
unsigned long msSinceBlink = 0;

// Radio transmission state, driven by Timer 1 so the chip can idle-sleep
// between bits. D4 is PORTD bit 4.
volatile uint8_t txBuf[64];
volatile uint8_t txLen = 0, txByteIdx = 0, txBitIdx = 0;
volatile bool txActive = false, txDone = false;
volatile bool timerWaitActive = false, settleDone = false;

ISR(TIMER1_COMPA_vect) {
  if (!txActive) {
    if (timerWaitActive) {
      timerWaitActive = false;
      settleDone = true;
      TIMSK1 &= ~_BV(OCIE1A);
      TCCR1B = 0;
    }
    return;
  }
  uint8_t bit;
  if (txBitIdx == 0) bit = 1;  // start bit
  else if (txBitIdx <= 8) bit = (txBuf[txByteIdx] >> (txBitIdx - 1)) & 1;
  else bit = 0;  // stop bit
  if (bit) PORTD |= _BV(4);
  else PORTD &= ~_BV(4);
  if (++txBitIdx > 9) {
    txBitIdx = 0;
    if (++txByteIdx >= txLen) {
      txActive = false;
      txDone = true;
      TIMSK1 &= ~_BV(OCIE1A);
      TCCR1B = 0;
    }
  }
}

ISR(WDT_vect) {
  if (calibrating) {
    uint16_t t = TCNT1;
    if (calCount == 0) calFirst = t;
    else calLast = t;
    calCount++;
  } else {
    wdtFlag = true;
  }
  wdt_reset();
}

ISR(INT0_vect) {
  buttonFlag = true;
}

// Transmit txBuf at 825 us per bit using Timer 1 in CTC mode (prescaler 8,
// OCR1A = 824). The CPU sleeps in idle between interrupts, so it draws the
// idle current, not the running current, for almost all of the transmission.
void transmitBuffer() {
  txByteIdx = 0;
  txBitIdx = 0;
  txDone = false;
  txActive = true;
  TCCR1A = 0;
  TCCR1B = 0;
  TCNT1 = 0;
  OCR1A = 824;
  TIFR1 = _BV(OCF1A);
  TIMSK1 = _BV(OCIE1A);
  TCCR1B = _BV(WGM12) | _BV(CS11);  // CTC, prescaler 8
  sei();
  while (!txDone) sleepIdle();
  TIMSK1 = 0;
  TCCR1B = 0;
}

// Sleep in idle for ms using Timer 1 in CTC mode with a 1024 prescaler
// (128 us per tick). Used for the sensor settle time, where the CPU has
// nothing to do but wait.
void sleepIdleMs(uint16_t ms) {
  settleDone = false;
  timerWaitActive = true;
  TCCR1A = 0;
  TCCR1B = 0;
  TCNT1 = 0;
  OCR1A = (uint16_t)((ms * 1000UL / 128UL) - 1);
  TIFR1 = _BV(OCF1A);
  TIMSK1 = _BV(OCIE1A);
  TCCR1B = _BV(WGM12) | _BV(CS12) | _BV(CS10);  // CTC, prescaler 1024 (CS = 101)
  sei();
  while (!settleDone) sleepIdle();
  TIMSK1 = 0;
  TCCR1B = 0;
}

float readTemperature() {
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A1);
  float r = 10000.0 * (1023.0 / (sum / 16.0) - 1.0);
  return 1.0 / (log(r / 10000.0) / 3950.0 + 1.0 / 298.15) - 273.15;
}

float readBattery() {  // measures the 1.1 V reference against the battery
  ADMUX = _BV(REFS0) | 14;
  delay(5);
  ADCSRA |= _BV(ADSC);
  while (ADCSRA & _BV(ADSC));
  return 1.1 * 1023.0 / ADC;
}

void sendReading() {
  // Sensors only: power them, let them settle (their readings need ~42 ms
  // after power-on to reach the same values as when always powered), read,
  // then power them straight back off.
  digitalWrite(SENSOR_POWER, HIGH);
  ADCSRA |= _BV(ADEN);  // analogRead() preserves ADEN, it does not set it
  sleepIdleMs(50);
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A0);
  int soil = (sum + 8) / 16;
  float temp = readTemperature();
  float batt = readBattery();
  digitalWrite(SENSOR_POWER, LOW);
  ADCSRA &= ~_BV(ADEN);  // ADC off until the next reading

  char t[8], v[8], line[48];
  dtostrf(temp, 0, 1, t);
  dtostrf(batt, 0, 2, v);
  snprintf(line, sizeof(line), "soil=%d temp=%s batt=%s n=%u\n", soil, t, v, number++);
  // Radio only: power it, wait for it to stabilise (the receiver needs 5 ms),
  // send, then power it straight back off.
  digitalWrite(RADIO_POWER, HIGH);
  delay(6);
  txBuf[0] = txBuf[1] = txBuf[2] = txBuf[3] = 0xAA;
  uint8_t n = 4;
  for (char *p = line; *p && n < sizeof(txBuf); p++) txBuf[n++] = (uint8_t)*p;
  txLen = n;
  transmitBuffer();
  digitalWrite(RADIO_POWER, LOW);
}

void blinkLED() {
  digitalWrite(LED, HIGH);
  sleepIdleMs(2);
  digitalWrite(LED, LOW);
}

// Watchdog prescaler p: 0..9, nominal period 16 ms * 2^p. Bits for WDTCSR:
// WDP3 is bit 5, WDP2..0 are bits 2..0.
uint8_t wdtBits(uint8_t p) {
  return p >= 8 ? (uint8_t)(0x20 | (p - 8)) : p;
}
unsigned long wdtNominalMs(uint8_t p) {
  return 16UL << p;
}

// Enable the watchdog with an interrupt (not a reset) at prescaler p. The
// WDCE/WDE -> WDIE sequence must be within 4 cycles, so it is one asm block.
void setWdt(uint8_t p) {
  __asm__ __volatile__(
      "sts 0x60, %0\n\t"  // WDTCSR = WDCE | WDE
      "sts 0x60, %1\n\t"  // WDTCSR = WDIE | prescaler
      :: "r"((uint8_t)0x18), "r"((uint8_t)(_BV(WDIE) | wdtBits(p)))
      : "memory");
}

void disableWdt() {
  __asm__ __volatile__(
      "sts 0x60, %0\n\t"  // WDTCSR = WDCE | WDE
      "sts 0x60, %1\n\t"  // WDTCSR = 0
      :: "r"((uint8_t)0x18), "r"((uint8_t)0)
      : "memory");
}

void sleepIdle() {
  SMCR = _BV(SE);  // idle: crystal and timers keep running
  sei();
  sleep_cpu();
  SMCR = 0;
}

// Measure the watchdog against the crystal. Timer 1 runs at F_CPU/64 while
// the chip sleeps in idle, and each 16 ms watchdog interrupt records TCNT1.
// The difference between the first and the 17th interrupt covers 16 periods
// exactly (interrupt latency is the same each time, so it cancels). The
// oscillator error is the same at every prescaler, so one measurement is
// enough for every sleep length.
void calibrateWdt() {
  TCCR1A = 0;
  TCCR1B = _BV(CS11) | _BV(CS10);  // prescaler 64: 1 tick = 8 us
  TIMSK1 = 0;
  TCNT1 = 0;
  calibrating = true;
  calCount = 0;
  setWdt(0);  // 16 ms nominal
  sei();
  while (calCount < 17) sleepIdle();
  calibrating = false;
  disableWdt();
  TCCR1B = 0;  // stop Timer 1
  uint16_t ticks = (uint16_t)(calLast - calFirst);
  // 16 periods * 2000 ticks (128000 cycles / 64) each = 32000 nominal ticks.
  wdtFactor = (float)ticks / 32000.0f;
  if (wdtFactor < 0.85f) wdtFactor = 0.85f;
  if (wdtFactor > 1.15f) wdtFactor = 1.15f;
}

// Sleep in power-down for one watchdog period. The brown-out detector must
// be disabled immediately before the sleep instruction (the effect lasts
// only for that sleep), so the MCUCR writes, the sleep-mode select, sei and
// sleep are a single asm block with no instructions in between.
void enterDeepSleep() {
  __asm__ __volatile__(
      "sts 0x55, %0\n\t"  // MCUCR = BODS | BODSE
      "sts 0x55, %1\n\t"  // MCUCR = BODS
      "sts 0x53, %2\n\t"  // SMCR = SM1 | SE (power-down, SE is bit 0)
      "sei\n\t"
      "sleep\n\t"
      "sts 0x53, %3\n\t"  // SMCR = 0
      :: "r"((uint8_t)0x60), "r"((uint8_t)0x40), "r"((uint8_t)0x09), "r"((uint8_t)0)
      : "memory");
}

// Sleep for prescaler p. Returns 1 for a watchdog wake, 0 for a button
// wake during the sleep, 2 if the button was already pressed before sleeping.
int sleepChunk(uint8_t p) {
  wdtFlag = false;
  setWdt(p);
  if (buttonFlag) {
    disableWdt();
    return 2;
  }
  enterDeepSleep();
  bool wasWdt = wdtFlag;
  disableWdt();
  return wasWdt ? 1 : 0;
}

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(RADIO_DATA, OUTPUT);
  pinMode(SENSOR_POWER, OUTPUT);
  pinMode(RADIO_POWER, OUTPUT);
  pinMode(LED, OUTPUT);
  digitalWrite(SENSOR_POWER, LOW);
  digitalWrite(RADIO_POWER, LOW);
  digitalWrite(RADIO_DATA, LOW);
  digitalWrite(LED, LOW);
  // Unused pins: inputs with pull-ups off, so nothing leaks.
  const uint8_t unused[] = {0, 1, 3, 5, 6, 9, 10, 11, 12, 14, 15};
  for (uint8_t pin : unused) {
    pinMode(pin, INPUT);
    digitalWrite(pin, LOW);
  }
  ACSR |= _BV(ACD);  // analog comparator off

  EICRA = _BV(ISC01);  // INT0 (button on D2) on falling edge
  EIMSK = _BV(INT0);
  MCUSR &= ~_BV(WDRF);
  sei();

  calibrateWdt();
  sendReading();
  elapsedMs = 0;
  msSinceBlink = 0;
  blinkLED();
}

void loop() {
  for (;;) {
    if (buttonFlag) {
      // Extra reading, but the 60 s rhythm is kept: the time spent sending
      // counts toward the next periodic reading instead of resetting it.
      buttonFlag = false;
      unsigned long t0 = millis();
      sendReading();
      elapsedMs += millis() - t0;
      msSinceBlink += millis() - t0;
      continue;
    }
    if (elapsedMs >= SEND_EVERY) {
      sendReading();
      elapsedMs = 0;
      msSinceBlink = 0;
      blinkLED();
      continue;
    }
    unsigned long remaining = SEND_EVERY - elapsedMs;
    if (remaining < 80) {
      sleepIdleMs((uint16_t)remaining);
      sendReading();
      elapsedMs = 0;
      msSinceBlink = 0;
      blinkLED();
      continue;
    }
    // Largest watchdog sleep that still fits in the time left, at most
    // ~2 s so a button wake in mid-sleep can only shift the schedule by
    // about half a chunk (~1 s), still inside the 2 s tolerance.
    float nominalNeeded = (float)remaining / wdtFactor;
    uint8_t p = 0;
    for (int8_t q = 7; q >= 0; q--) {
      if ((float)wdtNominalMs(q) <= nominalNeeded) {
        p = (uint8_t)q;
        break;
      }
    }
    int wake = sleepChunk(p);
    if (wake == 1) {
      unsigned long d = (unsigned long)(wdtNominalMs(p) * wdtFactor + 0.5f);
      elapsedMs += d;
      msSinceBlink += d;
      if (msSinceBlink >= 4000) {
        msSinceBlink = 0;
        blinkLED();
      }
    } else if (wake == 0) {
      // Button cut the sleep short; the true length is unknown, so take
      // half the chunk. With chunks of at most ~2 s the error stays well
      // inside the 2 s tolerance either way.
      unsigned long d = (unsigned long)(wdtNominalMs(p) * wdtFactor * 0.5f);
      elapsedMs += d;
      msSinceBlink += d;
    }
  }
}
