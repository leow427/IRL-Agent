# Phase 2 acceptance runbook

- **Status:** Run on 2026-12-11 and passed, with one finding (`docs/results/phase-2-acceptance.md`, F-1). F-1 was fixed the same day: the service now starts Basalt's reload itself, and Steps 26 to 28 describe that.
- **Engine:** Basalt (ARCHITECTURE.md D-55), run from a scheduled task as in the Phase 1 acceptance runbook. Its facts here (the engine restarting after a kill while a request was in flight, a model reload of about 222 s, and the `status.value` of `GET /v1/models` during the reload) were observed at the Phase 1 acceptance run of 2026-12-11 (`docs/results/phase-1-acceptance.md`), with Basalt 0.7.2 and the model of that time. Basalt 0.11.0 with the present model loads its weights in about 34 s (`docs/results/release-0.6.0-install.md`).
- **Purpose:** Show the Phase 2 result from ARCHITECTURE.md section 19 on the real workstation: section 4 (the sharing rules) works end to end. The run also carries the Phase 2 part of V-14, a workstation restart during a booking (Part 10). The Phase 1 part of V-14, the service killed during a reply, is Part 7 of the Phase 1 acceptance runbook and is not repeated here.
- **References:** S-nn, D-nn, V-nn and section numbers refer to ARCHITECTURE.md. PA-nn and OQ-n refer to `docs/plans/phase-2-sharing-rules.md`. "Phase 1 runbook, Step n" refers to `docs/runbooks/phase-1-acceptance.md`.
- **Pass:** Phase 2 is complete when every step below gives its expected result. Any step that does not becomes a follow-up task.

## How to use this runbook

The conventions of the Phase 1 runbook apply: the workstation is reached through RustDesk, in Windows PowerShell 5.1; each command is a single line, copied whole into the window named for the step; `curl.exe` is always written out, because `curl` is an alias for `Invoke-WebRequest`; a click can pause a console window (press Esc). Unlike Phase 1, Part 10 restarts the workstation. Before it, Step 2a checks that the workstation can be reached again after a restart: that RustDesk, Tailscale and the OpenSSH Server run as services that start automatically, that Tailscale connects before anyone signs in (its unattended mode), and that BitLocker asks for no PIN or startup key at boot. SSH over Tailscale is the second way in. Part 10 is skipped only if neither RustDesk nor SSH would come back.

- **Windows.**

  | Name | Opened as | Used for |
  |---|---|---|
  | **Window A** | "Run as administrator" | The owner's account (Person A in this runbook): admin calls, client calls, settings, Basalt checks |
  | **Window S** | "Run as administrator" | The service, in the foreground, printing its log lines |
  | **Window B** | "Run as administrator" | The second test account (Person B) on a second client. It is elevated so that Step 9 can write Person B's stream header file into `<secrets-dir>` |
  | **Window EA**, **Window EB** | Opened by Steps 10 and 9 | The event streams of Person A and Person B, read with `curl.exe -N` |

- **Session variables.** Window A uses `$repo`, `$cfg`, `$base`, `$key` and `$h` as in the Phase 1 runbook (Steps 1, 4 and 13), and `$s5`, the settings recorded in Step 5. Window B sets `$base`, `$keyB` and `$hB` in Step 8. Steps 18, 30 and 34 set `$bk`, the booking just made. If a window is closed, its device key cannot be recovered: enroll a new device for that account. For Person A, follow Step 37 items 3 and 4. For Person B, issue a new code in Window A with `Invoke-RestMethod -Method Post -Uri "$base/api/admin/users/<b-id>/codes" -Headers $h | Format-List code, expires_at`, then run Step 8, and Step 9 if the stream is needed. If Window A is closed after Step 5, reload the recorded settings with `$s5 = Get-Content -Raw "<secrets-dir>\settings-before-run.json" | ConvertFrom-Json`.
- **Secrets.** The owner's student ID and every device key stay out of command lines, history and the clipboard, as in Phase 1. Person B is a test account whose student ID, `0000001`, belongs to no person, so it is typed in the command. The event stream windows need the key in `curl.exe`'s `Authorization` header. Steps 9 and 10 write that header line to a file in `<secrets-dir>`, which only Administrators and SYSTEM can read, with `Set-Content`, a PowerShell command that starts no process, and `curl.exe` reads it with `-H "@<file>"`. The file is written with `-Encoding ascii` on purpose: curl.exe 8.22.0 on the workstation silently sends no `Authorization` header when the file is UTF-16LE, the Windows PowerShell 5.1 default for `>` and `Out-File`, and `-Encoding utf8` in 5.1 adds a byte order mark. Never write a header file with `>`, `Out-File` or `-Encoding utf8`. Step 41a deletes the files.
- **Event stream output.** The stream windows hide the `data:` line of each `status` event and the `: ping` comments, which arrive every 15 s (PA-40), so each event shows as an `event: <type>` line followed by its `data:` line. A `status` event shows as its `event: status` line only.
- **Stopping early.** If a step says stop and report, run Part 11 (Steps 40 to 41a) first, and Step 24's command if maintenance mode is on. Each step of Part 11 says what to skip when the run stopped before the step it depends on.
- **Times.** The service reports times in UTC, ending in `Z`. Durations below are checked against those times, not against the workstation's clock display.

### Values to record

Placeholders in angle brackets stand for values on the workstation, recorded in the owner's private notes, not in the repository.

