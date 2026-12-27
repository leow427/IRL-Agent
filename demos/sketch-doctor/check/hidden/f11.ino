struct Note { int pitch; int ms; };
const Note song[3] = {{262, 200}, {330, 200}, {392, 400}};
void play(int pin) { for (int i = 0; i <= 2; i++) { tone(pin, song[i].pitch, song[i].ms); delay(song[i].ms * 1.3); } }
void setup() { pinMode(8, OUTPUT); play(8); }
void loop() {}
