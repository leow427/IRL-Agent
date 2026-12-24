# Motor timing bug

The agent was given firmware for a stepper motor with one bug planted in it, and a description of how the motor misbehaved. It found the bug in under two minutes, fixed it by changing one line, and explained why the motor behaved as described.

| | |
|---|---|
| Date | 2026-12-24 |
| Model | Muse Glimmer 1.5 (30B), reasoning effort high, on the lab's RTX 5090 |
| Engine | Basalt 0.11.0 |
| Client | IRL Agent 0.6.1, on OpenCode 2.5.1 |
| Runs | 1 |
| Time | 1 minute 49 seconds, from the prompt to the final answer |
| Result | Correct fix and explanation, with no other changes |
| Conversation | [conversation.md](conversation.md) |

## The task

[The firmware](before/motor_axis/motor_axis.ino) runs on an Arduino Nano and drives a NEMA 17 motor through an A4988 driver. A hardware timer triggers an interrupt for each step, and the interrupt works out when the next step is due. The code was written for this demo.

The bug makes the motor run slower than its set speed and jump in speed at the end of the acceleration. The firmware still reports the set speed, so its own output hides the fault. Two other places in the code look suspicious and are correct: the same expression where a new move starts, and a 1 µs delay in the interrupt, which the driver needs.

The speeds in the prompt came from the simulation described below, not from a real motor. The prompt was:

> The motor always runs slower than the speed I set, and it jerks just as it reaches top speed. At V12000 I measure about 10,500 steps per second, but the serial output says its 12000. I know for a fact the wiring, driver and power supply are fine. Find the cause, explain the numbers, and fix it with the smallest change possible.

## What the agent did

1. It read the firmware and simulated the planned speeds in Python. The plan gave 12,048 steps/s, so the arithmetic was not the cause.
2. It compiled the firmware, disassembled the interrupt and counted its CPU cycles.
3. Its count showed that the interrupt adds about 22 timer ticks, or 11 µs, to every step. That gives about 10,600 steps/s, close to the 10,500 in the prompt. Its final answer states 24 ticks, a figure it took from the speed in the prompt and not from its own count.
4. It changed one line, compiled the result and checked that the change was in the file.

## The fix

```diff
   planNextStep();
-  OCR1A = TCNT1 + (uint16_t)(period >> 8);
+  OCR1A += (uint16_t)(period >> 8);
```

`TCNT1` is the current time and `OCR1A` is the time of the next step. The original line counts from the current time, so the time that the interrupt has already used is added to every step. That is about 50 µs while the motor accelerates, because of a slow 32-bit division, and about 12 µs at top speed. The corrected line counts from the time the last step was due.

The agent's version is in [after/](after/motor_axis/motor_axis.ino).

## The check

Both versions were compiled for the Nano and run in a [simulated ATmega328P](simulation/avr.mjs), which records every step pulse. Each made a move of 32,000 steps.

| | Before | After |
|---|---|---|
| Measured speed, set to 6,000 steps/s | 5,602 | 6,006 |
| Measured speed, set to 12,000 steps/s | 10,526 | 12,048 |
| Largest sudden rise in speed, set to 12,000 steps/s | 42% | 4% |

Both versions complete all 32,000 steps in the simulation, because it does not model the motor. A sudden rise of 42% could make a real motor stall.

The agent's explanation agrees with the simulation:

| | Agent | Simulation |
|---|---|---|
| Time added to each step at top speed | About 11 µs by its own count | 12 µs |
| Speed after the fix, set to 12,000 steps/s | About 12,048 | 12,048 |
| Cause of the jump in speed | The division stops when acceleration ends | The same |

**Limits**

- The firmware has not been run on a real Nano or motor.
- The prompt described the symptoms. The agent has not been tested on this bug without them.
- One run does not show how often the model finds this bug.
- The folder was named `test for agent`, and the agent's reasoning shows that it guessed it was being tested.

## Repeating the check

This needs [Arduino CLI](https://arduino.github.io/arduino-cli/) with the `arduino:avr` core, and Node.js. From this folder:

```
arduino-cli compile -b arduino:avr:nano --output-dir build/before before/motor_axis
arduino-cli compile -b arduino:avr:nano --output-dir build/after after/motor_axis
node simulation/measure.mjs build/before/motor_axis.ino.hex 12000 32000
node simulation/measure.mjs build/after/motor_axis.ino.hex 12000 32000
```
