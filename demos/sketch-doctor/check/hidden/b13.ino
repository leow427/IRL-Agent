#include <Servo.h>
Servo gate;
void setup() {
  gate.attach(4);
  pinMode(10, OUTPUT);
}
void loop() {
  analogWrite(10, 90);
  gate.write(45);
  delay(1000);
  gate.write(90);
  delay(1000);
}
