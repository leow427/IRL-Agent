# Sketch Doctor (Arduino Uno)

Finds the Arduino mistakes the compiler lets through — the ones that
make a project not work.

## Use it

- **Page:** open `doctor.html` in a browser (double-click is fine, it
  works offline). Drop a `.ino` file in, or paste it. Problem lines
  are marked in red; each problem explains what is wrong, what you
  will see happen, and a fixed line to try.
- **Command line:** `node check.js some.ino` prints one line per
  problem, e.g. `12 pwm`, or `ok` when there is nothing wrong.

The checking code lives in one place — the
`<script id="sketch-checker">` block in `doctor.html`, kept separate
from the page UI. `check.js` extracts exactly that block and runs it,
so the page and the command line can never disagree.

## Checks

`pwm`, `serial-pins`, `no-begin`, `floating`, `assign`, `semicolon`,
`overflow` (including `millis()`/`micros()` stored in an `int`),
`isr`, `volatile`, `bounds`, `int-division`, `servo-pwm`.

Comments and quoted text are masked out before checking, so
`// analogWrite(8, …)` or `"if (x = 1)"` in a string never triggers
a report. The rules are deliberately conservative: when a pattern
could be legitimate (an `INPUT` pin with an external resistor, a
parenthesised assignment in a condition, `while (!Serial) ;`, a
`sizeof` loop bound), it is not flagged. A missed problem is better
than a false alarm students stop trusting.

A few reporting choices: `no-begin` is reported once, at the first
Serial use; `volatile` is reported at the variable's declaration,
which is where the fix goes.

## Tests

`tests/` holds 134 sketches with `.expected` files — broken ones
that must be caught and tricky fine ones that must stay silent,
plus `examples/` (two broken, two fine) for a quick manual check.

`library-sketches/` holds real library examples that were used to
triage false alarms. `node tests/run-library-tests.js` expects all
of them to be `ok` except one genuine library bug, kept deliberately:
RTClib's `DS3231_alarm` calls `Serial.println()` unconditionally
inside an `attachInterrupt` handler.

```sh
node tests/run-tests.js           # 134/134 passed
node tests/run-library-tests.js   # 111/111 library sketches clean
node check.js examples/broken_counter.ino
node check.js examples/fine_blink.ino   # ok
```

Rules learned from the library sketches: `while (1);` and busy-waits
on `millis()`/`Serial`/function calls are deliberate; array sizes are
inferred by counting initializer elements (string/char arrays
included); pin constants come only from globals and `#define`s, so a
loop variable starting at 0 is not "pin 0"; `attachInterrupt(0, …)`
takes an interrupt number, not a pin; `USE_SERIAL`-style aliases
count as `Serial`; branches guarded out on the Uno (`#ifdef UDR0`
`#else`, `#ifdef ESP8266`) are not judged; sketches clearly targeting
32-bit boards are exempt from the Uno-only PWM/`int` width rules;
and pins can come from arrays, e.g. `analogWrite(leds[3], …)` is
checked against the array's element values.
