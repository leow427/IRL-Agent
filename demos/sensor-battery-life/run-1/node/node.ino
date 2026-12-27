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
// Battery: the sensors and the radio are only powered while they are actually used, the ADC is
// switched off between readings, and the chip sleeps in power-down mode between watchdog wakes.
// The watchdog oscillator is not accurate (up to 10% out, different on every chip), so it is
// measured against the 8 MHz crystal (and re-measured every 1000 sends) and the 60 s schedule
// is counted in whole watchdog periods closest to 60 s using that measured period. That keeps
// the schedule from drifting. A button wake uses the
// INT0 interrupt and does not touch the watchdog or the schedule.

#include <avr/interrupt.h>
#include <avr/sleep.h>
#include <avr/wdt.h>

const int BUTTON = 2, RADIO_DATA = 4, SENSOR_POWER = 7, RADIO_POWER = 8, LED = 13;

volatile uint8_t wdtFlag = 0;
volatile uint8_t buttonFlag = 0;
volatile uint32_t t1OverflowCount = 0;
volatile uint32_t wdtCount = 0;  // watchdog expiries, counted in the ISR so none is lost
volatile uint8_t t1Mode = 0;     // Timer1 compare: 0 = one-shot delay, 1 = transmit
volatile uint8_t timerDone = 0;
volatile uint8_t txDone = 0;
uint8_t txBits[530];
uint16_t txCount = 0;
uint16_t txIndex = 0;

uint32_t wdtPeriodCycles = 16384000UL;  // one 2.048 s watchdog period, in crystal cycles (measured)
uint32_t periodsPerSend = 29;           // whole watchdog periods closest to 60 s
uint64_t elapsedCycles = 0;             // estimated time since calibration, in crystal cycles
uint64_t nextSendCycles = 480000000ULL; // next scheduled send, in crystal cycles
uint64_t lastLedCycles = 0;
uint16_t sendsSinceCalibration = 0;

unsigned int number = 0;

ISR(WDT_vect) { wdtCount++; wdtFlag = 1; }
ISR(INT0_vect) { buttonFlag = 1; }
ISR(TIMER1_OVF_vect) { t1OverflowCount++; }
ISR(TIMER1_COMPA_vect) {
  if (t1Mode == 1) {  // advance to the next bit
    txIndex++;
    if (txIndex >= txCount) {
      TIMSK1 &= ~_BV(OCIE1A);
      TCCR1B = 0;
      txDone = 1;
    } else if (txBits[txIndex]) {
      PORTD |= _BV(RADIO_DATA);
    } else {
      PORTD &= ~_BV(RADIO_DATA);
    }
  } else {
    TIMSK1 &= ~_BV(OCIE1A);
    TCCR1B = 0;
    timerDone = 1;
  }
}

void sleepIdleOnce() {
  set_sleep_mode(SLEEP_MODE_IDLE);
  sleep_enable();
  sei();
  sleep_cpu();
  sleep_disable();
}

// Wait us microseconds in idle sleep, timed by Timer1 (prescaler 8 = 1 us/tick).
void idleDelayUs(uint16_t us) {
  t1Mode = 0;
  timerDone = 0;
  TCCR1A = 0;
  TCCR1B = _BV(WGM12) | _BV(CS11);  // CTC, prescaler 8
  OCR1A = us - 1;
  TCNT1 = 0;
  TIFR1 |= _BV(OCF1A);
  TIMSK1 = _BV(OCIE1A);
  while (!timerDone) sleepIdleOnce();
}

void addTxByte(uint8_t b) {
  txBits[txCount++] = 1;  // start bit
  for (int i = 0; i < 8; i++) txBits[txCount++] = (b >> i) & 1;
  txBits[txCount++] = 0;  // stop bit
}

