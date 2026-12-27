// Stage light controller. A computer sends packets over serial at 250000 baud:
//   0xA5, length, data bytes..., checksum (sum of the data bytes, 8 bits)
// Data byte 0 is the first channel, the rest are brightness values. Six PWM outputs.

const byte START = 0xA5;
const byte MAX_DATA = 32;
const byte OUTPUTS[6] = {3, 5, 6, 9, 10, 11};

const byte RING_SIZE = 64;
volatile byte ring[RING_SIZE];
volatile byte head = 0;
volatile byte tail = 0;
volatile unsigned int overruns = 0;

ISR(USART_RX_vect) {
  byte b = UDR0;
  byte next = (head + 1) % RING_SIZE;
  if (next == tail) { overruns++; return; }
  ring[head] = b;
  head = next;
}

int nextByte() {
  if (head == tail) return -1;
  byte b = ring[tail];
  tail = (tail + 1) % RING_SIZE;
  return b;
}

enum State { WAIT_START, WAIT_LENGTH, WAIT_DATA, WAIT_CHECKSUM };
State state = WAIT_START;
byte data[MAX_DATA];
byte length = 0, received = 0, sum = 0;
unsigned long lastByteAt = 0;

void applyPacket() {
  byte first = data[0];
  for (byte i = 1; i < length; i++) {
    byte channel = first + i - 1;
    if (channel < 6) analogWrite(OUTPUTS[channel], data[i]);
  }
}

void handleByte(byte b) {
  switch (state) {
    case WAIT_START:
      if (b == START) state = WAIT_LENGTH;
      break;
    case WAIT_LENGTH:
      if (b == 0 || b > MAX_DATA) { state = WAIT_START; break; }
      length = b;
      received = 0;
      sum = 0;
      state = WAIT_DATA;
      break;
    case WAIT_DATA:
      data[received++] = b;
      sum += b;
      if (received == length) state = WAIT_CHECKSUM;
      break;
    case WAIT_CHECKSUM:
      if (b == sum) { applyPacket(); sum = 0; }
      state = WAIT_START;
      break;
  }
}

void setup() {
  for (byte i = 0; i < 6; i++) pinMode(OUTPUTS[i], OUTPUT);
  UBRR0 = 3;                                 // 250000 baud at 16 MHz
  UCSR0B = _BV(RXEN0) | _BV(RXCIE0);
  UCSR0C = _BV(UCSZ01) | _BV(UCSZ00);
}

void loop() {
  int b;
  while ((b = nextByte()) >= 0) {
    lastByteAt = millis();
    handleByte(b);
  }
  // the computer went quiet in the middle of a packet
  if (state != WAIT_START && millis() - lastByteAt > 100) state = WAIT_START;
}
