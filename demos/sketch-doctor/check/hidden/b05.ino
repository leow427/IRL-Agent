int mode = 0;
void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(9, OUTPUT);
}
void loop() {
  if (digitalRead(2) == LOW) mode = (mode + 1) % 3;
  if (mode = 2) analogWrite(9, 255);
  delay(200);
}