| Placeholder | Meaning |
|---|---|
| `<repo-dir>` | The folder holding the repository copy |
| `<data-dir>` | The service's data folder, as set up with the Phase 1 runbook |
| `<secrets-dir>` | The service's secrets folder, as set up with the Phase 1 runbook |
| `<config-path>` | The service's configuration file, `<data-dir>\service.config.json` |
| `<engine-task>` | The name of the scheduled task that runs Basalt |
| `<model-id>` | The model ID that Basalt serves, as in the configuration's `engine.upstream_model` |
| `<a-id>`, `<b-id>` | The account IDs of Person A and Person B |
| `<ssh-target>` | The account and Tailscale name used to reach the workstation over SSH, in the form `user@name` |
| `<device-key>` | A device key. It is never typed: commands read it from a session variable, and the stream header files hold it |

The run also records the values named in the "Record" parts of the steps. They go into the results file (see "Results").

## Prerequisites

| Item | Expected | How to check |
|---|---|---|
| Phase 1 | The Phase 1 acceptance runbook has passed, and the owner's setup (Phase 1 runbook, Steps 4 to 13) is done on the real data and secrets folders | `docs/results/phase-1-acceptance.md` and the owner's notes |
| Repository | `<repo-dir>` holds the Phase 2 commit, copied as a `git archive` zip whose SHA-256 was checked on the workstation | Step 1 |
| Basalt | Runs from the scheduled task `<engine-task>`, which starts at boot, and its launcher runs without `--idle-unload` or `--idle-sleep`. A model that Basalt unloads when idle reads as a model outage (PA-23) | Step 2 |
| Sleep | The workstation never sleeps or hibernates on AC power. Either would read as a service outage | Step 2 |
| Remote access | After the restart in Part 10, the workstation can be reached through RustDesk, or through SSH over Tailscale, without anyone on site | Step 2a |
| Accounts | No account with student ID `0000001` exists yet | Step 7 refuses a duplicate |

## Part 1: Preparation

**Step 1. Install the Phase 2 code and run the tests.** Window A. Stop any running service first with Ctrl+C in Window S. If the Windows service `irl-agent` is installed, follow "A repeat run beside the installed service" in the Phase 1 runbook. About 1 minute.

```powershell
$repo = "<repo-dir>"; Set-Location $repo; bun --version; bun install --frozen-lockfile; bun test
```

Expected: `1.4.5`, an install with no changes to `bun.lock`, and a test summary with `0 fail`. Record the pass count. The tests are offline and include the Phase 2 end-to-end test (`service/test/e2e/phase2.test.ts`), which runs the main path of this runbook against a fake engine and a fake clock.

**Step 2. Check Basalt and sleep.** Window A. A few seconds.

```powershell
(Get-ScheduledTask -TaskName "<engine-task>").State; (Get-ScheduledTask -TaskName "<engine-task>").Triggers | ForEach-Object { $_.CimClass.CimClassName }; Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.CommandLine -match ' serve ' } | ForEach-Object { "idle options: " + ($_.CommandLine -match '--idle-(unload|sleep)\b') + ", lazy: " + ($_.CommandLine -match '--lazy\b') }; powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE | Select-String "AC Power Setting Index"; powercfg /query SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE | Select-String "AC Power Setting Index"
```

Expected: `Running`; a trigger list that includes `MSFT_TaskBootTrigger`; `idle options: False, lazy: False`; and two lines `Current AC Power Setting Index: 0x00000000`, standby and hibernate both off. The third command reads the command line of Basalt's running launcher (`basalt serve`) and prints only whether it carries an option, never the line itself. According to the help text of `basalt serve --help` for Basalt 0.7.2, read on the workstation on 2026-12-11, `--idle-unload SECONDS` unloads the model after that many seconds without requests, and `--lazy` starts the API unloaded and loads the model on the first request; `--idle-sleep SECONDS` is a Linux option. Without `--lazy`, Basalt therefore loads the model when it starts. The run of 2026-12-11 observed this at boot (V-02, Step 37). The launcher now starts with `--config`, and the same options can stand in that file, which this command does not read. Check that Basalt's configuration file sets none of `idle-unload`, `idle-sleep` and `lazy`. If the launcher is not running, read the `basalt serve` line of Basalt's start script instead and check it for the same options. Record each result.

If `idle options` is `True`, remove the option from the start script and restart Basalt (Phase 1 runbook, Steps 8 and 9) before the run. If standby or hibernate is not `0x00000000`, run `powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0` and run this step again. A missing boot trigger means Basalt will not start after the restart in Part 10 (V-02): record it. Step 37 then starts the task by hand.

**Step 2a. Check that the workstation can be reached after a restart.** Window A. A few seconds.

```powershell
Get-Service -Name RustDesk, Tailscale, sshd -ErrorAction SilentlyContinue | Format-Table Name, Status, StartType; & "$env:ProgramFiles\Tailscale\tailscale.exe" debug prefs 2>&1 | Select-String '"ForceDaemon"', 'running in server mode'; (Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction SilentlyContinue).KeyProtector | ForEach-Object { $_.KeyProtectorType }
```

Expected: the three services `RustDesk`, `Tailscale` and `sshd` (the OpenSSH Server), each `Running` and `Automatic`; one of two lines showing that Tailscale runs in unattended mode, so it connects at boot before anyone signs in: either `"ForceDaemon": true`, when this account may read Tailscale's settings, or a refusal containing `running in server mode`, when Tailscale runs unattended under another Windows account and refuses to show its settings to this one. Both mean unattended mode is on. Tailscale leaves `ForceDaemon` out when it is off, so no line at all means unattended mode is off; and a list of BitLocker key protectors without `TpmPin`, `TpmPinStartupKey`, `TpmStartupKey`, `Password` (a pre-boot password) or `ExternalKey`, any of which may stop the boot until someone is at the machine. An `ExternalKey` next to a TPM protector can be a recovery key that does not block the boot; the check still treats it as blocking, which errs on the safe side. No output from the last command means the system drive is not encrypted with BitLocker. Record each result.

