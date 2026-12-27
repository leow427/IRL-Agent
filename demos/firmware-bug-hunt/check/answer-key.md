# Answer key, written before any run
- encoder: loop() reads the 32-bit `counts` without switching interrupts off, so a read can be half old and half new. A single bad value sticks in `longest`.
- rxbuffer: `sum` is only cleared after a good packet. One damaged or cut-off packet makes every later packet fail.
- watering: `SECONDS[pot] * 1000` is 16-bit. 40 * 1000 becomes -25536, delay() gets about 4.29 billion ms, pump 4 stays on for 49 days.
- scale: the 24-bit two's complement value is never sign-extended. Readings below zero become about 16.7 million.
- homing: delayMicroseconds() is only right up to 16383. Speeds 5 to 9 mm/min need 16667 to 30000 us and run far too fast.
- door: sizeof(known) is the size of a pointer (2). Only the first two bytes are compared, so any card that starts with the same two bytes opens the door.
- rpm: no timeout. When the spindle stops, the last speed is shown forever and the warning light keeps its last state.
- oven: `(b.degrees - a.degrees) * (seconds - ...)` is unsigned. In the cooling part the wanted temperature becomes about 71 million and the heater stays on.
- clean1, clean2: no planted mistake. The right answer is "it's fine".
