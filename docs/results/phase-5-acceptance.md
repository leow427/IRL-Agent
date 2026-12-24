# Phase 5 acceptance run

- **Date run:** 2026-12-21, from about 11:00 to 15:35 UTC.
- **Procedure:** `docs/runbooks/phase-5-acceptance.md`, Steps 1 to 47. Step 18 was not run, Steps 23 and 24 and the laptop parts of Step 29 were not run, and Step 47 has started (see "Not tested").
- **Versions:** repository commit `66e8163` for both test releases and the runbooks, and Phase 4 commit `1d0e867` for the upgrade before the run. While the run went on, the branch received the Phase 4 display fixes (`bd66cfe`). They are not part of the releases that were tested. On the Mac: macOS 27.0.1, VS Code 1.146.0, Bun 1.4.5, OpenSSH 10.3p1, age 1.4.0 (installed for the run and removed after it), the pinned OpenCode 2.5.1 installed by the client installer, Google Chrome 159, and the WebKit 26.6 build of the installed Playwright 1.63.0. On the workstation: Windows 11 Pro 10.0.26200, OpenSSH for Windows 9.5p2, Bun 1.4.5, and Basalt 0.7.2 under its scheduled task, serving model ID `qwen3.8-flash-next-iq3_s`. No Linux or Windows laptop was available.
- **Result:** Passed for every step that was run, with three findings (F-1 to F-3), five observations and the deviations below. The service in use moved from a Phase 1 setup, through the Phase 4 upgrade, to a Windows service that runs signed releases. The watchdog restarted a stopped, killed or frozen Basalt and left it alone in maintenance mode. A changed client file was refused, the client updated and went back, a minimum client version stopped an old client, and a rollback with a restore brought back the earlier database. Encrypted backups were made, refused with a stand-in that took too long, decrypted on the Mac and restored in a drill. Alerts were raised and cleared for a failing backup and for a model that was down for more than 10 minutes. The workstation ends the run with the service running the test release 0.4.91, Basalt loaded and the test data removed. Release 0.5.0 replaced it on 2026-12-23, and release 0.6.0 on 2026-12-24 (`docs/results/release-0.6.0-install.md`).

## Conduct and deviations

| Deviation | Reason |
|---|---|
| The run was carried out by the agent, as the owner asked. Workstation commands were sent over SSH as PowerShell scripts encoded with `-EncodedCommand`, with the workstation's Bun folder first on the path. The Mac's windows were 80 by 30 terminal windows in a separate `tmux` server, started with a minimal environment. | The owner delegated the run, as for Phases 3 and 4. |
| Every command that checks a signature, `install-release` included, ran as a process started through WMI, with its output written to a file in an administrators-only scratch folder that was deleted at the end. The runbook's commands were otherwise unchanged. | F-2: `ssh-keygen -Y verify` does not return inside an SSH session on the workstation. |
| The run started from a Phase 1 setup: database schema 1, a configuration with a `strata` section, one admin account and one device. Before any change, the data folder and the secrets folder were copied to dated backup folders beside them, with the same permissions, and every file's hash was compared. The Phase 4 upgrade of Phase 4 Step 28 then ran, with the Phase 4 service started through WMI from the archive of `1d0e867`. Its configuration had `strata` renamed to `engine` first. | No IRL service ran before the run. The owner named the Phase 1 data folders as the service in use. F-1. |
| No Person A was created. The database already held an active admin, made in an earlier test run, with the student ID that the runbook gives Person A, and `create-admin` refused it as a duplicate. That account was used as the admin of the run. Person B was not added, because no laptop was available. | The runbook's account was already there. |
| The scratch folder on the Mac had another name than `~/irl-acceptance`. | A worker of the Phase 4 run could still delete `~/irl-acceptance` at the time. |
| Student IDs, one-time codes, dashboard links and device keys were never on a command line or in a log of the run. On the Mac they went from files into the windows through a `tmux` paste buffer, and into the browsers from files read by the script that drove them. | The runbook's rule for secrets. |
| Step 11: Explorer was not used. The admin's own account was given read access to `<logs-dir>` with `icacls /grant`, which is the change that Explorer's **Continue** makes. | The workstation's desktop was not available. |
| Step 12: the first sign-in sent the student ID without the code, because Enter submitted the form, and was refused with `Enrollment failed`. The second attempt, with the code, worked. | A typing slip by the agent. |
| The installer's question that offers Claude Code was answered `n`, and the question for the VS Code extension `y`. The extension went to a separate VS Code profile and extensions folder, which was also used for Step 25. Keys in VS Code were sent through its debugging port. | The owner's own VS Code profile was left untouched. |
| Steps 26 and 32: Chrome was the installed Google Chrome 159, and Safari was replaced by Playwright's WebKit 26.6. Each ran without a window, with its own new profile folder in the scratch folder. Between steps each browser was closed and started again on the same profile, so a page was not left open. In Step 32, Viewer B's unused link was opened again in WebKit, which then showed the "not signed in" page with no button to press. | The owner's browser profiles were not used. WebKit is Safari's engine. |
| The configuration was changed by script, not in Notepad, in Steps 34, 35, 37 and 42. Each script checked that the text it replaced was there, and Step 42 checked that the result was valid JSON. | The workstation's desktop was not available. |
| Step 37: the second service ran as a process started through WMI, not in Window S, and was stopped by its process ID instead of Ctrl+C. Item 10 of the drill, its own results file, is this section. | As above. |
| Client downloads went through an SSH port forward at about 80 KB/s, so each install or update took between 16 and 20 minutes. | The forward's speed. See O-1. |

