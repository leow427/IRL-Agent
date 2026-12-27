// Reflow oven. Thermocouple amplifier on A0 (5 mV per degree C), heater relay on pin 6.
// Follows a temperature profile and reports once per second. Send 'g' to start and 'x' to stop.

const byte HEATER = 6;

struct Point { int seconds; int degrees; };
const Point PROFILE[] = {{0, 25}, {90, 150}, {180, 175}, {225, 217}, {255, 240}, {270, 240}, {330, 100}};
const byte POINTS = sizeof(PROFILE) / sizeof(PROFILE[0]);

bool running = false;
unsigned long startedAt = 0;
unsigned long lastReport = 0;

float readTemperature() {
  long sum = 0;
  for (byte i = 0; i < 16; i++) sum += analogRead(A0);
  return sum / 16.0 * 5000.0 / 1024.0 / 5.0;
}

float wantedTemperature(unsigned long seconds) {
  for (byte i = 1; i < POINTS; i++) {
    if (seconds < PROFILE[i].seconds) {
      const Point &a = PROFILE[i - 1], &b = PROFILE[i];
      return a.degrees + (b.degrees - a.degrees) * (int)(seconds - a.seconds) / (b.seconds - a.seconds);
    }
  }
  return 0;
}

void setup() {
  Serial.begin(115200);
  pinMode(HEATER, OUTPUT);
}

void loop() {
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 'g') { running = true; startedAt = millis(); }
    if (c == 'x') running = false;
  }

  float temperature = readTemperature();
  unsigned long seconds = (millis() - startedAt) / 1000;
  if (running && seconds >= (unsigned long)PROFILE[POINTS - 1].seconds) running = false;
  float wanted = running ? wantedTemperature(seconds) : 0;
  digitalWrite(HEATER, running && temperature < wanted);

  if (millis() - lastReport >= 1000) {
    lastReport += 1000;
    Serial.print(running ? seconds : 0);
    Serial.print(" s, wanted ");
    Serial.print(wanted, 1);
    Serial.print(", measured ");
    Serial.println(temperature, 1);
  }
}
