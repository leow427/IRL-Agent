// gate with a distance sensor and a stepper
#include <Stepper.h>
#include <NewPing.h>
#include <IRremote.hpp>
#define TRIG 4
#define ECHO 5
NewPing sonar(TRIG, ECHO, 200);
Stepper gate(2048, 8, 10, 9, 11);
const int IR_PIN = 2;
int ledPin = LED_BUILTIN;
int openButton = 3;
void setup() { gate.setSpeed(12); IrReceiver.begin(IR_PIN); pinMode(ledPin, OUTPUT); pinMode(openButton, INPUT); }
void loop() { if (sonar.ping_cm() < 20 || digitalRead(openButton) == HIGH) { digitalWrite(ledPin, HIGH); gate.step(1024); } }
