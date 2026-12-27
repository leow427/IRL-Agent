// First-person maze for an Arduino Uno on a 128x64 SSD1306 OLED (I2C 0x3C).
//
// Buttons to ground (internal pull-ups, active low):
//   pin 2 forward, pin 3 back, pin 4 turn left, pin 5 turn right
//
// The display driver is written directly against the TWI registers (no
// display library).  Rendering is a fixed-point DDA raycaster with flat
// dithered walls (distance and facing shading) and a distinct exit door.
// No floating point.

#include <Arduino.h>

// ---------------------------------------------------------------- display ---
static uint8_t fb[1024];          // 128 x 64, one bit per pixel, page order

static inline void twiStart(void) {
  TWCR = _BV(TWINT) | _BV(TWSTA) | _BV(TWEN);
  while (!(TWCR & _BV(TWINT))) { /* wait for START */ }
}
static inline void twiStop(void) {
  TWCR = _BV(TWINT) | _BV(TWSTO) | _BV(TWEN);
}
static inline void twiWrite(uint8_t b) {
  TWDR = b;
  TWCR = _BV(TWINT) | _BV(TWEN);
  while (!(TWCR & _BV(TWINT))) { /* wait for byte ACK */ }
}

// One control byte (0x80) before every command byte.
static inline void twiCommand(uint8_t b) {
  twiWrite(0x80);
  twiWrite(b);
}

static void oledInit(void) {
  TWBR = 1;                       // 16 MHz / (16 + 2*1) = 888 kHz
  TWSR = 0;                       // prescaler 1
  DDRC &= ~(_BV(PC4) | _BV(PC5)); // SDA / SCL as inputs
  PORTC |= _BV(PC4) | _BV(PC5);   // pull-ups

  twiStart();
  twiWrite(0x78);                 // 0x3C << 1, write
  twiCommand(0xAE);               // display off
  twiCommand(0xD5); twiCommand(0x80); // clock divide
  twiCommand(0xA8); twiCommand(0x3F); // multiplex 64
  twiCommand(0xD3); twiCommand(0x00); // display offset
  twiCommand(0x40);               // start line 0
  twiCommand(0x8D); twiCommand(0x14); // charge pump on
  twiCommand(0x20); twiCommand(0x00); // page addressing
  twiCommand(0xA1);               // segment remap (upright)
  twiCommand(0xC8);               // COM scan reversed (upright)
  twiCommand(0xA4);               // use GDDRAM contents
  twiCommand(0xA6);               // normal (not inverted) display
  twiCommand(0xD9); twiCommand(0xF1); // pre-charge period
  twiCommand(0xDA); twiCommand(0x12); // COM pins hardware config
  twiCommand(0xDB); twiCommand(0x40); // VCOM deselect
  twiCommand(0xAF);               // display on
  twiStop();
}

static void oledFlush(void) {
  twiStart();
  twiWrite(0x78);
  twiCommand(0x21); twiCommand(0); twiCommand(127); // column window
  twiCommand(0x22); twiCommand(0); twiCommand(7);   // page window
  twiWrite(0x40);                                   // data stream
  for (int i = 0; i < 1024; i++) twiWrite(fb[i]);
  twiStop();
}

// ------------------------------------------------------------------- maze ---
// 0 = open, 1 = wall, 2 = exit door.  Start is cell (1,1), facing east.
// Exit door is the '2' in the east wall of the bottom corridor.
static const uint8_t MAP[] PROGMEM = {
  1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
  1,0,0,0,0,0,1,1,1,1,1,1,1,1,1,
  1,1,0,0,1,0,1,1,1,1,1,1,1,1,1,
  1,1,0,0,0,0,1,0,1,0,0,0,1,0,1,
  1,1,1,1,1,0,1,0,1,1,1,0,1,0,1,
  1,1,1,1,1,0,0,0,0,0,0,0,0,0,1,
  1,1,1,1,1,1,1,0,1,1,1,0,1,1,1,
  1,1,1,0,1,0,1,0,1,1,1,0,1,1,1,
  1,1,1,0,1,0,1,1,1,1,1,0,1,1,1,
  1,1,1,0,0,0,0,0,0,0,0,0,1,0,1,
  1,1,1,0,1,1,1,1,1,0,1,1,1,0,1,
  1,0,0,0,0,0,0,0,0,0,0,0,0,0,2,
  1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
};
#define MAP_W 15
#define MAP_H 13

