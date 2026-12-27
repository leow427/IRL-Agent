// two wheel robot with an L298N
#define ENA 5
#define IN1 7
#define IN2 8
#define ENB 6
#define IN3 11
#define IN4 12
void drive(int left, int right) { digitalWrite(IN1, left > 0); digitalWrite(IN2, left < 0); analogWrite(ENA, abs(left)); digitalWrite(IN3, right > 0); digitalWrite(IN4, right < 0); analogWrite(ENB, abs(right)); }
void setup() { int pins[] = {ENA, IN1, IN2, ENB, IN3, IN4}; for (int p : pins) pinMode(p, OUTPUT); pinMode(4, INPUT); }
void loop() { if (digitalRead(4) == HIGH) drive(200, 200); else drive(0, 0); }
