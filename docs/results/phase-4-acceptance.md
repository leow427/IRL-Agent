# Phase 4 acceptance run

- **Date run:** 2026-12-21
- **Procedure:** `docs/runbooks/phase-4-acceptance.md`, Steps 1 to 27. Steps 23 and 24 were run later the same day on a second, shorter setup (see "Conduct and deviations"). Step 28 does not apply, because no Phase 3 service or client was in use: nothing listened on port 8787 on the workstation before the run, and the Mac had no `~/.irl-agent` folder.
- **Versions:** Phase 4 commit `1d0e867` and Phase 3 commit `81f5cae`, each copied to the workstation as a `git archive` zip (SHA-256 `31ab1313b8035959b964d9645e2857fe794874c7b5b1aecc07675f26a1de0319` and `bd0e89f6c46a4198a2ec5583552eed7c4c54a5de39dfaff16dd5600702f8ebf9`, both checked on the workstation). On the Mac: macOS 27.0.1, VS Code 1.146.0, Bun 1.4.5, the pinned OpenCode 2.5.1 installed by the setup script, Google Chrome 159.0.8154.108, and the WebKit 26.6 and Chromium 153 builds of the installed Playwright 1.63.0. Safari 27.0.1 is installed but was not driven, and Firefox is not installed. On the workstation: Bun 1.4.5 and Basalt 0.7.2 under its scheduled task, serving model ID `qwen3.8-flash-next-iq3_s`.
- **Result:** Passed, with two findings (F-1 and F-2), nine observations and the deviations below. The service and the client upgraded from Phase 3, going back after a failed upgrade worked, every admin screen and action worked against the real service and model, and a viewer's link opened the managers' dashboard in three browsers, which stayed signed in until the viewer was removed. With the engine stopped, and then all of Basalt, the service and the screens reported the outage, and both recovered by themselves when Basalt came back.

## Conduct and deviations

| Deviation | Reason |
|---|---|
| The run was carried out by the agent, as the owner asked. Workstation commands were sent over SSH as PowerShell scripts encoded with `-EncodedCommand`. Bun is not on the path of an SSH session, so each script put the workstation's Bun folder first on the path. The Mac's windows were 80 by 30 terminal windows in a separate `tmux` server, started with a minimal environment. | The owner delegated the run, as for Phase 3. |
| The service ran in the background, started through WMI with `cmd.exe`, with its output appended to a log file in the test data folder. Each "Ctrl+C" of the runbook was a `taskkill /T /F` of that process tree, by the process ID that the start returned. The configuration pointed at the existing service key file, which equals the key Basalt reads (checked without showing either key). | Each SSH call is a new session. As in the Phase 3 run. |
| Step 6's output went to `service-step6.log`, and Step 8 started a new `service.log`. The log is UTF-8, because `cmd.exe` wrote it, not UTF-16 as from `Tee-Object`, so Step 26 copied it without `iconv`. | The runbook's `Tee-Object` overwrites the file at each start of Step 6, and Step 26 expects one start in it. |
| Student IDs and one-time codes were never on a command line. On the workstation, `create-admin` read the student ID on standard input, sent from a file on the Mac. On the Mac, IDs, codes and links were typed into the windows from files through a `tmux` paste buffer. | The runbook's rule for secrets. |
| Steps 4 and 9 and both client installs answered `n` to the question that offers to install Claude Code, because the minimal environment does not find the owner's `claude`. | As the runbook says. |
| Person A's one-time code of Step 2 was added to the secrets of Step 11 as a fifth entry, before the codes and links of Steps 16 to 19. | It was used in Step 4, so Step 26 can search for it too. |
| Steps 13 and 18 in VS Code: VS Code ran with a separate profile and extensions folder, and its terminal ran the same minimal shell. Keys and mouse drags were sent through the window's debugging port, and pictures were taken the same way. The terminal was set to 80 columns by its font size and the side bar's width, and to 50 columns for Step 18. | The owner's own VS Code profile was left untouched. |
| Step 16: the first `/admin` that was typed in Window B lost its slash, so the word `admin` went to the lab's model as Person B's prompt, and Person B held the machine from then on. Typed again, `/admin` gave the expected refusal. | A typing slip by the agent. The prompt held only test content. |
| Step 18: the drag that copies the link was sent as terminal mouse events, in `tmux` as SGR mouse sequences and in VS Code as mouse events. Instead of pasting the link into an address bar, the copied text was checked against the pattern of a link: one address, starting with `http://127.0.0.1:8787/dashboard/open/`, with no space or line break. The terminals' own selection with a held key was not tried. | No browser of the owner's was used. |
| Step 19: Safari was replaced by Playwright's WebKit 26.6, Chrome was the installed Google Chrome 159, and Firefox, which is not installed, was replaced by Playwright's Chromium 153. Each ran without a window, with its own new profile folder in the test folder. Quitting and starting a browser was closing it and starting it again on the same profile. Chrome's private window was a new private context. | The owner's browser profiles were not used. WebKit is Safari's engine. A third browser was still needed for the count of three on the Viewers screen. |
| Step 20: item 4 pressed Tab (Option+Tab in WebKit) from a script and read the focused element and its outline. Item 5 set the viewport to 375 pixels and compared the page's scroll width with its width. Item 6 collected console messages, page errors and HTTP errors while the page loaded and reloaded. | No developer tools are open in a browser without a window. |
| Step 21: Chrome's PDF was made with the browser's own print to PDF, without the `Print` button. The print from Safari was not done. | Playwright's WebKit cannot print. |
| Steps 23 and 24 were run later the same day, from 11:18 to 11:33 UTC, on a second setup: Steps 2, 3 and 6 with the Phase 4 copy only and two new test folders, the service started through WMI as above, Person A as the only admin, and a Phase 4 client on the Mac from `git archive 1d0e867`, in a separate `tmux` server as above. The admin screens were read in that client. Step 25 was not repeated, because this setup ran for less than an hour. | In the main run the agent's permission check refused the command of Step 23, which stops Basalt's engine process. The owner then approved stopping Basalt in chat. The setup of the main run had already been removed in Step 27. |
| On the Mac, the link that the client copies goes to the system clipboard. The clipboard was empty before the run and was cleared at the end. | The copy is the client's own behaviour. |

