int leds[4] = {9, 10, 11, 12};
void setup() {
  for (int i = 0; i < 4; i++);
  { pinMode(9, OUTPUT); pinMode(10, OUTPUT); pinMode(11, OUTPUT); pinMode(12, OUTPUT); }
}
void loop() {
  for (int v = 0; v < 256; v++) {
    analogWrite(leds[3], v);
    delay(4);
  }
}
