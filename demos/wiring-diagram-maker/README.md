# From an Arduino sketch to a wiring diagram

Paste an Arduino Uno sketch, and this page draws how to wire it: the board, the parts, every wire, and a list to tick off while building. It is one HTML file that works without internet: download [the file](run-1/wiring.html) and open it in a browser.

![A wiring diagram that was drawn from a sketch](wiring.png)

*Drawn from [a sketch](check/sketches/car.ino) that the agent never saw.*

| | First version | After the follow-up |
|---|---|---|
| Date | 2026-12-27 | 2026-12-27 |
| Working time | 14 min 18 s | 36 min 54 s |
| Parts missing without a warning | 1 of 17 | **0 of 30** |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files. The project folder also contained [a script that takes a picture of a page](start/tools/screenshot), so that the agent could look at its drawings.

## The task

[The prompt](prompt.txt) comes from a real situation in a makerspace: students find a sketch and do not know how to connect the parts. The page must work out the parts from the code alone, for pins that are written as numbers, names, arrays or constants. When it cannot tell what is connected to a pin, it must say so and not guess.

## The follow-up

The first version was tried with four sketches that the agent had not seen. It identified 15 of the 17 parts, marked one as unknown, and left out a clock module without a word. In one drawing two wires ended at the side of a module and not at its pins. [A second prompt](run-1/follow-up-prompt.txt) reported this and asked for a layout that fits on one screen.

## The check

Six sketches that the agent never saw were pasted into the page. Every connection in the list was compared with the code by hand.

| Parts in the six sketches | 30 |
|---|---|
| Identified and connected correctly | 22 |
| Not known to the page, and it says so | 6 |
| Connected wrongly | 2 |
| Missing without a warning | 0 |

Both wrong parts are in [one sketch](check/sketches/gate.ino). The page draws a button for the opposite logic, so that it reads "pressed" when it is not. It also connects a stepper motor in the order of the code, where the usual driver board for this motor needs two wires swapped.

Two smaller errors are in [another sketch](check/sketches/greenhouse.ino). A DHT22 sensor is labeled as DHT11, which is connected in the same way. The page also warns that it does not know the light sensor, although it draws it correctly.

## Limits

- The page knows the most common parts and libraries. It works out everything from names and functions in the code, so an unusual sketch can lead to a wrong part.
- It has not been used by real students yet. A person who knows electronics should check a drawing before the power is switched on.
