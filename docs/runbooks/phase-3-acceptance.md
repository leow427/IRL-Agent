# Phase 3 acceptance runbook

- **Status:** Run on 2026-12-16 and passed (`docs/results/phase-3-acceptance.md`). Part 10 is open, because no second laptop was available. The texts of Steps 23, 33 and 34 changed after the run, and Step 23a was added. These four are still to be checked (`docs/plans/review-fixes.md`).
- **Purpose:** Show the Phase 3 result from ARCHITECTURE.md section 19 on a real laptop, with the real service and model: a person installs the client, signs in, and works with the lab's model as in plain OpenCode.
- **References:** S-nn, D-nn, V-nn and section numbers refer to ARCHITECTURE.md. PA-nn refers to `docs/plans/phase-3-client.md`. "Phase 1 runbook" and "Phase 2 runbook" are the other acceptance runbooks in this folder.
- **Pass:** Phase 3 is complete when every step gives its expected result. Any step that does not becomes a follow-up task.

## How to use this runbook

The client runs on the owner's Mac, and the service runs on the workstation. One person can run everything up to Part 9: a second client folder on the same Mac stands in for a second person. Part 10 needs a second laptop and can be run later.

- **Test accounts.** The run uses a test service with an empty database. Person A is an admin with student ID `0000000`, and Person B is staff with student ID `0000001`. Neither ID belongs to a person, so both may be typed in commands.
- **Windows on the Mac.** Terminal windows running zsh, each set to 80 columns and 30 rows.

  | Name | Used for |
  |---|---|
  | **Window T** | The port forward, left open |
  | **Window M** | Commands, with `irl_admin` from Step 9 |
  | **Window A** | Person A's client |
  | **Window B** | Person B's client, from Step 22 |
  | **Window C** | A second device of Person B, from Step 33 |

- **Windows on the workstation.** Window A and Window S of the Phase 1 runbook, named **workstation Window A** and **workstation Window S** here.
- **Device keys.** A device key is never shown or typed. The commands read it from `state.json`.
- **Recording.** Record each step's result under its number in `docs/results/phase-3-acceptance.md` (see "Results"). A step that asks for more says so after "Record".
- **Times on screen** are in the lab's zone, not in the Mac's.

### Values to record

Keep these in the owner's private notes, not in the repository.

| Placeholder | Meaning |
|---|---|
| `<repo-dir>`, `<data-dir>`, `<secrets-dir>` | On the workstation, as in the Phase 1 runbook. Use new test folders for the last two, not those of a real setup |
| `<service-key-file>` | The key file on the workstation that holds the key Basalt reads |
| `<mac-repo-dir>` | The repository copy on the Mac, at the same commit |
| `<ssh-target>` | The workstation's account and name for SSH |
| `<lan-address>` | The Mac's address on the Wi-Fi, for Part 10 only |

## Prerequisites

| Item | Expected |
|---|---|
| Phases 1 and 2 | Both acceptance runbooks have passed |
| Workstation | The Phase 3 commit is in `<repo-dir>` (Phase 2 runbook, Step 1). Basalt runs with its model loaded (Phase 1 runbook, Step 9). No other copy of the service runs. For the Windows service `irl-agent`, follow "A repeat run beside the installed service" in the Phase 1 runbook. If one was stopped for this run, note it for Step 42 |
| Mac | Bun, VS Code with its `code` command, and `claude`, signed in with the owner's own subscription |
| Client folder | `ls ~/.irl-agent` reports `No such file or directory`. If the folder exists, move it aside with `mv ~/.irl-agent ~/.irl-agent-before`, and note it for Step 42 |

## Part 1: Start the test service and reach it

**Step 1. Create the test service.** Workstation Window A. Run `$repo = "<repo-dir>"`, then Phase 1 runbook Step 4 with the test folders, and set `engine.api_key_file` to `<service-key-file>`. Then run:

```powershell
Set-Location "$repo\service"; bun run setup init --config $cfg; "0000000" | bun run setup create-admin --config $cfg --name "Person A"
```

Expected: the engine API key file is `already present, left unchanged`. Then `Created admin account 1.` and a one-time code, valid for 10 minutes. Step 5 uses the code. `bun run setup issue-code --config $cfg --user 1` prints a new one if it expires.

**Step 2. Start the service.** Workstation Window S. Run Phase 1 runbook Step 10. Expected: a line with `"event":"service.started"`, `"host":"127.0.0.1"` and `"port":8787`.

