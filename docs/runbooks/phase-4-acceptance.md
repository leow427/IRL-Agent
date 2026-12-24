# Phase 4 acceptance runbook

- **Status:** Run on 2026-12-21 and passed (`docs/results/phase-4-acceptance.md`). Three rows of Step 16 are still to be checked: the two on People that correct a student ID, and the one on Bookings that ends a turn (`docs/plans/review-fixes.md`).
- **Purpose:** Show the Phase 4 result from ARCHITECTURE.md section 19 on the real workstation and an admin laptop: an admin runs the lab from the admin screens, and a manager's link opens the dashboard.
- **References:** D-nn, V-nn and section numbers refer to ARCHITECTURE.md. PA-nn and "Gaps" refer to `docs/plans/phase-4-admin.md`. "Phase 1 runbook" and "Phase 3 runbook" are the other acceptance runbooks in this folder.
- **Pass:** Phase 4 is complete when every step gives its expected result. Any step that does not becomes a follow-up task.

## How to use this runbook

The service runs on the workstation, and the clients run on the owner's Mac. One person can run everything: a second client folder on the Mac stands in for a second person. The run starts from a Phase 3 service and a Phase 3 client and upgrades both, so it also rehearses the upgrade of a setup in use (Step 28).

- **Versions.** The version and schema numbers in the steps are those of the Phase 3 and Phase 4 commits. A later release shows its own, such as service 0.6.0 with schema 13.
- **Test accounts.** The run uses a test service with its own database. The student IDs are invented and belong to nobody: Person A `0000000` (admin), Person B `0000001` (staff), Person C `0000002` and Person D `0000003`. They are typed only into prompts and dialogs, never into a command.
- **Windows on the workstation.** Window A and Window S of the Phase 1 runbook, both elevated, named **workstation Window A** and **workstation Window S** here. They run Windows PowerShell 5.1. A click in a console window pauses it; Esc continues.
- **Windows on the Mac.** Terminal windows running zsh, 80 columns by 30 rows.

  | Name | Used for |
  |---|---|
  | **Window T** | The port forward, left open |
  | **Window M** | Commands |
  | **Window A** | Person A's client |
  | **Window B** | Person B's client, from Step 12 |
  | **Window K** | Holds the secrets to search for, in memory only, from Step 11 |

- **Secrets.** Student IDs, one-time codes, device keys and viewer links never appear in a command. Commands read them from a prompt, a file or the shell's memory.
- **Moving in the screens.** `/admin` opens the menu, and a screen's number opens the screen. Up, Down, Page Up and Page Down move the selection or scroll. Escape goes back.
- **Recording.** Record each step's result under its number in `docs/results/phase-4-acceptance.md` (see "Results"). A step that asks for more says so after "Record".

### Values to record

Keep these in the owner's private notes, not in the repository.

| Placeholder | Meaning |
|---|---|
| `<old-repo-dir>` | A new folder on the workstation for the Phase 3 copy. If a service is in use from such a copy, that copy can serve |
| `<repo-dir>` | A new folder on the workstation for the Phase 4 copy, beside the old one. The old copy is kept, because going back needs it |
| `<data-dir>`, `<secrets-dir>` | New test folders, not those of a service in use |
| `<service-key-file>` | The key file on the workstation that holds the key Basalt reads |
| `<engine-task>` | The name of the scheduled task that runs Basalt |
| `<mac-repo-dir>` | The repository on the Mac, at the Phase 4 commit |
| `<commit>` | The Phase 4 commit |
| `<ssh-target>` | The workstation's account and name for SSH. The account is an administrator |

## Prerequisites

| Item | Expected |
|---|---|
| Phases 1 to 3 | Their acceptance runbooks have passed |
| Basalt | Runs with its model loaded (Phase 1 runbook, Step 9) |
| Ports 8787 and 8788 | No service runs on the workstation. For the Windows service `irl-agent` and its watchdog, follow "A repeat run beside the installed service" in the Phase 1 runbook. If another copy was stopped for this run, note which copy and configuration it ran from, for Step 27 |
| Mac | Bun, VS Code, Safari, Chrome and Firefox. The folder `~/irl-acceptance` does not exist. A client in `~/.irl-agent` is not touched by this run |

## What this run cannot test

