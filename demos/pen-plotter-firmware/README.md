# Pen plotter firmware from scratch

The agent wrote the complete motion firmware for a pen plotter on an Arduino Uno, without libraries: it reads G-code, plans the speed across many short lines, and drives two stepper motors and the pen. This is the kind of work that projects such as GRBL do.

![The letters IRL and a circle, drawn by the simulated plotter in real time](irl.gif)

*A drawing the agent never saw. The animation replays the motor steps of the simulation at real speed.*

| Run | Date | First version | Follow-up | Drawings without an error, first version | After the follow-up |
|---|---|---|---|---|---|
| 1 | 2026-12-26 and 27 | 44 min 12 s | 30 min 18 s | 10 of 11 | **11 of 11** |
| 2 | 2026-12-27 | 43 min 42 s | 37 min 24 s | 6 of 11 | **9 of 11** |

Conversations: [run 1](run-1/conversation.md), [run 2](run-2/conversation.md). All runs used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. Each run was a new session with the same prompt and start files.

## The task

[The prompt](prompt.txt) describes the machine: 80 steps per millimetre, 100 mm/s, an acceleration of 1,000 mm/s², and a servo that lifts the pen. The firmware must accept lines, arcs and full circles, absolute and relative coordinates, and must not stop at every point of a curve that consists of tiny lines. For that it has to look ahead and slow down only as much as each corner needs.

The agent received [a simulator](start/sim/) with three drawings. The simulator runs the compiled firmware instruction by instruction and models how each motor's carriage follows the steps. When the steps come unevenly or accelerate too hard, the simulated motor skips, as a real one does.

## What the agent did in run 1

1. It wrote a first version with speed ramps inside the step interrupt, and found that this interrupt took too long.
2. It disassembled its own firmware, found the slow functions, and replaced square roots, divisions and trigonometry with integer versions. It wrote one multiplication in assembly, got it wrong, and corrected it by tracing the registers one instruction at a time.
3. It replaced its planner, which looked only one line ahead, with one that plans over the whole queue of 16 lines. A curve made of short lines cannot be drawn fast without this.
4. It copied the simulator's motor model into its own scripts to see how close the motors came to skipping, and traced the remaining skips to pauses of a few milliseconds in the main program.
5. It wrote four tests of its own for relative coordinates, small arcs, sharp corners and very short lines.

## The follow-ups

**Run 1.** The first version drew 10 of the 11 test drawings without an error. In the flower, one motor skipped a single step. [A second prompt](run-1/follow-up-prompt.txt) reported this, named the time of the skip, and asked for the cause and not for a lower speed. The agent received the flower drawing for this.

It traced the simulation and found three causes: the step interrupt waited for the main program to deliver the next line, it took so long that incoming characters were lost, and one axis was turned around too hard at the tips of the petals. It corrected all three. The straight lines still reach 100 mm/s.

**Run 2.** The first version was weaker: it lost characters in two drawings with many short lines and then stopped or left the line, skipped one step in another, and was slightly too fast in two more. After [the same kind of message](run-2/follow-up-prompt.txt) it draws the flower and the spirograph without an error. It still skips a single step in one curve, and reaches 104.1 mm/s in the letters, where the limit is 104. This was not followed up again.

## The check

[The check](check/grade.mjs) compiles each firmware again and draws the three known drawings and eight others. The agent never saw seven of these eight, and saw the flower only in the follow-up. It passes a drawing when no step was skipped, the pen stayed within 0.1 mm of the line, nothing is missing and the speed stayed below 104 mm/s.

| Drawing | Seen by the agent | Run 1, first version | Run 1, after the follow-up | Run 2, first version | Run 2, after the follow-up |
|---|---|---|---|---|---|
| Square | Yes | Yes | Yes | Yes | Yes |
| Circles | Yes | Yes | Yes | Yes | Yes |
| Rose | Yes | Yes | Yes | Yes | Yes |
| Flower | In the follow-up | **No**, 1 skipped step | Yes | **No**, lost characters | Yes |
| Letters IRL | No | Yes | Yes | **No**, 104.4 mm/s | **No**, 104.1 mm/s |
| Star | No | Yes | Yes | Yes | Yes |
| Spirograph | No | Yes | Yes | **No**, lost characters | Yes |
| Lissajous curve | No | Yes | Yes | **No**, 1 skipped step | **No**, 1 skipped step |
| Gear | No | Yes | Yes | Yes | Yes |
| Target | No | Yes | Yes | **No**, 104.3 mm/s | Yes |
| Hilbert curve | No | Yes | Yes | Yes | Yes |
| **Without an error** | | **10 of 11** | **11 of 11** | **6 of 11** | **9 of 11** |

The final version of run 1 made 822,156 motor steps without skipping one, and the pen was never more than 0.026 mm away from the line. It uses 16,728 bytes of program memory (51%) and 1,397 of the 2,048 bytes of RAM.

| ![A gear](gear.gif) | ![A spirograph](spirograph.gif) |
|---|---|

*Drawn by the final version of run 1.*

## Limits

- The machine is simulated. The motor model is a simple one, with a fixed limit for how far the carriage may fall behind. A real machine has friction, belts and vibration.
- In both runs the agent was refused permission to delete files and left its test scripts in the project folder. They are not included here.
