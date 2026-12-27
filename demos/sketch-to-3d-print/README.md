# From a hand sketch to a printable part

The agent was given a picture of a dimensioned sketch and one short request. It read the measurements from the picture, wrote a program that creates the part as an STL file for 3D printing, and built a page that shows the part with its measurements.

![The sketch, and the part the agent made from it](sketch-to-part.jpg)

| Run | Date | Working time | Result |
|---|---|---|---|
| 1 | 2026-12-27 | 9 min 12 s | Correct at the first attempt |
| 2 | 2026-12-27 | 5 min 12 s | Correct at the first attempt |

Conversations: [run 1](run-1/conversation.md), [run 2](run-2/conversation.md). All runs used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. Each run was a new session with the same prompt and start files.

## The task

[The prompt](prompt.txt) asks for a hook to hang a headset on the wall. All measurements are only in [the sketch](start/sketch.jpg): 14 dimensions in two views, and a note about two countersunk screw holes. The sketch leaves some things open, such as the depth of the countersink. The agent must list what it read and what it assumed, and must check its finished STL file.

The sketch was drawn by a script in a handwriting style, with uneven lines and a slight tilt. It is cleaner than a photo of a real napkin.

## What the agent did in run 1

1. It enlarged parts of the picture where a dimension was ambiguous, and worked out from which face the 45 mm are measured.
2. It chose to print the part lying on its side, so that it needs no supports and the layers run along the hook. Printed upright, the hook could snap off between two layers.
3. It wrote the geometry in plain Python, without a CAD library, and found with its own check that the first version had gaps between triangles. It corrected them until every edge matched.
4. It listed all measurements and named its assumptions: a 90° countersink, no extra clearance in the holes and no rounded corners.

## The check

[The check](check/grade.mjs) compares the STL file with a separate mathematical description of the part, sampled about 120,000 times.

| | Run 1 | Run 2 |
|---|---|---|
| Outer size (should be 51 × 80 × 30 mm) | 51 × 80 × 30 mm | 51 × 80 × 30 mm |
| Closed surface without gaps | Yes | Yes |
| Agreement with the correct shape | More than 99.9% | More than 99.9% |
| Volume (should be 32,214 mm³) | 32,216 mm³ | 32,216 mm³ |

Both runs understood that the 45 mm start at the front of the wall plate, and both assumed a 90° countersink and said so.

[OrcaSlicer](https://github.com/SoftFever/OrcaSlicer) slices the file of run 1 without errors: 150 layers and 19 g of PLA.

## Limits

- The part was not printed.
- Some labels in the 3D view overlap from certain angles.