A manager cannot open a link of this run on their own computer. The test service listens on the workstation's loopback address only, and a laptop reaches it through its own port forward, so a link works only in a browser on that laptop. The dialog that shows a link says so. The network path, the hostname and the certificate belong to Phase 5. This run does not test the following: a link opened on a manager's computer, the session cookie over HTTPS (`Secure`), the certificate expiry and last backup on the System screen, which read `not set up yet`, and the client on Windows.

## Part 1: The Phase 3 setup to upgrade

**Step 1. Copy both versions.** Window M. `81f5cae` is the commit that merged Phase 3.

```sh
mkdir -p ~/irl-acceptance/phase-3 ~/irl-acceptance/project && cd <mac-repo-dir> && git archive 81f5cae | tar -x -C ~/irl-acceptance/phase-3 && git archive --format=zip -o ~/irl-acceptance/irl-phase-3.zip 81f5cae && git archive --format=zip -o ~/irl-acceptance/irl-phase-4.zip <commit> && shasum -a 256 ~/irl-acceptance/*.zip && scp ~/irl-acceptance/irl-phase-3.zip ~/irl-acceptance/irl-phase-4.zip <ssh-target>:
```

The files arrive in the home folder of the SSH account. Workstation Window A, signed in as the same account:

```powershell
Get-FileHash "$HOME\irl-phase-3.zip", "$HOME\irl-phase-4.zip" | Format-List Hash, Path; Expand-Archive "$HOME\irl-phase-3.zip" "<old-repo-dir>"; Expand-Archive "$HOME\irl-phase-4.zip" "<repo-dir>"
```

Expected: the same two hashes as on the Mac, apart from the letters' case. Then, in the same window:

```powershell
Set-Location "<old-repo-dir>"; bun install --frozen-lockfile; Set-Location "<repo-dir>"; bun --version; bun install --frozen-lockfile; bun test
```

Expected: `1.4.5`, installs with no changes to `bun.lock`, and a test summary with `0 fail`. Record the pass count.

**Step 2. Create the test service with the Phase 3 copy.** Workstation Window A. Run `$repo = "<old-repo-dir>"`, then Phase 1 runbook Step 4 with the test folders, and set `engine.api_key_file` to `<service-key-file>`. Then run:

```powershell
Set-Location "$repo\service"; bun run setup init --config $cfg
```

Expected: the engine API key file is `already present, left unchanged`.

```powershell
bun run setup create-admin --config $cfg --name "Person A"
```

Type `0000000` at `Student ID:` and press Enter. Expected: `Created admin account 1.` and a one-time code, valid for 10 minutes. Step 4 uses the code. `bun run setup issue-code --config $cfg --user 1` prints a new one if it expires.

**Step 3. Start the Phase 3 service and reach it.** Workstation Window S.

```powershell
Set-Location "<old-repo-dir>\service"; bun run start -- --config "<data-dir>\service.config.json"
```

Expected: a line with `"event":"service.started"`, `"host":"127.0.0.1"` and `"port":8787`. Window T:

```sh
ssh -N -L 8787:127.0.0.1:8787 <ssh-target>
```

Window M: `curl -s http://127.0.0.1:8787/healthz`. Expected: `{"status":"ok"}`.

**Step 4. Install the Phase 3 client and see the old notice.** Window M:

```sh
cd ~/irl-acceptance/phase-3 && bun install --frozen-lockfile && bun client/src/setup.ts --service http://127.0.0.1:8787 --home ~/irl-acceptance/a
```

If `claude` is not installed, a question offers to install it. Answer `n`. Expected: the last line starts with `Add` and names `irl-acceptance/a/bin`. Window A:

```sh
cd ~/irl-acceptance/project && git init -q && ~/irl-acceptance/a/bin/irl
```

Sign in with `0000000` and the code. Expected: `Hello, Person A`, and the dialog `Welcome to IRL Agent`, whose notice says `Admins can see these records.` Press Enter for `OK`. Send `Reply with the single word ready.` and wait for the answer. If a question about the folder's project opens, press Escape. Quit with Ctrl+C.

## Part 2: Upgrade the service

The service is upgraded before any client. A Phase 4 client cannot show `/records` from a Phase 3 service, because that service does not send the projects of each turn.