## Part 1: The Phase 3 setup to upgrade

| Step | Result |
|---|---|
| Before the run | Basalt ran with its model loaded, under its scheduled task. Nothing listened on port 8787. The Mac had no `~/irl-acceptance` and no `~/.irl-agent` folder. |
| 1 | The same two hashes on the Mac and the workstation. Bun `1.4.5`. Both installs left `bun.lock` unchanged (the same hash as on the Mac). `bun test`: 1921 pass, 25 skip, 0 fail, 1946 tests across 180 files. |
| 2 | Both test folders granted access to `NT AUTHORITY\SYSTEM` and `BUILTIN\Administrators` only. The engine API key file was `already present, left unchanged`, followed by `Basalt must already read this key with --api-key-file.` `Created admin account 1.` and a one-time code. |
| 3 | `scheduler.recovered`, `service.started` on `127.0.0.1` port 8787, and `retention.ran`. `{"status":"ok"}` through the port forward. |
| 4 | The setup ended with the line `Add .../irl-acceptance/a/bin to your PATH, then run irl.` `Hello, Person A` and `Welcome to IRL Agent` with `Admins can see these records.` The model answered `ready`. The project question offered `Not an IRL project` only and was closed with Escape. |

## Part 2: Upgrade the service

| Step | Result |
|---|---|
| 5 | Three database files, `irl.db`, `irl.db-wal` and `irl.db-shm`, each listed twice with the same hash. The backup folder inherited the permissions of the secrets folder: SYSTEM and Administrators only. |
| 6 | `service.started` on port 8787. `retention.ran` named `turnProjects`, `hardwareSamples`, `hardwareHours`, `viewerLinks` and `viewerSessions`. `user_version: 8`. |
| 7 | The Phase 3 service did not start: `database schema version 8 is newer than this service (5)`. The restore moved the migrated files to a `-replaced-` folder and listed each backup file twice with the same hash. The Phase 3 service then started. |
| 8 | `service.started` at 10:11 UTC. |

## Part 3: Upgrade the client

