bool triggered = false;
void motion() { triggered = true; }
void setup() {
  pinMode(3, INPUT);
  pinMode(12, OUTPUT);
  attachInterrupt(digitalPinToInterrupt(3), motion, RISING);
}
void loop() {
  if (triggered) { digitalWrite(12, HIGH); delay(3000); digitalWrite(12, LOW); triggered = false; }
}