**Step 5. Stop the service and back up the database.** Workstation Window S: press Ctrl+C. Workstation Window A:

```powershell
$bak = "<secrets-dir>\before-phase-4"; if (Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue) { "The service still runs: stop it first" } elseif (Test-Path $bak) { "$bak already exists: choose another name" } else { New-Item -ItemType Directory $bak | Out-Null; Copy-Item "<data-dir>\irl.db*" $bak; Get-FileHash "<data-dir>\irl.db*", "$bak\irl.db*" | Format-Table Hash, Path -AutoSize }
```

Expected: each database file listed twice with the same hash. The files are `irl.db` and, if present, `irl.db-wal` and `irl.db-shm`. They belong together, so all that exist are copied. The backup folder inherits the permissions of `<secrets-dir>`: Administrators and SYSTEM only.

The backup comes before any command of the new copy. Only the start of the service migrates the database. A `bun run setup` command refuses a database of another schema and changes nothing.

**Step 6. Start the Phase 4 service.** Workstation Window S. The output also goes to a file, which Step 26 searches.

```powershell
Set-Location "<repo-dir>\service"; bun run start -- --config "<data-dir>\service.config.json" | Tee-Object -FilePath "<data-dir>\service.log"
```

Expected: `service.started` on port 8787, and a `retention.ran` line that now also names `hardwareSamples`, `turnProjects` and `viewerLinks`. Workstation Window A:

```powershell
$env:IRL_DB = "<data-dir>\irl.db"; 'const { Database } = require("bun:sqlite"); console.log(new Database(process.env.IRL_DB, { readonly: true }).query("PRAGMA user_version").get());' | bun run -
```

Expected: `user_version: 8`. Migrations 0006 to 0008 have run. Step 15 shows the same number on the System screen.

**Step 7. Go back, as after a failed upgrade.** An older service does not open a migrated database. The old copy and the backup are therefore both needed. Stop the service with Ctrl+C. Then, in workstation Window S:

```powershell
Set-Location "<old-repo-dir>\service"; bun run start -- --config "<data-dir>\service.config.json"
```

Expected: the service does not start, with `database schema version 8 is newer than this service (5)`. Workstation Window A, where `$bak` is set:

```powershell
if (-not $bak) { "The backup folder is not set in this window: nothing was changed" } elseif (Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue) { "The service still runs: stop it first" } elseif (-not (Test-Path "$bak\irl.db")) { "No backup found: nothing was changed" } else { $old = "$bak-replaced-" + (Get-Date -Format "yyyyMMdd-HHmmss"); New-Item -ItemType Directory $old -ErrorAction Stop | Out-Null; Move-Item "<data-dir>\irl.db*" $old -ErrorAction Stop; Copy-Item "$bak\irl.db*" "<data-dir>" -ErrorAction Stop; Get-FileHash "$bak\irl.db*", "<data-dir>\irl.db*" | Format-Table Hash, Path -AutoSize }
```

Expected: each backup file listed twice with the same hash. The migrated database is not deleted. It is now in a folder beside the backup whose name ends in `-replaced-` and the date and time.

If the command stops with an error, do not start the service. An error from `Move-Item` usually means that a program still has the database open: close that program and run the command again. It moves whatever is left in `<data-dir>` to a second `-replaced-` folder and then restores the backup. Each run uses a new folder, so no run overwrites an earlier one. The files of one database belong together, so keep both folders.

Start the Phase 3 service again with the command above. Expected: `service.started`. The restored database holds nothing that was recorded after the backup.

**Step 8. Upgrade again.** Stop the service with Ctrl+C and run the first command of Step 6. The backup stays as it is. Expected: `service.started`. Leave the service running, and record the time: Step 25 needs at least one complete hour.

## Part 3: Upgrade the client

**Step 9. Update the client.** Window M, with no client running:

```sh
cd <mac-repo-dir> && bun install --frozen-lockfile && bun client/src/setup.ts --service http://127.0.0.1:8787 --home ~/irl-acceptance/a
```

Expected: the same last line as in Step 4. Running the setup again is the update: it replaces the plugin, the launcher and the shipped settings, and keeps the sign-in, the data, `opencode.json` and `cli.json`.

**Step 10. See the changed notice once.** Window A: `~/irl-acceptance/a/bin/irl`.

