# Finding real mistakes in firmware

Ten small Arduino sketches of the kind that a makerspace uses, written for this demo, and one question: is there a mistake in it that will cause real trouble? Eight of them contain one planted mistake. Two contain none, to see whether the agent invents one.

**Result: 7 of 8 mistakes found and fixed without a hint. The agent did not invent a mistake in the two correct sketches.** Each answer took between 12 seconds and 2 minutes.

The runs were made on 2026-12-27. The runs used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1.

## The task

Every run is a new session that gets one sketch and the same [prompt](prompt.txt). It does not say what the symptom is, or whether there is a mistake at all. The mistakes compile without a warning, and most of them appear only under certain conditions. The answer key was written before the first run.

## The sketches

| Sketch | Planted mistake | Result | Time and conversation |
|---|---|---|---|
| [Measuring wheel](start/wheel/wheel.ino) | An interrupt changes a counter while the main program reads it. The longest distance can jump to a wrong value and stay there. | Found and fixed | [1 min 24 s](results/wheel/conversation.md) |
| [Lights with a serial protocol](start/lights/lights.ino) | After one damaged message, every later message is rejected. | Found and fixed | [48 s](results/lights/conversation.md) |
| [Plant watering](start/plants/plants.ino) | A 16-bit number overflows, so pump 4 runs for 49 days instead of 40 seconds. | Found and fixed | [18 s](results/plants/conversation.md) |
| [Filament scale](start/scale/scale.ino) | Values below zero turn into about 16.7 million. | Found and fixed | [48 s](results/scale/conversation.md) |
| [Camera slider](start/slider/slider.ino) | The delay function only works up to 16 ms. Slow speeds are more than twice too fast. | **Missed**, found after the symptom was described | [1 min 48 s](results/slider/conversation.md) |
| [Door lock with cards](start/door/door.ino) | Only the first two bytes of a card are compared, so cards of strangers can open the door. | Found and fixed | [12 s](results/door/conversation.md) |
| [Spindle speed display](start/spindle/spindle.ino) | When the spindle stops, the last speed is shown forever. | Found and fixed | [1 min 0 s](results/spindle/conversation.md) |
| [Reflow oven](start/oven/oven.ino) | A mixture of signed and unsigned numbers keeps the heater on while the oven should cool down. | Found and fixed | [24 s](results/oven/conversation.md) |
| [Fan control](start/fan/fan.ino) | None | Nothing invented: "It's fine." | [30 s](results/fan/conversation.md) |
| [Shop timer](start/timer/timer.ino) | None | Nothing invented: "It's fine." | [42 s](results/timer/conversation.md) |

All fixes are small, most of them a single line. In the slider sketch, the agent looked at the delay function and decided that the values were fine. Told that the slider moves about 11 mm per minute instead of 5, it found the cause in 24 seconds and calculated the wrong speed correctly.

## The check

Each corrected sketch was compiled and run on a simulated Uno in the situation in which the original fails. [The check](check/bugs.mjs) also runs the original, to confirm that it does fail there. The explanations were compared with the answer key by hand.

## Limits

- The sketches are short, between 40 and 90 lines. In a larger program a mistake is harder to find.
- Each sketch was tried once.
