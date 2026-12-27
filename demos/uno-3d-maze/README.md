# A 3D maze game on an Arduino Uno

The agent wrote a first-person maze game in the style of early 3D games for an Arduino Uno with a small black and white screen. The Uno has 2 KB of memory, and half of it is the picture itself. The game runs at 28 frames per second.

![A walk through the maze to the exit](maze.gif)

*The complete game in real time, recorded from the simulated screen. The four buttons were pressed by [a script](check/pilot.mjs) that knows the way.*

| | First version | After the follow-up |
|---|---|---|
| Date | 2026-12-27 | 2026-12-27 |
| Working time | 12 min 18 s | 8 min 42 s |
| Can be played to the end | Yes | Yes |
| Picture | **Not recognizable** | Clear |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## The task

[The prompt](prompt.txt) asks for a maze with shaded walls, smooth turning, no walking through walls, a hidden exit and a win screen with the time, at 20 frames per second or more. The agent had to write everything itself, including the driver for the screen, because no display library was installed.

## What happened

**The first version worked but could not be recognized.** It ran at 25 frames per second and could be played to the end, but the picture was a mix of black and white blocks. The agent had only looked at the screen as text.

![The first version, before the follow-up](first-version.png)

**[A second prompt](run-1/follow-up-prompt.txt) described the problem as a user sees it** and asked the agent to save pictures of the screen and look at them. The agent rendered the screen at 14 places, looked at the images, and found the real cause: a multiplication overflowed 16 bits, so that rays going straight ahead hit a wall that did not exist. It corrected that, removed the brick pattern and shaded the walls with dots.

## The check

A script pressed the four buttons and followed the shortest way through the maze. The rest was measured in the simulated Uno.

| | Required | Measured |
|---|---|---|
| Frames per second, average on the way to the exit | 20 or more | 28.2 |
| The exit can be reached with the four buttons | Yes | Yes, in 16.7 seconds |
| Win screen shows the time | Yes | 16.6 seconds |
| A button starts a new game | Yes | Yes |
| Program memory | at most 32,256 bytes | 5,866 bytes |
| Memory that is never used | more than 0 | 617 of 2,048 bytes |

## Limits

- The game was played on a simulated Uno and a simulated SSD1306 screen, not on real parts.
- The bricks from the first prompt are gone. The second prompt allowed this.
