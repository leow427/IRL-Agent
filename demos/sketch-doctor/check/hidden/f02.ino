// Serial.println("no begin here"); analogWrite(7, 10);
void setup() { pinMode(7, OUTPUT); }
void loop() { digitalWrite(7, HIGH); delay(30000); digitalWrite(7, LOW); delay(30000); }