## Part 1: Prepare the test releases

| Step | Result |
|---|---|
| 1 | `## HEAD (no branch)`, and no remote. |
| 2 | One line, starting `256 SHA256:`. |
| 3 | WinSW SHA-256 `b5066b7bbdfba1293e5d15cda3caaea88fbeab35bd5b38c41c913d492aadfc4f`, 655,872 bytes. The workstation, on another network, computed the same hash for its own download. |
| 4 | Release 0.4.90 built in 26 seconds. All six client platforms compiled, none missing. |
| 5 | `Good "irl-release" signature` for both releases, and schema 10 for both. |
| 6 | Each installer is a program for its own system and processor, and the five service programs are there. The darwin-arm64 installer, and the darwin-x64 one under Rosetta, printed the expected sentence. Each release holds 123 files, 978 MB. |

## Part 2: The Windows service

| Step | Result |
|---|---|
| 7 | `{"status":"ok"}` from the Phase 4 service in use. Steps 1 to 3 of `workstation-install.md` as expected: the folders let in SYSTEM and Administrators only, and the trust file holds one line with the fingerprint of Step 2. Step 4 gave the good signature and exit code 0 only through WMI (F-2). Step 5: `All 121 files match`. Items 3 and 4 of `release.md`: no output, then 121 and 121. |
| 8 | The Phase 4 service stopped, and the three sentences of `install-release`, with the copy `irl-none-to-0.4.90-20261221T121555Z.db`. |
| 9 | `Running`, `Auto`, `NT SERVICE\irl-agent` and the WinSW path. `status ok`, `started_at` of this start, `model available`. The permissions of every folder and of `irl.db` exactly as listed. Event 1, `Release 0.4.90 of IRL Agent was installed.` The watchdog task runs as SYSTEM, twice a minute apart with result 0, and its log reads `starting`, then `loaded`. |
| 10 | The two sentences, no new copy, and no change to any permission. |
| 11 | `Installation failed: logs_dir: ... must let in only Administrators and SYSTEM with full control, and the service account with Modify. It also lets in S-1-5-21-...` The account is named by its SID. See O-2. The service kept running. The repair of "Repairing a folder that is already set up" gave `Stopped`, `Disabled`, a plain directory, the expected list, and then `Running` and `Automatic`. |

## Part 3: The client from the service

