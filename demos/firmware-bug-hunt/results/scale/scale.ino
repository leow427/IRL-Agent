// Filament scale: HX711 load cell amplifier, data on pin 4, clock on pin 5. Button on pin 7 sets zero.
// Shows how many grams of filament are left on the spool. Remembers the zero point when it's switched off.
#include <EEPROM.h>

const byte DATA = 4;
const byte CLOCK = 5;
const byte BUTTON = 7;
const float COUNTS_PER_GRAM = 412.6;
const int EMPTY_SPOOL = 209;

long zero = 0;

long readRaw() {
  while (digitalRead(DATA) == HIGH) {}
  long value = 0;
  noInterrupts();
  for (byte i = 0; i < 24; i++) {
    digitalWrite(CLOCK, HIGH);
    delayMicroseconds(1);
    value = (value << 1) | digitalRead(DATA);
    digitalWrite(CLOCK, LOW);
    delayMicroseconds(1);
  }
  if (value & 0x800000) value -= 16777216;   // sign-extend 24-bit two's-complement reading
  digitalWrite(CLOCK, HIGH);                 // one more pulse: channel A, gain 128
  delayMicroseconds(1);
  digitalWrite(CLOCK, LOW);
  interrupts();
  return value;
}

long readAverage(byte n) {
  long sum = 0;
  for (byte i = 0; i < n; i++) sum += readRaw();
  return sum / n;
}

void setup() {
  Serial.begin(9600);
  pinMode(DATA, INPUT);
  pinMode(CLOCK, OUTPUT);
  pinMode(BUTTON, INPUT_PULLUP);
  digitalWrite(CLOCK, LOW);
  if (EEPROM.read(0) == 0x5A) EEPROM.get(1, zero);
}

void loop() {
  if (digitalRead(BUTTON) == LOW) {
    zero = readAverage(20);
    EEPROM.write(0, 0x5A);
    EEPROM.put(1, zero);
    Serial.println("Zero saved");
    while (digitalRead(BUTTON) == LOW) {}
  }
  float grams = (readAverage(10) - zero) / COUNTS_PER_GRAM;
  Serial.print("Filament left: ");
  Serial.print(max(0, (int)round(grams) - EMPTY_SPOOL));
  Serial.println(" g");
}
