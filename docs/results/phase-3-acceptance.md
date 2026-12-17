# Phase 3 acceptance run

- **Date run:** 2026-12-16
- **Procedure:** `docs/runbooks/phase-3-acceptance.md`, Parts 1 to 9 and 11. Part 10 was replaced by the checks described under "Conduct and deviations", because no second laptop was available.
- **Versions:** repository commit `89c028f`, copied to the workstation as a `git archive` zip (SHA-256 `be33bf8c8a91baaea84c953b1ded3416cf266946909b7d5487bd8f311357bc76`, checked on the workstation). On the Mac: macOS 27.0.1, VS Code 1.146.0, Claude Code 2.1.348, Bun 1.4.5, and the pinned OpenCode v2.5.1 installed by the setup script. On the workstation: Bun 1.4.5 and Basalt 0.7.2 under its scheduled task, serving model ID `qwen3.8-flash-next-iq3_s`.
- **Result:** Passed, with two findings (F-1 and F-2), one observation and the deviations below. A person installs the client, signs in with a one-time code, and works with the lab's model as in plain OpenCode. The busy handling, the cards, the status lines and every screen worked against the real service and model.

## Conduct and deviations

| Deviation | Reason |
|---|---|
| The run was carried out by the agent, as the owner asked. Workstation commands were sent over SSH as PowerShell scripts on standard input. The Mac's windows were 80 by 30 terminal windows in a separate `tmux` server, started with a minimal environment. | The owner delegated the run, as for Phases 1 and 2. |
| The service ran in the background, started through WMI, with its output in a log file in the test data folder. Its configuration pointed at the existing service key file, which equals the key Basalt reads. | Each SSH call is a new session. |
| Step 4: the first setup run declined the VS Code extension, because the agent's input sent `yy`. The setup was run a second time and the extension was installed. | A typing slip by the agent. The setup treated the answer correctly. |
| Step 17: the plugin was a minimal local plugin in a Git repository, added with `irl plugin add git+file://...`, not a package from npm. | The agent did not choose a third-party package to run on the owner's laptop. |
| Step 25: the reply was cut with `turn.handover_grace_seconds` lowered to 15 in the test database, and sent 12 s before the end of the turn. The setting was restored afterwards. | The lab's model writes 5,000 words in about 54 s, so the runbook's story ends before a one-minute turn and its 60 s grace are over. |
| Step 31: a slip of the agent's input sent the word `IRL` to Muse Ember 1.1 Free, with the test conversation, before the model list had opened. The conversation held only test content. | The runbook asks that nothing be sent to the other model. |
| Step 37: VS Code ran with a separate profile and extensions folder, as an extension test host. The extension's three commands were run through the VS Code API, the client's input was sent with `Terminal.sendText`, and pictures were taken through the window's debugging port. The key presses themselves were not tried. | The owner's own VS Code profile was left untouched, and the agent did not press keys in VS Code. |
| Step 41: no second laptop. The local server was probed on the Mac's own Wi-Fi address, and from the workstation over Tailscale. | No second device on the same network was available. |

## Parts 1 and 2: The test service, installation and sign-in

| Step | Result |
|---|---|
| Before the run | The workstation ran Basalt with the model loaded and no service. `bun test` on the workstation: 1474 pass, 25 skip, 0 fail, 1499 tests. The install left `bun.lock` unchanged. The Mac had no `~/.irl-agent` folder and no IRL extension. |
| 1 | The engine API key file was `already present, left unchanged`. `Created admin account 1.` and a one-time code. Both test folders granted access to `NT AUTHORITY\SYSTEM` and `BUILTIN\Administrators` only. |
| 2 | `scheduler.recovered` with all four counts 0, `service.started` on `127.0.0.1` port 8787, and `retention.ran`. |
| 3 | SSH port forward. `{"status":"ok"}`. |
| 4 | The setup downloaded and checked OpenCode and ended with the PATH line. `opencode v2.5.1` and `irl.irl-agent@0.3.0`. |
| 5 | The sign-in dialog opened by itself, with the status line `IRL · not signed in · select the IRL model to sign in` behind it. With the code: `Hello, Person A`, the welcome dialog with the notice and the rules, then `IRL · free · nothing booked`. |
| 6 | The Right arrow showed `Hello again, Person A` at once. No sign-in and no welcome dialog. |
| 7 | `ready`, and `IRL · yours · nobody waiting`. After the answer, the project question opened with `Not an IRL project` only. |
| 8 | The status line stayed on the last row through the count to 100 and three more messages. |

## Part 3: Everyday use

