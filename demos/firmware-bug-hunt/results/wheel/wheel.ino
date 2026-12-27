// Measures distance with a quadrature encoder on a measuring wheel.
// Encoder A on pin 2, B on pin 3. 1200 counts per turn, wheel circumference 300 mm.
// Prints the distance 20 times per second.

const int PIN_A = 2;
const int PIN_B = 3;
const float MM_PER_COUNT = 300.0 / 1200.0;

volatile long counts = 0;
volatile byte lastState = 0;

const int8_t STEP_TABLE[16] = {0, 1, -1, 0, -1, 0, 0, 1, 1, 0, 0, -1, 0, -1, 1, 0};

void onEdge() {
  byte state = (digitalRead(PIN_A) << 1) | digitalRead(PIN_B);
  counts += STEP_TABLE[(lastState << 2) | state];
  lastState = state;
}

float longest = 0;
unsigned long lastPrint = 0;

void setup() {
  Serial.begin(115200);
  pinMode(PIN_A, INPUT_PULLUP);
  pinMode(PIN_B, INPUT_PULLUP);
  lastState = (digitalRead(PIN_A) << 1) | digitalRead(PIN_B);
  attachInterrupt(digitalPinToInterrupt(PIN_A), onEdge, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_B), onEdge, CHANGE);
}

void loop() {
  noInterrupts();
  long snapshot = counts;
  interrupts();
  float distance = snapshot * MM_PER_COUNT;
  if (distance > longest) longest = distance;

  if (millis() - lastPrint >= 50) {
    lastPrint += 50;
    Serial.print(distance, 1);
    Serial.print(" mm, longest ");
    Serial.print(longest, 1);
    Serial.println(" mm");
  }
}