static inline uint8_t mapAt(int x, int y) {
  if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return 1;
  return pgm_read_byte(&MAP[y * MAP_W + x]);
}

// sin(i * 90deg / 64), i = 0..64, scaled to 0..127
static const uint8_t SIN_Q[] PROGMEM = {
  0, 3, 6, 9, 12, 16, 19, 22, 25, 28, 31, 34, 37,
  40, 43, 46, 49, 51, 54, 57, 60, 63, 65, 68, 71, 73,
  76, 78, 81, 83, 85, 88, 90, 92, 94, 96, 98, 100, 102,
  104, 106, 107, 109, 111, 112, 113, 115, 116, 117, 118, 120, 121,
  122, 122, 123, 124, 125, 125, 126, 126, 126, 127, 127, 127, 127,
};

// Angle 0..255 (0 = east, 64 = south, 128 = west, 192 = north).
// Outputs direction components scaled by 128 (-127..127).
static inline void getDir(uint8_t a, int8_t *dx, int8_t *dy) {
  uint8_t q = a >> 6;
  uint8_t ph = a & 63;
  int8_t s1 = pgm_read_byte(&SIN_Q[ph]);
  int8_t s2 = pgm_read_byte(&SIN_Q[64 - ph]);
  switch (q) {
    case 0:  *dx =  s2; *dy =  s1; break;
    case 1:  *dx = -s1; *dy =  s2; break;
    case 2:  *dx = -s2; *dy = -s1; break;
    default: *dx =  s1; *dy = -s2; break;
  }
}

static uint16_t deltaTable[129];  // 32768 / magnitude, for the DDA

static int16_t posX, posY;        // 8.8 fixed point, 256 units per cell
static uint8_t angle;             // facing, 0..255
static uint32_t startTime;
static uint32_t winTime;
static uint8_t state;             // 0 = playing, 1 = won
static uint8_t winArmed;          // button seen released after a win

#define MOVE_SPEED 20              // fixed-point units per frame
#define TURN_SPEED 2               // angle steps per frame
#define PLAYER_RAD 20              // collision radius, fixed-point units

static void resetGame(void) {
  posX = (1 << 8) + 128;
  posY = (1 << 8) + 128;
  angle = 0;
  startTime = millis();
  state = 0;
  winArmed = 0;
}

static uint8_t buttonsPressed(void) {
  // Pins 2..5, active low.
  return (uint8_t)(~PIND >> 2) & 0x0F;
}

static uint8_t canMove(int16_t nx, int16_t ny) {
  return mapAt((nx - PLAYER_RAD) >> 8, (ny - PLAYER_RAD) >> 8) == 0 &&
         mapAt((nx + PLAYER_RAD) >> 8, (ny - PLAYER_RAD) >> 8) == 0 &&
         mapAt((nx - PLAYER_RAD) >> 8, (ny + PLAYER_RAD) >> 8) == 0 &&
         mapAt((nx + PLAYER_RAD) >> 8, (ny + PLAYER_RAD) >> 8) == 0;
}

static void tryMove(int8_t dx, int8_t dy) {
  int16_t nx = posX + (int16_t)((dx * MOVE_SPEED) >> 7);
  int16_t ny = posY + (int16_t)((dy * MOVE_SPEED) >> 7);
  if (canMove(nx, ny)) {
    posX = nx; posY = ny;
  } else if (canMove(nx, posY)) {
    posX = nx;                       // slide along the wall
  } else if (canMove(posX, ny)) {
    posY = ny;
  }
}

static uint8_t exitAhead(int8_t dx, int8_t dy) {
  int16_t ax = posX + (int16_t)((dx * 170) >> 7);
  int16_t ay = posY + (int16_t)((dy * 170) >> 7);
  return mapAt(ax >> 8, ay >> 8) == 2;
}

