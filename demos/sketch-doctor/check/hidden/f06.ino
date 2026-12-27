volatile unsigned long n = 0;
void tick() { n++; }
void setup() { Serial.begin(9600); pinMode(2, INPUT_PULLUP); attachInterrupt(digitalPinToInterrupt(2), tick, RISING); }
void loop() { noInterrupts(); unsigned long m = n; interrupts(); Serial.println(m); delay(1000); }
