const int pins[] = {2, 3, 4, 5};
const int N = sizeof(pins) / sizeof(pins[0]);
void setup() { for (int i = 0; i < N; i++) pinMode(pins[i], INPUT_PULLUP); pinMode(13, OUTPUT); }
void loop() { bool any = false; for (int i = 0; i < N; i++) if (digitalRead(pins[i]) == LOW) any = true; digitalWrite(13, any); }
