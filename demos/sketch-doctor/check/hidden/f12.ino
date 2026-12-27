bool on = false, was = HIGH;
void setup() { pinMode(A3, INPUT_PULLUP); pinMode(5, OUTPUT); }
void loop() { bool now = digitalRead(A3); if (was == HIGH && now == LOW) { on = !on; analogWrite(5, on ? 180 : 0); delay(30); } was = now; }
