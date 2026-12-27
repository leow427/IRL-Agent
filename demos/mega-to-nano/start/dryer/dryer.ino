// Filament dryer controller
// A0 = heater thermistor, A1 = chamber thermistor (both 100k NTC with a 4.7k resistor to 5V), A2 = humidity sensor
// pin 5 = heater MOSFET (PWM), pin 6 = fan (PWM), pin 8 = buzzer, pins 2/3/4 = red/yellow/green LED
#include <EEPROM.h>
#include <math.h>

struct Profile {
  char name[12];
  float temperature;
  float hours;
  float maxHumidity;
  char note[48];
};

Profile profiles[8] = {
  {"PLA", 45.0, 6.0, 20.0, "Do not go above 50 C or the spool sticks"},
  {"PETG", 65.0, 6.0, 18.0, "Strings a lot when it is wet"},
  {"ABS", 75.0, 4.0, 20.0, "Dries fast, keep the lid closed"},
  {"ASA", 78.0, 4.0, 20.0, "Same as ABS but a little hotter"},
  {"TPU", 52.0, 8.0, 15.0, "Very sensitive to moisture"},
  {"NYLON", 80.0, 12.0, 10.0, "Print straight from the dryer"},
  {"PC", 80.0, 8.0, 12.0, "Needs a dry box while printing"},
  {"PVA", 48.0, 10.0, 12.0, "Dissolves in water, dry it every time"}
};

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
String input = "";
String state = "IDLE";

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

String formatTime(unsigned long s) {
  char buffer[24];
  sprintf(buffer, "%02lu:%02lu:%02lu", s / 3600, (s / 60) % 60, s % 60);
  return String(buffer);
}

unsigned long elapsed() { return running ? millis() / 1000 - startSeconds : 0; }

void printStatus() {
  Serial.println("---------------- FILAMENT DRYER ----------------");
  Serial.println("State:             " + state);
  Serial.println("Profile:           " + String(profiles[current].name) + " (" + String(profiles[current].note) + ")");
  Serial.println("Target:            " + String(target, 1) + " C");
  Serial.println("Heater:            " + String(heaterTemp, 1) + " C at " + String(heaterPower * 100L / 255) + "%");
  Serial.println("Chamber:           " + String(chamberTemp, 1) + " C");
  Serial.println("Humidity:          " + String(humidity, 1) + " %");
  Serial.println("Dew point:         " + String(dewPoint(chamberTemp, humidity), 1) + " C");
  Serial.println("Water in the air:  " + String(absoluteHumidity(chamberTemp, humidity), 2) + " g/m3");
  Serial.println("Fan:               " + String(fanPower * 100L / 255) + "%");
  Serial.println("Time:              " + formatTime(elapsed()) + " of " + formatTime((unsigned long)(profiles[current].hours * 3600)));
  Serial.println("------------------------------------------------");
}

void printJson() {
  String json = "{\"state\":\"" + state + "\",\"profile\":\"" + String(profiles[current].name) + "\",\"target\":" + String(target, 1);
  json += ",\"heater\":" + String(heaterTemp, 1) + ",\"chamber\":" + String(chamberTemp, 1) + ",\"humidity\":" + String(humidity, 1);
  json += ",\"power\":" + String(heaterPower) + ",\"fan\":" + String(fanPower) + ",\"seconds\":" + String(elapsed()) + "}";
  Serial.println(json);
}

void printHelp() {
  Serial.println("Commands:");
  Serial.println("  help              show this list");
  Serial.println("  status            show everything");
  Serial.println("  json              the same for a computer");
  Serial.println("  list              show the filament profiles");
  Serial.println("  use <name>        pick a profile, for example: use petg");
  Serial.println("  start             start drying");
  Serial.println("  stop              stop drying");
  Serial.println("  temp <degrees>    change the target temperature");
  Serial.println("  log on|off        print a line every 5 seconds");
  Serial.println("  history           show the humidity over time");
  Serial.println("  save              remember the profile and temperature");
  Serial.println("  load              go back to what was saved");
}

void printList() {
  Serial.println("Name     Temp   Hours  Humidity  Note");
  for (int i = 0; i < 8; i++) {
    char line[100];
    char t[8], h[8], m[8];
    dtostrf(profiles[i].temperature, 4, 1, t);
    dtostrf(profiles[i].hours, 4, 1, h);
    dtostrf(profiles[i].maxHumidity, 4, 1, m);
    sprintf(line, "%-8s %s   %s   %s      %s", profiles[i].name, t, h, m, profiles[i].note);
    Serial.println(line);
  }
}