| Step | Result |
|---|---|
| 9 | `"display_name":"Person A"` and `"role":"admin"`. |
| 10 | `Greenhouse · active`. The palette command offered `Greenhouse`. `/records` listed it under `By project`. |
| 11 | `✓ remember` with the note, and the memory message once. `/memory`: the note. Editing, turning memory off and on again worked as described. |
| 12 | `Your profile is saved. Your agent receives it from now on.` The first attempt saved an unchanged profile, because the agent pressed `e` before the profile had loaded, so the key was ignored, and the `e` of the typed text opened the editor. Repeated at a normal pace, it saved the text. |
| 13 | After the answer, `Your profile has changed`, `Changed by an admin`, the old line with `-`, the new line with `+`, and `Not now` selected. After `Use the new profile`, the model answered with the new text. A text that the question had already offered in this client run was not offered again, as PA-114 states. |
| 14 | `TEAL`, with no file read. |
| 15 | `Permission required` with `Edit .opencode/note.txt`. After `Reject`, the file did not exist. |
| 16 | No question for `irl models`. For `irl`, the plugins folder and the question. After `n`, the shell prompt returned. |
| 17 | `MCP server "demo" added`, and the plugin `installed and added`. A personal setting was added by hand, and the file's sum was the same after a second setup. `/mcps` showed `demo` as `Failed`. `/plugins` showed `irl.tui`, `irl` and the test plugin. |

## Part 4: Every command at 80 columns

| Step | Result |
|---|---|
| 18 | Five lines with the new values. |
| 19 | Every screen fitted 80 columns, kept the status line on the last row, and returned on Escape. `/book` booked and cancelled with the expected texts, with `Keep it` selected in the cancel question. `/calendar` moved by week and showed `Nothing is booked in this hour.` `/queue`, `/release` (twice), `/extend`, `/devices`, `/profile`, `/memory`, `/notice` and `/admin` showed the expected texts. `/records` saved `irl-usage-2026-12-16.json`, readable by its owner only. |

## Part 5: Two people

| Step | Result |
|---|---|
| 20 | `"id":2`, `"role":"staff"`. |
| 21 | The last line named the second folder. The first folder's configuration was unchanged. |
| 22 | `Hello, Person B`, the welcome dialog and `IRL · in use by Person A`. `/admin`: `Only admins can open the admin screens.` |
| 23 | Person B's message waited with no question over it: `IRL · in use until <time> or later · you're 1st in line`, and Person A's line counted down from 1:00. At the end of the minute Person B's message was answered without a key press, and the project question followed. Person A's card `Your turn has ended` and the paused status line appeared when the shell command ended. After `Rejoin the queue` and Person B's release, Person A's agent finished by itself. `irl run` printed the waiting line, worked when the minute ended, then printed `Error: Your turn ended. Run the command again to wait for the machine.` and `exit 1`, and Person A's message was answered. |
| 24 | `1. Person B (you)`. The offer card, `IRL · yours to start · 2:01 left to claim` and `IRL · offered to Person A` on the other side. `Start now` gave `IRL · yours · nobody waiting`. |
| 25 | Both windows read `IRL · changing hands · ready in <s> s`. A reply that ended within the grace handed over at once. A reply still running at the end was cut: the card `Your turn has ended`, and after `Cancel the request` the part that had arrived, then `Error: Your turn ended before this reply finished.`, then `Error: Cancelled while waiting for the machine.` |
| 26 | `IRL · yours until <time> · booked next` in Person A's window. At the start, Person B's card `Your booking has started` with `5:00`, and `IRL · reserved for Person B until <time>` in Person A's window. `I'm here` gave `IRL · yours, booked until <time>`. The release question added `The rest of your booking is freed.` The warning message was wrong (F-1). |
| 27 | Person A already held the machine when the booking started, so the booking began without `I'm here`, with `IRL · yours, booked until <time>`. `/extend` gave `Your booking now ends at <time>.` The still-there card came after 1 minute, with `Your booking is released in 6 minutes.` and closed on `I'm still here`. It returned a minute after a message, and `Release it now` freed the machine. |

## Parts 6 and 7: The other status lines, a new device, the network and updates

| Step | Result |
|---|---|
| 28 | `IRL · maintenance` in both windows, then `IRL · free · nothing booked`. |
| 29 | `IRL · cannot reach the lab service · retrying` once the forward stopped, and the previous line about 3 s after it started again, without a restart. |
| 30 | `IRL · model is loading or down · timers paused`. Basalt loaded the model in about 3 minutes 40 seconds, and both windows returned to their previous line. `keyless: 401` afterwards. |
| 31 | `IRL · not in use · muse-ember-1.1-free has its own terms`. See the deviation above. |
| 32 | `IRL · not started by the irl command`. |
| 33 | The status line under the sign-in dialog was as expected. `Hello again, Person B` with no welcome dialog. The proxy printed `github.com` (3 connections), `raw.githubusercontent.com` and `release-assets.githubusercontent.com`, and `lsof` printed nothing (V-17). |
| 34 | The card `A new device was added to your account` in Person B's other window, with `Open /devices` selected. After `Remove`, the third client read `IRL · not signed in · select the IRL model to sign in`. With the code on, a sign-in without a code gave `Enrollment failed. Check the student ID, and enter a one-time code if your account requires one.`, and with the code `Hello again, Person B`. |
| 35 | `IRL Agent 0.4.0 is available. Run the installer again to update.` After the minimum version, `IRL Agent needs an update`, `Run the installer again to update. The lab's model is paused until then.` and `IRL · update needed · run the installer again`. With both settings back to `null`, the client worked again. |