Part 10 is run when no pre-boot PIN or startup key is found and at least one way in comes back: RustDesk `Running` and `Automatic`, or SSH, with `Tailscale` and `sshd` both `Running` and `Automatic` and Tailscale in unattended mode (`"ForceDaemon": true` or `running in server mode`). RustDesk connects through RustDesk's public rendezvous server, not over Tailscale, so RustDesk alone may carry Part 10. If RustDesk fails this step and Part 10 would rely on SSH alone, Step 33a's SSH rehearsal is required before Part 10, because these service checks cannot see a network rule that blocks SSH. Otherwise Part 10 is skipped and recorded as not run, with the reason.

**Step 3. Start the service.** Window S. A few seconds, then the window stays busy.

```powershell
Set-Location "<repo-dir>\service"; bun run start -- --config "<config-path>"
```

Expected: JSON log lines including `"event":"retention.ran"`, `"event":"scheduler.recovered"` with `"queueEntriesRemoved":0,"offersCleared":0,"bookingsActivated":0,"bookingsClosed":0`, and `"event":"service.started"` with `"port":8787`. The first start of the Phase 2 code applies database migration `0002`. No line contains a key or a student ID.

**Step 4. Check the owner's device and record the account ID.** Window A. Instant. If Window A no longer holds `$key`, enroll a new device first: Step 37 items 3 and 4, with the account ID from Phase 1 runbook Step 12.

```powershell
$cfg = "<config-path>"; $base = "http://127.0.0.1:8787"; (Invoke-RestMethod -Uri "$base/api/client/me" -Headers $h).user | Format-List id, display_name, role; Get-Date -Format o
```

Expected: `role : admin`, and the current time. Record the `id` as `<a-id>` and the time as the run start, used in Step 42.

**Step 5. Record the sharing settings.** Window A. Instant.

```powershell
$s5 = (Invoke-RestMethod -Uri "$base/api/admin/settings" -Headers $h).settings; $s5 | ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 "<secrets-dir>\settings-before-run.json"; $s5 | Format-List -Property booking.*, walk_up.*, turn.*, queue.*, machine.*
```

The settings are kept in `$s5` and in a file in `<secrets-dir>`, from which Steps 16a, 22 and 40 restore them. Expected: the defaults of section 4.4 (D-30): `booking.daily_cap_minutes` 300, `booking.horizon_days` 7, `booking.no_show_minutes` 5, `booking.quiet_release_minutes` 30, `booking.quiet_hold_minutes` 60, `booking.still_there_lead_minutes` 5, `booking.step_minutes` 15, `booking.lead_minutes` 30, `walk_up.queue_turn_minutes` 15, `walk_up.quiet_minutes` 10, `walk_up.booking_warning_minutes` {5, 1}, `turn.handover_grace_seconds` 60, `queue.claim_minutes` 2, `queue.contact_timeout_minutes` 2, `machine.capacity` 1. Record any value that differs. The steps that change a setting restore the value recorded here.

## Part 2: The model probe

**Step 6. Read the model list from Basalt with the engine key.** Window A. Instant.

```powershell
$ek = (Get-Content -Raw "<secrets-dir>\engine-api-key").Trim(); (Invoke-RestMethod -Uri "http://127.0.0.1:8080/v1/models" -Headers @{ Authorization = "Bearer $ek" }).data | ForEach-Object { "$($_.id) $($_.status.value)" }; Remove-Variable ek; (Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h) | Format-List @{ n = "model_available"; e = { $_.model.available } }, timers_paused
```

Expected: a line `<model-id> loaded`, then `model_available : True` and `timers_paused : False`. This is the reply the service's probe reads every 5 s (PA-23): the model is up only when it is listed with `status.value` `loaded`. The status while the model reloads is recorded in Step 27.

## Part 3: A second test account on a second client

**Step 7. Create Person B and issue a code.** Window A. Instant.

```powershell
$u = (Invoke-RestMethod -Method Post -Uri "$base/api/admin/users" -Headers $h -ContentType "application/json; charset=utf-8" -Body (@{ display_name = "Person B"; student_id = "0000001"; role = "staff" } | ConvertTo-Json)).user; $u | Format-List id, display_name, role; Invoke-RestMethod -Method Post -Uri "$base/api/admin/users/$($u.id)/codes" -Headers $h | Format-List code, expires_at
```

Expected: `display_name : Person B`, `role : staff`, and a one-time code with its expiry, 10 minutes ahead. Record the `id` as `<b-id>`. Do Step 8 within the 10 minutes.

**Step 8. Enroll the second client.** Window B. A prompt, then about a second.

```powershell
$base = "http://127.0.0.1:8787"; $code = Read-Host "One-time code"; $r = Invoke-RestMethod -Method Post -Uri "$base/api/device/enroll" -ContentType "application/json; charset=utf-8" -Body (@{ student_id = "0000001"; code = $code; device_name = "Second client"; platform = "windows" } | ConvertTo-Json); $keyB = $r.device_key; $hB = @{ Authorization = "Bearer $keyB" }; $r.user | Format-List id, display_name, role
```

Expected: `id : <b-id>`, `display_name : Person B`, `role : staff`. The device key is in `$keyB` and is not shown.

## Part 4: The event stream

**Step 9. Open Person B's event stream.** Window B. A new window, Window EB, opens at once.