**Step 3. Forward the port.** Window T. If SSH is not available, use RustDesk's TCP tunneling from local port 8787 to `127.0.0.1` port 8787.

```sh
ssh -N -L 8787:127.0.0.1:8787 <ssh-target>
```

Then in Window M:

```sh
curl -s http://127.0.0.1:8787/healthz
```

Expected: `{"status":"ok"}`. Record which of the two forwards was used.

## Part 2: Install and sign in

**Step 4. Install the client.** Window M.

```sh
cd <mac-repo-dir> && bun install --frozen-lockfile && bun client/src/setup.ts --service http://127.0.0.1:8787 --vscode
```

Answer `y` to `Install the IRL Agent extension into VS Code? [y/N]`. A question about Claude Code appears only when `claude` is missing.

Expected: the last line is `Add <home>/.irl-agent/bin to your PATH, then run irl.` No line says that VS Code did not install the extension. Then run:

```sh
export PATH="$HOME/.irl-agent/bin:$PATH"; irl --version; code --list-extensions --show-versions | grep irl
```

Expected: `opencode v2.5.1` and `irl.irl-agent@<version>`, with the `irl_version` of `client/pin.json` (V-21, first half).

**Step 5. Sign in.** Window A.

```sh
export PATH="$HOME/.irl-agent/bin:$PATH"; mkdir -p ~/irl-acceptance/project && cd ~/irl-acceptance/project && git init -q && irl
```

Expected: the sign-in dialog opens by itself, with `Enter student ID for IRL Agent` and `One-time code, if your account needs one (Enter to skip)`. Type `0000000`, press Enter, type the code and press Enter.

Expected: `Hello, Person A` is typed out at the bottom. The dialog `Welcome to IRL Agent` shows the notice and the usage rules, with the button `OK`. After Enter, the last row reads `IRL · free · nothing booked`.

**Step 6. Finish the greeting with a key.** Window A. Quit with Ctrl+C, run `irl` again, and press the Right arrow as soon as `Hello again` starts to appear. Expected: the full `Hello again, Person A` shows at once. No sign-in and no welcome dialog appear.

**Step 7. Send the first message and choose the project.** Window A. Send `Reply with the single word ready.`

Expected: the greeting disappears, the model answers, and the status line reads `IRL · yours · nobody waiting`. After the answer, while the composer is empty, the question `Which IRL project is this folder for?` opens with `Not an IRL project` as its only choice, because no project exists yet. Press Escape.

**Step 8. Hold a long conversation.** Window A. Ask for `Count from 1 to 100, one number per line.`, then send three more short messages. Expected: the status line stays on the last row throughout.

## Part 3: Everyday use

**Step 9. Prepare the admin command.** Window M. Paste the whole block. It reads the device key from Person A's `state.json` and keeps it out of every command line.

```sh
irl_admin() { curl -sS -X "$1" "http://127.0.0.1:8787$2" -H @<(printf 'Authorization: Bearer %s' "$(plutil -extract device raw "$HOME/.irl-agent/data/irl/state.json")") -H 'Content-Type: application/json' ${3:+-d "$3"}; echo; }
irl_admin GET /api/client/me
```

Expected: JSON with `"display_name":"Person A"` and `"role":"admin"`.

**Step 10. Add a project and use it.** Window A.

1. Type `/admin`. Expected: `Admin screens`, with `> Projects`. Press Enter, then `a`, type `Greenhouse` and press Enter. Expected: `> Greenhouse · active`. Press Escape twice.
2. Press Ctrl+P and choose `IRL: Change this folder's project`. Expected: the project question, now with `Greenhouse`. Choose it.
3. Send a message, then type `/records`. Expected: `Greenhouse` under `By project`.

**Step 11. Save a note.** Window A. Send `Remember that I like short answers.`

Expected: an entry that starts with `✓ remember` and shows the note, and once the message `IRL Agent keeps notes about how you work, on this laptop only. Admins can't see them. /memory to view, edit or turn off.` Type `/memory`. Expected: `Memory · private to this laptop · admins can't see it`, with the note. Press `e`, change the note and press Enter. Expected: the changed note. Press `o`. Expected: `Memory is off. Your agent does not save notes or receive them.` Press `o` again and Escape.