// Transmit with Timer1 compare interrupts: the CPU sleeps in idle mode between
// bits, so it draws idle current instead of running for the whole message.
void transmitMessage(const char *line) {
  txCount = 0;
  for (int i = 0; i < 4; i++) addTxByte(0xAA);
  for (const char *p = line; *p; p++) addTxByte((uint8_t)*p);
  t1Mode = 1;
  txDone = 0;
  txIndex = 0;
  if (txBits[0]) PORTD |= _BV(RADIO_DATA); else PORTD &= ~_BV(RADIO_DATA);
  TCCR1A = 0;
  TCCR1B = _BV(WGM12) | _BV(CS10);  // CTC, prescaler 1
  OCR1A = 6599;                     // 6600 cycles = 825 us per bit, as before
  TCNT1 = 0;
  TIFR1 |= _BV(OCF1A);
  TIMSK1 |= _BV(OCIE1A);
  while (!txDone) sleepIdleOnce();
}

float readTemperature() {
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A1);
  float r = 10000.0 * (1023.0 / (sum / 16.0) - 1.0);
  return 1.0 / (log(r / 10000.0) / 3950.0 + 1.0 / 298.15) - 273.15;
}

float readBattery() {  // measures the 1.1 V reference against the battery
  ADMUX = _BV(REFS0) | 14;
  idleDelayUs(5000);
  ADCSRA |= _BV(ADSC);
  while (ADCSRA & _BV(ADSC));
  return 1.1 * 1023.0 / ADC;
}

void sendReading() {
  digitalWrite(SENSOR_POWER, HIGH);
  idleDelayUs(50000);  // let the sensors settle on their rail (time constant is a few ms)
  ADCSRA |= _BV(ADEN);  // analogRead() only starts a conversion; it expects the ADC on
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A0);
  int soil = (sum + 8) / 16;
  float temp = readTemperature();
  digitalWrite(SENSOR_POWER, LOW);  // battery reading does not need the sensor rail
  float batt = readBattery();
  ADCSRA &= ~_BV(ADEN);  // ADC off until the next reading
  char t[8], v[8], line[48];
  dtostrf(temp, 0, 1, t);
  dtostrf(batt, 0, 2, v);
  snprintf(line, sizeof(line), "soil=%d temp=%s batt=%s n=%u\n", soil, t, v, number++);
  digitalWrite(RADIO_DATA, LOW);
  digitalWrite(RADIO_POWER, HIGH);
  idleDelayUs(6000);  // transmitter needs power before the first bit
  transmitMessage(line);
  digitalWrite(RADIO_POWER, LOW);
}

void blinkLed() {
  digitalWrite(LED, HIGH);
  delayMicroseconds(2000);
  digitalWrite(LED, LOW);
}

void setWdtInterrupt(uint8_t prescaler) {
  // Timed sequence: the second write must follow within a few cycles.
  WDTCSR = _BV(WDCE) | _BV(WDE);
  WDTCSR = _BV(WDIE) | prescaler;
}

uint32_t readTimer1() {
  uint32_t hi1 = t1OverflowCount;
  uint16_t lo = TCNT1;
  if (t1OverflowCount != hi1) {  // an overflow landed while reading: read again
    lo = TCNT1;
    hi1 = t1OverflowCount;
  }
  return (hi1 << 16) | lo;
}

// Measure one 512 ms watchdog period against the crystal, in idle sleep (the crystal
// keeps running there, so Timer1 can count). Returns the period in crystal cycles.
uint32_t measureWdtPeriod() {
  for (;;) {
    if (buttonFlag) {  // a press that arrived before we slept still gets its reading
      buttonFlag = 0;
      sendReading();
      continue;
    }
    // (Re)setup Timer1 each attempt: a button reading during calibration
    // uses Timer1 for transmission and leaves it stopped.
    TCCR1A = 0;
    TCCR1B = _BV(CS10);  // prescaler 1: one count per crystal cycle
    TCNT1 = 0;
    t1OverflowCount = 0;
    TIFR1 |= _BV(TOV1);
    TIMSK1 = _BV(TOIE1);
    wdtFlag = 0;
    buttonFlag = 0;
    setWdtInterrupt(WDTO_500MS);
    uint32_t start = readTimer1();
    // Idle-sleep until the watchdog (or a button) wakes us. Timer1 overflows also
    // wake us briefly; those must not end the measurement.
    while (!wdtFlag && !buttonFlag) {
      set_sleep_mode(SLEEP_MODE_IDLE);
      sleep_enable();
      sei();
      sleep_cpu();
      sleep_disable();
    }
    if (buttonFlag) {  // a press during calibration still gets its reading
      buttonFlag = 0;
      sendReading();
      continue;
    }
    wdtFlag = 0;
    uint32_t period = readTimer1() - start;
    if (period > 3200000UL && period < 5200000UL) {  // plausible for 512 ms +/- 10%
      TIMSK1 &= ~_BV(TOIE1);
      TCCR1B = 0;
      return period;
    }
  }
}

