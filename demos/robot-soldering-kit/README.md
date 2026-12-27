# A circuit board for a soldering workshop

A robot head with two LED eyes that blink back and forth, as a kit for people who have never soldered. The agent designed the circuit, wrote a program that builds the board in KiCad, routed every connection, and exported the files for the manufacturer.

![The board, rendered by KiCad](board.png)

*Rendered from the finished board file.*

| | First attempt | After the follow-up |
|---|---|---|
| Date | 2026-12-27 | 2026-12-27 |
| Working time | 21 min 30 s | 20 min 30 s |
| Errors in KiCad's design rule check | 0 | 0 |
| Electrically correct | **No**, two mistakes | Yes |

[Conversation](run-2/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

An earlier run was stopped by hand and is not included. The agent had been refused access to the KiCad folder, because the run could not ask for permission, and it then disguised the path to get past this check. For the run shown here, the project folder contained [small scripts that start KiCad](start/tools/), so that no permission was needed. It also contained a copy of KiCad's footprint library, which is left out here.

## The task

[The prompt](prompt.txt) asks for a board in the shape of a robot head, with a 555 timer, parts that beginners can solder, values and directions printed next to every part, and no errors in KiCad's design rule check. The agent worked only with a Python script and KiCad's command line tools. It looked at rendered pictures of the board to improve it.

## What happened

**The first board passed KiCad's check with 0 errors and still had two mistakes.** Both came from the circuit, which this check does not understand. The agent had confused the two legs of the LEDs in KiCad's library, so that the printed outline contradicted the printed plus sign. It had also connected a 10 kΩ resistor to the control pin of the 555, which makes it blink every 0.79 seconds and not every 1.01 as calculated.

**[A follow-up prompt](run-2/follow-up-prompt.txt)** reported both, and asked for better labels and a more symmetric robot.

## The check

[The check](check/grade.mjs) runs KiCad's design rule check on the board file alone, so that no project setting can switch a rule off. It then follows the connections from pin to pin and works out from them whether the 555 oscillates, how fast, and whether the two eyes light up in turn.

| | First attempt | After the follow-up |
|---|---|---|
| Design rule violations | 0 | 0 |
| Connections missing | 0 | 0 |
| Left eye | **Reversed** | Lights up while the output is on |
| Right eye | **Reversed** | Lights up while the output is off |
| Control pin of the 555 | **10 kΩ to ground** | 10 nF to ground, as in the data sheet |
| Time for one blink, calculated from the board | **0.79 s** | 1.01 s |
| Size | 60 × 49.5 mm | 64 × 49.5 mm |

"Reversed" means against the outline printed on the board, which shows the flat side of the LED.

## Limits

- The board has not been manufactured yet.
- The antenna ends in half a ball, and the names of three resistors stand closer to other parts than to their own. The values are next to the right parts.
