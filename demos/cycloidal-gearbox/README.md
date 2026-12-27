# A 3D-printed gearbox for a robot arm

A cycloidal gearbox with a ratio of 15 to 1 for a NEMA 17 motor, the kind that robot arms use. The agent wrote a program in plain Python that calculates all parts, and a page that shows them turning in 3D: download [the page](run-1/gearbox.html) and open it in a browser.

![The disc rolling inside the ring of pins](gearbox.gif)

*The parts on the page are the same shapes as in the STL files.*

| | First attempt | First follow-up | Second follow-up |
|---|---|---|---|
| Date | 2026-12-27 | 2026-12-27 | 2026-12-27 |
| Working time | 7 min 30 s | 12 min 24 s | 6 min 54 s |
| Disc against the pins | Correct | Correct | Correct |
| Other parts | Two mistakes | One mistake | **Correct** |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## The task

[The prompt](prompt.txt) gives the ratio, the motor, a maximum size of 80 mm and the clearance for a printer with a 0.4 mm nozzle. A cycloidal gearbox has almost no standard parts: an eccentric crank rolls a disc with 15 lobes around the inside of 16 pins. The curve of the disc must fit all 16 pins at every angle, and it is calculated from equations.

## What happened

**The first disc cut 0.4 mm into the pins.** The agent found this with its own check, looked up the correct equation of the curve on the internet, and corrected it. Its answer still contained two mistakes: four pillars of the output plate collided with the ring pins, and the plate could not be printed without supports.

**[The first follow-up](run-1/follow-up-prompt.txt)** reported this. The agent split the plate into two parts that print flat, removed the pillars, added a cover, and extended its check to every pair of parts.

**[The second follow-up](run-1/second-follow-up-prompt.txt)** pointed out that the opening of the new cover was larger than the plate it should hold.

## The check

[The check](check/grade.mjs) reads the STL files without the agent's code. It turns the parts in steps of 4 degrees, measures the distance between all of them at up to 9 heights, and pulls at the output to see whether it is held. OrcaSlicer then prepared every part for printing.

| | First attempt | After the second follow-up |
|---|---|---|
| Closed surfaces (no edge without a neighbor) | 4 of 4 parts | 6 of 6 parts |
| Smallest distance between disc and ring pins | 0.147 mm | 0.147 mm |
| Smallest distance between disc and output pins | 0.188 mm | 0.188 mm |
| Smallest distance between output plate and housing | **−0.69 mm**, a collision | 0.8 mm |
| Surface that would need support | **3,724 mm²** | 0 |
| Output held in when it is pulled | **No** | Yes |
| Ratio | 15 to 1 | 15 to 1 |
| Largest diameter | 70 mm | 79 mm |

All parts together need 44 g of plastic. [The slicer](check/slicer.txt) found no part that hangs in the air.

## Limits

- The gearbox has not been printed yet. The check proves the shapes and the motion, not the strength or the wear.
