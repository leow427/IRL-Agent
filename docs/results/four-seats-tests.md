# Tests with four seats

- **Dates:** 2026-12-27, 2026-12-28 and 2026-12-30. All times are in UTC.
- **Purpose:** the test V-28 of `ARCHITECTURE.md`, and a trial of the rules for several seats (section 4.8) with the real client and the real engine.
- **Result:** V-28 passed. Four people can work at the same time. The trial found four faults, which are corrected in release 0.8.0. The virtual laptops showed two more, which are corrected in release 0.8.1 (PA-512 and PA-513).
- **State of the lab:** unchanged. The service of the lab was not used for these tests, and it still has one seat. After each test the engine received its original configuration again. The hash of the file, the start command, the health of the engine and of the service, and one reply were checked each time.

## Setup

Basalt 0.11.0 with Muse Glimmer 1.5 (30B) on the workstation's RTX 5090, with the settings for four seats of section 7.1: `max-running` 4, `conversation-cache-mib` 16384 and `kv` `int8`.

The endurance test sent its requests directly to the engine. The other two tests used a separate control service on the workstation, with its own port, its own empty database and made-up people, and one client on a Mac for each person.

## Endurance test (V-28)

2026-12-27 16:43 to 2026-12-28 02:44. Four conversations ran at the same time without a break. New ones began throughout.

| | First hour: replies cut at 900 tokens | Nine hours: the client's own limit |
|---|---|---|
| Requests | 1,242 | 8,394 |
| Requests with pictures | 0 | 2,251 |
| Ends of the engine's process | 0 | 0 |
| Failed requests | 0 | 0 |
| Context, median and largest | 98,000 and 280,000 tokens | 187,000 and 415,000 tokens |
| Tokens per second for each person, over all replies | 67 | 87 |
| Tokens per second, median of the replies | 108 | 113 |
| Replies below 40 tokens per second | 11.0% | 2.7% |
| Wait for the first token of a further request, median and 95th percentile | 0.4 s and 13.2 s | 0.6 s and 2.9 s |

The first hour was made to repeat the end of the engine's process that was seen once in the measurement of 2026-12-27. It did not happen again, and its cause is not known.

About 1 in 80 further requests of the nine hours waited longer than 30 seconds, and the longest wait was 211 seconds. This happens while the engine reads another person's long conversation from its beginning. No setting of the engine prevents it.

The speed over all replies, 87 tokens per second, is near the 96 of the first measurement, as V-28 requires.

## Trial with simulated staff

2026-12-28 02:50 to 03:25. Four agents acted as staff members with tasks of their own: a correction and a new function in a Python tool, a page built from a picture, questions and a change in a large code base, and a new command-line tool. A fifth person asked for a seat while all four were taken.

| Person | Replies | Tokens per second | Largest context |
|---|---|---|---|
| A | 159 | 211 | 139,000 |
| B | 118 | 205 | 158,000 |
| C | 77 | 153 | 221,000 |
| D | 153 | 224 | 255,000 |

No reply failed because of the service or the engine. The first token came after 0.3 seconds at the median and 1.6 seconds at the 95th percentile. Four replies ran at the same moment in only 3% of the busy time, with about 135 tokens per second each. The endurance test is therefore the measure for full use.

| Case | What happened |
|---|---|
| A fifth person waits | Only the person who had worked longest received the 15-minute limit. The waiting person's request then ran by itself. The person whose turn ended joined the line again and continued without a loss. |
| A booking starts while every seat is taken | One walk-up turn was warned and ended. The others were not affected. |
| Two requests of one person | The second waited for the first. Nobody else waited. |
| The network fails for 12 seconds during a reply | The reply continued by itself. The engine read the conversation again, which took 18.8 seconds. |
| The client is killed | After it was opened again, the person still had the seat and the conversation. |
| The service is killed with four open turns and three running replies | It was back after about 5 seconds. Every turn was kept, and the three replies were completed. |
| The number of seats is lowered from 4 to 2 | Nobody lost a turn at once. Two people received a time limit. |

### Faults that were found

| Fault | Correction |
|---|---|
| A waiting person could be passed over when a booking ended. | Pull request 31, PA-497 |
| The client asked for permission to use OpenCode's own folder for temporary files. | Pull request 32 |
| The lab's model could start a second agent with `irl run` or `opencode run` in the shell. | Pull request 33, D-65. This is a guard against mistakes: a script can still start one. |
| A person in line was told the start of somebody else's booking as the time of their seat. | Pull request 33, PA-511 |

## Check of the corrections on the real engine

2026-12-28 09:19 to 09:30, with the service and the client built from commit `1ab121b`.

