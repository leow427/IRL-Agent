/* door alarm
   if (x = 1) in a comment is fine */
const int DOOR = 5;
const int SIREN = 8;
char state = 'a';
void setup() {
  pinMode(DOOR, INPUT_PULLUP);
  pinMode(SIREN, OUTPUT);
}
void loop() {
  bool open = digitalRead(DOOR) == HIGH;
  while (state = 'b') { tone(SIREN, 900); delay(100); }
  if (open) state = 'b';
}
