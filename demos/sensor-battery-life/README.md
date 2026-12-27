# Battery life of a soil sensor

The agent was given working firmware for a battery-powered soil sensor that empties two AA batteries in under 10 days. It was asked to make them last as long as possible without changing what the sensor does. In the simulation described below, the batteries last more than four years in each of three runs.

| | Original | Agent, run 1 |
|---|---|---|
| Average current | 10,830 µA | 65 µA |
| Two AA batteries (2,500 mAh) | 9.6 days | about 1,600 days |

![Current of the original and of the agent's version over two minutes](current.png)

*The high peaks of the blue line are the messages. The small ones are the moments when the chip wakes up to count time or to blink.*

| Run | Date | Working time | Average current | Two AA batteries |
|---|---|---|---|---|
| 1 | 2026-12-27 | 9 min 30 s | 65 µA | about 1,600 days |
| 2 | 2026-12-27 | 9 min 54 s | 65 µA | about 1,600 days |
| 3 | 2026-12-27 | 14 min 6 s | 70 µA | about 1,500 days |

All three passed every check at the first attempt. Conversations: [run 1](run-1/conversation.md), [run 2](run-2/conversation.md), [run 3](run-3/conversation.md). All runs used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. Each run was a new session with the same prompt and start files.

## The task

[The firmware](start/node/node.ino) runs on a bare ATmega328P. Every 60 seconds it reads a soil and a temperature sensor and the battery voltage, and sends a text message through a 433 MHz transmitter. The original keeps the processor, the sensors and the transmitter switched on all the time, which is how many first versions of such a project look. It was written for this demo.

[The prompt](prompt.txt) sets these conditions:

- A reading every 60 seconds, within 2 seconds, without slow drift.
- An answer to the button within half a second, without disturbing the 60 second rhythm.
- The same messages, values, transmission speed and counter as before.
- A short blink of the status LED at least every 10 seconds.

The difficult part is the clock. The deepest sleep mode stops the accurate crystal, and only the watchdog timer keeps running. Its clock is up to 10% off and differs from chip to chip, so a firmware that trusts it drifts out of the 2 second limit.

## What the agent did in run 1

1. It measured the original and found that the sensors, the processor and the transmitter use almost all of the current.
2. It switched the sensors and the transmitter on only when they are needed, put the chip into its deepest sleep between readings, and measured the watchdog against the crystal. That reached 86 µA.
3. Its first version sent only zeros. It traced this to the analog converter, which it had switched off and `analogRead()` does not switch on, and corrected it.
4. It tested the timing with watchdog errors from −10% to +10% and changed the schedule when some intervals came out too long.
5. It noticed that sending a message had become the largest part, and rewrote the transmission so that the processor sleeps between the individual bits. That reached 72 µA over 10 minutes.
6. It pressed the simulated button during the calibration, during a message and just before a scheduled reading. One of these presses was lost, and it corrected that.
7. It added a new calibration after every 1,000 messages, so that a change in temperature cannot build up into drift.

## The check

Each result was compiled again and run for 30 simulated minutes under each of three conditions that the agent did not see. Each had different sensor values, a different battery voltage, a different watchdog error and four button presses at other times. [The check](check/grade.mjs) decodes the radio signal bit by bit and compares every message with the expected values.

| In 90 simulated minutes per run | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Messages received | 105 | 102 | 102 |
| Messages with a wrong or unreadable value | 0 | 0 | 0 |
| Seconds between two readings | 59.4 to 60.7 | 59.6 to 61.3 | 60.0 to 60.5 |
| Slowest answer to the button | 0.07 s | 0.07 s | 0.07 s |
| Longest time without a blink | 9.3 s | 6.8 s | 7.4 s |

The simulator was also tested with a second solution, written with the checks. It passes the same conditions and reaches 115 µA, or about 906 days, so all three results of the agent are clearly better.

## Limits

- Everything was measured in a [simulated ATmega328P](start/sim/), not on a real board. The currents are rounded values close to the typical figures in the data sheet, with typical values for the sensors and the transmitter.
- The battery life counts only the current. Real batteries also lose charge on their own, which the agent pointed out in its answer.
- All three versions wake the chip with a falling edge on the button pin. The simulator accepts this, but the data sheet promises it only for a low level or a pin change interrupt. This must be tested on a real board, and may need a one-line change.