void printHistory() {
  if (historyCount == 0) { Serial.println("No history yet"); return; }
  Serial.println("Humidity, one line per 10 seconds:");
  for (int i = 0; i < historyCount; i++) {
    String bar = "";
    int n = (int)(history[i] / 2.0 + 0.5);
    for (int k = 0; k < n; k++) bar += "#";
    char t[8];
    dtostrf(history[i], 5, 1, t);
    Serial.println(String(t) + "% " + bar);
  }
}

void handleCommand(String command) {
  command.trim();
  command.toLowerCase();
  if (command == "help") printHelp();
  else if (command == "status") printStatus();
  else if (command == "json") printJson();
  else if (command == "list") printList();
  else if (command == "history") printHistory();
  else if (command == "start") {
    if (running) Serial.println("Already running");
    else { running = true; startSeconds = millis() / 1000; integral = 0; historyCount = 0; lastHistory = millis(); state = "HEATING"; Serial.println("Started drying " + String(profiles[current].name) + " at " + String(target, 1) + " C"); }
  }
  else if (command == "stop") { running = false; state = "IDLE"; Serial.println("Stopped after " + formatTime(millis() / 1000 - startSeconds)); }
  else if (command == "log on") { logging = true; Serial.println("Logging is on"); }
  else if (command == "log off") { logging = false; Serial.println("Logging is off"); }
  else if (command.startsWith("use ")) {
    String wanted = command.substring(4);
    wanted.toUpperCase();
    for (int i = 0; i < 8; i++) {
      if (wanted == profiles[i].name) { current = i; target = profiles[i].temperature; Serial.println("Using " + wanted + ", " + String(target, 1) + " C for " + String(profiles[i].hours, 1) + " hours"); return; }
    }
    Serial.println("I don't know the filament " + wanted);
  }
  else if (command.startsWith("temp ")) {
    float t = command.substring(5).toFloat();
    if (t < 30 || t > 85) Serial.println("The temperature has to be between 30 and 85 C");
    else { target = t; Serial.println("Target is now " + String(target, 1) + " C"); }
  }
  else if (command == "save") { EEPROM.put(0, current); EEPROM.put(4, target); EEPROM.write(10, 0x42); Serial.println("Saved"); }
  else if (command == "load") {
    if (EEPROM.read(10) != 0x42) Serial.println("Nothing saved yet");
    else { EEPROM.get(0, current); EEPROM.get(4, target); Serial.println("Loaded " + String(profiles[current].name) + " at " + String(target, 1) + " C"); }
  }
  else if (command.length() > 0) Serial.println("Unknown command: " + command + " (try help)");
}

void control() {
  heaterTemp = readThermistor(A0);
  chamberTemp = readThermistor(A1);
  humidity = readHumidity(chamberTemp);
  if (heaterTemp > 120.0 || heaterTemp < -50.0) {
    if (state != "FAULT") Serial.println("FAULT: heater sensor reads " + String(heaterTemp, 1) + " C, heater off");
    state = "FAULT"; running = false;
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
    if (state == "HEATING" && error < 1.0) { state = "DRYING"; Serial.println("Reached " + String(chamberTemp, 1) + " C after " + formatTime(elapsed())); }
    if (state == "DRYING" && humidity < profiles[current].maxHumidity) { state = "DRY"; Serial.println(String(profiles[current].name) + " is dry: " + String(humidity, 1) + " %"); tone(8, 1000, 200); }
    if (elapsed() >= profiles[current].hours * 3600) { running = false; state = "DONE"; Serial.println("Finished after " + formatTime((unsigned long)(profiles[current].hours * 3600))); }
  }
  if (!running) { heaterPower = 0; fanPower = chamberTemp > 40.0 ? 120 : 0; }
  analogWrite(5, heaterPower);
  analogWrite(6, fanPower);
  digitalWrite(2, state == "FAULT");
  digitalWrite(3, state == "HEATING" || state == "DRYING");
  digitalWrite(4, state == "DRY" || state == "DONE");
}

void setup() {
  Serial.begin(115200);
  pinMode(2, OUTPUT); pinMode(3, OUTPUT); pinMode(4, OUTPUT);
  pinMode(5, OUTPUT); pinMode(6, OUTPUT); pinMode(8, OUTPUT);
  Serial.println("Filament dryer ready, type help for the commands");
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\n') { handleCommand(input); input = ""; }
    else if (c != '\r') input += c;
  }
  if (millis() - lastControl >= 500) { lastControl += 500; control(); }
  if (logging && millis() - lastLog >= 5000) { lastLog = millis(); Serial.println(formatTime(elapsed()) + "  " + String(heaterTemp, 1) + " C  " + String(chamberTemp, 1) + " C  " + String(humidity, 1) + " %  " + String(heaterPower)); }
  if (running && millis() - lastHistory >= 10000) { lastHistory += 10000; if (historyCount < 40) history[historyCount++] = humidity; }
}
