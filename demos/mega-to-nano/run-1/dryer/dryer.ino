// Filament dryer controller
// A0 = heater thermistor, A1 = chamber thermistor (both 100k NTC with a 4.7k resistor to 5V), A2 = humidity sensor
// pin 5 = heater MOSFET (PWM), pin 6 = fan (PWM), pin 8 = buzzer, pins 2/3/4 = red/yellow/green LED
#include <EEPROM.h>
#include <math.h>
#include <avr/pgmspace.h>

// Profile data lives in flash, not RAM. Every temperature / hour / humidity
// limit in the table is a whole number, so the numeric columns are bytes
// instead of floats. Each name / note / state string needs its own PROGMEM
// definition: a string literal used directly in a PROGMEM pointer table
// would still be copied into RAM.
const char PROGMEM namePLA[] = "PLA";
const char PROGMEM namePETG[] = "PETG";
const char PROGMEM nameABS[] = "ABS";
const char PROGMEM nameASA[] = "ASA";
const char PROGMEM nameTPU[] = "TPU";
const char PROGMEM nameNYLON[] = "NYLON";
const char PROGMEM namePC[] = "PC";
const char PROGMEM namePVA[] = "PVA";
const char PROGMEM notePLA[] = "Do not go above 50 C or the spool sticks";
const char PROGMEM notePETG[] = "Strings a lot when it is wet";
const char PROGMEM noteABS[] = "Dries fast, keep the lid closed";
const char PROGMEM noteASA[] = "Same as ABS but a little hotter";
const char PROGMEM noteTPU[] = "Very sensitive to moisture";
const char PROGMEM noteNYLON[] = "Print straight from the dryer";
const char PROGMEM notePC[] = "Needs a dry box while printing";
const char PROGMEM notePVA[] = "Dissolves in water, dry it every time";
const char * const PROGMEM profileNames[8] = {
  namePLA, namePETG, nameABS, nameASA, nameTPU, nameNYLON, namePC, namePVA
};
const char * const PROGMEM profileNotes[8] = {
  notePLA, notePETG, noteABS, noteASA, noteTPU, noteNYLON, notePC, notePVA
};
const uint8_t PROGMEM profileTemps[8] = { 45, 65, 75, 78, 52, 80, 80, 48 };
const uint8_t PROGMEM profileHours[8] = { 6, 6, 4, 4, 8, 12, 8, 10 };
const uint8_t PROGMEM profileMaxHum[8] = { 20, 18, 20, 20, 15, 10, 12, 12 };

enum DryerState { ST_IDLE, ST_HEATING, ST_DRYING, ST_DRY, ST_DONE, ST_FAULT };
const char PROGMEM stateIDLE[] = "IDLE";
const char PROGMEM stateHEATING[] = "HEATING";
const char PROGMEM stateDRYING[] = "DRYING";
const char PROGMEM stateDRY[] = "DRY";
const char PROGMEM stateDONE[] = "DONE";
const char PROGMEM stateFAULT[] = "FAULT";
const char * const PROGMEM stateNames[6] = {
  stateIDLE, stateHEATING, stateDRYING, stateDRY, stateDONE, stateFAULT
};

static const char *profName(int i) { return (const char *)pgm_read_word(&profileNames[i]); }
static const char *profNote(int i) { return (const char *)pgm_read_word(&profileNotes[i]); }
static uint8_t profTemp(int i) { return pgm_read_byte(&profileTemps[i]); }
static uint8_t profHours(int i) { return pgm_read_byte(&profileHours[i]); }
static uint8_t profMaxHum(int i) { return pgm_read_byte(&profileMaxHum[i]); }
static const char *stateName(uint8_t s) { return (const char *)pgm_read_word(&stateNames[s]); }

int current = 0;
float target = 45.0;
float heaterTemp = 0, chamberTemp = 0, humidity = 0;
float integral = 0, lastError = 0;
int heaterPower = 0, fanPower = 0;
bool running = false;
bool logging = false;
float history[40];
int historyCount = 0;
unsigned long startSeconds = 0;
unsigned long lastControl = 0, lastLog = 0, lastHistory = 0;
// Fixed-size input line instead of a heap-allocated String.
char input[128];
uint8_t inputLen = 0;
uint8_t state = ST_IDLE;

// Print a string that lives in flash (profile names, notes, state names).
static void printP(const char *s) { Serial.print((__FlashStringHelper *)s); }
static void printlnP(const char *s) { Serial.println((__FlashStringHelper *)s); }