## Parts 8 and 9: Two windows, VS Code, a personal subscription and traces

| Step | Result |
|---|---|
| 36 | Removing the current device warned that signing in again needs a code. With two windows on the sign-in dialog, signing in on one closed the dialog on the other. `/memory` in each window listed both notes. |
| 37 | The extension opened a terminal named `IRL Agent` beside the file, which ran the client with `Hello again, Person A` and the status line. `Add file path` put `@AGENTS.md` into the prompt. `/queue`, the offer card and the second client in a new tab looked as in the terminal. A second `Open IRL Agent` focused the existing terminal. `/calendar` was unreadable in the side pane (F-2). |
| 38 | `Connected Claude Agent`. The list read `No items available` at first, and listed the Claude models when it was opened again and after a restart, so PA-73's fallback is not needed. Offered: Sonnet 5.5, Fable 5.1, Haiku 4.5, Haiku 5.5, Sonnet 5, Fable 5, Opus 4.8, Opus 4.7, Opus 4.6 and Sonnet 4.6, among others. Haiku 4.5 answered `The code word of this project is TEAL.`, and the status line read `IRL · not in use · claude-haiku-4-5-20251001 has its own terms`. |
| 39 | Both paths existed in each of the three folders. No student ID was listed. After `-- key`, only `data/irl/state.json`, and the count was `1` three times. The service's log held 358 lines, with no error, no student ID and no prompt text. |
| 41 | The client listened on `127.0.0.1` only. The local check gave `401`. A connection to the Mac's own Wi-Fi address on that port was refused at once. A connection from the workstation timed out, which the tailnet's rules may also cause, so it adds nothing. The refusal on the Wi-Fi address shows the binding, but a probe from a second laptop is still to do. |

## Step 40: Compatibility checklist (D-17)

| Item | Steps | Result |
|---|---|---|
| Sign-in and greeting | 5, 6, 22, 36 | Passed |
| Busy handling | 23 to 26 | Passed |
| Status line | 5, 8, 22 to 35 | Passed |
| Cards | 23, 24, 26, 27, 34 | Passed, with F-1 |
| Screens | 10 to 13, 19 | Passed |
| VS Code extension | 4, 37 | Passed, with F-2 |

## Part 11: Clean up

| Step | Result |
|---|---|
| 42 | The test service was stopped, and its two test folders were deleted after their contents were listed. The real service folders and the service key file were unchanged, and Basalt ran with the model loaded. On the Mac, both test folders were deleted and the extension was uninstalled, and the list of VS Code extensions matched the one taken before the run. The owner's own OpenCode and Claude Code installations were not used. The repository copy and its zip remain on the workstation, as after the earlier runs. |

## Findings

**F-1. A booking made less than five minutes before its start is announced as maintenance.** Severity: low. The person who holds the machine sees `Maintenance starts at <time>. Your turn ends in <n> minutes.` instead of `A booking starts at <time>.` The time and the minutes are right. The service sends the S-12 warning just before the status that names the new booking. The client words the message from the status it already has (`plugin/src/core/notify.ts`), which has no booking yet. The one-minute warning, sent later, read correctly. Fixed on 2026-12-17: the service now states in the warning whether a booking or maintenance starts, and the client words the message from that. Checked on the workstation the same day, with a test service on commit `d428a51`: a booking made 4 minutes 40 seconds before its start gave the holder `A booking starts at <time>. Your turn ends in 5 minutes.` and `IRL · yours until <time> · booked next`.

**F-2. `/calendar` is unreadable in VS Code's side pane.** Severity: low. The extension opens the client beside the editor, where the terminal is about 50 columns wide. The calendar's week grid needs 80 columns, so its rows wrap into each other. The other screens wrap their text and stay readable. Fixed on 2026-12-17: a screen narrower than the grid shows as many days as fit, around the selected day, and wraps the title, legend and keys. Checked the same day at 50 columns against the test service: four days, the full time zone and whole legend items, and with the selection moved to the last day, the four days up to it. At 80 columns the screen was unchanged.

**Observation.** When the client quits, OpenCode prints `Continue  opencode -s <session>`. A person who has only the `irl` command cannot run that line as printed. OpenCode prints this line itself, and it is not changed here, because OpenCode is not patched (D-08). The `irl` command passes its arguments on to OpenCode, so `irl -s <session>` resumes the conversation.

**Observation, setup.** `setup init` told the operator to copy the engine key into the key file that Basalt reads and to restart Basalt, even when the key file was already present and unchanged. A person following it would restart Basalt for nothing. Fixed on 2026-12-17: the hint appears only when the key file is new, and otherwise a line states that Basalt must already read that key.

## Follow-ups

1. Part 10, Step 41, from a second laptop on the same Wi-Fi.
2. The key presses of Step 37 in the owner's own VS Code: Cmd+Escape, Cmd+Option+K and Cmd+Shift+Escape.
