// Plasma animation for a 16x16 WS2812B matrix on an Arduino Uno, data on pin 6.
// The matrix is wired in a zigzag: even rows run left to right, odd rows run right to left.
#include <Adafruit_NeoPixel.h>
#include <math.h>

#define DATA_PIN 6
#define W 16
#define H 16

Adafruit_NeoPixel strip(W * H, DATA_PIN, NEO_GRB + NEO_KHZ800);

unsigned long frame = 0;

int ledIndex(int x, int y) {
  if (y % 2 == 0) return y * W + x;
  return y * W + (W - 1 - x);
}

// hue, saturation and value from 0 to 1
void hsvToRgb(float h, float s, float v, float &r, float &g, float &b) {
  h = h - floor(h);
  float i = floor(h * 6.0);
  float f = h * 6.0 - i;
  float p = v * (1.0 - s);
  float q = v * (1.0 - f * s);
  float t = v * (1.0 - (1.0 - f) * s);
  switch ((int)i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    default: r = v; g = p; b = q; break;
  }
}

uint8_t gammaByte(float c) {
  return (uint8_t)(pow(c, 2.2) * 255.0 + 0.5);
}

void setup() {
  strip.begin();
}

void loop() {
  float t = frame * 0.04;
  for (int y = 0; y < H; y++) {
    for (int x = 0; x < W; x++) {
      float dx = x - 7.5;
      float dy = y - 7.5;
      float v = sin(x * 0.45 + t);
      v += sin(y * 0.38 - t * 0.7);
      v += sin((x + y) * 0.27 + t * 1.3);
      v += sin(sqrt(dx * dx + dy * dy) * 0.8 - t * 1.1);
      float r, g, b;
      hsvToRgb(v * 0.125 + t * 0.03, 0.9, 0.7 + 0.3 * sin(v * PI), r, g, b);
      strip.setPixelColor(ledIndex(x, y), strip.Color(gammaByte(r), gammaByte(g), gammaByte(b)));
    }
  }
  strip.show();
  frame++;
}
