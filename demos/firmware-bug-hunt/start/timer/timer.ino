// Ten minute timer for the epoxy station. Button on pin 2 starts it, 12 LEDs on a shift register (74HC595 x2) count down,
// buzzer on pin 8 at the end. Data on 11, clock on 13, latch on 10.
#include <SPI.h>

const byte BUTTON = 2;
const byte LATCH = 10;
const byte BUZZER = 8;
const unsigned long TOTAL = 10UL * 60UL * 1000UL;
const byte LEDS = 12;

bool running = false;
unsigned long startedAt = 0;
bool stable = HIGH, last = HIGH;
unsigned long changedAt = 0;

void show(unsigned int bits) {
  digitalWrite(LATCH, LOW);
  SPI.transfer16(bits);
  digitalWrite(LATCH, HIGH);
}

bool pressed() {
  bool now = digitalRead(BUTTON);
  if (now != last) { last = now; changedAt = millis(); }
  if (now != stable && millis() - changedAt > 30) {
    stable = now;
    return stable == LOW;
  }
  return false;
}

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(LATCH, OUTPUT);
  SPI.begin();
  show(0);
}

void loop() {
  if (pressed()) {
    running = true;
    startedAt = millis();
    noTone(BUZZER);
  }
  if (!running) return;

  unsigned long gone = millis() - startedAt;
  if (gone >= TOTAL) {
    running = false;
    show(0);
    tone(BUZZER, 2000, 3000);
    return;
  }
  byte lit = LEDS - gone / (TOTAL / LEDS);
  show((1U << lit) - 1);
}