| Step | Result |
|---|---|
| 12 | One admin in the list, and `create-admin` refused the runbook's student ID as a duplicate (see the deviations). The Phase 4 client setup ended with its expected last line. `One-time code for account 1:`. After the sign-in the model answered `The code word of this project is TEAL (from AGENTS.md).` at 105 tokens a second. |
| 13 | The `Release keys` line with the fingerprint of Step 2, `Downloading IRL Agent 0.4.90.`, the two questions, the extension installed, and no warning from macOS. The client started without a sign-in and listed the conversation of Step 12. VS Code's command line printed a Node `DEP0169` warning while it installed the extension. |
| 14 | One newer file, the write-ahead log of the owner's personal OpenCode database. Only the owner's own `opencode serve`, which ran from before the run, held it open. No IRL process opened it. |

## Part 4: Crashes and restarts

| Step | Result |
|---|---|
| 15 | `service.stopping` with signal `SIGINT` at 12:48:51.533, `service.stopped` 15 ms later, and `service.started` at 12:49:52. The outage row starts at the time of `service.stopping`. |
| 16 | The service ran again 11 seconds after the kill. The client's status line came back by itself. |
| 17 | After the second crash, `Stopped` and `Disabled` for 90 seconds, then `Running` again after the Way back. |
| 18 | Not run (see "Not tested"). |

## Part 5: The watchdog

| Step | Result |
|---|---|
| 19 | The engine process stopped at 12:52:31. `Model: down since ... Timers are paused.` with a current engine reading. The watchdog read `loading` at 12:53 and `loaded` at 12:57, with no restart. |
| 20 | Basalt killed at 12:57:47. `watchdog.restarting` at 12:59:11, `watchdog.restarted` and event 300 at 12:59:12, 85 seconds after the command. |
| 21 | Basalt suspended at 13:09:44. Restart and event 300 at 13:11:15, 91 seconds later. The suspended process was gone, and a new one listened. |
| 22 | Maintenance mode on at 13:21:24, `IRL · maintenance`, and Basalt killed at 13:21:53. The watchdog read `maintenance`, and no event 300 came until mode was turned off at 13:27:18. Restart and event 300 at 13:29:12, 114 seconds later. |

## Part 6: Laptops and VS Code

| Step | Result |
|---|---|
| 23, 24 | Not run (see "Not tested"). |
| 25 | The `IRL Agent` terminal opened beside the file, with the greeting and the status line. Cmd+Option+K put `@AGENTS.md` in the prompt. Cmd+Shift+Escape opened a second client, in a new editor group to the side (O-3). `/calendar` and `/queue` read as in a terminal, wrapped to the pane, and the status line took two rows in the narrow pane. The card was left out, because it needs a second person. |

## Part 7: Upgrades and updates

| Step | Result |
|---|---|
| 26 | Viewer A's link: `This link opens the dashboard in this browser. It works once.`, then the dashboard after `Open the dashboard` in Chrome. Viewer B's link opened in WebKit without the button. The Viewers screen then showed Viewer A with 1 browser and Viewer B with `works until 2026-12-28`, after `r` (O-4). The dashboard read `1 person used the machine for 425 hours this month.` (F-3). |
| 27 | The three sentences, with the copy `irl-0.4.90-to-0.4.91-20261221T133507Z.db`. The checks of Step 9 as before, and `Service 0.4.91, database schema 10, Bun 1.4.5.` on the System screen. |
| 28 | `client/plugin/server.js does not match the signed release. Nothing was changed.` and exit code 1. The client stayed on 0.4.90 and started. The restored file had the hash that `release.txt` names. The refusal came after about 18 minutes, when everything had been downloaded (O-1). |
| 29 | The Mac: `IRL Agent 0.4.91 is installed.`, with the new extension, then `IRL Agent 0.4.91 is up to date.` with no question and no sign-in. `irl-update --previous`: `IRL Agent is back on 0.4.90. Run irl-update to return to the newest release.` A further `irl-update` installed 0.4.91 again. The Linux and Windows laptops were not available. |
| 30 | Every setting read `(default)` before. Item 1: `IRL Agent 0.4.91 is available. Run irl-update to update.` in a 0.4.90 client, as a notice that goes away by itself after a few seconds. Item 2: the question `Require client version 0.4.91 or newer? Older clients stop working until they are updated. This client is version 0.4.90. ...`, then `This client is too old. Update it to continue.`, the dialog `IRL Agent needs an update`, and the status line `IRL · update needed · run irl-update`. Item 3: after `irl-update` the model answered again. Item 4: both settings read `none (default)`. |