Expected: no sign-in. The dialog `What IRL Agent records` opens, and its text says `Admins and the lab's managers can see this.` Press Enter for `OK`, quit, and start the client again. Expected: the dialog does not open. `/notice` shows the text at any time.

**Step 11. Collect the secrets to search for.** Window K. Paste the whole line:

```sh
secrets=(); while read -rs "s?Secret (Enter alone to finish): " && [ -n "$s" ]; do secrets+=("$s"); echo "${#secrets} kept"; done
```

Nothing that is typed or pasted is shown or saved. Enter the four student IDs now, one at a time. Leave the window waiting. Steps 16 to 22 add each one-time code and each viewer link as it is made, before it is used or closed.

**Step 12. Install Person B's client.** Window A: `/admin`, `1` for People, then `a`. Type `Person B`, then `0000001`, and choose `Staff`. Expected: `Person B` in the list, with role `staff`. Window M:

```sh
cd <mac-repo-dir> && bun client/src/setup.ts --service http://127.0.0.1:8787 --home ~/irl-acceptance/b
```

Window B: `cd ~/irl-acceptance/project && ~/irl-acceptance/b/bin/irl`. Type `0000001` and press Enter twice. Expected: `Hello, Person B`, and `Welcome to IRL Agent` with the new notice.

## Part 4: The screens

**Step 13. Open every screen (V-21).** Window A, 80 columns wide. Type `/admin`. Expected: `Admin screens` and ten rows, `1  People` to `9  System`, then `0  Viewers`.

Open each screen by its number, and once with Enter from the menu. On each, move with the arrow keys, then go back with Escape. On People and Devices, press Enter on a row: a menu with the row's actions opens. Close it with Escape. Bookings and Viewers have the same menu but no rows yet, so Steps 16 and 18 check it there. Projects and Audit log have no such menu. On Settings, Enter edits the setting: close the prompt with Escape.

Expected: no line is cut or wrapped badly, and every state is a word, not only a color. Usage, Hardware and System have no rows and scroll instead. In Usage, `w` goes through 30, 90, 365 and 7 days. In Hardware, `w` goes through 24 hours, 7, 30 and 365 days and 1 hour.

Repeat in the terminal inside VS Code, 80 columns wide: open the folder `~/irl-acceptance/project`, open a terminal and run `~/irl-acceptance/a/bin/irl`. Quit that client afterwards. Record a screenshot of any screen that looks wrong.

**Step 14. Compare the Hardware screen with Basalt's status.** Workstation Window A. The command reads the key from its file and does not show it.

```powershell
$ek = (Get-Content -Raw "<service-key-file>").Trim(); $st = Invoke-RestMethod http://127.0.0.1:8080/v1/status -Headers @{ Authorization = "Bearer $ek" }; Remove-Variable ek; $st.machine.gpu | Format-List name, util_pct, used_mib, total_mib, temp_c, power_w; $st.machine.ram | Format-List used_gib, total_gib; $st | Format-List engine
```

Expected: a value after every name. `engine` is Basalt's version, such as `0.11.0`. Window A: `/admin`, `6`. Expected: a line that starts with `Now (less than a minute ago):`, with the same GPU name and the same total video memory (`total_mib` divided by 1024, in GiB), and similar load, temperature, power and system memory. The screen reads again by itself every 15 seconds.

An empty value in the command's output means that Basalt names the field differently. Record the output of `$st.machine | ConvertTo-Json` as a finding. The matching figure is then missing on the screen, and if all five GPU figures are missing, the screen shows `No reading from the engine since`, and workstation Window S shows `telemetry.read_failed` with the reason `body`.

**Step 15. Read the System screen.** Window A: `/admin`, `9`. Compare the disk line with workstation Window A:

```powershell
Get-Volume -DriveLetter ("<data-dir>".Substring(0,1)) | Format-List @{n="FreeGiB";e={[math]::Round($_.SizeRemaining/1GB,1)}}, @{n="TotalGiB";e={[math]::Round($_.Size/1GB,1)}}; (Get-Item "<data-dir>\irl.db").Length
```

Expected on the screen:

