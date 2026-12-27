# An upside-down pendulum that balances itself

A cart on a rail swings a pendulum up, catches it at the top and keeps it there, even when it is pushed. The agent worked out the control mathematics and wrote the firmware for an Arduino Uno. It balances about 6 seconds after the start.

![The cart swings the pendulum up, balances it and survives three pushes](pendulum.gif)

*The compiled firmware runs on a simulated Uno that is connected to a simulated cart. Real time, true to scale. The red bars are the ends of the rail.*

| | First version | After the follow-up |
|---|---|---|
| Date | 2026-12-27 | 2026-12-27 |
| Working time | 53 min 6 s | 47 min 54 s |
| Machines on which it balances | 6 of 7 | **7 of 7** |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## The task

[The prompt](prompt.txt) describes the machine: a cart on a rail with 40 cm on each side, a motor, and two encoders. The pendulum hangs down at the start. The firmware must swing it up within 12 seconds without hitting the ends of the rail, balance it, and keep working when the real machine differs from the measurements by 20%. This is a classic exercise in university courses on control.

## What the agent did

1. It wrote the equations of motion for the cart and the pendulum and calculated the gains of the balance controller from them (a linear-quadratic regulator).
2. For the swing-up it calculates at each highest point how much energy is missing, and moves the cart just far enough to add it.
3. It tried this in a model of its own in Python first, in dozens of variants, and then moved it to the Uno.
4. On the Uno the calculation took longer than its time slot and encoder steps were lost. It measured the interrupt, replaced sine and cosine with a table, and lowered the control rate to 500 times per second.

## The follow-up

The first version balanced on six of the seven machines in the check. With a low battery, where the motor has 18% less force and 18% less speed, it swung back and forth and never got up. [A second prompt](run-1/follow-up-prompt.txt) reported this.

The agent found that the weak motor moves the cart too late to give energy to the pendulum. The firmware now begins with two gentle movements, measures how well the motor follows, and then selects one of two swing-up programs. This has a cost: on the normal machine the swing-up now takes 6.2 seconds, where the first version took 2.4.

## The check

[The check](check/grade.mjs) runs the firmware on seven machines with different weights, lengths, friction and battery charge. In each case somebody pushes the pendulum after it is up.

| Machine | First version, seconds until it stands | After the follow-up | Closest to the end of the rail |
|---|---|---|---|
| As described, no push | 2.4 | 6.2 | 239 mm |
| As described, three pushes | 2.4 | 6.2 | 183 mm |
| Heavier pendulum (130 g) | 4.7 | 4.7 | 270 mm |
| Longer pendulum | 6.8 | 6.9 | 264 mm |
| Shorter pendulum | 5.2 | 6.9 | 225 mm |
| Cart with more friction | 4.7 | 4.8 | 203 mm |
| Weak battery | **never** | 6.5 | 283 mm |

The pendulum stayed up after every push. The agent had been told in general terms that the real machine can differ by 20%, but not which machines are in the check. The firmware uses 8,080 bytes, a quarter of the memory of the Uno.

## Limits

- The cart is simulated. It has dry friction and a motor with limited force and speed, but no play, no belt and no sensor noise.
