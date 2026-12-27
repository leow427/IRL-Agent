// Door lock for the tool room. The card reader sends the card number over serial at 9600 baud as 7 bytes,
// after a start byte 0x02 and before an end byte 0x03. The lock opens for 3 seconds when pin 12 is high.

const byte LOCK = 12;
const byte CARD_LENGTH = 7;

const byte STAFF[][CARD_LENGTH] = {
  {0x04, 0x3A, 0x91, 0x5C, 0x2E, 0x61, 0x80},
  {0x04, 0xB7, 0x10, 0x9D, 0x44, 0x5F, 0x81},
  {0x04, 0x6E, 0xF2, 0x33, 0xA8, 0x72, 0x80},
};
const byte STAFF_COUNT = sizeof(STAFF) / sizeof(STAFF[0]);

bool sameCard(const byte card[CARD_LENGTH], const byte known[CARD_LENGTH]) {
  return memcmp(card, known, sizeof(known)) == 0;
}

bool isStaff(const byte card[CARD_LENGTH]) {
  for (byte i = 0; i < STAFF_COUNT; i++) {
    if (sameCard(card, STAFF[i])) return true;
  }
  return false;
}

bool readCard(byte card[CARD_LENGTH]) {
  static byte buffer[CARD_LENGTH + 2];
  static byte count = 0;
  while (Serial.available()) {
    byte b = Serial.read();
    if (count == 0 && b != 0x02) continue;
    buffer[count++] = b;
    if (count == CARD_LENGTH + 2) {
      count = 0;
      if (buffer[CARD_LENGTH + 1] != 0x03) return false;
      memcpy(card, buffer + 1, CARD_LENGTH);
      return true;
    }
  }
  return false;
}

unsigned long openedAt = 0;
bool isOpen = false;

void setup() {
  Serial.begin(9600);
  pinMode(LOCK, OUTPUT);
  digitalWrite(LOCK, LOW);
}

void loop() {
  byte card[CARD_LENGTH];
  if (readCard(card)) {
    if (isStaff(card)) {
      digitalWrite(LOCK, HIGH);
      isOpen = true;
      openedAt = millis();
      Serial.println("open");
    } else {
      Serial.println("unknown card");
    }
  }
  if (isOpen && millis() - openedAt >= 3000) {
    digitalWrite(LOCK, LOW);
    isOpen = false;
  }
}
