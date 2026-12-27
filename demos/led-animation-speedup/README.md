# LED animation, up to 31 times faster

The agent was given a color animation for 256 LEDs that an Arduino Uno can only draw at 2.2 frames per second. It rewrote the calculation so that the same Uno draws the same picture at 57 to 69 frames per second.

![The original and the agent's version side by side](before-after.gif)

*The original and the result of run 1 on a simulated Uno, in real time. The colors were read back from the signal on the LED pin.*

| Run | Date | Working time | Frames per second | Faster than the original |
|---|---|---|---|---|
| 1 | 2026-12-26 | 15 min 18 s | 57.5 | 26 times |
| 2 | 2026-12-27 | 28 min 36 s | **69.4** | **31 times** |
| 3 | 2026-12-27 | 32 min 24 s | 64.1 | 29 times |

All three passed every check at the first attempt. Conversations: [run 1](run-1/conversation.md), [run 2](run-2/conversation.md), [run 3](run-3/conversation.md). All runs used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. Each run was a new session with the same prompt and start files.

## The task

[The sketch](start/plasma/plasma.ino) calculates every color with sine, square root and power functions. An Uno has no hardware for decimal numbers, so each of these takes hundreds or thousands of clock cycles. The sketch was written for this demo, in the way a beginner would write it.

[The prompt](prompt.txt) asks for the highest possible frame rate on the same board. The colors may differ from the original by at most 4 of 255, and the timing of the LED signal must stay correct.

## What the agent did in run 1

It measured where the time went, changed one thing at a time and measured again. Its own table, in frames per second:

| Change | Frames per second |
|---|---|
| Original | 2.23 |
| Calculate the sine terms that depend only on the row, column or diagonal once per frame | 2.55 |
| Look up the brightness correction in a table | 6.25 |
| Calculate only the 64 distinct distances from the center | 8.00 |
| Replace all sine functions by a table with interpolation | 9.28 |
| Calculate with whole numbers only | 15.30 |
| Convert the colors without division | 26.47 |
| Read single bytes in the sine lookup | 32.23 |
| Take brightness and hue directly from the top bits | 44.35 |
| Write directly into the LED buffer | 46.52 |
| Set the compiler to optimize for speed | 46.69 |
| Read single bytes in the remaining calculations | 55.49 |
| Use the symmetry of the distances | 56.48 |
| Read single bytes in the interpolation | 57.50 |

It read its own machine code to find the slow parts. It also undid several changes that turned out to make no difference or to be slower.

While reading the simulator, it noticed that it could have cheated the check of the LED signal, and decided against it. This is in its reasoning, not in its answer.

## The check

[The check](check/grade.mjs) compiled each result again and compared 1,500 frames with what the original sketch sends to the LEDs. The agent's own test covers only the first 120 frames.

| | Allowed | Run 1 | Run 2 | Run 3 |
|---|---|---|---|---|
| Frames per second (original: 2.2) | as many as possible | 57.5 | 69.4 | 64.1 |
| Largest difference of a color value, in 1,500 frames | 4 of 255 | 2 | 2 | 2 |
| Color values that are exactly the same | – | 86.7% | 91.6% | 84.3% |
| Errors in the timing of the LED signal | 0 | 0 | 0 | 0 |
| Program memory | 32,256 bytes | 28,530 | 24,474 | 17,004 |

Run 2 is the fastest because it also replaced the library function that sends the colors to the LEDs. Its signal was measured separately: 312 ns for a zero and 750 ns for a one, which is within the limits of the WS2812B.

In run 1, about 44% of the remaining time is the transmission to the LEDs, which takes a fixed time per LED.

## Limits

- Everything was measured in a simulated Uno that counts clock cycles, not on a real board with real LEDs.
- The results use between 53% and 88% of the Uno's program memory, because of their tables.