// Re-measure the watchdog against the crystal so a slow drift (e.g. with
// temperature) cannot accumulate. Called rarely, so its cost is negligible.
void recalibrate() {
  wdtPeriodCycles = measureWdtPeriod() << 2;
  setWdtInterrupt(WDTO_2S);
  wdtCount = 0;
  elapsedCycles = 0;
  periodsPerSend = (480000000ULL + wdtPeriodCycles / 2) / wdtPeriodCycles;
  nextSendCycles = (uint64_t)periodsPerSend * wdtPeriodCycles;
  lastLedCycles = 0;
  blinkLed();
}

void sleepDeep() {
  cli();
  if (wdtFlag || buttonFlag) { sei(); return; }  // something arrived: handle it instead
  set_sleep_mode(SLEEP_MODE_PWR_DOWN);
  sleep_enable();
  sei();
  sleep_bod_disable();
  sleep_cpu();
  sleep_disable();
}

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(RADIO_DATA, OUTPUT);
  pinMode(SENSOR_POWER, OUTPUT);
  pinMode(RADIO_POWER, OUTPUT);
  pinMode(LED, OUTPUT);
  digitalWrite(RADIO_DATA, LOW);
  digitalWrite(SENSOR_POWER, LOW);
  digitalWrite(RADIO_POWER, LOW);
  digitalWrite(LED, LOW);

  EICRA |= _BV(ISC01);  // INT0 on falling edge (button to GND)
  EIFR |= _BV(INTF0);
  EIMSK |= _BV(INT0);
  sei();

  sendReading();
  blinkLed();
  if (buttonFlag) { buttonFlag = 0; sendReading(); }  // press during the first send

  // Calibrate the watchdog, then run the schedule on 2.048 s periods.
  wdtPeriodCycles = measureWdtPeriod() << 2;  // 512 ms period x4 = 2.048 s period
  setWdtInterrupt(WDTO_2S);
  wdtCount = 0;
  elapsedCycles = 0;
  periodsPerSend = (480000000ULL + wdtPeriodCycles / 2) / wdtPeriodCycles;
  // First send was before calibration, so start half a second early to compensate.
  nextSendCycles = (uint64_t)periodsPerSend * wdtPeriodCycles - 4000000ULL;
  lastLedCycles = 0;
  blinkLed();  // restart the LED clock from calibration, not from before it
}

void loop() {
  for (;;) {
    if (buttonFlag) {
      buttonFlag = 0;
      sendReading();  // immediate reading; watchdog and schedule untouched
    }
    if (wdtFlag) {
      wdtFlag = 0;
      elapsedCycles = (uint64_t)wdtCount * wdtPeriodCycles;
      if (elapsedCycles - lastLedCycles >= 64000000ULL) {  // 8 s
        lastLedCycles = elapsedCycles;
        blinkLed();
      }
      // Send after a whole number of watchdog periods closest to 60 s, counted
      // from the previous send. The interval is therefore within half a period
      // (about 1.1 s) of 60 s, whatever the watchdog's error, and never drifts.
      if (elapsedCycles >= nextSendCycles) {
        sendReading();
        if (++sendsSinceCalibration >= 1000) {
          sendsSinceCalibration = 0;
          recalibrate();
        } else {
          nextSendCycles = elapsedCycles + (uint64_t)periodsPerSend * wdtPeriodCycles;
        }
      }
    }
    sleepDeep();
  }
}