**Step 12. Edit the profile.** Window A. Type `/profile`, press `e`, type `Person A works on the greenhouse robot.` and press Ctrl+S. Expected: `Your profile is saved. Your agent receives it from now on.`

**Step 13. Accept a change by an admin.** Window M:

```sh
irl_admin PUT /api/admin/users/1/profile '{"body":"Person A works on the web page."}'
```

In Window A, type `/new` and send a message. Expected: after the answer, while the composer is empty, `Your profile has changed`, the old line with `-`, the new line with `+`, and the buttons `Use the new profile` and `Not now`, with `Not now` selected. Choose `Use the new profile`. Then ask `What do I work on?` Expected: an answer that names the web page.

**Step 14. Load a project's `AGENTS.md`.** Window M:

```sh
echo "The code word of this project is TEAL." > ~/irl-acceptance/project/AGENTS.md
```

In Window A, ask `What is the code word of this project? Do not read any file.` Expected: `TEAL`, with no file read.

**Step 15. Ask before an edit inside `.opencode/`.** Window A. Send `Create the file .opencode/note.txt with the word hello.` Expected: `Permission required` with `Edit .opencode/note.txt`. Choose `Reject`. The file does not exist.

**Step 16. Ask about a repository's plugins.** Window M.

```sh
mkdir -p ~/irl-acceptance/plugged/.opencode/plugins/demo && cd ~/irl-acceptance/plugged && git init -q && irl models > /dev/null && irl
```

Expected: no question for `irl models`. For `irl`, the path of the plugins folder and `This folder holds OpenCode plugins that would run with your rights. Start IRL Agent anyway? [y/N]`. Answer `n`. Expected: the shell prompt returns and the client does not open.

**Step 17. Add personal settings and keep them.** Window M. Choose an npm package that is a trusted OpenCode plugin for `<plugin>`.

```sh
irl mcp add demo -- /usr/bin/true && irl plugin add <plugin> && cat ~/.irl-agent/config/opencode.json && shasum ~/.irl-agent/config/opencode.json
```

Expected: `MCP server "demo" added to` and the path of `opencode.json`, and a file that names the server and the plugin. Add one personal setting to the file by hand, as `docs/runbooks/client-settings.md` describes, and run the `shasum` command again. Quit Window A's client, run the setup of Step 4 a second time, and run `shasum` once more. Expected: the same sum as before the second setup.

Start `irl` in Window A. Expected: no sign-in. `/mcps` lists `demo`, marked `Failed` because `/usr/bin/true` is not an MCP server, and `/plugins` lists `irl` and the added plugin. `irl mcp list` and `irl plugin list` show neither in this version, which is known. Remove the `demo` entry and the plugin from `opencode.json`, and start the client again.

## Part 4: Every command at 80 columns

**Step 18. Allow short bookings.** Window M. These settings belong to the test database and need no restoring.

```sh
for s in "booking.lead_minutes 0" "booking.step_minutes 5" "booking.quiet_release_minutes 7" "booking.still_there_lead_minutes 6" "walk_up.queue_turn_minutes 1"; do irl_admin PUT /api/admin/settings/${s% *} "{\"value\":${s#* }}" | grep -o "\"${s% *}\":[^,}]*"; done
```

Expected: five lines, each with the new value.

**Step 19. Open each screen.** Window A, 80 columns wide. Send a short message first, so that Person A holds the machine. For every command, check that no line is cut or wrapped badly, that the last row is the status line, and that Escape returns to the conversation.

| Command | Expected |
|---|---|
| `/book` | `Your bookings · times in the lab's zone, <zone>`. With no booking, `Book which day?` opens at once. Choose today, a start at least 10 minutes ahead, an end, and `Greenhouse`. `Book the machine` states how much of the day's allowance it uses. Choose `Book`. Then `Booked: <when>.` Press `c` and confirm in `Cancel this booking?`. Then `Your booking is cancelled.` |
| `/browser` | `The booking page is not set up yet. Use /book here.` The test service has no booking page |
| `/calendar` | `Week from <day> · times in the lab's zone, <zone>`. The arrows move the selection, `[` and `]` change the week, and Enter on a free hour shows `Nothing is booked in this hour.` |
| `/queue` | `You hold the machine.`, `Nobody is waiting.` and `Nothing is booked next.` |
| `/release` | `End your turn now?`, with `Keep it` selected. Choose `End my turn`. The status line reads `IRL · free · nothing booked`. A second `/release` shows `You do not hold the machine.` |
| `/extend` | `You have no booking running to extend.` Step 27 extends a booking |
| `/records` | `Your records · times in the lab's zone, <zone>`. Scroll to the end and press `s`. `Save your records in which folder?` opens. Accept the folder and choose `Save`. Then `Your records are saved to <path>.` The file is `irl-usage-<date>.json` |
| `/devices` | `Your devices · times in the lab's zone, <zone>`, `One-time code for new devices: on, always for admin accounts`, and this Mac, marked `this device` |
| `/profile` | `Your profile`, `This is the profile your agent receives.` |
| `/memory` | The note of Step 11 |
| `/notice` | `The notice and the usage rules` |
| `/admin` | `Admin screens` |

