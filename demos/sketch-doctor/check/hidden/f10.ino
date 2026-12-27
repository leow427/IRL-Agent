void setup() { pinMode(1, OUTPUT); pinMode(0, OUTPUT); }
void loop() { digitalWrite(1, HIGH); digitalWrite(0, LOW); delay(200); digitalWrite(1, LOW); digitalWrite(0, HIGH); delay(200); }