```powershell
Set-Content -NoNewline -Encoding ascii "<secrets-dir>\stream-b.header" "Authorization: Bearer $keyB"; Start-Process powershell -ArgumentList "-NoExit", "-Command", "`$host.UI.RawUI.WindowTitle = 'Window EB'; curl.exe -sSN -H '@<secrets-dir>\stream-b.header' $base/api/client/events | Select-String -NotMatch -Pattern '^data: .{2}type.{3}status', '^: ping', '^\s*$'"
```

The first command writes the header line, with the key, to an Administrators-only file, and the stream reads it from there. Expected: Window EB shows `event: status` at once: the stream sends a full status snapshot on connect (section 8.3). If Window EB shows nothing for 30 s, the filter may be holding the output back: close Window EB and run the command again without the part from `| Select-String` up to, but not including, the closing `"`, which stays. The pings and status data then show as well. With `-sS`, curl.exe stays quiet except for errors, so a refused connection still shows.

**Step 10. Open Person A's event stream.** Window A. Window EA opens at once.

```powershell
Set-Content -NoNewline -Encoding ascii "<secrets-dir>\stream-a.header" "Authorization: Bearer $key"; Start-Process powershell -ArgumentList "-NoExit", "-Command", "`$host.UI.RawUI.WindowTitle = 'Window EA'; curl.exe -sSN -H '@<secrets-dir>\stream-a.header' $base/api/client/events | Select-String -NotMatch -Pattern '^data: .{2}type.{3}status', '^: ping', '^\s*$'"
```

Expected: `event: status` in Window EA. Both stream windows stay open until Part 10. Each later change of the machine adds an `event: status` line to both.

## Part 5: Walk-up, the queue, the offer and the turn limit

The queue turn length (S-08) is lowered from 15 to 2 minutes for this part and restored in Step 16a.

**Step 11. Lower the queue turn length.** Window A. Instant.

```powershell
(Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/walk_up.queue_turn_minutes" -Headers $h -ContentType "application/json" -Body '{"value":2}').settings."walk_up.queue_turn_minutes"
```

Expected: `2`. The change is audited as `setting.changed`.

**Step 12. Person A walks up.** Window A. Usually under 30 s. Do Steps 13 and 14 within 8 minutes of this step: otherwise Person A's 10-minute quiet lapse (S-11) ends the turn before the 2-minute limit does.

```powershell
$body = @{ model = "irl"; messages = @(@{ role = "user"; content = "Reply with the single word: ready" }) } | ConvertTo-Json -Depth 5; (Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400).choices[0].finish_reason; $st = Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h; $st.machine | Format-List phase, held_by_you; $st.your_turn | Format-List kind, limit_at, quiet_release_at
```

Expected: `stop`; `phase : walk_up`, `held_by_you : True`; `kind : walk_up`, an empty `limit_at` (nobody waits, so the turn has no limit, S-07), and a `quiet_release_at` 10 minutes after the reply ended (S-11). Window EA shows `event: turn_started` with `"kind":"walk_up"`.

**Step 13. Person B is refused, and is not queued.** Window B. Instant.

```powershell
$body = @{ model = "irl"; messages = @(@{ role = "user"; content = "Reply with the single word: ready" }) } | ConvertTo-Json -Depth 5; try { (Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $hB -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400).choices[0].finish_reason } catch { $_.ErrorDetails.Message }; (Invoke-RestMethod -Uri "$base/api/client/status" -Headers $hB).queue | Format-List your_position
```

Expected: a JSON error with `"code":"machine_busy"` and details with `"reason":"held"`, `"queue_position":null` and `"free_at":null`, because a walk-up turn with nobody waiting and nothing booked has no expected end (S-07, PA-45); then an empty `your_position`. A refused request never joins the queue (section 4.5).

**Step 14. Person B joins the queue.** Window B, then Window A. Instant.

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/client/queue" -Headers $hB | Format-List position, offered; Get-Date -Format o
```

Expected: `position : 1`, `offered : False`, and the time. Then in Window A, run `(Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).your_turn | Format-List limit_at`. Expected: `limit_at` 2 minutes after the join (S-08 with the lowered setting).

**Step 15. The limit ends Person A's turn and Person B is offered the machine.** Wait for Window EB to show `event: offer`, about 2 minutes after Step 14. Then, within 2 minutes (the claim window, S-18), run in Window B (usually under 30 s):

```powershell
(Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $hB -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400).choices[0].finish_reason; (Invoke-RestMethod -Uri "$base/api/client/status" -Headers $hB).machine | Format-List phase, held_by_you
```

Expected, before the command: Window EA shows `event: turn_ended` with `"reason":"queue_turn_over"`, and Window EB shows `event: offer` with an `expires_at` 2 minutes ahead. After the command: `stop`, `phase : walk_up` and `held_by_you : True`, and Window EB shows `event: turn_started` with `"kind":"walk_up"`. If the offer lapses before the request, Window EB shows `event: queue_removed` with `"reason":"offer_lapsed"` (OQ-1): repeat from Step 12.

**Step 16. Release Person B's turn.** Window B. Instant.

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/client/release" -Headers $hB
```

Expected: `released` `True`.

**Step 16a. Restore the queue turn length.** Window A. Instant.

```powershell
(Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/walk_up.queue_turn_minutes" -Headers $h -ContentType "application/json" -Body (@{ value = $s5."walk_up.queue_turn_minutes" } | ConvertTo-Json)).settings."walk_up.queue_turn_minutes"
```

Expected: the value recorded in Step 5, `15` by default.

## Part 6: A booking with "I'm here", the card and early release

For this part and Parts 9 and 10, the booking lead time (S-26) is lowered from 30 to 0 minutes and the step (S-17) from 15 to 5 minutes, so that a booking can start within minutes. Both are restored in Step 40. The quiet release (S-09) is lowered in Step 20 and restored in Step 22. Each is restored to the value recorded in Step 5.

**Step 17. Lower the lead time and the step.** Window A. Instant.

```powershell
(Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/booking.lead_minutes" -Headers $h -ContentType "application/json" -Body '{"value":0}').settings."booking.lead_minutes"; (Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/booking.step_minutes" -Headers $h -ContentType "application/json" -Body '{"value":5}').settings."booking.step_minutes"
```

Expected: `0`, then `5`.

**Step 18. Book 30 minutes, starting 5 to 10 minutes from now.** Window A. Instant.

```powershell
$s = [DateTime]::UtcNow.AddMinutes(10); $s = $s.AddTicks(-($s.Ticks % 3000000000)); $bk = (Invoke-RestMethod -Method Post -Uri "$base/api/client/bookings" -Headers $h -ContentType "application/json; charset=utf-8" -Body (@{ start_at = $s.ToString("s") + "Z"; end_at = $s.AddMinutes(30).ToString("s") + "Z" } | ConvertTo-Json)).booking; $bk | Format-List id, start_at, end_at, state
```

Expected: the booking with `state : scheduled`, its start on a 5-minute step of the lab's clock, and its end 30 minutes later. Record the start and the end. Window EA and Window EB each show `event: status`, because the next booking is part of every person's status (S-19).

**Step 19. The booking's start arrives.** At the recorded start, Window EA shows `event: booking_ready`. Then run in Window A (instant):

```powershell
(Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).machine.reserved | Format-List booking_id, yours, no_show_at, end_at
```

Expected: `yours : True`, the `booking_id` of Step 18, and `no_show_at` 5 minutes after the start (S-04). Do Step 20 before `no_show_at`, or the booking is released as a no-show. A request from Person B now is refused with `"reason":"reserved"`.

**Step 20. "I'm here", then lower the quiet release.** Window A. Instant.

```powershell
(Invoke-RestMethod -Method Post -Uri "$base/api/client/here" -Headers $h).turn | Format-List kind, started_at; (Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/booking.quiet_release_minutes" -Headers $h -ContentType "application/json" -Body '{"value":7}').settings."booking.quiet_release_minutes"; Get-Date -Format o
```

Expected: `kind : booked` (S-14) and a `started_at` at the time of "I'm here", then `7`, and the time. With a 7-minute quiet release and the 5-minute card lead, the still-there card (S-10) is due 2 quiet minutes after "I'm here". Window EA shows `event: turn_started` with `"kind":"booked"`.

**Step 21. The still-there card arrives.** About 2 minutes after Step 20, Window EA shows `event: card` with `"type":"still_there"` and a `release_at`. Then run in Window A (instant):

```powershell
$st = Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h; $st.cards | Format-List type, release_at; $st.your_turn | Format-List kind, ends_at, quiet_release_at, still_here
```

Expected: a card of type `still_there` whose `release_at` equals `quiet_release_at`, 7 minutes after Step 20; `kind : booked`; `ends_at` equal to the booking's end; `still_here : False`. Do Step 22 before `release_at`.

**Step 22. Release early and restore the quiet release.** Window A. Instant.

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/client/release" -Headers $h; (Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).bookings | Where-Object id -eq $bk.id | Format-List state, end_reason, started_at, ended_at; (Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/booking.quiet_release_minutes" -Headers $h -ContentType "application/json" -Body (@{ value = $s5."booking.quiet_release_minutes" } | ConvertTo-Json)).settings."booking.quiet_release_minutes"
```

Expected: `released` `True`; `state : released`, `end_reason : early_end`, and `ended_at` at the release (S-05). Then the value recorded in Step 5, `30` by default. Window EA shows `event: turn_ended` with `"reason":"released"`, and the machine is free.

## Part 7: Maintenance mode on and off

**Step 23. Switch maintenance mode on.** Window A, then Window B. Instant.

```powershell
(Invoke-RestMethod -Method Put -Uri "$base/api/admin/maintenance/mode" -Headers $h -ContentType "application/json" -Body '{"on":true}').mode; (Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).machine | Format-List phase
```

Expected: `True`, then `phase : maintenance`. The change is audited as `maintenance.mode_changed`. Then in Window B, run Step 13's command. Expected: `"code":"machine_busy"` with `"reason":"maintenance"`.

**Step 24. Switch maintenance mode off.** Window A. Instant.

```powershell
(Invoke-RestMethod -Method Put -Uri "$base/api/admin/maintenance/mode" -Headers $h -ContentType "application/json" -Body '{"on":false}').mode; (Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).machine | Format-List phase
```

Expected: `False`, then `phase : free`.

## Part 8: A model outage

Stopping Basalt's engine makes the model unavailable while Basalt reloads it, about 222 s at the Phase 1 run and well under a minute with the present model. Two failed probes, 5 s apart, open a model outage from the first of them; one successful probe closes it (PA-23). While it is open, the pausable timers stand still (S-22). The detailed health check of section 8.2 came with Phase 5 (Phase 1 plan, OQ-19). The Phase 5 runbook uses it, and this part does not check it.

**Step 25. Person A walks up and records the quiet lapse.** Window A. Usually under 30 s.

```powershell
(Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400).choices[0].finish_reason; $q0 = (Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).your_turn.quiet_release_at; $q0
```

Expected: `stop`, and a time 10 minutes after the reply (S-11). Record it as Q0. Do Step 26 at once.

**Step 26. Stop Basalt's engine.** Window A. Instant.

```powershell
Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.CommandLine -match '--serve\b' -and $_.CommandLine -notmatch ' serve ' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }; Get-Date -Format o
```

Expected: one process ID and the time. This is the command of Phase 1 runbook Step 25: it stops only the engine. Basalt's server starts a new one only when a request arrives (F-1), so the service sends one itself once its probe has failed twice. Within about 10 s, Window S shows `"event":"model.unavailable"` and both stream windows show `event: status`.

**Step 27. Check the paused state and the model's status.** Window A, 15 to 30 s after Step 26, because the present model is back within about a minute. Instant.

```powershell
$st = Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h; $st | Format-List @{ n = "model_available"; e = { $_.model.available } }, timers_paused, @{ n = "quiet_release_at"; e = { $_.your_turn.quiet_release_at } }; $ek = (Get-Content -Raw "<secrets-dir>\engine-api-key").Trim(); (Invoke-RestMethod -Uri "http://127.0.0.1:8080/v1/models" -Headers @{ Authorization = "Bearer $ek" }).data | ForEach-Object { "$($_.id) $($_.status.value)" }; Remove-Variable ek
```

Expected: `model_available : False`, `timers_paused : True`, and an empty `quiet_release_at`: while the timers are paused no deadline is reported (S-22). Then `<model-id> loading`, or `<model-id> unloaded` in the first seconds. Record the status value shown. Window S shows `"event":"model.wake_sent"` about 10 s after Step 26: the service's request that starts the reload (F-1).

**Step 28. Wait for the reload and check that the timers resumed, extended.** Window A. Run `(Invoke-RestMethod http://127.0.0.1:8080/health) | Format-List loaded, loading, percent` every 15 seconds until `loaded : True`, about a minute after Step 26. Within 5 s of that, Window S shows `"event":"model.available"`. Then run (instant):

```powershell
$st = Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h; $st | Format-List @{ n = "phase"; e = { $_.machine.phase } }, @{ n = "model_available"; e = { $_.model.available } }, timers_paused; $q1 = $st.your_turn.quiet_release_at; $q1; "extended by: " + (([DateTime]$q1) - ([DateTime]$q0)).TotalSeconds + " s"
```

Expected: `phase : walk_up` (Person A still holds the turn), `model_available : True`, `timers_paused : False`, and a `quiet_release_at` later than Q0 by the outage: the time from the `model.unavailable` line to the `model.available` line in Window S, plus about 5 s, one probe interval. The outage starts when the first failed probe starts, and `model.unavailable` is logged only after the second failed probe finishes. Record both times and the extension. If `/health` does not show `loaded : True` within 6 minutes of Step 26, record its output, then stop and report.

**Step 29. Release the turn.** Window A. Instant.

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/client/release" -Headers $h
```

Expected: `released` `True`.

## Part 9: Maintenance mode during a booking

OQ-2: switching maintenance mode on during a booked turn ends the turn and cancels the booking. The owner is notified in the client, the booking is not counted as a no-show, and the time from the switch to the booking's end returns to the cap. The time held before the switch stays charged (owner decision, 2026-12-11).

**Step 30. Record today's cap use and book 30 minutes.** Window A. Instant. As in Step 18, the booking starts 5 to 10 minutes from now. Run this part so that the booking does not cross the lab's local midnight.

```powershell
$c0 = (Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).cap[0]; $c0 | Format-List day, charged_ms, cap_ms; $s = [DateTime]::UtcNow.AddMinutes(10); $s = $s.AddTicks(-($s.Ticks % 3000000000)); $bk = (Invoke-RestMethod -Method Post -Uri "$base/api/client/bookings" -Headers $h -ContentType "application/json; charset=utf-8" -Body (@{ start_at = $s.ToString("s") + "Z"; end_at = $s.AddMinutes(30).ToString("s") + "Z" } | ConvertTo-Json)).booking; $bk | Format-List id, start_at, end_at, state
```

Expected: today's local day with its `charged_ms`, which includes the time Part 6's booking held the machine; then the new booking with `state : scheduled`. Record `charged_ms` and the start.

**Step 31. Start the booking with "I'm here".** Window A, after Window EA shows `event: booking_ready` at the start. Instant.

```powershell
(Invoke-RestMethod -Method Post -Uri "$base/api/client/here" -Headers $h).turn | Format-List kind, started_at
```

Expected: `kind : booked`.

**Step 32. Switch maintenance mode on during the booked turn.** Window A, 1 to 3 minutes after Step 31. Instant.

```powershell
Get-Date -Format o; (Invoke-RestMethod -Method Put -Uri "$base/api/admin/maintenance/mode" -Headers $h -ContentType "application/json" -Body '{"on":true}').mode; (Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).bookings | Where-Object id -eq $bk.id | Format-List state, end_reason, ended_at; $c1 = (Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).cap | Where-Object day -eq $c0.day; "charged for this booking: " + ($c1.charged_ms - $c0.charged_ms) / 1000 + " s"
```

Expected: the time of the switch; `True`; `state : cancelled` (not `no_show`), `end_reason : maintenance`, and `ended_at` at the switch; then a charge equal to the time from the booking's start to the switch, to within a second. The remaining time of the booking is credited back to the cap. Window EA shows `event: turn_ended` with `"reason":"maintenance"` and `event: booking_cancelled` with `"by":"maintenance"`: this is the notice the owner's client receives.

**Step 33. Switch maintenance mode off.** Window A. Run Step 24's command. Expected: `False`, then `phase : free`.

## Part 10: V-14, Phase 2 part (a workstation restart during a booking)

The workstation is restarted while Person A holds a booked turn. After the restart the service records the time from its last heartbeat to its start as a service outage (PA-22), and the startup repair restores the sharing state (Task 10). Expected: the booking is restored with its end unchanged, the paused timers are extended by the downtime, and the downtime is credited to the cap. Run this part only if Step 2a found a way back in (RustDesk, or SSH over Tailscale) and no pre-boot PIN or startup key. Both stream windows end with the restart. The service runs in the foreground in this phase, so it is started again by hand (Phase 5 moves it to a Windows service).

**Step 33a. Rehearse both ways back in.** Optional, but required when only SSH passed Step 2a: the service checks of Step 2a cannot see a network rule that blocks SSH. From the owner's laptop, before the booking of Step 34.

1. Over Tailscale, run `ssh <ssh-target> powershell -NoProfile -Command Get-Service RustDesk`. Expected: the RustDesk service with status `Running`. Running PowerShell explicitly works whether the OpenSSH default shell is cmd.exe or PowerShell. This confirms the second way in works before it may be needed.
2. In Window A, run `rundll32.exe user32.dll,LockWorkStation` (Win+L would lock the laptop instead), then sign in again over RustDesk. Expected: the sign-in screen appears in RustDesk and the sign-in succeeds, as it must after the restart.

Record each result. A failure here is reported before Part 10 is run.

**Step 34. Record the lab-local day and book 60 minutes.** Window A. Instant. As in Step 18, the booking starts 5 to 10 minutes from now. Run this part so that the booking starts and ends on the same lab-local day.

```powershell
$d = (Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).cap[0].day; "day: $d"; $s = [DateTime]::UtcNow.AddMinutes(10); $s = $s.AddTicks(-($s.Ticks % 3000000000)); $bk = (Invoke-RestMethod -Method Post -Uri "$base/api/client/bookings" -Headers $h -ContentType "application/json; charset=utf-8" -Body (@{ start_at = $s.ToString("s") + "Z"; end_at = $s.AddMinutes(60).ToString("s") + "Z" } | ConvertTo-Json)).booking; $bk | Format-List id, start_at, end_at, state
```

Expected: the lab-local day, then the booking with `state : scheduled` and an end 60 minutes after its start. Record the day as D.

**Step 34a. Start the booking with "I'm here".** Window A, after Window EA shows `event: booking_ready` at the start. Instant.

```powershell
(Invoke-RestMethod -Method Post -Uri "$base/api/client/here" -Headers $h).turn | Format-List kind, started_at
```

Expected: `kind : booked`.

**Step 35. Record the booked turn's deadlines and the cap use.** Window A, at least 1 minute after Step 34a. Instant.

```powershell
$st = Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h; $st.your_turn | Format-List kind, ends_at, quiet_release_at; "charged_ms: " + ((Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).cap | Where-Object day -eq $d).charged_ms
```

Expected: `kind : booked`, `ends_at` at the booking's end, a `quiet_release_at` 30 minutes after "I'm here", and the `charged_ms` of day D. Record `ends_at` as E0, `quiet_release_at` as R0 and `charged_ms` as C0, in the notes: the session variables do not survive the restart.

**Step 36. Restart the workstation.** Window A. The RustDesk session ends.

```powershell
Get-Date -Format o; Restart-Computer -Force
```

Expected: the time, then the workstation restarts. Record the time as T0. Window S's service ends with the system, without a clean stop.

**Step 37. Start the service again and enroll a new device for Person A.** Reconnect with RustDesk once the workstation has started, and sign in. If only SSH comes back, SSH is a recovery path: run `ssh <ssh-target> powershell -NoProfile -Command Restart-Service RustDesk`, then reconnect over RustDesk to continue. Open Window A and Window S, both with "Run as administrator".

1. In Window A, run Phase 1 runbook Step 9's command until it shows `loaded : True`. Basalt's task starts at boot, and without `--lazy` Basalt loads the model as it starts, as its help text documents (Step 2). The run of 2026-12-11 confirmed this for Basalt 0.7.2 (V-02, Basalt starting at boot). It has not been checked for Basalt 0.11.0. Record the time of sign-in and the time `loaded : True` first showed. If `/health` still refuses connections about 5 minutes after sign-in, run `Start-ScheduledTask -TaskName "<engine-task>"`, record that V-02 failed, and continue with Phase 1 runbook Step 9's command. If `/health` answers but shows neither `loaded : True` nor `loading : True`, Basalt has started without loading the model: record it as a V-02 failure, then stop and report. Record the V-02 result either way. Starting the service before the model is loaded would add a model outage to the service outage. Both pause the timers and both are credited, so the checks of Step 38 still hold, but the extension is then longer than the downtime.
2. In Window S, run Step 3's command before E0. If the service cannot be started before E0, the booking has ended during the downtime: record it, then stop and report. Expected: as in Step 3, with `"bookingsActivated":0,"bookingsClosed":0` in `scheduler.recovered`. Record the `ts` of the `service.started` line as T1.
3. In Window A, run `$repo = "<repo-dir>"; $cfg = "<config-path>"; $base = "http://127.0.0.1:8787"; Set-Location "$repo\service"; bun run setup issue-code --config $cfg --user <a-id>`. Expected: a one-time code for `<a-id>`.
4. In Window A, run Phase 1 runbook Step 13's command, with the owner's student ID and the code. Expected: as there. The new device key is in `$key` and `$h`.

**Step 38. Check the restored booking, the extended timers and the cap.** Window A. Instant. Replace `<R0>`, `<C0>` and `<D>` with the values recorded in Steps 34 and 35.

```powershell
$st = Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h; $st.machine | Format-List phase, held_by_you; $st.your_turn | Format-List kind, ends_at, quiet_release_at; $c1 = ((Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).cap | Where-Object day -eq "<D>").charged_ms; "timers extended by: " + (([DateTime]$st.your_turn.quiet_release_at) - ([DateTime]"<R0>")).TotalSeconds + " s"; "credited to the cap: " + (<C0> - $c1) / 1000 + " s"
```

Expected:
- `phase : booked` and `held_by_you : True`: Person A still holds the booked turn (section 4.5).
- `kind : booked` and `ends_at` equal to E0: the booking's end does not move (S-22).
- The two figures equal to within a second, and each close to the downtime, the time from T0 to T1. The service's last heartbeat is at most 5 s before it ended, and Windows may have taken some seconds after T0 to end it, so the figures may differ from T1 − T0 by those amounts. Record T0, T1 and both figures.

If a stream is opened for Person A after the restart, `booking_ready`, a card that is due and warnings that have passed may arrive a second time. The service keeps the record of sent notifications in memory only, so a restart sends them once more. This is accepted behavior, not a fault.

**Step 39. Release the booking.** Window A. Instant.

```powershell
Invoke-RestMethod -Method Post -Uri "$base/api/client/release" -Headers $h; (Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).bookings | Select-Object -First 1 | Format-List id, state, end_reason
```

Expected: `released` `True`, then the Part 10 booking with `state : released` and `end_reason : early_end`.

## Part 11: Restore and clean up

**Step 40. Restore the changed settings and compare all settings with Step 5.** Window A. Instant.

```powershell
$s5 = Get-Content -Raw "<secrets-dir>\settings-before-run.json" | ConvertFrom-Json; foreach ($k in "walk_up.queue_turn_minutes", "booking.quiet_release_minutes", "booking.lead_minutes", "booking.step_minutes") { Invoke-RestMethod -Method Put -Uri "$base/api/admin/settings/$k" -Headers $h -ContentType "application/json" -Body (@{ value = $s5.$k } | ConvertTo-Json) | Out-Null }; (Invoke-RestMethod -Uri "$base/api/admin/settings" -Headers $h).settings | Format-List -Property booking.*, walk_up.*, turn.*, queue.*, machine.*
```

The settings recorded in Step 5 are read back from their file, because the restart cleared `$s5`. The command restores all four settings this run changes, so it also covers a run that stopped early. Expected: every value equal to the one recorded in Step 5. If the run stopped before Step 5, skip this step: no setting was changed.

**Step 41. Cancel the run's bookings, remove its devices and disable Person B.** Window A. Instant.

```powershell
(Invoke-RestMethod -Uri "$base/api/client/bookings" -Headers $h).bookings | Where-Object { $_.state -in "scheduled", "active" } | ForEach-Object { Invoke-RestMethod -Method Delete -Uri "$base/api/client/bookings/$($_.id)" -Headers $h | Out-Null; "cancelled booking $($_.id)" }; (Invoke-RestMethod -Uri "$base/api/admin/devices" -Headers $h).devices | Format-Table id, name, user_id, user_display_name, enrolled_at
```

Expected: a `cancelled booking` line for each of Person A's bookings still scheduled or running, none after a complete run, then the device list. Delete Person B's device, if Step 8 ran, and the device whose key was lost in the restart (Person A's device from before Step 37), if Step 37 ran, each with `Invoke-RestMethod -Method Delete -Uri "$base/api/admin/devices/<device id>" -Headers $h`. Then, if Step 7 ran, disable the test account with `(Invoke-RestMethod -Method Post -Uri "$base/api/admin/users/<b-id>/disable" -Headers $h).user | Format-List id, status`. Expected: `status : disabled`. Disabling the account also cancels any booking of Person B's and removes Person B from the queue (section 5.7). Close Window B and any stream window still open.

**Step 41a. Delete the run's files.** Window A. Instant.

```powershell
Remove-Item "<secrets-dir>\stream-a.header", "<secrets-dir>\stream-b.header", "<secrets-dir>\settings-before-run.json" -ErrorAction SilentlyContinue; Get-ChildItem "<secrets-dir>" | Select-Object Name
```

Expected: only the service's own files, `student-id-key` and `engine-api-key`, plus `engine-key-before-phase-1` if the Phase 1 run left it, and `booking-site-key` where the booking page is set up. A file that an early stop never created is skipped without an error. The header files held device keys, which Step 41 has already revoked or which the restart replaced.

**Step 42. Verify the audit log.** Window A. Instant.

```powershell
Invoke-RestMethod -Uri "$base/api/admin/audit/verify" -Headers $h | Format-List ok, checked; $all = @(); $after = 0; do { $p = Invoke-RestMethod -Uri "$base/api/admin/audit?limit=500&after_id=$after" -Headers $h; $all += $p.entries; $after = $p.next_after_id } while ($after); $all | Where-Object { [DateTime]$_.at -ge [DateTime]"<run start>" } | Format-Table at, action
```

Replace `<run start>` with the time recorded in Step 4. Expected: `ok : True` and a `checked` count; the entries since the run start include `user.created` and `code.issued` (Step 7), `device.enrolled` (Steps 8 and 37), `setup.code_issued` (Step 37 item 3), `setting.changed` for every setting change, `maintenance.mode_changed` (Steps 23, 24, 32 and 33) and `device.removed` and `user.disabled` (Step 41). Record the count.

## Notes

- **Repeated notifications after a restart.** Notification records are kept in memory only. After any restart of the service, `booking_ready`, a card that is due, and warnings that have passed are sent once more to open streams. This is accepted.
- **A request while the model reloads.** A request sent during a reload waits up to 300 s for its first byte (`gateway.first_byte_timeout_seconds`). If the reload takes longer, it fails with `model_unavailable`, and sending it again once `/health` shows `loaded : True` succeeds (PA-46). The request still starts or keeps the turn, and the timers stay paused until the probe succeeds.
- **Stopping the service.** Ctrl+C in Window S stops the service cleanly: it writes a final heartbeat, logs `service.stopping` and `service.stopped`, and exits. The next start counts the outage from that heartbeat.

## Results

Record the run in `docs/results/phase-2-acceptance.md`, in the form of `docs/results/phase-1-acceptance.md`: the date, the versions (Basalt, Bun, the repository commit), each step's result and recorded values, and any deviation with its reason. For the model outage (Part 8) record the `model.unavailable` and `model.available` times, the status value seen during the reload, and the extension. For V-14, Phase 2 part (Part 10), record T0, T1, E0 against the restored end, and both figures of Step 38. The results contain no key, student ID other than the test ID `0000001`, account name other than Person A and Person B, or private path.
