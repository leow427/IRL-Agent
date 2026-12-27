# A song on one pin of an Arduino Uno

The agent turned an Arduino Uno into a small synthesizer that plays a song it composed itself: a lead, a second voice, a bass and drums at the same time, from one digital pin.

**[Listen to the recording](song.m4a)** (36 seconds, one loop and the start of the next)

![The notes measured in the recording](song.png)

*The frequencies measured in the recording. Orange is the bass, violet the second voice, blue the lead and its overtones. The sections are visible: an introduction, the main part from second 4, a calmer part from second 20, and the return of the main part.*

| Date | Working time | Result |
|---|---|---|
| 2026-12-27 | 3 min 54 s | Passed every check at the first attempt |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## The task

[The prompt](prompt.txt) asks for four voices with different wave shapes, a proper attack and decay for the notes, and an original song of at least 30 seconds that loops. The sample rate must stay steady, and the agent must say how much of the processor is left. No libraries are allowed.

An Uno has no audio output. The firmware switches the pin 62,500 times per second and changes the pulse width 8,000 times per second, so that a simple filter turns it into sound.

## The check

The compiled firmware ran for 80 seconds in the simulator, and the voltage on the pin was recorded through a simulated filter. [The check](check/synth-check.mjs) then measured the recording.

| | Measured |
|---|---|
| Sample rate | 8,000 per second, steady |
| Switching rate of the pin | 62,500 per second |
| Strong partials checked for pitch | 778, none more than 20 cents (a fifth of a semitone) off |
| Different notes | 26 |
| Length of the song | 32 seconds, and the second pass is identical to the first |
| Program memory | 5,070 bytes, 15% |
| Processor load | 22% |

The agent stated a processor load of 14%. The measured value is 22%, because the agent's own measurement leaves out the time needed to enter and leave the interrupts. More than three quarters of the processor is free in both cases.

## Limits

- The recording comes from a simulated Uno and a simulated filter. A real speaker will sound different.
- Whether the song is good is a matter of taste. The check covers pitch, timing and structure only.
