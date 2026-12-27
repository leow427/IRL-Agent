int last = 0;
void setup() { pinMode(8, OUTPUT); }
void loop() {
  if (millis() - last > 500) {
    last = millis();
    digitalWrite(8, !digitalRead(8));
  }
}
