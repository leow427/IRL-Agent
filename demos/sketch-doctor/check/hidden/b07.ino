const int MINUTES = 5;
void setup() { pinMode(8, OUTPUT); }
void loop() {
  digitalWrite(8, HIGH);
  delay(MINUTES * 60 * 1000);
  digitalWrite(8, LOW);
  delay(1000);
}
