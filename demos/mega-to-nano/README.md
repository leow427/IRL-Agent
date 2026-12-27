# From an Arduino Mega to an old Nano

A controller for a filament dryer that needed an Arduino Mega now fits on a Nano with the ATmega168, a chip with one sixteenth of the flash memory and one eighth of the RAM. It behaves the same: the heater, fan, LEDs, buzzer and every character of the serial output.

| Date | 2026-12-27 |
|---|---|
| Working time | 18 min 36 s |
| Flash | 20,218 → **13,932 bytes** |
| RAM | 2,629 → **623 bytes** |

[Conversation](run-1/conversation.md) and [the result](run-1/dryer/dryer.ino). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## What saved the most

1. The Arduino `String` type and `sprintf` brought large parts of the standard library with them. Fixed buffers and direct printing replaced them.
2. The table of filament profiles and all texts were copied into RAM at the start. They now stay in the flash memory.
3. The agent wrote its own function to print decimal numbers. It reported that it compared the function with the standard one on about 113,000 values without a difference.

## The task

[The prompt](prompt.txt) describes a common situation: a project occupies a large board only because its code wastes memory, while small boards lie unused in a drawer. The original [sketch](start/dryer/dryer.ino) needs 20,218 bytes of flash and 2,629 bytes of RAM. The small Nano has 14,336 and 1,024. The output must stay exactly the same, because another program reads it.

## The check

[The check](check/grade.mjs) runs the original and the agent's version in [a simulator](start/sim/avr.mjs) with the same simulated dryer. It includes tests that the agent never saw, with wrong commands, broken sensors and an open lid. It compares the serial output character for character and the state of every pin, and measures how much RAM is still free at the worst moment.

| Test | Result |
|---|---|
| Two tests from the task and four that the agent never saw | 6 of 6 identical |
| Characters of serial output compared in these tests | 9,561 |
| Free RAM at the worst moment | 257 bytes |
| Files of the simulator | Not changed by the agent |

[A second check](check/fuzz.mjs) sends 1,652 random commands, typing errors and sensor faults in 150 tests. The two versions gave identical output in 133 of them. In the other 17, a reading was taken one step earlier or later, or two lines were printed in the other order. A difference of this size is not avoidable: when the original is compared with itself and the commands arrive one millisecond later, only 132 of the 150 tests are identical.

## Limits

- It was not run on a real dryer. Before a heater is controlled with it, it should be supervised for one full cycle.
