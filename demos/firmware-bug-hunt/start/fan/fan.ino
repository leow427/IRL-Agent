// Soldering fume extractor. Fan with a tachometer (2 pulses per turn) on pin 3, speed control on pin 9 (25 kHz PWM),
// knob on A0, filter hours counted in EEPROM. The filter light on pin 12 goes on after 200 hours.
// Hold the button on pin 4 while switching it on to start counting again with a new filter.
#include <EEPROM.h>

const byte TACH = 3;
const byte FAN = 9;
const byte FILTER_LIGHT = 12;
const byte NEW_FILTER = 4;
const unsigned long FILTER_MINUTES = 200UL * 60UL;

volatile unsigned int pulses = 0;
unsigned long minutesUsed = 0;
unsigned long lastSecond = 0;
byte secondsInMinute = 0;

void onTach() { pulses++; }

void setFan(byte percent) { OCR1A = (unsigned int)percent * 320 / 100; }

void setup() {
  Serial.begin(115200);
  pinMode(FAN, OUTPUT);
  pinMode(FILTER_LIGHT, OUTPUT);
  pinMode(TACH, INPUT_PULLUP);
  pinMode(NEW_FILTER, INPUT_PULLUP);
  TCCR1A = _BV(COM1A1) | _BV(WGM11);
  TCCR1B = _BV(WGM13) | _BV(CS10);           // phase correct, top in ICR1, no prescaler
  ICR1 = 320;                                // 16 MHz / 2 / 320 = 25 kHz
  attachInterrupt(digitalPinToInterrupt(TACH), onTach, FALLING);
  EEPROM.get(0, minutesUsed);
  if (minutesUsed == 0xFFFFFFFF) minutesUsed = 0;
  delay(10);
  if (digitalRead(NEW_FILTER) == LOW) { minutesUsed = 0; EEPROM.put(0, minutesUsed); }
  lastSecond = millis();
}

void loop() {
  int knob = analogRead(A0);
  byte percent = knob < 20 ? 0 : map(knob, 20, 1023, 25, 100);
  setFan(percent);

  if (millis() - lastSecond >= 1000) {
    lastSecond += 1000;
    noInterrupts();
    unsigned int count = pulses;
    pulses = 0;
    interrupts();
    unsigned int rpm = count * 30;
    Serial.print(percent);
    Serial.print("% ");
    Serial.print(rpm);
    Serial.println(" rpm");

    if (percent > 0 && ++secondsInMinute == 60) {
      secondsInMinute = 0;
      minutesUsed++;
      EEPROM.put(0, minutesUsed);
    }
    digitalWrite(FILTER_LIGHT, minutesUsed >= FILTER_MINUTES);
  }
}