// Format a float like dtostrf(value, width, decimals) did, without pulling
// in dtoa_prf / __ftoa_engine (~1.2 KB). The float is exactly
// sign * m * 2^e with a 24-bit integer m, so the printed value is the
// integer round(m * 10^decimals * 2^e), rounded to nearest with ties away
// from zero -- the same rule dtostrf uses on the exact binary value.
// (A naive (int)(value * 10 + 0.5) would mis-round values whose binary
// form sits just above or below a .05 boundary, e.g. 10.15, 61.55.)
static void formatFloat(char *buf, float value, uint8_t decimals, uint8_t width) {
  union { float f; uint32_t u; } bits;
  bits.f = value;
  bool negative = bits.u >> 31;
  int expField = (bits.u >> 23) & 0xff;
  uint32_t frac = bits.u & 0x7fffff;
  uint32_t m;
  int e;
  if (expField == 0) { m = frac; e = -149; }          // zero / subnormal
  else { m = frac | 0x800000UL; e = expField - 150; } // normal
  uint32_t pow10 = decimals == 0 ? 1UL : decimals == 1 ? 10UL : 100UL;
  uint32_t scaled;
  if (m == 0) scaled = 0;
  else if (e >= 0) {
    // m * pow10 < 2^31. A result above 2^32 would mean a value over
    // four billion, which no sensor reading here can produce.
    uint32_t base = m * pow10;
    scaled = (e < 32 && base <= (0xffffffffUL >> e)) ? (base << e) : 0xffffffffUL;
  } else {
    int shift = -e;
    if (shift >= 32) scaled = 0; // m * pow10 < 2^31 <= 2^(shift-1)
    else {
      uint32_t num = m * pow10;
      uint32_t den = 1UL << shift;
      scaled = (num + den / 2UL) / den; // den is a power of two: ties round up
    }
  }
  // Split scaled into integer and fraction digits.
  char digits[12];
  uint8_t dlen = 0;
  uint32_t intPart = scaled / pow10;
  uint32_t fracPart = scaled % pow10;
  do { digits[dlen++] = '0' + (int)(intPart % 10); intPart /= 10; } while (intPart);
  uint8_t total = dlen + (decimals ? decimals + 1 : 0) + (negative ? 1 : 0);
  char *p = buf;
  for (uint8_t k = total; k < width; k++) *p++ = ' ';
  if (negative) *p++ = '-';
  for (int k = dlen - 1; k >= 0; k--) *p++ = digits[k];
  if (decimals) {
    *p++ = '.';
    uint32_t divisor = 1;
    for (uint8_t k = 0; k < decimals; k++) divisor *= 10;
    for (uint8_t k = 0; k < decimals; k++) {
      divisor /= 10;
      *p++ = '0' + (fracPart / divisor) % 10;
    }
  }
  *p = '\0';
}

static void printFloat(float value, uint8_t decimals) {
  char buf[32];
  formatFloat(buf, value, decimals, 1);
  Serial.print(buf);
}

static void printPadded(unsigned long v) {
  if (v >= 10) Serial.print(v);
  else { Serial.print('0'); Serial.print(v); }
}

// The old formatTime() built a String with sprintf. Printing the three
// zero-padded fields directly gives the same "HH:MM:SS" text.
static void printTime(unsigned long s) {
  printPadded(s / 3600UL);
  Serial.print(':');
  printPadded((s / 60UL) % 60UL);
  Serial.print(':');
  printPadded(s % 60UL);
}

