const unsigned long HOUR = 60UL * 60UL * 1000UL;
unsigned long last = 0;
void setup() { pinMode(4, OUTPUT); }
void loop() { if (millis() - last >= HOUR) { last += HOUR; digitalWrite(4, HIGH); delay(5000L); digitalWrite(4, LOW); } }