| Step | Result |
|---|---|
| 9 | The same last line as in Step 4. |
| 10 | No sign-in. `What IRL Agent records`, with `Admins and the lab's managers can see this.` After `OK` and a new start: `Hello again, Person A` and no dialog. `/notice` showed the new text. |
| 11 | Four IDs kept, and Person A's code of Step 2 as the fifth secret. |
| 12 | `Person B`, `staff`, `active`. `Hello, Person B` and `Welcome to IRL Agent` with the new notice. |

## Part 4: The screens

| Step | Result |
|---|---|
| 13 | `Admin screens` with ten rows, `1  People` to `9  System`, then `0  Viewers`. Every screen opened by its number, and Usage by Enter from the menu. Enter on a row of People and Devices opened the row's action menu. On Settings, Enter opened the edit prompt. Usage's `w` went through 30, 90, 365 and 7 days, and Hardware's `w` through 24 hours, 7, 30 and 365 days and 1 hour. No line was cut or wrapped badly at 80 columns, in `tmux` and in VS Code's terminal. States were words (`active`, `scheduled`, `cancelled by an admin`, `removed`), with the exception in observation O-2. See also O-1 and O-3. |
| 14 | `name` NVIDIA GeForce RTX 5090, `util_pct` 0, `used_mib` 31313, `total_mib` 32607, `temp_c` 36, `power_w` 14.7, `used_gib` 53.3, `total_gib` 63.9, `engine` 0.7.2, `uptime_s` 941823. The Hardware screen: `Now (less than a minute ago): NVIDIA GeForce RTX 5090, load 0 percent, video memory 30.6 of 31.8 GiB, 36 degrees C, 15 W. System memory 53.3 of 63.9 GiB.` Near the end, `Engine up 10 days 22 hours.` |
| 15 | `Service 0.0.0, database schema 8, Bun 1.4.5.`, `Engine 0.7.2, model irl (engine name qwen3.8-flash-next-iq3_s).`, `Client: minimum none, recommended none.`, `Model: available.`, `Maintenance mode: off.`, `Engine reading: less than a minute ago.`, `701.7 GiB free of 915.2 GiB, 23 percent used. Database 0.2 MiB.` (the command: 701.7 and 915.2 GiB, 184,320 bytes), `Certificate expiry: not set up yet.` and `Last backup: not set up yet.` |

## Part 5: Every action

| Step | Result |
|---|---|
| 16 | Every row gave its expected result. Projects: `Greenhouse · active`. People: Person C was added, renamed to Person C2 and made `admin`, and the second change was refused with `At least two admin accounts must remain.` The code dialog read `One-time code for Person C2:` with the code and `It works once`. The profile gave `Saved. Person B is asked to accept your change before their agent uses it.` Person D was last in the list and `disabled`, with `To give them access again, add them as a new person.` Devices: `This person has no devices.`, and Window B went back to the sign-in, which then worked without a code. Bookings: Enter opened the booking's menu, and after `x` the booking read `cancelled by an admin`. The block's question listed `1 booking overlaps it and will be cancelled:`, and the answer gave `Maintenance block added. 1 booking was cancelled.` The removed block read `removed`. `Maintenance mode: on.` with `IRL · maintenance` in Window B, then `Maintenance mode: off.` The turn question named Person B and `walk-up turn`, and Window B read `IRL · free · nothing booked` within 3 seconds. Settings: `240 minutes`, then `300 minutes (default)`. In Window B the profile question came before the project question. See O-4 and O-5. |
| 17 | `Audit log: intact, 24 entries checked.` One sentence for each action of Step 16 that was not refused, newest first, including `Person A changed the setting "Daily booking cap" from 240 to 300.` The cancelled booking of the block was counted in the block's sentence (`which cancelled 1 booking`). All entries fitted one page, so `]` had no older page to show. `f` with `People and roles` and with `Bookings`, `u` with Person D, and `c` narrowed and cleared the list as expected. Window B: `Only admins can open the admin screens.`, and the digits opened nothing. See O-6. |

## Part 6: The managers' dashboard