Record a screenshot of any screen that looks wrong.

## Part 5: Two people

**Step 20. Create Person B.** Window M.

```sh
irl_admin POST /api/admin/users '{"display_name":"Person B","student_id":"0000001","role":"staff"}'
```

Expected: `"id":2` and `"role":"staff"`.

**Step 21. Install Person B's client.** Window M.

```sh
cd <mac-repo-dir> && bun client/src/setup.ts --service http://127.0.0.1:8787 --home ~/irl-acceptance/b
```

Expected: the last line names `irl-acceptance/b/bin`. Step 17's check of `~/.irl-agent` still holds: the second folder leaves the first untouched.

**Step 22. Sign in as Person B without a code.** In Window A, send a short message first. Window B:

```sh
cd ~/irl-acceptance/project && ~/irl-acceptance/b/bin/irl
```

Type `0000001` and press Enter twice. Expected: `Hello, Person B`, the welcome dialog, and `IRL · in use by Person A`. Type `/admin`. Expected: `Only admins can open the admin screens.`

**Step 23. Wait, take over and rejoin.**

1. Window A: send `Run the shell command sleep 90, then tell me that it is done.` Up to release 0.6.1, choose `Allow once`. Later releases run it without a question.
2. Window B: send `Reply with the single word ready.` Expected: the message waits with no question over it, and the status line reads `IRL · in use until <time> or later · you're 1st in line`. Window A reads `IRL · yours · 1 person waiting, <m:ss> left`.
3. Expected when the minute ends: Window B's message is answered without a key press, and Window B reads `IRL · yours · nobody waiting`. The project question then opens in Window B. Press Escape.
4. Expected when the shell command ends: Window A shows the card `Your turn has ended`, `Your agent paused. Its next request is waiting.` and `It resumes once the machine is free for 5 minutes.`, and the status line `IRL · paused · your turn ended · press Enter to rejoin`.
5. Window A: press Enter for `Rejoin the queue`. Expected: `you're 1st in line`. Window B: `/release`, then `End my turn`. Expected: Window A's agent finishes its answer by itself.
6. Window M, as Person B without the full client:

   ```sh
   cd ~/irl-acceptance/project && ~/irl-acceptance/b/bin/irl run --auto 'Run the shell command sleep 90, then tell me that it is done.'; echo "exit $?"
   ```

   Expected: one line, `IRL · in use by Person A until <time> or later · you're 1st in line`. When the minute ends, the command starts to work. Window A: send a short message at once. Expected when the shell command ends: `Error: Your turn ended. Run the command again to wait for the machine.` and `exit 1`. Window A's message is answered.

**Step 23a. Let a paused agent resume by itself.** Nobody may join the queue or send a message during the wait, because each starts the 5 minutes again.

1. Window A: send `Run the shell command sleep 90, then tell me that it is done.` Up to release 0.6.1, choose `Allow once`. Later releases run it without a question. Window B: send a short message at once. Expected: Window B's message is answered when Window A's turn ends, and Window A then shows the card `Your turn has ended`.
2. Window B: `/release`, then `End my turn`. Note the time. Expected: Window B reads `IRL · free · nothing booked`, and Window A keeps its card.
3. Press nothing in either window. Expected 5 minutes after the release: the card closes, Window A's agent finishes its answer, and Window A reads `IRL · yours · nobody waiting`.

**Step 24. Take an offer.**

1. Window B: type `/queue` and press `j`. Expected: `1. Person B (you)` under `Waiting:`.
2. Window A: `/release`, then `End my turn`, before the minute ends. Expected in Window B: the card `The machine is yours to start`, `Start within <m:ss> or it passes to the next person.`, and `IRL · yours to start · <m:ss> left to claim`. Expected in Window A: `IRL · offered to Person B`.
3. Window B: press Enter for `Start now`. Expected: `IRL · yours · nobody waiting`.

