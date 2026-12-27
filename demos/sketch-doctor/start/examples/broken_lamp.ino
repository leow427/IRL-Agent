int led = 8;
int knob = A0;
void setup() { pinMode(led, OUTPUT); }
void loop() {
  int value = analogRead(knob);
  analogWrite(led, value / 4);
  Serial.println(value);
  delay(10);
}