// ---------------------------------------------------------------- rendering -
// Walls are flat, not textured: brightness falls with distance and is
// darker on X-facing walls (side 0) than on Y-facing walls, spread with
// a 4x4 ordered Bayer dither.  Ceiling and floor are solid black, so the
// only structure on screen is the wall band converging into the distance.
static const uint8_t BAYER[16] = {
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
};

static uint8_t flatBright(uint16_t perp, uint8_t side) {
  uint8_t b;
  if (perp < 512)  b = 14;
  else if (perp < 768)  b = 12;
  else if (perp < 1024) b = 10;
  else if (perp < 1408) b = 8;
  else if (perp < 2048) b = 6;
  else b = 4;
  return side == 0 ? (uint8_t)((b * 3) >> 2) : b;  // X-facing walls darker
}

static void renderMaze(void) {
  for (int x = 0; x < 128; x++) {
    uint8_t xm = x & 3;
    for (int p = 0; p < 8; p++) fb[p * 128 + x] = 0;  // black ceiling and floor

    uint8_t rayAngle = angle + (uint8_t)(((x - 64) * 5) >> 4);
    int8_t rdx, rdy;
    getDir(rayAngle, &rdx, &rdy);

    int mapX = posX >> 8;
    int mapY = posY >> 8;
    int stepX = rdx > 0 ? 1 : -1;
    int stepY = rdy > 0 ? 1 : -1;
    uint16_t deltaX = rdx ? deltaTable[rdx < 0 ? -rdx : rdx] : 0xFFFF;
    uint16_t deltaY = rdy ? deltaTable[rdy < 0 ? -rdy : rdy] : 0xFFFF;
    // 32-bit here: remaining * delta overflows 16 bits for near-axis rays,
    // which used to make straight-ahead rays hit a phantom wall.
    uint32_t sideX, sideY;
    if (rdx > 0) sideX = ((uint32_t)(((mapX + 1) << 8) - posX) * deltaX) >> 8;
    else         sideX = ((uint32_t)(posX - (mapX << 8)) * deltaX) >> 8;
    if (rdy > 0) sideY = ((uint32_t)(((mapY + 1) << 8) - posY) * deltaY) >> 8;
    else         sideY = ((uint32_t)(posY - (mapY << 8)) * deltaY) >> 8;

    uint8_t side = 0, tile = 0;
    uint32_t perp = 2560;
    for (int i = 0; i < 32; i++) {
      if (sideX < sideY) {
        perp = sideX; sideX += deltaX; mapX += stepX; side = 0;
      } else {
        perp = sideY; sideY += deltaY; mapY += stepY; side = 1;
      }
      tile = mapAt(mapX, mapY);
      if (tile != 0 || perp > 2560) break;
    }
    if (tile == 0) tile = 1;
    if (perp < 16) perp = 16;
    if (perp > 2560) perp = 2560;

    uint16_t h = (uint16_t)(16384 / perp);  // wall height in pixels
    int top = 32 - (int)(h >> 1);
    int bottom = top + (int)h - 1;
    int y0 = top < 0 ? 0 : top;
    int y1 = bottom > 63 ? 63 : bottom;

    if (tile == 2) {
      // Exit door: bright, with a dark frame, at any distance.
      int32_t wallPos;
      if (side == 0) wallPos = posY + ((int32_t)perp * rdy) / 128;
      else           wallPos = posX + ((int32_t)perp * rdx) / 128;
      uint8_t u = (uint8_t)((wallPos & 255) >> 3);  // 0..31
      uint16_t vStep = 8192 / h;                    // (32 << 8) / h
      uint16_t vAcc = (uint16_t)(((uint32_t)(y0 - top) * vStep) & 8191);
      for (int page = y0 >> 3; page <= (y1 >> 3); page++) {
        uint8_t byteVal = 0;
        uint8_t mask = (uint8_t)(1 << ((page == (y0 >> 3)) ? (y0 & 7) : 0));
        int ys = page * 8;
        if (ys < y0) ys = y0;
        int ye = page * 8 + 7;
        if (ye > y1) ye = y1;
        for (int y = ys; y <= ye; y++) {
          uint8_t v = vAcc >> 8;
          vAcc = (uint16_t)((vAcc + vStep) & 8191);
          if (!(u < 2 || u >= 30 || v < 2 || v >= 30)) byteVal |= mask;
          else                                         byteVal &= (uint8_t)~mask;
          mask <<= 1;
        }
        fb[page * 128 + x] = byteVal;
      }
    } else {
      // Flat dithered grey, constant across the wall.
      uint8_t bright = flatBright(perp, side);
      for (int page = y0 >> 3; page <= (y1 >> 3); page++) {
        uint8_t byteVal = 0;
        uint8_t mask = (uint8_t)(1 << ((page == (y0 >> 3)) ? (y0 & 7) : 0));
        int ys = page * 8;
        if (ys < y0) ys = y0;
        int ye = page * 8 + 7;
        if (ye > y1) ye = y1;
        for (int y = ys; y <= ye; y++) {
          if (BAYER[((y & 3) << 2) + xm] < bright) byteVal |= mask;
          else                                     byteVal &= (uint8_t)~mask;
          mask <<= 1;
        }
        fb[page * 128 + x] = byteVal;
      }
    }
  }
}