- `Service 0.0.0, database schema 8, Bun 1.4.5.` The service has no version of its own before Phase 5.
- `Engine <version>, model irl (engine name <name>).`, with the `engine` value of Step 14 and the configured `engine.upstream_model`, and `Client: minimum none, recommended none.`
- `Model: available.`, `Maintenance mode: off.` and `Engine reading: less than a minute ago.`
- The free and total space of the disk, close to the command's numbers, and the database size. `Disk space: unknown.` is a failure: the service could not read the disk on Windows.
- `Certificate expiry: not set up yet.` and `Last backup: not set up yet.`

## Part 5: Every action

**Step 16. Take each action once.** Window A, in this order. Each question has a harmless button as well. A confirmation is expected to leave the list updated.

| Screen | Do | Expected |
|---|---|---|
| Projects | `a`, type `Greenhouse` | `Greenhouse · active` |
| People | `a`, `Person C`, `0000002`, `Staff` | `Person C`, `staff`, `active` |
| People | On Person C: `n`. The field holds the current name: clear it with Ctrl+U, then type `Person C2` | The new name |
| People | On Person C2: `i`, then `0000001` | Refused: `An active account already has this student ID.` |
| People | On Person C2: `i`, then `0000002` | `Saved. Person C2 signs in on a new laptop with this student ID.` The ID is shown nowhere |
| People | On Person C2: `o`, `Change it` | Role `admin` |
| People | On Person C2: `o`, `Change it` again | Refused: `At least two admin accounts must remain.` |
| People | On Person C2: `c` | `One-time code for Person C2:`, the code and `It works once`. Type the code into Window K before closing the dialog |
| People | On Person B: `p`, then `e`, type `Person B works on the greenhouse robot.`, Ctrl+S | `Saved. Person B is asked to accept your change before their agent uses it.` |
| People | `a`, `Person D`, `0000003`, `Staff`. Then on Person D: `x`, `Disable Person D` | Person D is last in the list, `disabled`, and the line below says to add them as a new person |
| Devices | `f`, `Person B`. Then `x` and `Remove` | `This person has no devices.` Window B shows that it is not signed in. Sign in there again with `0000001` and no code |
| Bookings | In Window B: `/book`, tomorrow, any start and end, `Greenhouse`, `Book`. In Window A: `r`, then Enter on the booking, and Escape. Then `x` on the booking, `Cancel the booking` | Enter opens a menu with the row's actions. After `x`, the booking is listed as cancelled |
| Bookings | In Window B: book tomorrow again. In Window A: `b`, tomorrow, a start and an end around the booking, `Block it out` | The question lists `1 booking overlaps it and will be cancelled:`. After the answer: `Maintenance block added. 1 booking was cancelled.` |
| Bookings | On the block: `x`, `Remove the block` | The block is listed as `removed` |
| Bookings | `m`, `Turn it on` | `Maintenance mode: on.` Window B's status line reads `IRL · maintenance` |
| Bookings | `m`, `Turn it off` | `Maintenance mode: off.` |
| Bookings | In Window B: send `Reply with the single word ready.` After the answer, the question about the folder's project opens: choose `Greenhouse`. If the question about the changed profile opens, choose `Use the new profile`. Send the message again, then wait 7 minutes. In Window A: `r`, then `e`, `End the turn` | The question names Person B and `walk-up turn`, and says that an unattended agent is not stopped. Within about a minute, Window B no longer holds the machine |
| Settings | On `Daily booking cap`: Enter. The field holds the current value: clear it with Ctrl+U, then type `240` | `240 minutes` |
| Settings | On `Daily booking cap`: `d` | `300 minutes (default)` |

**Step 17. Read the Audit log, and check a staff account.** Window A: `/admin`, `8`. Expected:

- `Audit log: intact,` and the number of entries checked.
- One sentence for each action of Step 16 that was not refused, newest first, for example `Person A changed the setting "Daily booking cap" from 240 to 300.` The bookings that a block cancels are counted in the block's own sentence and have none of their own.
- `]` shows older entries when there is more than one page. `f` with `People and roles` or `Bookings`, and `u` with a person, narrow the list, and `c` clears both.

Window B: `/admin`. Expected: `Only admins can open the admin screens.` The digits open nothing.

## Part 6: The managers' dashboard

