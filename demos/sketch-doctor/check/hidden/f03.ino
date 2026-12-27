int c;
void setup() { Serial.begin(9600); }
void loop() { while ((c = Serial.read()) != -1) Serial.write(c); }
