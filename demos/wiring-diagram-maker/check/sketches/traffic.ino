const int leds[] = {2, 3, 4};
const int startButton = 7;
const int brightness = A5;
int blueLed = 13;
void setup() { for (int i = 0; i < 3; i++) pinMode(leds[i], OUTPUT); pinMode(startButton, INPUT_PULLUP); pinMode(blueLed, OUTPUT); }
void loop() { if (digitalRead(startButton)) return; analogWrite(blueLed, analogRead(brightness) / 4); for (int i = 0; i < 3; i++) { digitalWrite(leds[i], HIGH); delay(1000); digitalWrite(leds[i], LOW); } }
