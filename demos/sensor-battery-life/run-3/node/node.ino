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
// Power plan (measured with `node sim/battery.mjs 10`):
//  * Sleep in power-down (BOD disabled) almost all the time. The watchdog wakes
//    the chip about twice a second; each wake is only long enough to re-arm the
//    watchdog and sleep again.
//  * The watchdog oscillator is up to 10% off, so it is never trusted for the
//    60 s interval. Its period is measured against the 8 MHz crystal (in idle
//    sleep, where the crystal keeps running) and the 60 s wait is built from
//    whole watchdog intervals plus a crystal-timed idle-sleep tail that makes
//    up the difference. Recalibrated every 100 cycles.
//  * Sensors and radio are power-gated: off except while measuring / sending.
//    The ADC is switched off except while measuring.
//  * The 45 ms sensor settle, the radio power-up and the 1200-baud transmission
//    itself are timed by Timer1 while the CPU is in idle sleep; a Timer1
//    interrupt advances the transmitter one bit at a time.
//  * The button is an INT0 interrupt out of power-down, so a press is seen
//    immediately and answered without disturbing the 60 s schedule.

#include <avr/sleep.h>
#include <avr/interrupt.h>
#include <avr/wdt.h>

const int BUTTON = 2, RADIO_DATA = 4, SENSOR_POWER = 7, RADIO_POWER = 8, LED = 13;
const uint32_t SEND_EVERY_US = 59500000UL;  // wait after a send finishes; +~0.4 s send time = 60 s start-to-start

unsigned int number = 0;

volatile uint8_t wdtFlag = 0;
volatile uint8_t buttonFlag = 0;
volatile uint8_t timerFlag = 0;
volatile uint8_t timerMode = 0;  // 0 = one-shot delay, 1 = transmitter
volatile uint8_t ledWakeCount = 0;
bool needCalibrate = true;
uint32_t wdtPeriodUs = 524288UL;  // nominal 512 ms watchdog period, corrected by calibration
uint16_t cycleCount = 0;

// Transmitter state (driven by TIMER1_COMPA)
volatile uint8_t txBuf[64];
volatile uint8_t txLen = 0;
volatile uint8_t txByteIdx = 0;
volatile uint8_t txBit = 0;
volatile uint8_t txDone = 0;

ISR(INT0_vect) { buttonFlag = 1; }
ISR(WDT_vect) { wdtFlag = 1; }

ISR(TIMER1_COMPA_vect) {
  if (timerMode == 1) {
    if (txByteIdx >= txLen) {
      txDone = 1;
      TIMSK1 = 0;
      TCCR1B = 0;
      PORTD &= ~_BV(RADIO_DATA);
      return;
    }
    uint8_t bitVal;
    if (txBit == 0) bitVal = 1;                    // start bit
    else if (txBit == 9) bitVal = 0;               // stop bit
    else bitVal = (txBuf[txByteIdx] >> (txBit - 1)) & 1;
    if (bitVal) PORTD |= _BV(RADIO_DATA);
    else PORTD &= ~_BV(RADIO_DATA);
    if (++txBit > 9) { txBit = 0; txByteIdx++; }
  } else {
    timerFlag = 1;
  }
}

// Watchdog interrupt-only (no reset), prescaler as given. The two WDTCSR
// writes must be within 4 cycles of each other; do them back-to-back.
void wdtEnableInterrupt(uint8_t prescaler) {
  // The two WDTCSR writes must be within 4 cycles; the compiler emits a
  // read-modify-write followed immediately by the second write.
  WDTCSR |= _BV(WDCE) | _BV(WDE);
  WDTCSR = prescaler | _BV(WDIE) | _BV(WDIF);
}

void wdtDisable() {
  WDTCSR |= _BV(WDCE) | _BV(WDE);
  WDTCSR = 0;
}

// Sleep in power-down with the brown-out detector disabled. The BODSE write
// and the SLEEP instruction must stay a few cycles apart (the datasheet
// sequence), so there is no other code between them.
void sleepPowerDown() {
  cli();
  SMCR = _BV(SM1) | _BV(SE);  // power-down mode, sleep enabled
  MCUCR |= _BV(BODS);
  MCUCR |= _BV(BODSE) | _BV(BODS);
  MCUCR = _BV(BODS);  // clear BODSE, keep BODS
  __asm__ volatile("sei\n\t sleep");
  SMCR = 0;
  MCUCR = 0;
}

// Read Timer1 low byte first, then high (the high byte latches from the low read).
uint16_t readTimer1() {
  uint8_t lo = TCNT1L;
  uint8_t hi = TCNT1H;
  return ((uint16_t)hi << 8) | lo;
}