| Check | Result |
|---|---|
| OpenCode's folder for temporary files | No question for a command that starts there, for `cd`, and for writing and reading a file, also when the folder is reached through a link. Another folder outside the project was asked about in each of these ways. |
| `irl run` and `opencode run` by the lab's model | Both were refused with `The lab's model works alone and starts no subagents. Do the work yourself, one step after the other.` Both agents then did the task themselves. No second session was created. |
| The time told in line, four seats | The person in line was told the end of the other person's booking from the first moment. It did not change when the booking started, and the seat was theirs at that time. |
| The time told in line, one seat | Unchanged. The time belongs to the holder who is named. |

## Trial with four virtual laptops

2026-12-30 12:30 to 12:53, with release 0.8.0 as installed on the workstation.

Four virtual machines with Ubuntu 24.04 stood in for laptops, each with one processor core and 1.5 GB of memory. They ran on an Ubuntu server with four cores and 16 GB of memory. Their test service was the program of the installed release, with its own port, its own empty database and made-up people. It was reached through a port forward that also passed through a Mac. The engine had the settings for four seats during the trial.

| Check | Result |
|---|---|
| First installation | Three machines installed the client at the same moment with the documented command, from the lab's real address. Each showed the fingerprint of the release key and then the sign-in. |
| Automatic update on Linux | The fourth machine had release 0.7.1. Its first start of `irl` installed 0.8.0 and opened it. The old files came from a relay on the machine, and the new ones from the lab's real address. |
| Four tasks at the same time | A correction with a new function, a web page, questions and a change in a large code base, and a new command-line tool. The results were checked by hand. All tests that could run passed. The test of the change in the large code base was not run, because Bun was not installed there. |
| Twelve long replies, three for each person without a pause | 135 to 159 tokens per second for each reply. All four ran at the same moment for 205 seconds. |
| All requests | 87 completed. Three were told to wait in line, in the check of one seat. Two were cut by the checks of the network and of the power. The service logged no error. |
| Wait for the first token | 0.2 seconds at the median, 1.2 at the 95th percentile and 2.0 at most. The largest context was 135,000 tokens. |
| A laptop sleeps for 38 seconds during a reply | The reply continued to its end. |
| A laptop loses the network for 16 seconds during a reply | The client said `cannot reach the lab service · retrying`, and then completed the reply by itself. |
| A laptop loses its power during a reply | After the restart, `irl -c` opened the conversation. The seat and the files were kept. The reply that was running was lost, and the next question was answered. |
| One seat, four people | One worked and three waited in the right order. When the first ended the turn, the waiting request of the next person ran by itself. |

One fault was noticed: while OpenCode shows `Finishing startup…` on a slow hard disk, it ignores the Enter key, and the typed text stays in the input. A closer look showed a worse case. For a moment, OpenCode knows only its own free model `Big Pickle`, and an Enter then sends the prompt to that provider. Both are corrected by PA-512 (`ARCHITECTURE.md`, section 9): the client keeps the prompt until the lab's model is there.

The virtual machines and the test service were deleted afterwards, and the engine received its original configuration again.

## Trial with a virtual Windows laptop

2026-12-30 16:30 to 17:40, with release 0.8.0 as installed on the workstation.

One virtual machine with Windows 11 Enterprise (evaluation copy, version 26H2, OpenSSH 9.5, Windows PowerShell 5.1) ran on the same Ubuntu server, on a hard disk. The client ran in Windows Terminal. The installation and the updates used the lab's real address. Everything after the sign-in used a test service from the program of the installed release, with its own port, its own empty database and made-up people.

| Check | Result |
|---|---|
| First installation with the documented command | Passed in about three minutes. No warning from SmartScreen or Defender. `irl` was found in a new terminal. |
| Start of `irl` | About two and a half minutes at the very first start, more than three minutes directly after Windows had started, and 8 to 23 seconds otherwise. The hard disk of the server was the limit. |
| Sign-in, notice and greeting | Passed. |
| Coding task: a PowerShell module with tests and an umlaut in the data | The agent used PowerShell, found and corrected a fault of its own, and all 17 checks of its test passed. |
| The laptop sleeps for 35 seconds during a reply | The reply continued to its end. |
| The laptop loses the network for 19 seconds during a reply | The reply continued to its end. |
| The laptop loses its power during a reply | After the restart, `irl -c` opened the conversation. The reply that was running was lost, and the next question was answered. |
| Automatic update from 0.7.1 to 0.8.0 | Passed. The old files came from a relay on the server, and the new ones from the lab's real address. |
| Ctrl+C during the update | Windows asks `Terminate batch job (Y/N)?`. `N` opened the installed 0.7.1, and the next start installed 0.8.0. |
| `irl run` while somebody else has the machine | **Failed with 0.8.0.** The request waited in line, but the window stayed empty. Corrected, see below. |
| Ctrl+C while `irl run` waits | The person left the line, and the window took commands again after `Y` and after `N`. |
| `irl run "…" > reply.txt` | Only the reply was in the file. |
| Enter before the lab's model is there, with a plugin that delays the start by ten seconds | **Failed with 0.8.0.** The prompt went to `Big Pickle`. The test had blocked all outside addresses, so nothing left the machine. With the correction (PA-512), the prompt went to the lab's model. |

**The empty window of `irl run`.** The plugin wrote its line to the console of its own process. On Windows, OpenCode gives that process a hidden console, so nobody saw the line. A short helper process now writes it in the console of `irl run` (PA-513). In the same virtual machine, the window then showed `IRL · in use by Test Admin until 11:20 AM or later · you're 1st in line`, and after it the reply with correct umlauts. A test for this runs on Windows in the continuous integration.

Both corrections were tested by copying the changed files into the installed client. They reach laptops with release 0.8.1.

## Not tested

- The makerspace network.
- Windows on a real laptop or on an ARM processor, the VS Code extension on Windows, and Windows with an OpenSSH older than 8.1.
- On Windows, an early Enter after a change to another folder. This was tested on macOS only.
- Four long replies at the same time through the control service for longer than a few minutes, or with contexts above 135,000 tokens. The endurance test did not use the service.
