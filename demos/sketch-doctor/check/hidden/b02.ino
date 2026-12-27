const int relays[] = {5, 1, 6};
void setup() {
  for (int i = 0; i < 3; i++) pinMode(relays[i], OUTPUT);
  Serial.begin(9600);
}
void loop() {
  digitalWrite(relays[1], HIGH);
  Serial.println("on");
  delay(500);
}
