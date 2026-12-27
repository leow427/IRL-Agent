#include <Servo.h>
Servo arm;
int knob = A0;
void setup() { arm.attach(9); }
void loop() { arm.write(map(analogRead(knob), 0, 1023, 0, 180)); delay(15); }
