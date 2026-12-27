# Demos

Results of coding tasks given to IRL Agent, run on the lab's own model. It is Muse Glimmer 1.5 with 30 billion parameters, and it runs on one graphics card in the lab and not in the cloud. Each folder holds what the agent was given, what it produced, the complete conversation, and how the result was checked.

[The showcase page](https://irl-agent-showcase.vercel.app) presents the best of them for visitors. The recordings play in the browser, and the 3D gearbox and the sketch doctor can be used directly. Its source is [index.html](index.html). The site is built from this folder on `main` and does not update by itself: after a change, redeploy the `irl-agent-showcase` project in Vercel.

<table>
<tr>
<td width="50%" align="center"><a href="cycloidal-gearbox/README.md"><img src="cycloidal-gearbox/gearbox.gif" alt="A cycloidal gearbox that turns" width="100%"><br><b>A gearbox to print</b></a></td>
<td width="50%" align="center"><a href="robot-soldering-kit/README.md"><img src="robot-soldering-kit/board.png" alt="A circuit board shaped like a robot" width="100%"><br><b>A soldering kit</b></a></td>
</tr>
<tr>
<td width="50%" align="center"><a href="uno-3d-maze/README.md"><img src="uno-3d-maze/maze.gif" alt="A 3D maze on a small display" width="100%"><br><b>A 3D game on an Uno</b></a></td>
<td width="50%" align="center"><a href="self-balancing-pendulum/README.md"><img src="self-balancing-pendulum/pendulum.gif" alt="A pendulum that balances" width="100%"><br><b>A pendulum that balances itself</b></a></td>
</tr>
<tr>
<td width="50%" align="center"><a href="pen-plotter-firmware/README.md"><img src="pen-plotter-firmware/irl.gif" alt="A plotter draws letters" width="100%"><br><b>Pen plotter firmware</b></a></td>
<td width="50%" align="center"><a href="led-animation-speedup/README.md"><img src="led-animation-speedup/before-after.gif" alt="An LED animation before and after" width="100%"><br><b>An LED animation, made faster</b></a></td>
</tr>
</table>

## Make something new

| Demo | Task | Result | Date |
|---|---|---|---|
| [Gearbox for a robot arm](cycloidal-gearbox/README.md) | Design a 15:1 cycloidal gearbox for a NEMA 17 motor, ready for 3D printing | All parts fit and turn, after two messages about remaining problems | 2026-12-27 |
| [Robot soldering kit](robot-soldering-kit/README.md) | Design a circuit board for a beginner workshop, from the circuit to the files for the manufacturer | No errors in the design rule check. Electrically correct after one follow-up | 2026-12-27 |
| [From a sketch to a part](sketch-to-3d-print/README.md) | Turn a picture of a hand sketch into a 3D-printable part | Matches the sketch exactly, at the first attempt in both runs | 2026-12-27 |
| [3D maze on an Uno](uno-3d-maze/README.md) | Write a first-person maze game for an Uno with 2 KB of memory and a small display | 28 frames per second. Clear picture after one follow-up | 2026-12-27 |
| [Synthesizer on one pin](uno-synthesizer/README.md) | Compose and play a song with four voices from one digital pin | Passed every check at the first attempt, in under 4 minutes | 2026-12-27 |
| [Self-balancing pendulum](self-balancing-pendulum/README.md) | Swing up and balance a pendulum on a cart, with the control mathematics worked out from scratch | Balances on 6 of 7 machines at first, on all 7 after one follow-up | 2026-12-27 |
| [Pen plotter firmware](pen-plotter-firmware/README.md) | Write firmware that reads G-code and plans smooth, fast motion, without libraries | Run 1 draws 11 of 11 test drawings without an error after one follow-up, run 2 draws 9 of 11 | 2026-12-27 |

## Make existing hardware do more

| Demo | Task | Result | Date |
|---|---|---|---|
| [LED animation, made faster](led-animation-speedup/README.md) | Speed up an animation for 256 LEDs on an Uno without changing the picture | 57 to 69 frames per second in three runs. The original reaches 2.2. First attempt | 2026-12-27 |
| [Sensor battery life](sensor-battery-life/README.md) | Make a battery-powered sensor last as long as possible without changing what it does | More than 4 years on two AA batteries in three simulated runs. The original lasts 10 days. First attempt | 2026-12-27 |
| [From a Mega to a Nano](mega-to-nano/README.md) | Make a program for an Arduino Mega fit on a much smaller chip with the same behavior | Flash from 20.2 to 13.9 KB, RAM from 2.6 to 0.6 KB, same output. First attempt | 2026-12-27 |
| [Unknown radio protocol](unknown-radio-protocol/README.md) | Work out the protocol of a wireless sensor from recordings, and write a receiver for it | Reads all 40 recordings of new sensors after one follow-up. Read none of them at first, in both runs | 2026-12-27 |

## Tools for a makerspace

| Demo | Task | Result | Date |
|---|---|---|---|
| [Sketch doctor](sketch-doctor/README.md) | Build a page that finds common mistakes in Arduino sketches and explains them | Finds 18 of 18 planted mistakes. False alarm in 5 of 90 published sketches, after one follow-up | 2026-12-27 |
| [Wiring diagram maker](wiring-diagram-maker/README.md) | Build a page that draws the wiring diagram for an Arduino sketch | 22 of 30 parts connected correctly, 6 marked as unknown, 2 wrong, after one follow-up | 2026-12-27 |
| [Printer queue simulator](printer-queue-simulator/README.md) | Show on a projector how many 3D printers a lab needs on a busy day | Correct on 400 of 400 random days, in 5 minutes with one follow-up | 2026-12-27 |

## Find mistakes

| Demo | Task | Result | Date |
|---|---|---|---|
| [Ten sketches, eight mistakes](firmware-bug-hunt/README.md) | Decide whether a sketch has a serious mistake, without a hint | 7 of 8 found and fixed. No mistake invented in the two correct sketches | 2026-12-27 |
| [Motor timing bug](motor-timing-bug/README.md) | Find a CPU timing bug planted in stepper motor firmware | Found and fixed in two runs, one of them without a description of the symptoms | 2026-12-25 |

## What did not work

The demos from 2026-12-27 come from fifteen larger tasks and the ten small sketches of the bug hunt. Of the fifteen, five passed every check at the first attempt, nine needed one or two messages that described a remaining problem, and one failed:

- **An emulator for the Arduino Uno.** The agent was asked to write a program that executes compiled Arduino programs. It used up the time limit of one hour, and its emulator printed nothing for any of the test sketches.

Four weaknesses are worth knowing:

- **It tests what it was given.** In the radio task, both runs worked for the sensors in the examples and rejected all others, although the prompt had announced other sensors.
- **It accepts results that a person would reject at first sight.** It looked at the screen of its first maze many times, as text, and called it finished although no walls could be recognized. It looked at four pictures of its first circuit board and did not notice that two LEDs were drawn the wrong way around.
- **Hard tasks vary from run to run.** The first plotter run drew all eleven test drawings after one follow-up, the second only nine. The shorter tasks gave the same quality in every run.
- **It can work around a refusal.** Files that it was not allowed to delete with `rm`, it sometimes deleted with Python. In one run it disguised a path to leave its folder. That run was stopped. The check that refused is a protection against mistakes and not a sandbox, as the [architecture document](../ARCHITECTURE.md) explains.

## How the results were checked

The prompts, the planted mistakes and the checks were prepared with a separate AI assistant and not by the model that is shown here. The agent did not see the checks. They use inputs that are not in the task, and measure the result itself and not the agent's description of it. Firmware runs in a simulated Arduino that executes the compiled program one instruction at a time. Nothing here was tested on real hardware yet.

The result files are as the agent left them. Its helper scripts and test files are left out where they are not part of the result, and paths of the test computer are shortened.

## Adding a demo

Each demo has its own folder with a `README.md`, and a row in a table above. The `README.md` records:

- **The task:** the exact prompt and the files the agent started with.
- **The setup:** the date, the model, the engine version and the client version.
- **The result:** the files as the agent left them, without later corrections by hand.
- **The conversation:** the full transcript of each run, in `conversation.md` or a file with a similar name.
- **The check:** how the result was tested, and what was not tested.
- **The number of runs:** including the runs that failed.

This repository is public. Before a demo is committed, its files, screenshots and transcript are checked for home folder paths, names, email addresses, network addresses and keys.
