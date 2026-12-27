volatile int hits = 0;
void onHit() {
  hits++;
  Serial.println(hits);
}
void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(2), onHit, FALLING);
}
void loop() {}