**Step 18. Make a link and copy it.** Window A: `/admin`, `0`, then `a`, and type `Viewer A`. Expected: the dialog `Dashboard link`, with the link, `It works once`, `It is not shown again.` and `This address works only on this computer. Someone on another computer cannot open it.`

Make the window 50 columns wide, so that the link takes more than one row. Drag over the whole link with the mouse and let go, which copies it, and paste it into Window K. Then paste it into the address bar of a browser without opening it. Expected: one unbroken address that starts with `http://127.0.0.1:8787/dashboard/open/` and has no space in it. Close the dialog. Press Enter on Viewer A: a menu with `new link` and `remove` opens. Close it with Escape.

Repeat in the terminal inside VS Code with a new link. Start the client there as in Step 13, open the Viewers screen, and press `c` on Viewer A, then `Make a new link`. Put this link into Window K as well. It replaces the first link, which no longer works. Leave this link in the clipboard for Step 19, and quit the client in VS Code.

Limit: the terminal's own selection, often with Shift or Option held while dragging, copies the rows as they appear, and may put a line break into a wrapped link. Make the window wider, or select without the extra key. Record how each terminal copies.

**Step 19. Open it in three browsers.** On the Mac, with Window T running.

1. Safari: open the newest link. Expected: `This link opens the dashboard in this browser. It works once.` and the button `Open the dashboard`. Reload the page twice. Expected: the same page, because only the button uses the link. Press the button. Expected: the dashboard, with the address ending in `/dashboard` and `Signed in as Viewer A.` in the panel with `Now` and `Next`, which is at the right of a wide window and under the opening sentence in a narrower one. Quit Safari, start it again and open `http://127.0.0.1:8787/dashboard`. Expected: still signed in.
2. Repeat in Chrome with a new link from `c` on the Viewers screen. Put the link into Window K.
3. Directly afterwards, while the clipboard still holds Chrome's link, open a private window in Chrome and paste the same link there. Expected: `This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.`
4. Repeat item 2 in Firefox.

Record any browser that does not stay signed in (Gaps, item 18). The Viewers screen then shows `3` under Browsers.

**Step 20. Read the page.** Chrome. Choose `Last 90 days`. Window A: `/admin`, `5`, then `w` once, for 90 days.

1. Compare the two. Expected: the held time, the people and their times, the waits and the missed bookings are the same. The Usage screen writes hours and minutes, `0:30`, and the page writes decimal hours, `0.5`.
2. Expected under `Who, when and for what?`: Person B's turns of today, each with its times and `Greenhouse`. Person A's turn of Step 4 has `No project given`. `Week before` and `Week after` change the week. A week before the records begin says `There are no records of this week.`
3. Expected under `Is it worth it?`: `No prices are set. An admin can set them on the Settings screen.` Window A: `/admin`, `7`. Set `Paid service, price per 1M tokens` to `3` and `Electricity, price per kilowatt-hour` to `0.15`. Both fields open empty. Reload the page. Expected: `The same work on a paid service` and `Electricity of the graphics card`, each with its amount below it, followed by a note that starts with `This is an estimate:`.
4. Use the keyboard alone: Tab reaches every link and the `Print` button, and the focused one is visible. With `Last year` and more than 14 weeks of records, it also reaches `The numbers for each week`, and Enter opens them. In Safari, Option+Tab reaches links.
5. Open the developer tools and set the page to 375 pixels wide. Expected: no sideways scrolling, and nothing cut off.
6. Read the browser's console after a reload. Expected: no script error and no content security policy error. One exception is allowed: some browsers ask for `/favicon.ico` by themselves, so a 404 or one content security policy message for that address is not a failure. The page has no icon.

**Step 21. Print it.** Chrome: press `Print`, and save as PDF. Expected: no period links, no week links, no button and no `Signed in as` line, dark text on white, and nothing cut off. Print from Safari too, with its `Print` button, because its engine breaks pages in its own way. Expected in both: no line of text is cut in two at the end of a page. Record the number of pages of each.

**Step 22. Sign out a viewer.**

1. Window A: `/admin`, `0`, `x` on Viewer A, `Remove Viewer A`. Reload the dashboard in all three browsers. Expected in each: the sentence of Step 19, item 3, `This browser is not signed in, or the link has already been used or has expired.`
2. Window A: `/admin`, `8`. Expected: the adding of the viewer, each link, each sign-in of a browser and the removal, and no link. The removed viewer is named by number, `viewer 1`. The log is `intact`.
3. Window A: `/admin`, `7`. Press `d` on both prices. Expected: `not set (default)`.

