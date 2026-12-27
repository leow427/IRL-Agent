# A doctor for Arduino sketches

A page that finds the mistakes in an Arduino sketch that the compiler does not report, and explains them like a lab technician would: what is wrong, what happens because of it, and the corrected line. It is one HTML file that works without internet: download [the file](run-1/doctor.html) and open it in a browser.

![A sketch with its mistakes marked and explained](doctor.png)

| | First version | After the follow-up |
|---|---|---|
| Date | 2026-12-27 | 2026-12-27 |
| Working time | 8 min 42 s | 9 min 0 s |
| Planted mistakes found | 16 of 18 | **18 of 18** |
| Library sketches with a false alarm | 13 of 90 | **5 of 90** |

[Conversation](run-1/conversation.md). The run used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. It was a new session with this prompt and the start files.

The agent also wrote more than 130 test sketches of its own for the tool. They are left out here because of their number.

## The task

[The prompt](prompt.txt) lists twelve kinds of mistakes, for example a delay that is too large for the number type, or a variable that an interrupt changes behind the program's back. It also says that a false alarm is worse than a missed mistake, because students then stop trusting the tool.

## The follow-up

The first version was tried on 201 example sketches from published Arduino libraries. They work, so almost every complaint about them is a false alarm. It complained about 38. [A second prompt](run-1/follow-up-prompt.txt) reported this and gave the agent 111 of these sketches. The other 90 were kept back for the check.

## The check

[The check](check/grade.mjs) uses [28 sketches](check/hidden/) that the agent never saw: 16 with 18 mistakes in total and 12 that are correct but look suspicious. [A second check](check/real.mjs) runs it on the 90 library sketches that were kept back.

| Test | First version | After the follow-up |
|---|---|---|
| Planted mistakes found | 16 of 18 | 18 of 18 |
| Correct sketches passed without a complaint | 12 of 12 | 12 of 12 |
| False alarms in the sketches with mistakes | 1 | 0 |
| Library sketches passed without a complaint | 77 of 90 | 85 of 90 |

The two mistakes that the first version missed were described in the follow-up in general terms, so finding them afterwards shows that the correction works and not that the tool generalizes. The 90 library sketches are the independent test: the agent has never seen them. All five remaining complaints about them are false alarms.

The agent also went through the 111 library sketches that it was given and found a real mistake in one of them: an example of a clock library prints text from inside an interrupt. That was confirmed by hand.

## Limits

- The tool reads the text of the sketch and does not run it. It cannot find a mistake in the idea of a program.
- The library sketches belong to their authors and are not included here.