// ------------------------------------------------------------------- text ---
static inline void setPixel(int x, int y) {
  if (x >= 0 && x < 128 && y >= 0 && y < 64) fb[(y >> 3) * 128 + x] |= (uint8_t)(1 << (y & 7));
}

// 5x7 font, rows of '#' and '.', glyph order given by FONT_ORDER.
static const char FONT_ORDER[] PROGMEM = "0123456789ABEIMNOPRSTUWY!.:" " ";
static const char FONT[] PROGMEM =
  // 0
  ".###." "#..##" "#.#.#" "##..#" "#...#" "#...#" ".###."
  // 1
  "..#.." ".##.." "..#.." "..#.." "..#.." "..#.." ".###."
  // 2
  ".###." "#...#" "....#" "..##." ".#..." "#...." "#####"
  // 3
  "####." "....#" "....#" ".###." "....#" "....#" "####."
  // 4
  "...#." "..##." ".#.#." "#..#." "#####" "...#." "...#."
  // 5
  "#####" "#...." "####." "....#" "....#" "#...#" ".###."
  // 6
  ".###." "#...." "#...." "####." "#...#" "#...#" ".###."
  // 7
  "#####" "....#" "...#." "..#.." "..#.." "..#.." "..#.."
  // 8
  ".###." "#...#" "#...#" ".###." "#...#" "#...#" ".###."
  // 9
  ".###." "#...#" "#...#" ".####" "....#" "....#" ".###."
  // A
  ".###." "#...#" "#...#" "#####" "#...#" "#...#" "#...#"
  // B
  "####." "#...#" "#...#" "####." "#...#" "#...#" "####."
  // E
  "#####" "#...." "#...." "####." "#...." "#...." "#####"
  // I
  ".###." "..#.." "..#.." "..#.." "..#.." "..#.." ".###."
  // M
  "#...#" "##.##" "#.#.#" "#.#.#" "#...#" "#...#" "#...#"
  // N
  "#...#" "##..#" "#.#.#" "#..##" "#...#" "#...#" "#...#"
  // O
  ".###." "#...#" "#...#" "#...#" "#...#" "#...#" ".###."
  // P
  "####." "#...#" "#...#" "####." "#...." "#...." "#...."
  // R
  "####." "#...#" "#...#" "####." "#.#.." "#..#." "#...#"
  // S
  ".####" "#...." "#...." ".###." "....#" "....#" "####."
  // T
  "#####" "..#.." "..#.." "..#.." "..#.." "..#.." "..#.."
  // U
  "#...#" "#...#" "#...#" "#...#" "#...#" "#...#" ".###."
  // W
  "#...#" "#...#" "#...#" "#.#.#" "#.#.#" "#.#.#" ".###."
  // Y
  "#...#" "#...#" ".#.#." "..#.." "..#.." "..#.." "..#.."
  // !
  "..#.." "..#.." "..#.." "..#.." "..#.." "....." "..#.."
  // .
  "....." "....." "....." "....." "....." "..#.." "..#.."
  // :
  "....." "..#.." "..#.." "....." "..#.." "..#.." "....."
  // space
  "....." "....." "....." "....." "....." "....." ".....";

