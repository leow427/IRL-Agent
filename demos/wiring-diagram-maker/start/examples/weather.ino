#include <DHT.h>
#include <Wire.h>
#include <Adafruit_SSD1306.h>
#define DHTPIN 7
DHT dht(DHTPIN, DHT22);
Adafruit_SSD1306 display(128, 64, &Wire, -1);
const byte BUTTON = 2;
bool celsius = true;
void setup() { dht.begin(); display.begin(SSD1306_SWITCHCAPVCC, 0x3C); pinMode(BUTTON, INPUT_PULLUP); }
void loop() {
  if (digitalRead(BUTTON) == LOW) { celsius = !celsius; delay(300); }
  display.clearDisplay(); display.setCursor(0, 0); display.setTextColor(WHITE);
  display.print(dht.readTemperature(!celsius)); display.display();
}
