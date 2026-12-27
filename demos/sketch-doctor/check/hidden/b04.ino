const byte BUTTON = 4;
const byte LAMP = 12;
void setup() {
  pinMode(LAMP, OUTPUT);
}
void loop() {
  if (digitalRead(BUTTON) == LOW) digitalWrite(LAMP, HIGH);
  else digitalWrite(LAMP, LOW);
}