static bool isSpaceChar(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

// In-place replacement for String::trim() followed by String::toLowerCase().
static void trimAndLower(char *s) {
  char *p = s;
  while (*p && isSpaceChar(*p)) p++;
  if (p != s) memmove(s, p, strlen(p) + 1);
  size_t len = strlen(s);
  while (len > 0 && isSpaceChar(s[len - 1])) s[--len] = '\0';
  for (size_t i = 0; i < len; i++)
    if (s[i] >= 'A' && s[i] <= 'Z') s[i] += 'a' - 'A';
}

static bool startsWith(const char *s, const char *prefix) {
  while (*prefix) {
    if (*s++ != *prefix++) return false;
  }
  return true;
}

// Replacement for String::toFloat() (which dragged in strtod). Parses a
// leading number -- sign, digits, optional fraction and exponent -- and
// returns 0 when there is no number, like strtod does.
static float parseFloat(const char *s) {
  while (*s == ' ' || *s == '\t') s++;
  bool negative = false;
  if (*s == '+' || *s == '-') { negative = (*s == '-'); s++; }
  uint32_t mantissa = 0;
  int fracDigits = 0;
  bool anyDigit = false;
  while (*s >= '0' && *s <= '9') {
    anyDigit = true;
    if (mantissa <= 429496729UL) mantissa = mantissa * 10UL + (uint32_t)(*s - '0');
    s++;
  }
  if (*s == '.') {
    s++;
    while (*s >= '0' && *s <= '9') {
      anyDigit = true;
      if (mantissa <= 429496729UL) {
        mantissa = mantissa * 10UL + (uint32_t)(*s - '0');
        fracDigits++;
      }
      s++;
    }
  }
  if (!anyDigit) return 0.0;
  int exponent = 0;
  if (*s == 'e' || *s == 'E') {
    const char *e = s + 1;
    bool expNegative = false;
    if (*e == '+' || *e == '-') { expNegative = (*e == '-'); e++; }
    if (*e >= '0' && *e <= '9') {
      int evalue = 0;
      while (*e >= '0' && *e <= '9') { evalue = evalue * 10 + (*e - '0'); e++; }
      exponent = expNegative ? -evalue : evalue;
    }
  }
  float value = (float)mantissa;
  int scale = exponent - fracDigits;
  while (scale > 0) { value *= 10.0; scale--; }
  while (scale < 0) { value /= 10.0; scale++; }
  return negative ? -value : value;
}

float readThermistor(int pin) {
  float sum = 0;
  for (int i = 0; i < 8; i++) sum += analogRead(pin);
  float raw = sum / 8.0;
  if (raw < 5.0) return 999.0;
  if (raw > 1018.0) return -99.0;
  float resistance = 4700.0 * raw / (1023.0 - raw);
  float k = 1.0 / (log(resistance / 100000.0) / 3950.0 + 1.0 / 298.15);
  return k - 273.15;
}

float readHumidity(float temperature) {
  float volts = analogRead(A2) * 5.0 / 1023.0;
  float rh = (volts / 5.0 - 0.16) / 0.0062;
  rh = rh / (1.0546 - 0.00216 * temperature);
  if (rh < 0) rh = 0;
  if (rh > 100) rh = 100;
  return rh;
}

float dewPoint(float t, float rh) {
  if (rh < 1.0) rh = 1.0;
  float g = log(rh / 100.0) + 17.62 * t / (243.12 + t);
  return 243.12 * g / (17.62 - g);
}

float absoluteHumidity(float t, float rh) {
  return 216.7 * (rh / 100.0 * 6.112 * exp(17.62 * t / (243.12 + t)) / (273.15 + t));
}

unsigned long elapsed() { return running ? millis() / 1000 - startSeconds : 0; }

// The LED pins never change, so digitalWrite()/pinMode() for pins 2, 3
// and 4 (all PORTD bits) and for pin 8 (PORTB bit 0) are replaced by the
// register writes those functions make. analogWrite() is kept for the
// PWM pins: its Timer0 handling is easy to get subtly wrong.
static void writePin(uint8_t bit, bool on) { // pins 2, 3, 4 only
  if (on) PORTD |= (1 << bit); else PORTD &= ~(1 << bit);
}

void printStatus() {
  Serial.println(F("---------------- FILAMENT DRYER ----------------"));
  Serial.print(F("State:             ")); printlnP(stateName(state));
  Serial.print(F("Profile:           ")); printP(profName(current)); Serial.print(F(" (")); printP(profNote(current)); Serial.println(F(")"));
  Serial.print(F("Target:            ")); printFloat(target, 1); Serial.println(F(" C"));
  Serial.print(F("Heater:            ")); printFloat(heaterTemp, 1); Serial.print(F(" C at ")); Serial.print(heaterPower * 100L / 255); Serial.println(F("%"));
  Serial.print(F("Chamber:           ")); printFloat(chamberTemp, 1); Serial.println(F(" C"));
  Serial.print(F("Humidity:          ")); printFloat(humidity, 1); Serial.println(F(" %"));
  Serial.print(F("Dew point:         ")); printFloat(dewPoint(chamberTemp, humidity), 1); Serial.println(F(" C"));
  Serial.print(F("Water in the air:  ")); printFloat(absoluteHumidity(chamberTemp, humidity), 2); Serial.println(F(" g/m3"));
  Serial.print(F("Fan:               ")); Serial.print(fanPower * 100L / 255); Serial.println(F("%"));
  Serial.print(F("Time:              ")); printTime(elapsed()); Serial.print(F(" of ")); printTime((unsigned long)((float)profHours(current) * 3600.0)); Serial.println();
  Serial.println(F("------------------------------------------------"));
}

void printJson() {
  Serial.print(F("{\"state\":\"")); printP(stateName(state));
  Serial.print(F("\",\"profile\":\"")); printP(profName(current));
  Serial.print(F("\",\"target\":")); printFloat(target, 1);
  Serial.print(F(",\"heater\":")); printFloat(heaterTemp, 1);
  Serial.print(F(",\"chamber\":")); printFloat(chamberTemp, 1);
  Serial.print(F(",\"humidity\":")); printFloat(humidity, 1);
  Serial.print(F(",\"power\":")); Serial.print(heaterPower);
  Serial.print(F(",\"fan\":")); Serial.print(fanPower);
  Serial.print(F(",\"seconds\":")); Serial.print(elapsed());
  Serial.println(F("}"));
}

void printHelp() {
  Serial.println(F("Commands:"));
  Serial.println(F("  help              show this list"));
  Serial.println(F("  status            show everything"));
  Serial.println(F("  json              the same for a computer"));
  Serial.println(F("  list              show the filament profiles"));
  Serial.println(F("  use <name>        pick a profile, for example: use petg"));
  Serial.println(F("  start             start drying"));
  Serial.println(F("  stop              stop drying"));
  Serial.println(F("  temp <degrees>    change the target temperature"));
  Serial.println(F("  log on|off        print a line every 5 seconds"));
  Serial.println(F("  history           show the humidity over time"));
  Serial.println(F("  save              remember the profile and temperature"));
  Serial.println(F("  load              go back to what was saved"));
}

void printList() {
  Serial.println(F("Name     Temp   Hours  Humidity  Note"));
  for (int i = 0; i < 8; i++) {
    char t[8], h[8], m[8];
    formatFloat(t, (float)profTemp(i), 1, 4);
    formatFloat(h, (float)profHours(i), 1, 4);
    formatFloat(m, (float)profMaxHum(i), 1, 4);
    printP(profName(i));
    uint8_t nameLen = strlen_P(profName(i));
    for (uint8_t k = nameLen; k < 8; k++) Serial.print(' ');
    Serial.print(' ');
    Serial.print(t); Serial.print(F("   "));
    Serial.print(h); Serial.print(F("   "));
    Serial.print(m); Serial.print(F("      "));
    printlnP(profNote(i));
  }
}

void printHistory() {
  if (historyCount == 0) { Serial.println(F("No history yet")); return; }
  Serial.println(F("Humidity, one line per 10 seconds:"));
  for (int i = 0; i < historyCount; i++) {
    int n = (int)(history[i] / 2.0 + 0.5);
    char t[8];
    formatFloat(t, history[i], 1, 5);
    Serial.print(t); Serial.print(F("% "));
    for (int k = 0; k < n; k++) Serial.print('#');
    Serial.println();
  }
}

void handleCommand(char *command) {
  trimAndLower(command);
  if (strcmp(command, "help") == 0) printHelp();
  else if (strcmp(command, "status") == 0) printStatus();
  else if (strcmp(command, "json") == 0) printJson();
  else if (strcmp(command, "list") == 0) printList();
  else if (strcmp(command, "history") == 0) printHistory();
  else if (strcmp(command, "start") == 0) {
    if (running) Serial.println(F("Already running"));
    else {
      running = true; startSeconds = millis() / 1000; integral = 0; historyCount = 0; lastHistory = millis(); state = ST_HEATING;
      Serial.print(F("Started drying ")); printP(profName(current)); Serial.print(F(" at ")); printFloat(target, 1); Serial.println(F(" C"));
    }
  }
  else if (strcmp(command, "stop") == 0) {
    running = false; state = ST_IDLE;
    Serial.print(F("Stopped after ")); printTime(millis() / 1000 - startSeconds); Serial.println();
  }
  else if (strcmp(command, "log on") == 0) { logging = true; Serial.println(F("Logging is on")); }
  else if (strcmp(command, "log off") == 0) { logging = false; Serial.println(F("Logging is off")); }
  else if (startsWith(command, "use ")) {
    char *wanted = command + 4;
    for (char *p = wanted; *p; p++) if (*p >= 'a' && *p <= 'z') *p -= 'a' - 'A';
    for (int i = 0; i < 8; i++) {
      if (strcmp_P(wanted, profName(i)) == 0) {
        current = i; target = (float)profTemp(i);
        Serial.print(F("Using ")); Serial.print(wanted); Serial.print(F(", ")); printFloat(target, 1); Serial.print(F(" C for ")); printFloat((float)profHours(i), 1); Serial.println(F(" hours"));
        return;
      }
    }
    Serial.print(F("I don't know the filament ")); Serial.println(wanted);
  }
  else if (startsWith(command, "temp ")) {
    float t = parseFloat(command + 5);
    if (t < 30 || t > 85) Serial.println(F("The temperature has to be between 30 and 85 C"));
    else { target = t; Serial.print(F("Target is now ")); printFloat(target, 1); Serial.println(F(" C")); }
  }
  else if (strcmp(command, "save") == 0) { EEPROM.put(0, current); EEPROM.put(4, target); EEPROM.write(10, 0x42); Serial.println(F("Saved")); }
  else if (strcmp(command, "load") == 0) {
    if (EEPROM.read(10) != 0x42) Serial.println(F("Nothing saved yet"));
    else { EEPROM.get(0, current); EEPROM.get(4, target); Serial.print(F("Loaded ")); printP(profName(current)); Serial.print(F(" at ")); printFloat(target, 1); Serial.println(F(" C")); }
  }
  else if (command[0] != '\0') {
    Serial.print(F("Unknown command: ")); Serial.print(command); Serial.println(F(" (try help)"));
  }
}

void control() {
  heaterTemp = readThermistor(A0);
  chamberTemp = readThermistor(A1);
  humidity = readHumidity(chamberTemp);
  if (heaterTemp > 120.0 || heaterTemp < -50.0) {
    if (state != ST_FAULT) { Serial.print(F("FAULT: heater sensor reads ")); printFloat(heaterTemp, 1); Serial.println(F(" C, heater off")); }
    state = ST_FAULT; running = false;
  }
  if (running) {
    float error = target - chamberTemp;
    integral += error * 0.5;
    if (integral > 100) integral = 100;
    if (integral < -100) integral = -100;
    float power = 12.0 * error + 0.8 * integral + 4.0 * (error - lastError);
    lastError = error;
    if (heaterTemp > target + 30.0) power = 0;
    heaterPower = constrain((int)power, 0, 255);
    fanPower = constrain((int)(100 + 1.5 * humidity), 0, 255);
    if (state == ST_HEATING && error < 1.0) { state = ST_DRYING; Serial.print(F("Reached ")); printFloat(chamberTemp, 1); Serial.print(F(" C after ")); printTime(elapsed()); Serial.println(); }
    if (state == ST_DRYING && humidity < (float)profMaxHum(current)) {
      state = ST_DRY;
      printP(profName(current)); Serial.print(F(" is dry: ")); printFloat(humidity, 1); Serial.println(F(" %"));
      tone(8, 1000, 200);
    }
    if (elapsed() >= (float)profHours(current) * 3600.0) {
      running = false; state = ST_DONE;
      Serial.print(F("Finished after ")); printTime((unsigned long)((float)profHours(current) * 3600.0)); Serial.println();
    }
  }
  if (!running) { heaterPower = 0; fanPower = chamberTemp > 40.0 ? 120 : 0; }
  analogWrite(5, heaterPower);
  analogWrite(6, fanPower);
  writePin(2, state == ST_FAULT);
  writePin(3, state == ST_HEATING || state == ST_DRYING);
  writePin(4, state == ST_DRY || state == ST_DONE);
}

void setup() {
  Serial.begin(115200);
  DDRD |= (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6);
  DDRB |= (1 << 0);
  Serial.println(F("Filament dryer ready, type help for the commands"));
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') { handleCommand(input); inputLen = 0; input[0] = '\0'; }
    else if (c != '\r' && inputLen < sizeof(input) - 1) { input[inputLen++] = c; input[inputLen] = '\0'; }
  }
  // One millis() snapshot for all three decisions. Checking millis()
  // separately for each one let the 1 ms tick fall between the control
  // check and the log/history checks, so a log line (or a history entry)
  // occasionally used the previous control() reading when both were due
  // at the same tick. With a single snapshot, control() always runs
  // first when it is due, and the log/history below use its readings.
  unsigned long now = millis();
  if (now - lastControl >= 500) { lastControl += 500; control(); }
  if (logging && now - lastLog >= 5000) { lastLog = now; printTime(elapsed()); Serial.print(F("  ")); printFloat(heaterTemp, 1); Serial.print(F(" C  ")); printFloat(chamberTemp, 1); Serial.print(F(" C  ")); printFloat(humidity, 1); Serial.print(F(" %  ")); Serial.println(heaterPower); }
  if (running && now - lastHistory >= 10000) { lastHistory += 10000; if (historyCount < 40) history[historyCount++] = humidity; }
}
