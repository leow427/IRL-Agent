int n = 0;
void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
}
void loop() {
  Serial.println(n++);
  delay(1000);
}
