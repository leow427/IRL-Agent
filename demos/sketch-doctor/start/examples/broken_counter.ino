int count = 0;
int numbers[5] = {1, 2, 3, 4, 5};
void bump() { count++; delay(50); }
void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(2), bump, FALLING);
}
void loop() {
  int total = 0;
  for (int i = 0; i <= 5; i++) total += numbers[i];
  if (count = 10) Serial.println(total);
  delay(60 * 1000);
}
