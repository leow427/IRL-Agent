# How many 3D printers does the lab need?

A simulation of a makerspace on a busy day. The same students come to two labs that have a different number of printers, and the page shows how long they wait. It is one HTML file that works without internet: download [the file](run-1/lab-rush.html) and open it in a browser.

![A day in the two labs: the queue in the left lab grows during the day](lab-rush.gif)

*Four printers on the left, six on the right, the same 45 students.*

| | First version | After the follow-up |
|---|---|---|
| Date | 2026-12-26 | 2026-12-27 |
| Working time | 2 min 54 s | 1 min 54 s |
| Calculation | Correct | Correct |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

## The task

[The prompt](prompt.txt) asks for a page that is easy to understand on a projector and can support a real decision: the number of printers, students, opening hours and print times can be changed, and a printer can be broken with a click. The numbers must be calculated correctly, not only look plausible.

[A second prompt](run-1/follow-up-prompt.txt) asked for changes to the layout and for a busier default day.

## The check

[The check](check/labrush-check.mjs) calculates the same days with an independent program and compares the results with the page.

| | Result |
|---|---|
| 400 random days with different settings, every student's waiting time compared | 400 of 400 identical |
| The example from the prompt with 1 printer: waits of 0, 50 and 100 minutes | Correct |
| The same with 2 printers: 0, 0 and 40 minutes | Correct |
| Errors in the browser, requests to the internet | 0, 0 |

## Limits

- The arrival times and print times are random numbers within the chosen limits, not data from a real lab.
- Students wait in one line, first come, first served, and never leave the line before closing time.