## Part 7: Without the engine

**Step 23. Stop the engine only.** Workstation Window A. Basalt's server keeps running, and the service asks it to load the model again.

```powershell
Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.CommandLine -match '--serve\b' -and $_.CommandLine -notmatch ' serve ' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }
```

Expected: one process ID. Window A: `/admin`, `9`, then `r` after about 15 seconds. Expected: `Model: down since <time>. Timers are paused.`, while the screen still says `Engine reading: less than a minute ago.`, because the server still answers. Workstation Window S shows `model.unavailable`, then `model.available` once the model is loaded. `r` then shows `Model: available.`

**Step 24. Stop Basalt.** Workstation Window A.

```powershell
Stop-ScheduledTask -TaskName "<engine-task>"; Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.CommandLine -match ' serve ' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }; $p = (Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique; foreach ($i in $p) { taskkill /T /F /PID $i }; Stop-Process -Name basalt -Force -ErrorAction SilentlyContinue; Start-Sleep 10; if ((Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue) -or (Get-Process -Name basalt -ErrorAction SilentlyContinue)) { "Basalt still running: stop and report" } else { "Basalt is stopped" }
```

Expected: `SUCCESS` lines from `taskkill`, then `Basalt is stopped`. These are the stop commands of Phase 1 runbook Step 8, without its start. An `ERROR: The process ... not found` line from the second `taskkill` is harmless. If `Basalt still running: stop and report` appears, record the output of `Get-Process -Name python, basalt | Select-Object Id, Name, StartTime`, and do not start the task. After 30 seconds, the Hardware and System screens both show `No reading from the engine since <time>. It may be down or loading the model.` The Hardware screen keeps the earlier figures after `Last reading`. Workstation Window S has exactly one `telemetry.read_failed` line for this stop, usually with the reason `network`, however long it lasts.

Start Basalt again with `Start-ScheduledTask -TaskName "<engine-task>"`. Expected: one `telemetry.read_recovered` line, with the length in seconds, a current reading on both screens, and `Model: available.` once the model is loaded. Blank columns in the Hardware charts mark the gap in the shorter windows.

**Step 25. Check what is stored.** At least one hour after Step 8, and after the start of a new hour. Workstation Window A, which is elevated because only administrators can read the data folder. The database is opened for reading only.

```powershell
$env:IRL_DB = "<data-dir>\irl.db"; 'const { Database } = require("bun:sqlite"); const db = new Database(process.env.IRL_DB, { readonly: true }); for (const t of ["hardware_samples", "hardware_hourly"]) { const rows = db.query("SELECT * FROM " + t).all(); console.log(t, rows.length, "rows,", [...new Set(rows.flatMap((r) => Object.values(r).map((v) => v === null ? "null" : typeof v)))].join(" ")); }' | bun run -
```

Expected: `hardware_samples` has about 240 rows for each hour since Step 8, less the time that Basalt was stopped. `hardware_hourly` has one row for each clock hour that has ended and had a reading, including the part of an hour after the start. Both list `number`, and `null` at most: no text is stored.

## Part 8: Traces and the end of the run

**Step 26. Search for the secrets.** Quit both clients, and stop the service with Ctrl+C in workstation Window S. Window K: press Enter alone to finish the list, then run:

```sh
scp "<ssh-target>:<data-dir>/service.log" ~/irl-acceptance/service-utf16.log && iconv -f UTF-16 -t UTF-8 ~/irl-acceptance/service-utf16.log > ~/irl-acceptance/service.log && rm ~/irl-acceptance/service-utf16.log; grep -c service.started ~/irl-acceptance/service.log
```

Write `<data-dir>` with forward slashes. Expected: `1`. The file holds the log since Step 8.

```sh
cd ~/irl-acceptance && ls {a,b}/state/opencode/prompt-history.jsonl {a,b}/data/opencode/log/opencode.log; echo "-- control"; printf '%s\n' "Person A" | /usr/bin/grep -rlF --exclude-dir=bin -f - a/data; echo "-- secrets"; for s in "${secrets[@]}" "${(@)${(M)secrets:#*/dashboard/open/*}##*/}"; do [ -n "$s" ] && printf '%s\n' "$s" | /usr/bin/grep -rlF --exclude-dir=bin -f - {a,b}/data {a,b}/state {a,b}/cache {a,b}/config service.log; done; echo "-- end"
```

