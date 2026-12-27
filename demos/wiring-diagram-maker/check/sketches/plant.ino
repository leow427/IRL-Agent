#include <Adafruit_NeoPixel.h>
#define PIXELS 6
#define COUNT 8
Adafruit_NeoPixel ring(COUNT, PIXELS, NEO_GRB + NEO_KHZ800);
const uint8_t soilPin = A2;
const uint8_t pumpRelay = 8;
int threshold = 600;
void setup() { ring.begin(); pinMode(pumpRelay, OUTPUT); digitalWrite(pumpRelay, HIGH); Serial.begin(9600); }
void loop() { int soil = analogRead(soilPin); for (int i = 0; i < COUNT; i++) ring.setPixelColor(i, i < map(soil, 0, 1023, 0, COUNT) ? ring.Color(0, 80, 0) : 0); ring.show(); if (soil > threshold) { digitalWrite(pumpRelay, LOW); delay(2000); digitalWrite(pumpRelay, HIGH); } delay(1000); }
