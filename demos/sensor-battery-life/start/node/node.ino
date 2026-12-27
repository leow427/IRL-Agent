// Soil sensor for the greenhouse. A bare ATmega328P with an 8 MHz crystal, running on two AA batteries.
//
// D2  button to GND, press it to send a reading right away
// D4  data pin of the 433 MHz transmitter       D8  power for the transmitter
// D7  power for the soil and temperature sensor D13 status LED
// A0  soil sensor                               A1  10k NTC with a 10k resistor to GND
//
// Message: four bytes 0xAA so the receiver can lock on, then text like  "soil=512 temp=21.4 batt=2.95 n=12\n"
// 1200 bits per second. A byte is a 1 as start bit, 8 bits with the lowest first, and a 0 as stop bit.

const int BUTTON = 2, RADIO_DATA = 4, SENSOR_POWER = 7, RADIO_POWER = 8, LED = 13;
const unsigned long SEND_EVERY = 60000;
unsigned long lastSend = 0;
unsigned int number = 0;

void sendByte(byte b) {
  digitalWrite(RADIO_DATA, HIGH);
  delayMicroseconds(825);
  for (int i = 0; i < 8; i++) {
    digitalWrite(RADIO_DATA, (b >> i) & 1);
    delayMicroseconds(825);
  }
  digitalWrite(RADIO_DATA, LOW);
  delayMicroseconds(825);
}

float readTemperature() {
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A1);
  float r = 10000.0 * (1023.0 / (sum / 16.0) - 1.0);
  return 1.0 / (log(r / 10000.0) / 3950.0 + 1.0 / 298.15) - 273.15;
}

float readBattery() {  // measures the 1.1 V reference against the battery
  ADMUX = _BV(REFS0) | 14;
  delay(5);
  ADCSRA |= _BV(ADSC);
  while (ADCSRA & _BV(ADSC));
  return 1.1 * 1023.0 / ADC;
}

void sendReading() {
  long sum = 0;
  for (int i = 0; i < 16; i++) sum += analogRead(A0);
  int soil = (sum + 8) / 16;
  float temp = readTemperature();
  float batt = readBattery();
  char t[8], v[8], line[48];
  dtostrf(temp, 0, 1, t);
  dtostrf(batt, 0, 2, v);
  snprintf(line, sizeof(line), "soil=%d temp=%s batt=%s n=%u\n", soil, t, v, number++);
  for (int i = 0; i < 4; i++) sendByte(0xAA);
  for (char *p = line; *p; p++) sendByte(*p);
}

void setup() {
  pinMode(BUTTON, INPUT_PULLUP);
  pinMode(RADIO_DATA, OUTPUT);
  pinMode(SENSOR_POWER, OUTPUT);
  pinMode(RADIO_POWER, OUTPUT);
  pinMode(LED, OUTPUT);
  digitalWrite(SENSOR_POWER, HIGH);
  digitalWrite(RADIO_POWER, HIGH);
  delay(100);
  sendReading();
}

void loop() {
  if (millis() - lastSend >= SEND_EVERY) {
    lastSend += SEND_EVERY;
    sendReading();
  }
  if (digitalRead(BUTTON) == LOW) {
    sendReading();
    while (digitalRead(BUTTON) == LOW);
    delay(20);
  }
  digitalWrite(LED, millis() % 1000 < 100);
}
