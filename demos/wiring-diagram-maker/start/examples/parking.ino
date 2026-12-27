// Parking sensor: beeps faster when something gets close
#define TRIG 9
#define ECHO 10
const int BUZZER = 6;
const int GREEN = 3, RED = 5;

void setup() {
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  pinMode(BUZZER, OUTPUT);
  pinMode(GREEN, OUTPUT);
  pinMode(RED, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  digitalWrite(TRIG, LOW); delayMicroseconds(2);
  digitalWrite(TRIG, HIGH); delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  long cm = pulseIn(ECHO, HIGH) / 58;
  digitalWrite(GREEN, cm > 50);
  digitalWrite(RED, cm <= 50);
  if (cm < 50) tone(BUZZER, 1000, 50);
  delay(constrain(cm * 5, 60, 500));
}
