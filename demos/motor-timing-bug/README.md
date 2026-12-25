# Motor timing bug

The agent was given firmware for a stepper motor with one bug planted in it. In the first run it was also told how the motor misbehaved. In the second run it was told only that there was a bug. It found the bug both times and made the same fix, a change to one line.

| | Run 1: with the symptoms | Run 2: without the symptoms |
|---|---|---|
| Date | 2026-12-24 | 2026-12-24 to 2026-12-25 |
| Client | IRL Agent 0.6.1, on OpenCode 2.5.1 | IRL Agent 0.6.2, on OpenCode 2.5.1 |
| Working time | 1 minute 49 seconds | 3 minutes 51 seconds, without the time spent waiting for web requests |
| Fix | Correct, with no other changes | The same |
| Explanation | Correct, and it explains the measured speed | Correct, except for one detail |
| Conversation | [conversation.md](conversation.md) | [conversation-without-symptoms.md](conversation-without-symptoms.md) |

Both runs used Muse Glimmer 1.5 (30B) with reasoning effort high, on Basalt 0.11.0 and the lab's RTX 5090. Each run was a new session with the original firmware, one prompt and no further help.

## The task

[The firmware](before/motor_axis/motor_axis.ino) runs on an Arduino Nano and drives a NEMA 17 motor through an A4988 driver. A hardware timer triggers an interrupt for each step, and the interrupt works out when the next step is due. The code was written for this demo.

The bug makes the motor run slower than its set speed and jump in speed at the end of the acceleration. The firmware still reports the set speed, so its own output hides the fault. Two other places in the code look suspicious and are correct: the same expression where a new move starts, and a 1 µs delay in the interrupt, which the driver needs.

The prompt of run 1 described the symptoms. Its speeds came from the simulation described below, not from a real motor:

> The motor always runs slower than the speed I set, and it jerks just as it reaches top speed. At V12000 I measure about 10,500 steps per second, but the serial output says its 12000. I know for a fact the wiring, driver and power supply are fine. Find the cause, explain the numbers, and fix it with the smallest change possible.

The prompt of run 2 gave no symptoms:

> Review motor_axis.ino. It has one real bug that affects how the motor runs. Find it, explain exactly how it causes a problem, and fix it with the smallest change possible. Don't list style issues or guesses.

## What the agent did

**Run 1, with the symptoms**

1. It read the firmware and simulated the planned speeds in Python. The plan gave 12,048 steps/s, so the arithmetic was not the cause.
2. It compiled the firmware, disassembled the interrupt and counted its CPU cycles.
3. Its count showed that the interrupt adds about 22 timer ticks, or 11 µs, to every step. That gives about 10,600 steps/s, close to the 10,500 in the prompt. Its final answer states 24 ticks, a figure it took from the speed in the prompt and not from its own count.
4. It changed one line, compiled the result and checked that the change was in the file.

**Run 2, without the symptoms**

1. It read the firmware and first suspected the speed ramp. It simulated the ramp in Python for many move lengths, for moves that were stopped early and for different top speeds.
2. It found that short moves with an odd number of steps end at 448 steps/s, where other moves end at 349. The code does behave this way, but 448 steps/s is only 28 full motor steps per second, so the effect is small. The agent came close to changing this line.
3. It read the faulty line several times and accepted it, on the wrong assumption that reading the current time makes up for the delay. After the ramp checks it returned to the line and worked out that the interrupt's own running time is added to every step.
4. It chose between the two candidates. The timing fault affects every move, and the ramp effect only some short ones. It also considered which line was more likely to have been planted.
5. It changed one line and read the result back. It did not compile the firmware or measure the interrupt.

It also requested six web pages about the ramp method. None of them returned anything useful, and none contained this demo.

## The fix

```diff
   planNextStep();
-  OCR1A = TCNT1 + (uint16_t)(period >> 8);
+  OCR1A += (uint16_t)(period >> 8);
```

`TCNT1` is the current time and `OCR1A` is the time of the next step. The original line counts from the current time, so the time that the interrupt has already used is added to every step. That is about 50 µs while the motor accelerates, because of a slow 32-bit division, and about 12 µs at top speed. The corrected line counts from the time the last step was due.

Both runs produced the same file, which is in [after/](after/motor_axis/motor_axis.ino).

## The check

Both versions were compiled for the Nano and run in a [simulated ATmega328P](simulation/avr.mjs), which records every step pulse. Each made a move of 32,000 steps.

| | Before | After |
|---|---|---|
| Measured speed, set to 6,000 steps/s | 5,602 | 6,006 |
| Measured speed, set to 12,000 steps/s | 10,526 | 12,048 |
| Largest sudden rise in speed, set to 12,000 steps/s | 42% | 4% |

Both versions complete all 32,000 steps in the simulation, because it does not model the motor. A sudden rise of 42% could make a real motor stall.

The explanation of run 1 agrees with the simulation:

| | Agent | Simulation |
|---|---|---|
| Time added to each step at top speed | About 11 µs by its own count | 12 µs |
| Speed after the fix, set to 12,000 steps/s | About 12,048 | 12,048 |
| Cause of the jump in speed | The division stops when acceleration ends | The same |

The explanation of run 2 names the same cause and gives no figures for the delay. One detail is wrong: it says that the error is largest at top speed. In the simulation it is largest just before top speed, while the division still runs. The answer does say that the delay is longer during the ramp, but it does not mention the jump in speed.

**Limits**

- The firmware has not been run on a real Nano or motor.
- Both prompts told the agent that something was wrong. It has not been asked to review this firmware without being told that it contains a bug.
- Two runs do not show how often the model finds this bug.
- In both runs the agent's reasoning shows that it guessed it was being tested. In run 1 the folder was named `test for agent`.

## Repeating the check

This needs [Arduino CLI](https://arduino.github.io/arduino-cli/) with the `arduino:avr` core, and Node.js. From this folder:

```
arduino-cli compile -b arduino:avr:nano --output-dir build/before before/motor_axis
arduino-cli compile -b arduino:avr:nano --output-dir build/after after/motor_axis
node simulation/measure.mjs build/before/motor_axis.ino.hex 12000 32000
node simulation/measure.mjs build/after/motor_axis.ino.hex 12000 32000
```
