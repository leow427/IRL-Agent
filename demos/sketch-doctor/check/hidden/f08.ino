#include <Servo.h>
Servo s;
void setup() { s.attach(9); pinMode(6, OUTPUT); }
void loop() { int v = analogRead(A0); s.write(v / 6); analogWrite(6, v / 4); delay(20); }
