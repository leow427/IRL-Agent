void setup() { Serial.begin(9600); }
void loop() {
  int raw = analogRead(A0);
  float volts = raw * 5.0 / 1023;
  float half = volts * (1 / 2);
  Serial.println(half);
  delay(250);
}
