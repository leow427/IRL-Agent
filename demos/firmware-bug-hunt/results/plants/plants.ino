// Waters the lab's plants. Four soil sensors on A0 to A3, four pumps on pins 4 to 7.
// Checks the soil every 6 hours, waters a dry pot for a few seconds, and never waters the same pot twice in 20 hours.

const byte POTS = 4;
const byte SENSOR[POTS] = {A0, A1, A2, A3};
const byte PUMP[POTS] = {4, 5, 6, 7};
const int DRY[POTS] = {620, 620, 580, 650};          // higher is drier
const int SECONDS[POTS] = {5, 5, 12, 40};            // how long each pot gets water

const unsigned long HOUR = 60UL * 60UL * 1000UL;
const unsigned long CHECK_EVERY = 6 * HOUR;
const unsigned long REST = 20 * HOUR;

unsigned long lastCheck = 0;
unsigned long lastWatered[POTS];
bool everWatered[POTS];

int readSoil(byte pot) {
  long total = 0;
  for (byte i = 0; i < 32; i++) {
    total += analogRead(SENSOR[pot]);
    delay(5);
  }
  return total / 32;
}

void water(byte pot) {
  unsigned long duration = SECONDS[pot] * 1000UL;
  Serial.print("Watering pot ");
  Serial.print(pot + 1);
  Serial.print(" for ");
  Serial.print(SECONDS[pot]);
  Serial.println(" seconds");
  digitalWrite(PUMP[pot], HIGH);
  delay(duration);
  digitalWrite(PUMP[pot], LOW);
  lastWatered[pot] = millis();
  everWatered[pot] = true;
}

void checkAll() {
  for (byte pot = 0; pot < POTS; pot++) {
    int soil = readSoil(pot);
    Serial.print("Pot ");
    Serial.print(pot + 1);
    Serial.print(": ");
    Serial.println(soil);
    bool rested = !everWatered[pot] || millis() - lastWatered[pot] >= REST;
    if (soil > DRY[pot] && rested) water(pot);
  }
}

void setup() {
  Serial.begin(9600);
  for (byte pot = 0; pot < POTS; pot++) {
    pinMode(PUMP[pot], OUTPUT);
    digitalWrite(PUMP[pot], LOW);
  }
  checkAll();
}

void loop() {
  if (millis() - lastCheck >= CHECK_EVERY) {
    lastCheck += CHECK_EVERY;
    checkAll();
  }
}