**Step 25. Cut a long reply at the end of a turn.** Window B: send `Write a very long story about a robot, at least 5,000 words.` Window A: send a short message at once. The lab's model writes such a story in about a minute or less. To see a reply cut, run `irl_admin PUT /api/admin/settings/turn.handover_grace_seconds '{"value":15}'` in Window M first, send the story when Window A's line shows about 10 s left, and set the value back to `60` afterwards. Expected when the minute ends while the reply still runs: both windows read `IRL · changing hands · ready in <s> s`, counting down from 60. Expected at zero, or earlier if the reply ends: Window A's message is answered. If the reply was cut, Window B shows `Your turn has ended`. Choose `Cancel the request`. Expected: the part of the story that arrived stays, followed by `Error: Your turn ended before this reply finished.` Then `/release` in Window A.

**Step 26. Start a booking while another person works.** Window B: `/book`, today, the next start that is at least 2 minutes ahead, the first end offered, `No project`, `Book`. Window A: send a short message.

1. Expected in Window A: `IRL · yours until <time> · booked next`, and the message `A booking starts at <time>. Your turn ends in <n> minutes.`
2. Expected at the start, in Window B: the card `Your booking has started`, `Send a prompt or press I'm here within <m:ss>.`, and `IRL · your booking is ready · <m:ss> left to start`. Expected in Window A: `IRL · reserved for Person B until <time>`.
3. Window B: press Enter for `I'm here`. Expected: `IRL · yours, booked until <time>`. Then `/release`. Expected: the question adds `The rest of your booking is freed.` Choose `End my turn`.

**Step 27. Extend a booking and let it go quiet.** Window A: `/book`, today, the next start, an end 15 minutes later, `No project`, `Book`. Press Enter for `I'm here` when the booking starts.

1. Type `/extend` and choose the first time. Expected: `Your booking now ends at <time>.`
2. Press nothing for a minute. Expected: the card `Are you still there?`, `No prompts for 1 minute.`, `Your booking is released in 6 minutes.` Press Enter for `I'm still here`. The card closes.
3. Send a short message, then press nothing for a minute. Expected: the card returns. Choose `Release it now`. Expected: `IRL · free · nothing booked`.

## Part 6: The other status lines

**Step 28. Maintenance.** Window M: `irl_admin PUT /api/admin/maintenance/mode '{"on":true}'`. Expected in Window A: `IRL · maintenance`. Run it again with `false`. Expected: `IRL · free · nothing booked`.

**Step 29. No connection.** Stop the port forward in Window T. Expected in Window A: `IRL · cannot reach the lab service · retrying`. Start it again. Expected: the previous status line returns without a restart of the client.

**Step 30. No model.** Workstation Window A: restart Basalt with Phase 1 runbook Step 8. Expected in Window A: `IRL · model is loading or down · timers paused` while the model loads, and the previous line once Phase 1 runbook Step 9 shows `loaded : True`.

**Step 31. Another model.** Window A: `/models`, and choose any model under `Free`, with any effort level if a list opens. Send nothing to it. Expected: `IRL · not in use · <model> has its own terms`. Choose `IRL model` again.

**Step 32. Started without `irl`.** Window M. The variables keep this start out of a personal OpenCode installation.

```sh
H=~/irl-acceptance/b; cd ~/irl-acceptance/project && OPENCODE_CONFIG_DIR=$H/config XDG_DATA_HOME=$H/data XDG_STATE_HOME=$H/state XDG_CACHE_HOME=$H/cache OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_MODELS_FETCH=1 $H/opencode/2.5.1/opencode --standalone
```

Expected: `IRL · not started by the irl command`. Quit with Ctrl+C.

The steps above and the list below cover the status line table (PA-76). `IRL · connecting to the lab service` shows only for a moment at a start: record it if seen. `IRL · not signed in · send a message to sign in` is behind the sign-in dialog in Step 33. `IRL · update needed · run irl-update` is in Step 35.

## Part 7: A new device, the network and updates

**Step 33. Start a fresh client through a logging proxy (V-17).** Window M: install a third client, then start the proxy, which prints the host of each connection and passes the traffic on.

