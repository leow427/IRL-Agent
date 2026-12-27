// greenhouse controller: things from several libraries, pins given in different ways
#include <Wire.h>
#include <DHT.h>
#include <Servo.h>
#include <BH1750.h>
#include <Adafruit_SSD1306.h>
#include "MAX6675.h"
#define DHTTYPE DHT22
DHT air(12, DHTTYPE);
BH1750 light;
Adafruit_SSD1306 oled(128, 64, &Wire, -1);
Servo vent;
MAX6675 probe(13, 10, 11);
enum { VENT = 9, FAN_RELAY = 7 };
const byte moisture[2] = {A0, A1};
void setup() { Wire.begin(); air.begin(); light.begin(); oled.begin(0x02, 0x3C); vent.attach(VENT); pinMode(FAN_RELAY, OUTPUT); }
void loop() { float t = air.readTemperature(); digitalWrite(FAN_RELAY, t > 28); vent.write(t > 25 ? 90 : 0); for (byte i = 0; i < 2; i++) analogRead(moisture[i]); probe.readCelsius(); light.readLightLevel(); delay(500); }