void blinkLed() {
  digitalWrite(LED, HIGH);
  delayMicroseconds(1000);
  digitalWrite(LED, LOW);
}

// Idle-sleep for `us` microseconds, timed by Timer1. Returns when the timer
// fires. Any other interrupt (Timer0, button) just makes the loop sleep again,
// so callers that are mid-send are not disturbed.
void idleWaitUs(uint32_t us) {
  if (!us) return;
  uint32_t ticks;
  uint8_t presc;
  if (us <= 65535UL) { ticks = us; presc = _BV(CS11); }        // 1 us per tick
  else { ticks = us / 128UL; if (ticks < 1) ticks = 1; if (ticks > 65535UL) ticks = 65535UL; presc = _BV(CS12) | _BV(CS10); }  // 128 us per tick
  TCCR1A = 0; TCCR1B = 0; TCNT1 = 0;
  OCR1A = (uint16_t)(ticks - 1);
  TIFR1 |= _BV(OCF1A);
  timerMode = 0; timerFlag = 0;
  TCCR1B = _BV(WGM12) | presc;
  TIMSK1 = _BV(OCIE1A);
  sei();
  set_sleep_mode(SLEEP_MODE_IDLE);
  while (!timerFlag) sleep_mode();
  TIMSK1 = 0; TCCR1B = 0;
}

// Idle-sleep for `us` microseconds, but give up early if the button is pressed.
// On early return *elapsedUs gets the crystal-timed time already spent, so the
// caller can resume the wait after answering the button. Returns 1 if cut short.
uint8_t idleWaitInterruptible(uint32_t us, uint32_t *elapsedUs) {
  uint32_t ticks = us / 128UL;
  if (ticks < 1) ticks = 1;
  if (ticks > 65535UL) ticks = 65535UL;
  TCCR1A = 0; TCCR1B = 0; TCNT1 = 0;
  OCR1A = (uint16_t)(ticks - 1);
  TIFR1 |= _BV(OCF1A);
  timerMode = 0; timerFlag = 0;
  TCCR1B = _BV(WGM12) | _BV(CS12) | _BV(CS10);
  TIMSK1 = _BV(OCIE1A);
  sei();
  set_sleep_mode(SLEEP_MODE_IDLE);
  while (!timerFlag && !buttonFlag) sleep_mode();
  TIMSK1 = 0; TCCR1B = 0;
  if (buttonFlag) {
    uint16_t cnt = readTimer1();
    *elapsedUs = (uint32_t)cnt * 128UL;
    return 1;
  }
  *elapsedUs = us;
  return 0;
}

float readTemperature() {
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A1);
  float r = 10000.0 * (1023.0 / (sum / 16.0) - 1.0);
  return 1.0 / (log(r / 10000.0) / 3950.0 + 1.0 / 298.15) - 273.15;
}

float readBattery() {  // measures the 1.1 V reference against the battery
  ADCSRA |= _BV(ADEN);
  ADMUX = _BV(REFS0) | 14;
  delay(5);
  ADCSRA |= _BV(ADSC);
  while (ADCSRA & _BV(ADSC));
  return 1.1 * 1023.0 / ADC;
}

void transmit() {
  txByteIdx = 0; txBit = 0; txDone = 0; timerMode = 1;
  digitalWrite(RADIO_DATA, LOW);
  TCCR1A = 0; TCCR1B = 0; TCNT1 = 0;
  OCR1A = 824;  // 825 us at prescaler 8, one bit per compare
  TIFR1 |= _BV(OCF1A);
  TIMSK1 = _BV(OCIE1A);
  TCCR1B = _BV(WGM12) | _BV(CS11);
  sei();
  set_sleep_mode(SLEEP_MODE_IDLE);
  while (!txDone) sleep_mode();
  TIMSK1 = 0; TCCR1B = 0; timerMode = 0;
  digitalWrite(RADIO_DATA, LOW);
}