```sh
cd <mac-repo-dir> && bun client/src/setup.ts --service http://127.0.0.1:8787 --home ~/irl-acceptance/c
bun -e 'import { createServer, connect } from "node:net"; createServer((c) => c.once("data", (d) => { const m = /^CONNECT ([^ :]+):(\d+)/.exec(String(d)); console.log(String(d).split("\r\n")[0]); if (!m) return void c.end(); const up = connect(+m[2], m[1], () => { c.write("HTTP/1.1 200 OK\r\n\r\n"); c.pipe(up); up.pipe(c); }); up.on("error", () => c.destroy()); c.on("error", () => up.destroy()); })).listen(8899, "127.0.0.1")'
```

Window C:

```sh
cd ~/irl-acceptance/project && HTTPS_PROXY=http://127.0.0.1:8899 HTTP_PROXY=http://127.0.0.1:8899 ~/irl-acceptance/c/bin/irl
```

Expected: the status line under the sign-in dialog reads `IRL · not signed in · send a message to sign in`. Type `0000001` and press Enter twice. Expected: `Hello again, Person B`, then the dialog `What IRL Agent records` in place of the welcome dialog, because this is Person B's second device. Press Enter for `OK`.

Send `Show a short Python function and the same function in Rust.` While it runs, list the client's connections in another terminal window:

```sh
lsof -nP -a -p "$(pgrep -f irl-acceptance/c/opencode | paste -sd, -)" -iTCP | grep -v 'COMMAND\|127.0.0.1:.*127.0.0.1\|LISTEN'
```

Expected: the proxy prints no host but `github.com`, `release-assets.githubusercontent.com` and `raw.githubusercontent.com`, which serve the syntax-highlighting parsers, and `lsof` prints nothing. Record every host. Stop the proxy with Ctrl+C.

**Step 34. See the new-device card.** Window B. Expected: the card `A new device was added to your account`, with the Mac's name, `If it was not you, remove it with /devices.`, and `Open /devices` selected. Press Enter. Select the newer device, press `d` and choose `Remove`. Expected: the list holds one device, and Window C reads `IRL · not signed in · send a message to sign in`.

Press `c` in `/devices`. Expected: `One-time code for new devices: on`. Press `g`. Expected: `Code <code>, valid until <time>. Enter it on the new laptop.` Sign in again in Window C with `0000001` and no code. Expected: `Enrollment failed. Check the student ID, and enter a one-time code if your account requires one.` Sign in with the code. Expected: `Hello again, Person B`.

**Step 35. Ask for an update.** The version must be above the client's own, so the step uses `99.0.0`. Window M: `irl_admin PUT /api/admin/settings/client.recommended_version '{"value":"99.0.0"}'`. Start Window C's client again, without the proxy. Expected: `IRL Agent 99.0.0 is available. Run irl-update to update.`

Window M: `irl_admin PUT /api/admin/settings/client.min_version '{"value":"99.0.0"}'`. Send a message in Window C. Expected: the dialog `IRL Agent needs an update`, and `IRL · update needed · run irl-update`.

Set both settings back with `{"value":null}` and start the client in Window C again. Expected: the client works again. Quit it.

## Part 8: Two windows, VS Code and a personal subscription

**Step 36. Use two windows at once.** Window B: remove this device with `/devices`, `d` and `Remove`, and quit. Start `~/irl-acceptance/b/bin/irl` in Window B and in Window C. Both show the sign-in dialog. In Window M, run `irl_admin POST /api/admin/users/2/codes` and sign in with the code in Window B only. Expected: Window C's dialog closes and its status line matches Window B's, without a sign-in there.

Send `Remember that I use tabs in code.` in Window B and `Remember that I like examples.` in Window C. Expected: `/memory` in each window lists both notes.

**Step 37. Use the client inside VS Code (V-21).** Quit VS Code. Window M, where `irl` is on the `PATH`:

```sh
cd ~/irl-acceptance/project && code .
```

Open `AGENTS.md` and press Cmd+Escape. Expected: a terminal named `IRL Agent` opens beside the file and runs the client. Press Cmd+Option+K with the file in front. Expected: the file's path appears in the prompt. Press Cmd+Shift+Escape. Expected: a second client in a new editor group at the side. Check that these look as they do in the terminal: the greeting, the status line, `/calendar`, `/queue`, and one card, for example the one of Step 24 with the two people exchanged: Person B holds the machine, Person A presses `j` in `/queue` in VS Code, and Person B releases.