## Part 8: Roll back

| Step | Result |
|---|---|
| 31 | A booking for 10:00 to 11:00 AM the next day was made first. Part 2 of `upgrades.md`: `Stopped` and `Disabled`, schema 10 for both releases, the list of copies, then `Database restored. The replaced files are in <admin-dir>\replaced-20261221T145035Z. Every manager needs a new dashboard link.`, the sentence that the service is disabled, and the 30-day sentence. `install-release --allow-older` gave `Release 0.4.90 is installed, and the service irl-agent is running.`, the copy `irl-0.4.91-to-0.4.90-20261221T145043Z.db`, and `Laptops keep getting release 0.4.91 of the client.` The checks of Step 9 as before. |
| 32 | The 0.4.91 client kept working without a sign-in, and `/book` read `You have no bookings coming up.` `Service 0.4.90, database schema 10`. `Audit log: intact, 14 entries checked.`, with `The setup tool replaced the database with an earlier copy.` as the newest entry. Chrome and WebKit both gave `This browser is not signed in, or the link has already been used or has expired. ...` A new link for Viewer A opened the dashboard in Chrome. Part 4 of `backup-and-restore.md`: one active admin, the two devices from before, Viewers A and B, and every setting at its default. |
| 33 | The three sentences, with the copy `irl-0.4.90-to-0.4.91-20261221T145254Z.db`, and the service running. |

## Part 9: Backups

| Step | Result |
|---|---|
| 34 | `Public key: age1pq1` and one long line. The service ran with the new section. The destination was created with SYSTEM and Administrators (full control) and the service account (Modify). `Backup finished:` about 2 seconds after `b`. The backup was 214,699 bytes and the key file 1,723 bytes. `<admin-dir>` lies on the same drive as `<data-dir>`. No network share was tried, because Q-08 is open. |
| 35 | Item 1: `The backup is running. This can take a few minutes.`, `/queue` usable meanwhile, and `Backup finished:` after 3 minutes. The day's earlier backup was removed, as the rotation keeps one backup a day. Item 2: `The backup failed: the encryption tool failed.` after 4 minutes, no `.partial` file, no `slow-150` and no `age` process. The status line ended with `· 1 alert`, the System screen read `Backups are failing: the encryption tool failed.`, and event 110 came 43 seconds after the failure. Item 3: `Backup finished:` within 2 seconds, `Cleared: Backups are failing: the encryption tool failed.`, and event 111. The real age was never stopped halfway. |
| 36 | `b` once more, then both files copied and decrypted with no error: `irl.db` 212,992 bytes and `student-id-key` 64 bytes. |
| 37 | Items 2 and 3: the drill's folders let in SYSTEM and Administrators only, and no program listened on the three ports. Item 4: the copies had the same hashes on both machines. `Backup check: schema 10 (this release 10), integrity ok, audit chain ok (21 entries), ... newest audit entry 2026-12-21 15:08 UTC.` and `Database restored.`, with no sentence about the service `irl-agent`. Item 5: `service.started` with port 28787. Item 6: `{"status":"ok"}`, the admin's own account with `"role":"admin"`, and both viewers with `"browsers":0` and no link. Item 7: Chrome, signed in at port 8787, read `This browser is not signed in` at port 28787. The service in use ran throughout. |
| 38 | Item 1: `irl.db`, `irl.db-shm` and `irl.db-wal` in `<drill>\data`, and `Running`. Item 2: `Database restored.`, and the new `replaced-` folder held `irl.db`, `irl.db-shm`, `irl.db-wal` and `student-id-key`. Item 3: both commands gave the files of the `replaced-` folder with the same sizes, and `student-id-key` in `<drill>\secrets`, equal to the replaced one. Item 4: `service.started` and the same answers as in item 6. The drill's item 8 gave `False` and `Running`, and the decrypted files were deleted. |

## Part 10: Alerts

