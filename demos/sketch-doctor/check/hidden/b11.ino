const int COUNT = 6;
int pins[COUNT] = {3, 4, 5, 6, 7, 8};
void setup() {
  for (int i = 0; i <= COUNT; i++) pinMode(pins[i], OUTPUT);
}
void loop() {
  for (int i = 0; i < COUNT; i++) { digitalWrite(pins[i], HIGH); delay(100); digitalWrite(pins[i], LOW); }
}