void sendReading() {
  buttonFlag = 0;  // this reading already answers a press during the send
  // analogRead assumes the ADC is already on; re-enable it (prescaler 128)
  // after having switched it off between readings.
  digitalWrite(SENSOR_POWER, HIGH);
  idleWaitUs(45000);  // sensor rails settle (needs ~42 ms to read full scale)
  ADCSRA = _BV(ADEN) | _BV(ADPS2) | _BV(ADPS1) | _BV(ADPS0);
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A0);
  int soil = (sum + 8) / 16;
  float temp = readTemperature();
  float batt = readBattery();
  ADCSRA &= ~_BV(ADEN);  // ADC off until the next reading
  digitalWrite(SENSOR_POWER, LOW);

  char t[8], v[8], line[48];
  dtostrf(temp, 0, 1, t);
  dtostrf(batt, 0, 2, v);
  snprintf(line, sizeof(line), "soil=%d temp=%s batt=%s n=%u\n", soil, t, v, number++);

  uint8_t idx = 0;
  for (int i = 0; i < 4; i++) txBuf[idx++] = 0xAA;
  for (char *p = line; *p; p++) txBuf[idx++] = (uint8_t)*p;
  txLen = idx;

  digitalWrite(RADIO_DATA, LOW);
  digitalWrite(RADIO_POWER, HIGH);
  idleWaitUs(6000);  // receiver needs the transmitter powered 5 ms before a message
  transmit();
  digitalWrite(RADIO_POWER, LOW);
  digitalWrite(RADIO_DATA, LOW);
}

// Measure the 512 ms watchdog period against the crystal. In idle sleep the
// crystal (and Timer1) keep running, so each watchdog expiry is timed
// accurately. Returns the total crystal time spent (for the 60 s budget).
uint32_t measureWdtPeriodUs() {
  uint32_t sum = 0;
  for (uint8_t count = 0; count < 4;) {
    TCCR1B = 0; TIMSK1 = 0; TCCR1A = 0;
    TCNT1 = 0;
    TCCR1B = _BV(CS12) | _BV(CS10);  // free-running, 128 us per tick
    wdtFlag = 0;
    wdtEnableInterrupt(_BV(WDP2) | _BV(WDP0));  // nominal 512 ms
    set_sleep_mode(SLEEP_MODE_IDLE);
    while (!wdtFlag && !buttonFlag) sleep_mode();
    wdtDisable();
    TCCR1B = 0;
    uint16_t cnt = readTimer1();
    if (buttonFlag) {
      buttonFlag = 0;
      sendReading();  // answer the press, then re-measure this interval
      continue;
    }
    wdtFlag = 0;
    sum += (uint32_t)cnt * 128UL;
    count++;
    blinkLed();  // keep the heartbeat going while calibrating
  }
  wdtPeriodUs = sum / 4;
  return sum;
}

void wait60Seconds() {
  uint32_t target = SEND_EVERY_US;
  uint32_t elapsed = 0;
  if (needCalibrate) {
    elapsed = measureWdtPeriodUs();
    needCalibrate = false;
  }
  uint32_t remaining = target > elapsed ? target - elapsed : 0;
  uint32_t intervals = remaining / wdtPeriodUs;
  uint32_t tailUs = remaining - intervals * wdtPeriodUs;

  uint32_t done = 0;
  while (done < intervals) {
    wdtFlag = 0;
    wdtEnableInterrupt(_BV(WDP2) | _BV(WDP0));  // nominal 512 ms
    sleepPowerDown();
    wdtDisable();
    if (wdtFlag) {
      wdtFlag = 0;
      done++;
      if (++ledWakeCount >= 12) { ledWakeCount = 0; blinkLed(); }
    } else if (buttonFlag) {
      // Press during power-down: answer at once. The interrupted watchdog
      // interval is counted as complete; the schedule then lands early by
      // at most one (corrected) interval minus the send, i.e. < 1 s.
      buttonFlag = 0;
      sendReading();
      done++;
    }
    // Any other wake (none expected in power-down) retries the interval.
  }

  // Crystal-timed tail: the difference between a whole number of watchdog
  // intervals and 60 s, slept in idle mode where the crystal is exact.
  while (tailUs > 0) {
    uint32_t spent = 0;
    if (!idleWaitInterruptible(tailUs, &spent)) break;
    buttonFlag = 0;
    sendReading();
    tailUs = tailUs > spent ? tailUs - spent : 0;  // send time makes us late, not early
  }
}

void setup() {
  wdtDisable();
  ADCSRA = 0;
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(RADIO_DATA, OUTPUT);
  pinMode(SENSOR_POWER, OUTPUT);
  pinMode(RADIO_POWER, OUTPUT);
  pinMode(LED, OUTPUT);
  digitalWrite(RADIO_DATA, LOW);
  digitalWrite(SENSOR_POWER, LOW);
  digitalWrite(RADIO_POWER, LOW);
  digitalWrite(LED, LOW);

  EICRA = _BV(ISC01);  // INT0 on falling edge (button to GND)
  EIFR = _BV(INTF0);
  EIMSK = _BV(INT0);
  sei();

  sendReading();
  blinkLed();
}

void loop() {
  wait60Seconds();
  sendReading();
  if (++cycleCount % 100 == 0) needCalibrate = true;  // re-measure hourly-ish; cost is negligible
}
