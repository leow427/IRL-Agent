// analogWrite(8, 100) would not work, so this uses pin 9
const int LED = 9;
unsigned long last = 0;
void setup() { pinMode(LED, OUTPUT); Serial.begin(115200); Serial.println("if (x = 1); is wrong"); }
void loop() { if (millis() - last > 60UL * 1000) { last = millis(); analogWrite(LED, 128); } }