| Step | Result |
|---|---|
| 18 | `Dashboard link`, with the link, `It works once`, `It is not shown again.` and `This address works only on this computer. Someone on another computer cannot open it.` At 50 columns the link took two rows. A drag over it in `tmux` and in VS Code's terminal copied the whole link, 59 characters, with no space or line break. In both terminals the client's own selection copies to the system clipboard. Enter on Viewer A opened `c: new link` and `x: remove`. The link made with `c` in VS Code replaced the first one, which then gave the "not signed in" page. At 50 columns the screen's and the dialogs' text was wrapped twice (F-1). |
| 19 | WebKit: `This link opens the dashboard in this browser. It works once.` and `Open the dashboard`, the same after two reloads, then the dashboard at `/dashboard` with `Signed in as Viewer A.`, and still signed in after a restart. Chrome: the same, and the private context gave `This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.` Chromium: the same as Chrome. Each browser kept a cookie `irl_dashboard`, `HttpOnly`, `SameSite=Lax`, path `/dashboard`, valid for 180 days. The Viewers screen showed `3` under Browsers. Every browser stayed signed in. |
| 20 | 1: the page and the Usage screen at 90 days agreed: 0.4 hours and `0:23` held, Person A and Person B 0.2 hours each (`0:11`), nobody waited, no booking missed, 4 requests. 2: Person A's turn with `No project given` and Person B's turns with `Greenhouse`. `Week before` gave `There are no records of this week.` and a `Week after` link. 3: `No prices are set. An admin can set them on the Settings screen.` Both fields opened empty. With 3 and 0.15: `The same work on a paid service: about $0.06` and `Electricity of the graphics card: less than $0.01`, each followed by `This is an estimate:`. 4: Tab reached the four period links, `Print`, the folded table and `Week before`, the seven focusable elements on the page, each with a 3-pixel outline, in Chrome and in WebKit with Option+Tab. 5: at 375 pixels the scroll width equalled the width, and nothing was cut off. 6: no console message, script error, policy error or failed request in the three browsers. |
| 21 | Chrome: 2 pages, with no period or week link, no button and no `Signed in as` line, dark text on white, and no line of text cut at the end of a page. See O-7. Safari: not done. |
| 22 | After `Remove Viewer A`, all three browsers gave the sentence of Step 19, item 3. The audit log named the adding of `viewer 1`, each of the four links, the three sign-ins of a browser, the two price changes and the removal, held no link, and read `intact` (35 entries). Both prices read `not set (default)` after `d`. |

## Part 7: Without the engine

| Step | Result |
|---|---|
| 23 | One process ID. The service logged `model.unavailable` and `model.wake_sent` 11 seconds after the stop. After `r`: `Model: down since 2026-12-21 5:20 AM. Timers are paused.` and `Engine reading: less than a minute ago.` See O-8. The service logged `model.available` 3 minutes 35 seconds later, and `r` then showed `Model: available.` |
| 24 | Three `SUCCESS` lines from `taskkill`, one `ERROR` line for a child process that had already ended, then `Basalt is stopped`. After 35 seconds both screens read `No reading from the engine since 2026-12-21 5:25 AM. It may be down or loading the model.` The System screen read `Engine 0.7.2 at its last reading` and `Model: down since 2026-12-21 5:25 AM. Timers are paused.` The Hardware screen kept the earlier figures after `Last reading (1 minute ago):`. The status line read `IRL · model is loading or down · timers paused`. The log held exactly one `telemetry.read_failed`, with the reason `network`, during the 2 minutes that Basalt was stopped, while `model.wake_sent` repeated every 30 seconds. After the task was started again: one `telemetry.read_recovered` with `"seconds":120`, then `model.available` 3 minutes 40 seconds after the start. Both screens then showed a current reading, with `Engine 0.7.2` and `Model: available.` The Hardware screen's 1-hour window showed a blank column at the gap in all four charts, and `Model down 2 times in this window, 9 minutes in total.` Basalt's `/v1/models` listed the model as `loaded`. The service log held 74 lines, one start, three warnings (two `model.unavailable` and the `telemetry.read_failed`) and no error, and neither the student ID nor the one-time code. See F-2. |
| 25 | Run at 11:13 UTC, 62 minutes after Step 8 and after the start of the 11:00 hour. `hardware_samples 249 rows, number`, about 240 an hour, with no gap because Basalt was not stopped. `hardware_hourly 1 rows, number`, for the 10:00 hour, which had readings from 10:11. No text and no null was stored. |

## Part 8: Traces and the end of the run