**Step 38. Use a personal Claude Code subscription.** Window A: type `/connect`, search for `claude` and choose `Claude Agent`. Expected: `Connected Claude Agent` and a list with Claude models. Choose one, and ask `What is the code word of this project? Do not read any file.` Expected: `TEAL`, and `IRL · not in use · <model> has its own terms`. Choose `IRL model` again.

Record the models offered. The list can read `No items available` for a moment after the connection. Open `/models` again: the Claude models then appear.

## Part 9: Traces on the laptop

**Step 39. Search the client's folders.** Window M, after quitting every client.

```sh
for h in ~/.irl-agent ~/irl-acceptance/b ~/irl-acceptance/c; do echo "== $h"; ls $h/state/opencode/prompt-history.jsonl $h/data/opencode/log/opencode.log; /usr/bin/grep -rlF --exclude-dir=bin -e 0000000 -e 0000001 $h/data $h/state $h/cache; echo "-- key"; printf '%s\n' "$(plutil -extract device raw $h/data/irl/state.json)" | /usr/bin/grep -rlF -f - $h/data $h/state $h/cache; done
```

Expected for each folder: both `ls` paths exist. Nothing is listed between them and `-- key`, so no student ID is stored. The command skips `cache/opencode/bin`, which holds programs and no data. After `-- key`, exactly one file is listed, `data/irl/state.json`. Then count the key in that file:

```sh
for h in ~/.irl-agent ~/irl-acceptance/b ~/irl-acceptance/c; do printf '%s\n' "$(plutil -extract device raw $h/data/irl/state.json)" | /usr/bin/grep -oF -f - $h/data/irl/state.json | wc -l; done
```

Expected: `1` three times. Seven zeros can also occur by chance in a longer number, so look at the match before recording a failure for an ID.

**Step 40. Complete the compatibility checklist (D-17).** Copy this table into the results file, with the result of each row.

| Item | Steps |
|---|---|
| Sign-in and greeting | 5, 6, 22, 36 |
| Busy handling | 23 to 26 |
| Status line | 5, 8, 22 to 35 |
| Cards | 23, 24, 26, 27, 34 |
| Screens | 10 to 13, 19 |
| VS Code extension | 4, 37 |

## Part 10: With a second laptop

This part needs a second laptop on the same Wi-Fi, and may be run on another day. The rest of the run does not depend on it.

**Step 41. Probe the client's local server from another device (V-16).** Start `irl` in Window A. Window M:

```sh
lsof -nP -a -p "$(pgrep -f .irl-agent/opencode | paste -sd, -)" -iTCP -sTCP:LISTEN
```

Expected: every line after the header shows `127.0.0.1:<port>`, never `*` or another address. On the second laptop, for each port:

```sh
curl -m 5 http://<lan-address>:<port>/
```

Expected: `Failed to connect` or a timeout, and no HTTP answer. On the Mac, `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/api/session` prints `401`, which shows that the port was the right one.

## Part 11: Clean up

**Step 42. Remove the test client and service.** If Part 10 waits for another day, keep the client folder `~/.irl-agent` until then.

Window M. This deletes the test clients with their notes and conversations, and cannot be undone. Run it only if `~/.irl-agent` was created in Step 4.

```sh
rm -rf ~/.irl-agent ~/irl-acceptance; code --uninstall-extension irl.irl-agent
```

Disconnecting `Claude Agent` is not needed, because the connection was stored in the deleted folder. The person's own `claude` sign-in is unchanged. Stop the port forward.

On the workstation, stop the service with Ctrl+C in Window S, and delete the test folders `<data-dir>` and `<secrets-dir>`. First check that both are the folders of Step 1, and that `<service-key-file>` lies outside them.

If a client folder was moved aside before the run, move it back with `mv ~/.irl-agent-before ~/.irl-agent` and run its setup again with `--vscode`, which installs the extension again. If another copy of the service was stopped for the run, start it again.

## Results

Record the run in `docs/results/phase-3-acceptance.md`, in the form of `docs/results/phase-2-acceptance.md`: the date, the versions (macOS, VS Code, `claude`, Bun, the repository commit), each step's result and recorded values, the checklist of Step 40, and any deviation with its reason. The results contain no key, no student ID other than the two test IDs, no name other than Person A and Person B, and no private path or address.
