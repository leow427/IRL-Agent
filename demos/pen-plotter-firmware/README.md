# Pen plotter firmware from scratch

The agent wrote the complete motion firmware for a pen plotter on an Arduino Uno, without libraries: it reads G-code, plans the speed across many short lines, and drives two stepper motors and the pen. This is the kind of work that projects such as GRBL do.

![The letters IRL and a circle, drawn by the simulated plotter in real time](irl.gif)

*A drawing the agent never saw. The animation replays the motor steps of the simulation at real speed.*

| | First version | After the follow-up |
|---|---|---|
| Date | 2026-12-26 and 2026-12-27 | 2026-12-27 |
| Working time | 44 min 12 s | 30 min 18 s |
| Drawings without an error | 10 of 11 | **11 of 11** |

[Conversation](run-1/conversation.md) and [the firmware](run-1/plotter/plotter.ino). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## The task

[The prompt](prompt.txt) describes the machine: 80 steps per millimetre, 100 mm/s, an acceleration of 1,000 mm/s², and a servo that lifts the pen. The firmware must accept lines, arcs and full circles, absolute and relative coordinates, and must not stop at every point of a curve that consists of tiny lines. For that it has to look ahead and slow down only as much as each corner needs.

The agent received [a simulator](start/sim/) with three drawings. The simulator runs the compiled firmware instruction by instruction and models how each motor's carriage follows the steps. When the steps come unevenly or accelerate too hard, the simulated motor skips, as a real one does.

## What the agent did

1. It wrote a first version with speed ramps inside the step interrupt, and found that this interrupt took too long.
2. It disassembled its own firmware, found the slow functions, and replaced square roots, divisions and trigonometry with integer versions. It wrote one multiplication in assembly, got it wrong, and corrected it by tracing the registers one instruction at a time.
3. It replaced its planner, which looked only one line ahead, with one that plans over the whole queue of 16 lines. A curve made of short lines cannot be drawn fast without this.
4. It copied the simulator's motor model into its own scripts to see how close the motors came to skipping, and traced the remaining skips to pauses of a few milliseconds in the main program.
5. It wrote four tests of its own for relative coordinates, small arcs, sharp corners and very short lines.

## The follow-up

The first version drew 10 of the 11 test drawings without an error. In the flower, one motor skipped a single step. [A second prompt](run-1/follow-up-prompt.txt) reported this, named the time of the skip, and asked for the cause and not for a lower speed. The agent received the flower drawing for this.

It traced the simulation and found three causes: the step interrupt waited for the main program to deliver the next line, it took so long that incoming characters were lost, and one axis was turned around too hard at the tips of the petals. It corrected all three. The straight lines still reach 100 mm/s.

## The check

[The check](check/grade.mjs) compiles the firmware again and draws the three known drawings and eight others. The agent never saw seven of these eight, and saw the flower only in the follow-up. It passes a drawing when no step was skipped, the pen stayed within 0.1 mm of the line, nothing is missing and the speed stayed below 104 mm/s.

| Drawing | Seen by the agent | Motor steps | Skipped steps, first version | Skipped steps, final | Largest distance from the line | Top speed |
|---|---|---|---|---|---|---|
| Square | Yes | 19,200 | 0 | 0 | 0.010 mm | 100 mm/s |
| Circles | Yes | 32,000 | 0 | 0 | 0.025 mm | 100 mm/s |
| Rose | Yes | 58,440 | 0 | 0 | 0.024 mm | 102 mm/s |
| Flower | In the follow-up | 121,552 | **1** | 0 | 0.025 mm | 102 mm/s |
| Letters IRL | No | 48,800 | 0 | 0 | 0.023 mm | 100 mm/s |
| Star | No | 81,264 | 0 | 0 | 0.022 mm | 100 mm/s |
| Spirograph | No | 81,616 | 0 | 0 | 0.024 mm | 102 mm/s |
| Lissajous curve | No | 127,272 | 0 | 0 | 0.026 mm | 99 mm/s |
| Gear | No | 51,212 | 0 | 0 | 0.024 mm | 100 mm/s |
| Target | No | 112,800 | 0 | 0 | 0.025 mm | 100 mm/s |
| Hilbert curve | No | 88,000 | 0 | 0 | 0.010 mm | 98 mm/s |

That is 822,156 motor steps without a skipped one. The firmware uses 16,728 bytes of program memory (51%) and 1,397 bytes of the 2,048 bytes of RAM.

| ![A gear](gear.gif) | ![A spirograph](spirograph.gif) |
|---|---|

## Limits

- The machine is simulated. The motor model is a simple one, with a fixed limit for how far the carriage may fall behind. A real machine has friction, belts and vibration.
- The agent was refused permission to delete files and left its test scripts in the project folder. They are not included here.
