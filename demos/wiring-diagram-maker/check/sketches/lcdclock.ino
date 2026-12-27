#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <RTClib.h>
RTC_DS3231 rtc;
LiquidCrystal_I2C lcd(0x27, 16, 2);
#define ALARM_BUZZER 9
#define SNOOZE 3
void setup() { lcd.init(); lcd.backlight(); rtc.begin(); pinMode(ALARM_BUZZER, OUTPUT); pinMode(SNOOZE, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(SNOOZE), [] {}, FALLING); }
void loop() { DateTime n = rtc.now(); lcd.setCursor(0, 0); lcd.print(n.hour()); lcd.print(':'); lcd.print(n.minute()); if (n.hour() == 7 && n.minute() == 0) tone(ALARM_BUZZER, 880); delay(500); }