| Step | Result |
|---|---|
| 26 | Both clients quit and the service stopped. `1` start in the copied log, which held 430 lines (426 `http.request`, and `scheduler.recovered`, `service.started` and `retention.ran`), none at warning or error level. The four files exist. Under `-- control`: `a/data/irl/state.json`. Between `-- secrets` and `-- end`: nothing, for 10 secrets (the four student IDs, two one-time codes and four links, each link also by its last part). |
| 27 | On the workstation, the two test folders (with the logs, the backup and the `-replaced-` folder) were deleted after their configuration was checked to name them and the service key file was confirmed to lie outside them, and the two zip files were deleted. The real service folders and the service key file were unchanged. No Bun process remained, and Basalt ran under its task with the model loaded (`loaded: true`). The two repository copies remain, as after the earlier runs. On the Mac, the test VS Code was stopped by its process ID, the `tmux` server with the port forward was stopped, `~/irl-acceptance` was deleted, which held both clients, the test VS Code profile and the browser profiles, the PDF was deleted, and the clipboard was cleared. The owner's VS Code extensions were unchanged. No service copy had been stopped for the run, so none was started again. |
| 28 | Does not apply: no Phase 3 service or client was in use. |

## Findings

**F-1. Text is wrapped twice in a terminal narrower than 80 columns.** Severity: low. At 50 columns, as in Step 18 and in VS Code's side pane, the admin screens, dialogs and questions break their sentences in odd places, for example `Make a new link for Viewer A? The earlier` / `unused link` / `stops working.`, and the Viewers table's header takes two rows. The link itself is unaffected and copies whole. The text is wrapped to fixed widths made for 80 columns, `SCREEN_TEXT_WIDTH` 75 and `DIALOG_TEXT_WIDTH` 74 in `plugin/src/view/profile.ts` and `CHOICE_TEXT_WIDTH` 56 in `plugin/src/view/booking.ts`, whatever the terminal's width. The renderer then wraps each of those lines again. Phase 3's F-2 fixed the same kind of problem for `/calendar` only.

**F-2. `Engine up` does not start again when Basalt restarts.** Severity: low. After Step 24 the Hardware screen read `Engine up 10 days 23 hours.`, as before the stop. The service shows Basalt's `uptime_s` from `/v1/status` as the engine's uptime (`service/src/telemetry/engine-status.ts`). That value did not drop when Basalt was stopped and started: it was 941,823 seconds at Step 14 and 946,237 seconds about 4,400 seconds later, after the restart. It is also larger than the time since Windows last started, 831,065 seconds. Basalt's field is therefore not the uptime of the running Basalt, and the screen's line does not show a restart.

**Observations.**

- **O-1.** A line that fills the screen's text width ends in the column next to the scroll bar, with no space between them, for example `highest 2.6 s.` on the Hardware screen and `price per` in the Audit log.
- **O-2.** A planned maintenance block on the Bookings screen shows no state, while a removed one shows `removed` and bookings show `scheduled`.
- **O-3.** Settings shows `1 (fixed) (default)` for `People who can hold it at once`.
- **O-4.** The question that cancels a booking breaks `11:00` and `AM` across two lines at 80 columns, because the question's width of 56 characters ends between them.
- **O-5.** Person B's open `/book` list still showed the booking that an admin had just cancelled, while the status line had already changed. A new booking refreshed the list.
- **O-6.** The Audit log writes `These are the oldest entries.` above the newest entry when all entries fit one page. It is true, but it reads as if the list began with the oldest.
- **O-7.** In Chrome's print, the chart `Hours of use by time of day` starts page 2, apart from the heading `Is one machine enough?` on page 1.
- **O-8.** With only the engine stopped (Step 23), the System screen read `Engine unknown, model irl`, while Step 24, with all of Basalt stopped, read `Engine 0.7.2 at its last reading`. Basalt's status still answers while the engine is down but gives no engine version then, and the screen shows `unknown` for a reading without one (`plugin/src/view/system.ts`).
- **O-9.** In the Hardware screen's 24-hour window, both ends of each chart's time axis show the same time, for example `5:32 AM` and `5:32 AM`, with no date to tell the two days apart.

## Follow-ups

1. Step 25 with a stop of Basalt inside the hour, if the owner wants the gap checked in the stored rows as well as on the Hardware screen.
2. Step 19 in Safari and Firefox, Step 21 in Safari, and Step 18 with each terminal's own selection.
3. F-1, F-2 and the observations, as the owner decides.