static int fontIndex(char c) {
  for (int i = 0; i < 28; i++)
    if (pgm_read_byte(&FONT_ORDER[i]) == c) return i;
  return 27;  // space
}

static void drawText(int x, int y, uint8_t scale, const char *s) {
  while (*s) {
    int gi = fontIndex(*s);
    for (int r = 0; r < 7; r++)
      for (int c = 0; c < 5; c++)
        if (pgm_read_byte(&FONT[gi * 35 + r * 5 + c]) == '#')
          for (int sy = 0; sy < scale; sy++)
            for (int sx = 0; sx < scale; sx++)
              setPixel(x + c * scale + sx, y + r * scale + sy);
    x += 6 * scale;
    s++;
  }
}

static void drawTextCentered(int y, uint8_t scale, const char *s) {
  int len = 0;
  while (s[len]) len++;
  drawText((128 - (len * 6 * scale - scale)) / 2, y, scale, s);
}

static void formatTime(char *buf) {
  // "TIME 12.3" under a minute, "TIME 1:05" at or over a minute.
  if (winTime < 60000UL) {
    uint32_t tenths = winTime / 100;
    buf[0] = 'T'; buf[1] = 'I'; buf[2] = 'M'; buf[3] = 'E'; buf[4] = ' ';
    int p = 5;
    uint32_t secs = tenths / 10;
    if (secs >= 10) buf[p++] = '0' + (secs / 10);
    buf[p++] = '0' + (secs % 10);
    buf[p++] = '.';
    buf[p++] = '0' + (tenths % 10);
    buf[p] = 0;
  } else {
    uint32_t mins = winTime / 60000UL;
    uint32_t secs = (winTime % 60000UL) / 1000;
    buf[0] = 'T'; buf[1] = 'I'; buf[2] = 'M'; buf[3] = 'E'; buf[4] = ' ';
    buf[5] = '0' + mins; buf[6] = ':';
    buf[7] = '0' + (secs / 10);
    buf[8] = '0' + (secs % 10);
    buf[9] = 0;
  }
}

static void renderWin(void) {
  for (int i = 0; i < 1024; i++) fb[i] = 0;
  for (int x = 2; x <= 125; x++) { setPixel(x, 2); setPixel(x, 61); }
  for (int y = 2; y <= 61; y++) { setPixel(2, y); setPixel(125, y); }

  drawTextCentered(7, 2, "YOU WIN!");
  char buf[16];
  formatTime(buf);
  drawTextCentered(26, 2, buf);
  drawTextCentered(48, 1, "PRESS ANY BUTTON");
}

// -------------------------------------------------------------------- main --
void setup() {
  pinMode(2, INPUT_PULLUP);
  pinMode(3, INPUT_PULLUP);
  pinMode(4, INPUT_PULLUP);
  pinMode(5, INPUT_PULLUP);
  for (int i = 1; i <= 128; i++) deltaTable[i] = 32768 / i;
  deltaTable[0] = 32768;
  oledInit();
  resetGame();
}

void loop() {
  if (state == 1) {
    renderWin();
    oledFlush();
    uint8_t b = buttonsPressed();
    if (!b) winArmed = 1;
    else if (winArmed) resetGame();
    return;
  }

  uint8_t b = buttonsPressed();
  uint8_t fwd   = b & 0x01;  // pin 2
  uint8_t back  = b & 0x02;  // pin 3
  uint8_t left  = b & 0x04;  // pin 4
  uint8_t right = b & 0x08;  // pin 5

  int8_t dx, dy;
  getDir(angle, &dx, &dy);

  if (fwd && exitAhead(dx, dy)) {
    winTime = millis() - startTime;
    state = 1;
    winArmed = 0;
    return;
  }

  if (left)  angle -= TURN_SPEED;
  if (right) angle += TURN_SPEED;

  getDir(angle, &dx, &dy);
  if (fwd)       tryMove(dx, dy);
  else if (back) tryMove(-dx, -dy);

  renderMaze();
  oledFlush();
}
