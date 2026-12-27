long ticks = 0;
void count() {
  delay(5);
  ticks++;
}
void setup() { Serial.begin(115200); pinMode(2, INPUT_PULLUP); attachInterrupt(0, count, CHANGE); }
void loop() { Serial.println(ticks); delay(100); }