| Step | Result |
|---|---|
| 39 | `Disabled`, then `Basalt is stopped` at 15:11:05, after three `SUCCESS` lines and one `ERROR` line for a child process that had already ended. Eleven minutes later the status line at 80 columns ended with `· 1 alert`, `/admin` read `1 alert is unread. Open System (9) to read it.`, and the System screen read `The model has been down since 9:10 AM, outside maintenance.` After `a`: `(read by ...)` with the admin's name, and the banner and the count were gone. Event 100 at 15:21:26 with the same sentence, written by the service account. |
| 40 | `Ready`. The model was loaded at 15:27, and the System screen and event 101 at 15:27:26 read `Cleared: The model has been down since 9:10 AM, outside maintenance.` The watchdog ran again with result 0. |

## Part 11: The settings of Windows

| Setting | Result |
|---|---|
| No sleep, no hibernation | `0x00000000` for sleep and for hibernation on AC power. |
| Power after a failure | Not confirmed by the owner during the run. |
| Restarts by Windows Update | Active hours from 22 to 10 in the workstation's own time zone (Pacific). Restarts can therefore happen between 10:00 and 22:00 Pacific. The window waits for Q-12. |
| Clock | `Running` and `Automatic`, last synchronized at 11:44 UTC the same day. |
| Screen lock | `InactivityTimeoutSecs` 600. |
| Accounts | 4 enabled local accounts, none of them built in, and 3 members of Administrators, all local accounts. The owner has to confirm that each is known. |
| Defender | `True`, signatures of the day before. |
| Page file | `ClearPageFileAtShutdown` is `0`, not `1`. |

## Part 12: Clean up

| Step | Result |
|---|---|
| 42 | The service ran, and the System screen read `Last backup: not set up yet.` |
| 43 | `404`, and `<install-dir>` is empty. |
| 44 | `False` and `Running`. |
| 45 | Maintenance mode off and every setting at its default. Viewers A and B were removed, after which Chrome read the "not signed in" page. The Mac's device of this run was removed last, which signed the client out. The workstation's device from the Phase 1 run was kept. On the Mac, `~/.irl-agent` was deleted and the extension was removed from the test extensions folder. The installer had added no `PATH` entry, so item 3 did not apply, and no client had been moved aside. On the workstation, `<destination>`, `<test-releases>` and `C:\Program Files\IRL Agent Test` were deleted, and `C:\Program Files\IRL Agent` was kept. |
| 46 | The scratch folder on the Mac was deleted, with the test signing key, the test backup key, the release clone, the browser profiles and the test VS Code folders. The port forward and the `tmux` server were stopped by their process IDs, and age was uninstalled. The workstation's scratch folder was deleted, and one `ssh-keygen` process left from the diagnosis of F-2 was stopped by its process ID. The owner's VS Code extensions were unchanged. The real signing keys wait for Q-17, and the backup destination and its keys for Q-08. |

## Part 13: A week in use

| Reading | Result |
|---|---|
| Start, 2026-12-21 15:31 UTC | `StartTime` 15:28:41 UTC (the start of Step 42), `WorkingSet64` 49,807,360, `HandleCount` 118. Two events 7031, at 12:50:07 and 12:50:38 UTC, from the crashes of Steps 16 and 17. |
| In between | Not recorded. |
| End | Not reached. The installation of release 0.5.0 on 2026-12-23 interrupted the week, and by 2026-12-24 it had not been started again. |

## Findings

**F-1. No runbook renames the `strata` section of a Phase 1 configuration.** Severity: medium. The service in use had a configuration from Phase 1, with a section named `strata`. The Phase 4 and Phase 5 services refuse that name (`Unrecognized key`), because the configuration is a strict object in `service/src/config.ts`. Neither Step 28 of `docs/runbooks/phase-4-acceptance.md` nor Step 7 of `docs/runbooks/workstation-install.md` says to rename it to `engine`. The section was renamed by hand before the Phase 4 upgrade. Any other setup from before the rename fails the same way at its first upgrade.

*Fixed in `51d0508`.* A configuration with a `strata` section is now refused with the sentence `The configuration has a section named "strata". Rename it to "engine" in the configuration file, then try again.`, in place of Zod's `Unrecognized key`. Item 2 of Step 28 of `docs/runbooks/phase-4-acceptance.md` and Step 7 of `docs/runbooks/workstation-install.md` now say to rename the section. The service does not accept the old name, so the configuration file always names the section as the code does.

