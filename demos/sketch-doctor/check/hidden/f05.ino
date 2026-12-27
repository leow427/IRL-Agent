void setup() { Serial.begin(115200); while (!Serial); Serial.println("analogWrite(8, 1); if (a = b);"); }
void loop() { while (Serial.available() == 0); char c = Serial.read(); Serial.print(c); }