Expected: the four files exist. Under `-- control`, at least `a/data/irl/state.json`, which shows that the search works. Between `-- secrets` and `-- end`, nothing: no student ID, one-time code or viewer link is in a client's folders, the prompt history or the service's log. Each link is searched for whole and by its last part. Seven digits can also occur by chance in a longer number, so look at the match before recording a failure for an ID. Close Window K.

**Step 27. Remove the test setup.** Window M. This deletes the test clients with their notes and conversations, and cannot be undone.

```sh
rm -rf ~/irl-acceptance
```

On the workstation, delete the test folders `<data-dir>` and `<secrets-dir>`, which also hold the log, the backup and the `-replaced-` folder of Step 7, after checking that both are the folders of Step 2 and that `<service-key-file>` lies outside them, and the two zip files in `$HOME`. Stop the port forward. Delete the two PDF files if they are not kept as results. If another copy of the service was stopped for the run, start it again.

**Step 28. Upgrade the setup in use.** Only if a Phase 3 service or client is in use, and only after the steps above have passed.

1. Choose a time when nobody works or has a booking, because everyone loses the connection while the service is stopped.
2. Workstation: Steps 5 and 6 with the real folders and a new backup folder. Leave out `| Tee-Object ...` in Step 6 if the output is not needed. Expected: `user_version: 8`.

   A configuration made before 2026-12-08, such as that of a Phase 1 setup, names the engine section `strata`. The Phase 4 service refuses that name with `Unrecognized key: "strata"` when it starts, and a later release with a sentence that says to rename the section. Between Steps 5 and 6, open `<data-dir>\service.config.json` in Notepad, rename `"strata"` to `"engine"`, leave the rest of the section as it is, and save.
3. Each laptop: quit every client, update the repository copy to the Phase 4 commit, and run the setup that installed the client again, with the same `--home` if one was used. Add `--vscode` if the extension is installed. A Phase 3 client keeps working with the Phase 4 service until then.
4. If the service does not start or does not work, go back as in Step 7, with the real folders: stop it, restore the backup, and start the service from `<old-repo-dir>`. In a new window, first run `$bak = "<backup folder>"` with the full path of the backup made in item 2, because the variable exists only in the window that ran Step 5.

   Going back costs everything recorded since the backup: accounts, devices, projects, bookings, turns, usage, profile and settings changes, and audit entries. A person added since then must be added again, and a device enrolled since then must enroll again. An account disabled or a device removed since then is active again, so repeat that at once. The records stay in the `-replaced-` folder, but the older service cannot open them, and they cannot be merged into the restored database.

   Clients that were already updated work with the older service again except for `/records` and the new admin screens. Update them again after the next upgrade, or run the Phase 3 setup on them.
5. Keep `<old-repo-dir>` and the backup until the upgrade has proved itself, then delete the backup and every `-replaced-` folder beside it. They hold people's records and are not covered by the retention periods.

## Before the first manager gets a link

No link goes to a manager until all of the following are true:

- Phase 5 has built the network path, so that the link opens on the manager's computer over HTTPS.
- Every staff laptop runs a client that shows the new notice, so that everyone has been told that the lab's managers can see these records. `Oldest client version allowed` on the Settings screen enforces this when it is set to `0.5.0`. The Phase 3 and Phase 4 clients both call themselves `0.3.0` (Gaps, item 12), so no lower value tells them apart. See Part 4 of `docs/runbooks/upgrades.md`.
- `/notice` shows the default text, or a text that names the managers. The Viewers screen warns when the text is not the default.

## Results

Record the run in `docs/results/phase-4-acceptance.md`, in the form of `docs/results/phase-3-acceptance.md`: the date, the versions (macOS, VS Code, Safari, Chrome, Firefox, Basalt, Bun, the repository commit), each step's result and recorded values, and any deviation with its reason. The results contain no key, code or link, no student ID other than the four test IDs, no name other than those used here, and no private path or address.