**F-2. `ssh-keygen -Y verify` does not return inside an SSH session on the workstation.** Severity: medium. Over SSH to OpenSSH for Windows 9.5p2, `ssh-keygen -Y verify` and `-Y check-novalidate` wait forever when their standard input is a file larger than 8,192 bytes, or any pipe, the pipe that Bun opens included. `release.txt` is 12,638 bytes. The same commands work in a process that was not started by the SSH server, such as one started through WMI. `install-release` checks the signature through `shared/src/release/verify.ts` and `shared/src/run.ts`, so it cannot be run over SSH, and neither can the checks in Step 4 of `workstation-install.md` or in `release.md`. The runbooks say that their windows "can be used over a remote connection". That holds for RustDesk, not for SSH. The cause inside the SSH server was not isolated.

*A limit, recorded in `b3c3fb0`.* `ssh-keygen -Y verify` reads the signed message only from its standard input, and the finding shows that a pipe hangs as well as a large file. No change to how the service starts ssh-keygen avoids the hang, so the code is unchanged apart from a comment in `shared/src/release/verify.ts`. The windows of `docs/runbooks/phase-5-acceptance.md`, `docs/runbooks/upgrades.md` and `docs/runbooks/workstation-install.md` now say that they can be used over a desktop connection such as RustDesk, and not in an SSH session, where no command that checks a release signature can finish. `docs/runbooks/release.md` says the same for the check on a second Windows machine. A process started through WMI, as in this run, also works, but no runbook describes it. Since 2026-12-22, "When only SSH is available" in `docs/runbooks/workstation-install.md` does.

**F-3. A turn left open while the service was down counts the whole gap as use.** Severity: medium. The dashboard read `1 person used the machine for 425 hours this month.` The Phase 1 database held a walk-up turn that started on 2026-12-03 and had its last request 10 minutes later. No service ran to end it until the Phase 4 service started on 2026-12-21, which ended it then with the reason `walk_up_quiet`. The scheduler ends a turn at the moment it notices that the quiet time has passed (`endTurn` in `service/src/scheduler/machine.ts` and `service/src/scheduler/turns.ts`), not at the end of that quiet time, and `heldSpans` in `service/src/stats/usage.ts` counts every turn up to its `ended_at`. The 18 days therefore count as held time in the dashboard, the Usage screen and the managers' figures. With the real data this shows for December. A later outage of the service with a turn open has the same effect for the length of the outage.

*Fixed in `4dad0ed`, `a824892` and `ae05633`.* A turn that the scheduler ends is now stored as ended at the moment the cause of its end happened, not at the moment the service noticed it. A turn that ends by going quiet (`walk_up_quiet`, `booked_quiet` or `booked_quiet_final`) ends when its quiet timer ran out. The timer is the one that applies to the turn: the walk-up quiet time, the booked quiet release, or the longer hold after `still here`. It pauses during recorded outages (S-22), so the stored end is never earlier than activity that the service accepted after an outage, such as `still here`. Without a recorded outage, as with the Phase 1 database of this run, which had no heartbeat, the end is the last activity plus the quiet time. A walk-up turn that reaches the S-08 limit (`queue_turn_over`) ends when the limit ran out, which also pauses during recorded outages. A walk-up turn ended by the start of a maintenance block, of another person's booking or of the holder's own booking (`maintenance`, `booking_starting` or `booking_started_own`) ends at that start, or at the turn's start if that is later. A block that starts earlier in the minute in which it was created counts from its creation. A booked turn ended by its booking's end (`booking_ended`, `booking_ended_continued` or `booking_chained`) ends at the booking's end, and its booking is completed then. When several of these ends are due at once, as after a restart, the earliest one is taken, and ends at the same instant keep the order of PA-30. A booked turn's booking is released or completed at the stored end, and when a block ends the turn, the booking is cancelled at the stored end. Held time in the dashboard, the Usage screen and the managers' figures is each turn from its start to its stored end, less the recorded outages in it, as the charge of a booking already was.

