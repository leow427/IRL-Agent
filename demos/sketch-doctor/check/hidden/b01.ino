#define FAN 7
void setup() {
  pinMode(FAN, OUTPUT);
}
void loop() {
  int v = analogRead(A1);
  analogWrite(FAN, map(v, 0, 1023, 0, 255));
}
