// Camera slider: one stepper with a TMC2209 driver, step on pin 2, direction on 3, end switch on pin 8 (low when pressed).
// Homes at startup, then goes back and forth. 200 steps per turn, 16 microsteps, 8 mm per turn = 400 steps per mm.
// Commands over serial: s<mm per minute> sets the speed of the slide, for example s60.

const byte STEP = 2;
const byte DIR = 3;
const byte SWITCH = 8;
const long STEPS_PER_MM = 400;
const long TRAVEL_MM = 300;

long position = 0;
unsigned int mmPerMinute = 600;

unsigned int stepDelay(unsigned int speed) {
  // microseconds between steps
  return 60000000UL / (speed * STEPS_PER_MM);
}

void oneStep(bool forward, unsigned int wait) {
  digitalWrite(DIR, forward ? HIGH : LOW);
  digitalWrite(STEP, HIGH);
  delayMicroseconds(3);
  digitalWrite(STEP, LOW);
  while (wait > 16383) { delayMicroseconds(16383); wait -= 16383; }
  delayMicroseconds(wait);
  position += forward ? 1 : -1;
}

void home() {
  while (digitalRead(SWITCH) == HIGH) oneStep(false, stepDelay(300));
  for (int i = 0; i < 800; i++) oneStep(true, stepDelay(300));        // back off 2 mm
  while (digitalRead(SWITCH) == HIGH) oneStep(false, stepDelay(60));   // touch it again slowly
  position = 0;
}

void readCommands() {
  if (!Serial.available()) return;
  if (Serial.read() != 's') return;
  long wanted = Serial.parseInt();
  if (wanted >= 5 && wanted <= 1200) {
    mmPerMinute = wanted;
    Serial.print("Speed is now ");
    Serial.print(mmPerMinute);
    Serial.println(" mm per minute");
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(STEP, OUTPUT);
  pinMode(DIR, OUTPUT);
  pinMode(SWITCH, INPUT_PULLUP);
  home();
  Serial.println("Homed");
}

void loop() {
  static bool forward = true;
  readCommands();
  oneStep(forward, stepDelay(mmPerMinute));
  if (position >= TRAVEL_MM * STEPS_PER_MM) forward = false;
  if (position <= 0) forward = true;
}