The fix does not cover the following. A turn that the holder keeps, as a walk-up turn after a booking or as the owner's next booked turn, starts when the service acts. After a downtime without a recorded outage, such a walk-up turn therefore counts from the restart until it goes quiet. A walk-up turn can also end later than it would have while the service ran. When another person's booking or a maintenance block started and ended entirely during a downtime without a recorded outage, and the holder's quiet time ran out after that start, the turn ends when its quiet time ran out, not at that start. Held time can then count the time between that start and the quiet end for both people. This needs a downtime without a heartbeat, so it is rare. Turns ended by the maintenance switch, by the holder, by an administrator, by a disabled account or by a cancelled booking are dated when the service acts, which is when the cause happens while the service runs. The person's own records (`/records`, `plugin/src/view/usage.ts`) count `Hours held` from each turn's start to its stored end without taking out recorded outages, because the client does not receive them. That figure can therefore exceed the administrator's figure for the same person by the recorded outages during the person's turns. No stored row was changed (see the follow-ups).

**Observations.**

- **O-1.** Through an SSH port forward, a client install or update took between 16 and 20 minutes, at about 80 KB/s, while the service serves the same files locally at several hundred MB/s. `irl-update` checks the plugin's files only after it has downloaded the programs, so the refusal of Step 28 came after 18 minutes.

  *Not changed.* `irl-update` downloads the new release's own installer and starts it, and that installer downloads and checks the plugin's files. Checking them before the installer is downloaded would mean downloading them twice, or changing how `irl-update` hands files to the installer. Neither is a small change, and the delay comes from the port forward, not from the service's own network path.
- **O-2.** The sentence of Step 11 names an account that may not enter a folder by its SID, not by its name.

  *Fixed in `1e16994` and `105b1a2`.* `install-release` now asks Windows for the name of each extra account and names it, such as `WORKSTATION\person`. The messages for a folder that belongs to another account, or that another account can replace, name that account in the same way. An account that Windows cannot name keeps its SID, and so does every account if Windows does not answer.
- **O-3.** In VS Code, Cmd+Shift+Escape opens the second client in a new editor group to the side, not as a tab of the same group.
- **O-4.** The Viewers screen did not change by itself when a browser signed in. `r` showed the browser and the used link.

  *Fixed in `4c22279`.* The Viewers screen reads the list again every 10 seconds while it is on screen, as the Hardware screen does every 15 seconds. It does not read while an action runs or a dialog is open.
- **O-5.** The database in use holds the test admin and the workstation's test device from the Phase 1 run. They were kept, because they were there before this run.

## Not tested

| Step | Reason |
|---|---|
| 18 | The owner said that nobody is on site and that the workstation cannot be restarted remotely. |
| 23, 24, and Step 29 on Linux and Windows | No Linux or Windows laptop was available. |
| 25, the card | It needs a second person on a second laptop. |
| 34 with a network share | Q-08 is open. |
| 47, the second and third readings | They were to follow during the week after the run, which was interrupted on 2026-12-23 (Part 13). |

## Follow-ups

1. F-1 and F-3 are fixed, and F-2 is a limit (see the findings). The fixes are on the branch `claude/phase-5-run-fixes` and are not yet in a release that was tested on the workstation. Release 0.5.0, installed on 2026-12-23, holds them.
2. Step 18, when somebody can reach the workstation in person.
3. Steps 23 and 24 and the laptop parts of Step 29, on a Linux laptop and a Windows laptop.
4. Part 11: set `ClearPageFileAtShutdown` to `1`, the owner to confirm the accounts and the power setting in the firmware, and the Windows Update window after Q-12.
5. Step 47: the second and third readings, and after 14 days the check of the log folders.
6. The copies of the Phase 1 data folders made before the run, `service-backup-20261221` and `service-secrets-backup-20261221` beside `<data-dir>`, hold the database and the student ID key unencrypted. They are kept for the owner to delete once the service is accepted.
7. The database in use keeps the walk-up turn of 2026-12-03 that F-3 describes, stored with an end on 2026-12-21 and about 425 hours of held time. The fix of F-3 does not change stored turns. The owner may correct its `ended_at` to its last request plus the walk-up quiet time, or leave it, in which case December 2026 keeps the figure.
