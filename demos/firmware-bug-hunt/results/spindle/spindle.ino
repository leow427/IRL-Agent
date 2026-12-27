// Spindle speed display for the CNC router. A sensor on pin 2 gives one pulse per turn, up to 24000 rpm.
// The speed goes to the control computer once per second, and pin 13 lights up when the spindle is too fast.

const byte SENSOR = 2;
const byte WARNING = 13;
const unsigned int LIMIT = 18000;

volatile unsigned long lastPulse = 0;
volatile unsigned long period = 0;

void onPulse() {
  unsigned long now = micros();
  period = now - lastPulse;
  lastPulse = now;
}

unsigned int readRpm() {
  unsigned long p;
  unsigned long last;
  unsigned long now;
  noInterrupts();
  p = period;
  last = lastPulse;
  now = micros();
  interrupts();
  if (p == 0) return 0;
  if (now - last > 2UL * p) return 0;
  return 60000000UL / p;
}

void setup() {
  Serial.begin(115200);
  pinMode(SENSOR, INPUT_PULLUP);
  pinMode(WARNING, OUTPUT);
  attachInterrupt(digitalPinToInterrupt(SENSOR), onPulse, FALLING);
}

void loop() {
  static unsigned long lastReport = 0;
  unsigned int rpm = readRpm();
  digitalWrite(WARNING, rpm > LIMIT);
  if (millis() - lastReport >= 1000) {
    lastReport += 1000;
    Serial.print("rpm ");
    Serial.println(rpm);
  }
}
