void setup() {
  pinMode(6, INPUT_PULLUP);
  pinMode(13, OUTPUT);
}
void loop() {
  digitalWrite(13, LOW);
  if (digitalRead(6) == LOW);
  {
    digitalWrite(13, HIGH);
  }
  delay(20);
}
