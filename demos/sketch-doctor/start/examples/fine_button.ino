volatile bool pressed = false;
void onPress() { pressed = true; }
void setup() { pinMode(3, INPUT_PULLUP); pinMode(13, OUTPUT); attachInterrupt(digitalPinToInterrupt(3), onPress, FALLING); }
void loop() { if (pressed) { pressed = false; digitalWrite(13, !digitalRead(13)); } }
