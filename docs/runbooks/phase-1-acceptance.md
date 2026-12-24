# Phase 1 acceptance runbook

- **Status:** Run on 2026-12-11 and passed (`docs/results/phase-1-acceptance.md`). Revised for Basalt after that run, from what the run observed.
- **Engine:** Basalt (ARCHITECTURE.md D-55), which replaced Strata. Basalt runs from a scheduled task as a launcher (`basalt.exe serve`), a Python server that holds port 8080, and an engine (`basalt.exe --serve`). Its facts here (its processes, its logs, and a model reload of about 222 s) were observed at the run of 2026-12-11, with Basalt 0.7.2 and the model of that time. Basalt 0.11.0 with the present model loads its weights in about 34 s (`docs/results/release-0.6.0-install.md`).
- **Purpose:** Show the Phase 1 result from ARCHITECTURE.md section 19 on the real workstation: the owner can enroll a device and use the model through the service. The run also repeats the V-15 marker search with all traffic through the gateway, and runs the Phase 1 part of V-14 (Part 7).
- **References:** "Phase 1 plan, OQ-n" refers to the owner decisions recorded under "Owner Decisions Recorded" in `docs/plans/phase-1-control-service-core.md` (decision n of `docs/plans/phase-1-progress.md` is OQ-(n + 3)). D-nn and section numbers refer to ARCHITECTURE.md.
- **Pass:** Phase 1 is complete when every step below gives its expected result. Any step that does not becomes a follow-up task.

## How to use this runbook

The steps are written for a desktop session on the workstation over RustDesk, in Windows PowerShell 5.1. SSH also reaches it, but shows no dialog and no Notepad window. No step needs anyone on site, and no step restarts the machine.

- **A repeat run beside the installed service.** Since Phase 5 the Windows service `irl-agent` holds ports 8787 and 8788, so nobody can use the lab's model through it during such a run. Before Step 2, run in Window A `Disable-ScheduledTask "IRL Agent watchdog"; sc.exe config irl-agent start= disabled; Stop-Service irl-agent`. After the run, stop the test service, then run `sc.exe config irl-agent start= auto; Start-Service irl-agent; Enable-ScheduledTask "IRL Agent watchdog"`. Use new test folders, and set `engine.api_key_file` to the key file of the installed service. Use that file wherever a step names `<secrets-dir>\engine-api-key`, and leave out Steps 7 and 8. Step 7 would give Basalt another key and lock out the installed service.
- **One command per step.** Each command is a single line, to be copied whole into the window named for the step.
- **Windows.** The run uses three PowerShell windows, each opened with "Run as administrator":

  | Name | Used for |
  |---|---|
  | **Window A** | Setup, the client requests and the V-15 commands |
  | **Window S** | The service, which runs in the foreground and prints its log lines |
  | **Window B** | Checks, the engine stop and the service kill while Window A is busy (Steps 23, 25, 26 and 36) |

  All three are elevated. Setup must be elevated (Phase 1 plan, OQ-15), and Step 4 restricts the data folder to Administrators and SYSTEM, so the service must run elevated too. Phase 5 moves the service to its own account. Step 19, which is optional, uses a fourth window, **Window C**, a normal PowerShell window that is not elevated.
- **Session variables.** Steps 1 and 4 set variables (`$repo`, `$cfg`, `$base`) in Window A, and Step 13 sets `$key` and `$h`. Later steps in the same window use them. If Window A is closed, open a new elevated window and set the first three again with `$repo = "<repo-dir>"; $cfg = "<data-dir>\service.config.json"; $base = "http://127.0.0.1:8787"`. The device key cannot be recovered: get a new code with `issue-code` (Step 34) and repeat Step 13. Later steps also use:
  - `$body`, set in Step 15 and used in Step 27. To set it again, run the first statement of Step 15 (up to the first `;`).
  - `$t0`, set in Step 20 and used in Steps 28 and 30. Set it again from the recorded value with `$t0 = "<recorded t0>"`. Never run Step 20 again for this: a later start time makes the scans skip files changed before it, and they would pass falsely.
  - `BENCH_MARKER_SEED` and `IRL_DEVICE_KEY`, set in Step 21. After enrolling again, repeat Step 21.
- **Console pauses.** A click inside a PowerShell window can put it into selection mode, which pauses its output and the program writing to it. The title bar then starts with "Select". Press Esc to continue.
- **Secrets.** The student ID, the marker seed and the device key never appear in a command line, in shell history or on the clipboard. The student ID and the seed are typed by hand into the password field of a `Get-Credential` dialog. The device key stays in a session variable and is never displayed.
- **curl.** In PowerShell 5.1, `curl` is an alias for `Invoke-WebRequest`. Every command here uses `curl.exe` explicitly, or `Invoke-RestMethod`.

### Values to record

Placeholders in angle brackets stand for values on the workstation. Record each one before the run, in the owner's private notes, not in the repository.

| Placeholder | Meaning |
|---|---|
| `<repo-dir>` | The folder holding the repository copy |
| `<data-dir>` | The service's data folder. A path that does not exist yet, for example `C:\ProgramData\irl-agent\service`. Step 4 creates it |
| `<secrets-dir>` | The service's secrets folder. A path that does not exist yet, for example `C:\ProgramData\irl-agent\service-secrets`. Step 4 creates it. Basalt's own key file stays where it is |
| `<engine-task>` | The name of the scheduled task that runs Basalt. On the workstation it still carries the name it had under Strata |
| `<engine-key-file>` | The key file that Basalt's start script names with `--api-key-file` |
| `<basalt-dir>` | Basalt's installation folder, which holds its `state` and `logs` folders. The configuration file lies outside it |
| `<engine-run-dir>` | The folder that holds Basalt's console log, named in its start script |
| `<basalt-account-dir>` | The profile folder of the account that runs Basalt. Basalt writes its engine log under `.cache\basalt` in it |
| `<scan-copy-dir>` | The folder for the backup-mode copy in Step 29. A path that does not exist yet, outside every user profile, for example `C:\ProgramData\irl-agent\scan-copy`. Step 29 creates it and Step 30 deletes it |
| `<lab time zone>` | The lab's IANA time zone name, in the form `Area/City` |

Every path placeholder stands for a full path with no environment variables such as `%ProgramData%`, because PowerShell does not expand them and the path would then be taken as relative. In the configuration file (Step 4), the same paths are written with forward slashes, for example `C:/ProgramData/irl-agent/service`.

The run also records the values in the "Record" lines of the steps. They go into the results file afterwards, as in `docs/results/workstation-session.md`.

## Prerequisites

| Item | Expected | How to check |
|---|---|---|
| Phase 0 | The toolkit is built and the workstation session is recorded in `docs/results/workstation-session.md` | Read the file |
| Repository | `<repo-dir>` holds the Phase 1 commit, copied as a `git archive` zip whose SHA-256 was checked on the workstation, as at the workstation session | Step 1 |
| Bun | Version 1.4.5, the version pinned in `package.json`. An SSH session does not find it on its path | Step 1 |
| Basalt | Runs from the scheduled task `<engine-task>` under its dedicated standard account, listens on `127.0.0.1:8080`, and reads its API key from `<engine-key-file>` | Steps 2, 8 and 9 |
| Free ports | Nothing listens on `127.0.0.1:8787` and `127.0.0.1:8788`, the service's ports | Step 2 |
| Marker seed | A fresh random seed of at least 16 characters, written on paper for Steps 21 to 30a. It never goes on the workstation's disk | - |

## Part 1: Check the machine

**Step 1. Install the dependencies and run the tests.** Window A. About 1 minute; the install prints nothing for several seconds.

```powershell
$repo = "<repo-dir>"; Set-Location $repo; bun --version; bun install --frozen-lockfile; bun test
```

Expected: `1.4.5`, an install with no changes to `bun.lock`, and a test summary with `0 fail`. Record the pass count. The tests are offline: they use fake servers on free ports and never reach Basalt.

**Step 2. Check Basalt and the service port.** Window A. A few seconds.

```powershell
(Get-ScheduledTask -TaskName "<engine-task>").State; Get-NetTCPConnection -State Listen -LocalPort 8080,8787,8788 -ErrorAction SilentlyContinue | Select-Object LocalAddress, LocalPort
```

Expected: `Running`, and one line, `127.0.0.1 8080`. A line for port 8787 or 8788 means that another program holds one of the service's ports. If it is the installed service, see "A repeat run beside the installed service". Otherwise stop and report.

**Step 3. Confirm the window is elevated.** Window A. Instant.

```powershell
whoami /groups | findstr S-1-16-12288
```

Expected: one line containing `Mandatory Label\High Mandatory Level` and `S-1-16-12288`. This is the check the setup command makes (Phase 1 plan, OQ-15). No line means the window is not elevated: close it and open a new one with "Run as administrator".

## Part 2: Configuration and setup

**Step 4. Create the configuration file.** Window A. Notepad opens at once.

```powershell
$cfg = "<data-dir>\service.config.json"; $base = "http://127.0.0.1:8787"; if ((Test-Path "<data-dir>") -or (Test-Path "<secrets-dir>")) { "<data-dir> or <secrets-dir> already exists: choose new folders" } else { New-Item -ItemType Directory "<data-dir>", "<secrets-dir>" | Out-Null; icacls "<data-dir>" /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null; icacls "<secrets-dir>" /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null; Copy-Item "$repo\service\config.example.json" $cfg; notepad $cfg }
```

In Notepad, replace `<data-dir>` and `<secrets-dir>` with the real folders, in `data_dir`, `secrets_dir` and `engine.api_key_file`. Write the paths with forward slashes (`/`), because JSON requires a backslash to be doubled. Set `lab_time_zone` to `<lab time zone>`. Leave every other value as it is: `engine.upstream_model` is the name under which Basalt serves the model, and the example holds the present name and limits (`muse-glimmer-1.5-30b`, D-49, with a context of 470,588 tokens and an output cap of 131,072 tokens, D-50, which covers reasoning and answer together). `request_stream_usage` stays `false` (V-03). Save and close Notepad.

Expected: the file is saved. If the command prints `already exists: choose new folders`, nothing was changed: pick paths that do not exist, so that an existing folder such as the one holding Basalt's start script keeps its permissions. To change the configuration later, open it again with `notepad $cfg`; do not run this step again. The two new folders do not inherit the permissions of their parent: only Administrators and SYSTEM can read them or create files in them. Under `%ProgramData%` a new folder would otherwise let every local account read the database and the student ID key, and place files in the data folder, such as a write-ahead log that SQLite would replay at the next start. The gateway's timeouts are not in this file. They are database settings with defaults of 60 s (`gateway.stall_timeout_seconds`) and 300 s (`gateway.first_byte_timeout_seconds`), changed on the Settings screen (`/admin`, `7`) as `Longest pause within a reply` and `Longest wait for a reply to start`, or through the admin API.

**Step 5. Initialise the service.** Window A. A few seconds.

```powershell
Set-Location "$repo\service"; bun run setup init --config $cfg
```

Expected: exit without an error, printing the database, the student ID key file and the engine API key file, each marked `created`, and an instruction to copy the engine key into the key file that Basalt reads with `--api-key-file` and to restart the task that runs Basalt. No key is printed.

If the command prints `This command requires local administrator rights.` although Step 3 passed, the elevation check has failed its first real test. Stop and report, with the output of Step 3.

**Step 6. Check the permissions of the data and secrets folders.** Window A. Instant.

```powershell
icacls "<data-dir>"; icacls "<data-dir>\irl.db"; icacls "<secrets-dir>"; icacls "<secrets-dir>\student-id-key"; icacls "<secrets-dir>\engine-api-key"
```

Expected: `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM` only, on every one of the five. Record the output. If any other account or group appears, the folders were not restricted. No account exists yet, so start again: run `Remove-Item "<secrets-dir>\student-id-key", "<secrets-dir>\engine-api-key", "<data-dir>\irl.db*"`, then `icacls "<data-dir>" /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"; icacls "<secrets-dir>" /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"`, then Step 5 and this step again.

**Step 7. Give Basalt the service's key.** Window A. Instant.

```powershell
if (-not (Test-Path "<engine-key-file>")) { "<engine-key-file> not found: check the path" } else { if (-not (Test-Path "<secrets-dir>\engine-key-before-phase-1")) { Copy-Item "<engine-key-file>" "<secrets-dir>\engine-key-before-phase-1" }; icacls "<engine-key-file>" /grant "*S-1-5-32-544:(M)" | Out-Null; Get-Content -Raw "<secrets-dir>\engine-api-key" | ForEach-Object { $_.Trim() } | Set-Content -NoNewline -Encoding ascii "<engine-key-file>"; icacls "<engine-key-file>" /remove:g "*S-1-5-32-544" | Out-Null; icacls "<engine-key-file>" }
```

Basalt's key file grants read access only, to the owner and the Basalt account (observed on 2026-12-11), so not even an elevated window can write it. The command first checks that the file exists, so a wrong path never creates a stray copy of the key. It then saves the old key in `<secrets-dir>`, only if no saved copy exists yet, so a rerun never replaces the old key with the new one. It then grants Administrators modify access for the write, writes the new key, removes that grant again, and shows the file's permissions.

Expected: no error, no `not found` line, and a permission list that names the owner and the Basalt account, each with `(R)` only. Basalt's key file now holds the service's key; writing into the existing file keeps its other permissions. `<secrets-dir>\engine-key-before-phase-1` holds the old key, for going back; delete it once Step 17 passes (`Remove-Item "<secrets-dir>\engine-key-before-phase-1"`). No key is shown. If `icacls` reports `Access is denied`, the owner's account does not own the file: run `takeown /F "<engine-key-file>"`, record that ownership was taken, and run the step again. If the list still shows `BUILTIN\Administrators`, run `icacls "<engine-key-file>" /remove:g "*S-1-5-32-544"` before going on. Steps 7 and 8 can be skipped only if the two keys are already the same, as at the run of 2026-12-11, where the configuration pointed at an existing key file. `(Get-Content -Raw "<secrets-dir>\engine-api-key").Trim() -ceq (Get-Content -Raw "<engine-key-file>").Trim()` prints `True` or `False` and shows no key. With the new `<secrets-dir>` of Step 4 it prints `False`, so Steps 7 and 8 are run.

**Step 8. Restart Basalt so that it reads the new key.** Window A. About 15 s. Basalt then needs about 34 s to load the weights of the present model.

```powershell
Stop-ScheduledTask -TaskName "<engine-task>"; Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.CommandLine -match ' serve ' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }; $p = (Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique; foreach ($i in $p) { taskkill /T /F /PID $i }; Stop-Process -Name basalt -Force -ErrorAction SilentlyContinue; Start-Sleep 10; if ((Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue) -or (Get-Process -Name basalt -ErrorAction SilentlyContinue)) { "Basalt still running: stop and report" } else { Start-ScheduledTask -TaskName "<engine-task>"; (Get-ScheduledTask -TaskName "<engine-task>").State }
```

`Stop-ScheduledTask` ends the PowerShell start script that the task started. Whether it also ends Basalt's processes has not been checked, so the command ends them itself: the launcher's process tree with `taskkill /T`, then whatever still holds port 8080, then any `basalt` process left over. It starts the task again only when port 8080 is free and no Basalt process runs. Otherwise an old server would keep the old key, and every request through the gateway would be refused.

Expected: `SUCCESS` lines from `taskkill` (none if Basalt was not running), then `Running`. An `ERROR: The process ... not found` line from the second `taskkill` is harmless: the first one already ended that process. If the command prints `Basalt still running: stop and report`, record the output of `Get-Process -Name python, basalt | Select-Object Id, Name, StartTime`, then stop and report. No reboot is needed.

**Step 9. Wait for Basalt to be ready, and check its key.** Window A. Run it about 1 minute after Step 8. A few seconds.

```powershell
Invoke-RestMethod http://127.0.0.1:8080/health | Format-List loaded, loading, percent; curl.exe -s -o NUL -w "keyless: %{http_code}`n" -X POST -H "Content-Type: application/json" -d "{}" http://127.0.0.1:8080/v1/chat/completions
```

Expected: `loaded : True`, and `keyless: 401`. Basalt's `/health` answers without the key. Its `/v1/*` routes require it. If `loaded` is `False` and `loading` is `True`, the model is still loading: wait 30 s and run the step again. If the connection to `/health` is refused, or `loaded` and `loading` are both `False` about 5 minutes after Step 8, record the output, then stop and report. Basalt loads its model when it starts, without waiting for a request (V-02, `docs/results/phase-2-acceptance.md`).

**Step 9a. Read back Basalt's number of slots under the task.** Window A. A few seconds.

```powershell
Select-String -Path "<engine-run-dir>\*.log" -Pattern "slots" | Select-Object -Last 2 | ForEach-Object { $_.Line }
```

Expected: a line containing `slots 1`, which means one slot (section 7.1). Its multiplication sign may display as other characters. If no line names it, record "not available under the task": the item then stays open in the results, and the run continues.

## Part 3: Start the service

**Step 10. Start the service.** Window S. A few seconds, then the window stays busy and prints log lines as requests arrive. Silence there is normal.

```powershell
Set-Location "<repo-dir>\service"; bun run start -- --config "<data-dir>\service.config.json"
```

Expected: JSON log lines, including `"event":"retention.ran"` and `{"ts":"…","level":"info","event":"service.started","host":"127.0.0.1","port":8787,"health_port":8788,"version":"…"}`. No line contains a key. The service is started by hand in this runbook. Since Phase 5 a Windows service runs the installed release. To stop it, press Ctrl+C in Window S.

**Step 11. Check where the service listens.** Window A. Instant.

```powershell
Get-NetTCPConnection -State Listen -LocalPort 8787 | Select-Object LocalAddress, LocalPort; curl.exe -s "$base/healthz"; curl.exe -s -o NUL -w "`nkeyless: %{http_code}`n" "$base/v1/models"
```

Expected: one line, `127.0.0.1 8787`; `{"status":"ok"}`; and `keyless: 401`.

## Part 4: Enroll and use the model

**Step 12. Create the owner's admin account.** Window A. A dialog opens; the command finishes a second after it is closed.

```powershell
$a = Get-Credential -UserName "student-id" -Message "Type the student ID into the password field"; $b = Get-Credential -UserName "student-id" -Message "Type the student ID again, to check it"; if ($a.GetNetworkCredential().Password -cne $b.GetNetworkCredential().Password) { "The entries differ: run the step again" } else { $a.GetNetworkCredential().Password | bun run setup create-admin --config $cfg --name "<display name>" }; Remove-Variable a, b
```

Two dialogs open, one after the other. The student ID is typed twice because typed text can differ over RustDesk (workstation session, keyboard mapping), and an account created under a mistyped ID never matches at enrollment.

Expected: the prompt and the first line on one line, `Student ID: Created admin account <n>.`, then `One-time code for account <n>: XXXX-XXXX` with its expiry in UTC, 10 minutes ahead. The student ID is not shown. Record the account id. Do Step 13 within the 10 minutes. If the code expires, get a new one with Step 34.

**Step 13. Enroll this machine as a device.** Window A. A dialog and a prompt; then about a second.

```powershell
$sid = Get-Credential -UserName "student-id" -Message "Type the student ID into the password field"; $code = Read-Host "One-time code"; $r = Invoke-RestMethod -Method Post -Uri "$base/api/device/enroll" -ContentType "application/json; charset=utf-8" -Body (@{ student_id = $sid.GetNetworkCredential().Password; code = $code; device_name = "Workstation acceptance"; platform = "windows" } | ConvertTo-Json); $key = $r.device_key; $h = @{ Authorization = "Bearer $key" }; Remove-Variable sid; $r.user | Format-List id, display_name, role; $r.device | Format-List id, name, limited_until
```

Expected: the account with `role : admin`, and the device with an empty `limited_until`, because a device enrolled with a code has full rights. The device key is in `$key` and is not shown. Admin routes accept only a device enrolled with a code (Phase 1 plan, OQ-7), which this one is. A wrong student ID or code gives `enrollment_failed`, with the same message for every cause. Each attempt counts towards the limit of 5 per student ID in 15 minutes.

**If Step 13 fails twice with a code typed carefully,** the account may have been created in Step 12 under a mistyped student ID. No admin can sign in to correct it, and no other data exists yet, so start the database again:

1. Stop the service with Ctrl+C in Window S.
2. In Window A, run `Remove-Item "<data-dir>\irl.db*"`. Both key files stay, so Steps 6 to 9 need not be repeated.
3. Run Step 5 again. Without it the service does not start, because its database is missing. Expected: the database `created`, and both key files `already present, left unchanged`.
4. Run Steps 10, 12 and 13 again. Restarting the service also clears the in-memory limit per student ID.

If a stray admin account is found only later, give it to the second admin: rename it and correct its student ID as "A mistyped student ID" in Part 6 describes. Two admin accounts cannot be disabled ("At least two admin accounts must remain", section 5.1). Once a third admin account exists, it can be disabled instead, from Window A with `(Invoke-RestMethod -Method Post -Uri "$base/api/admin/users/<stray id>/disable" -Headers $h).user | Format-List id, status`. Expected: `status : disabled`. The account list is `(Invoke-RestMethod -Uri "$base/api/admin/users" -Headers $h).users | Format-Table id, display_name, role, status, created_at`.

**Step 14. Read the model list through the gateway.** Window A. Instant.

```powershell
(Invoke-RestMethod -Uri "$base/v1/models" -Headers $h).data | Format-List id, limits
```

Expected: `id : irl` and limits whose `context` and `output` are the configured `model.context_tokens` and `model.max_output_tokens` (470588 and 131072 in the example configuration). The service answers this itself, without asking Basalt.

**Step 15. Send a plain chat request: this confirms that Basalt accepts the gateway's key.** Window A. Usually under 30 s. Up to about a minute if Basalt is still loading the model. Silence until then is normal.

```powershell
$body = @{ model = "irl"; messages = @(@{ role = "user"; content = "Reply with the single word: ready" }) } | ConvertTo-Json -Depth 5; $c = Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400; $c.choices[0].finish_reason; $c.usage
```

Expected: `stop`, then `prompt_tokens` and `completion_tokens` with whole numbers. The gateway sends the key to Basalt as `Authorization: Bearer`, which Basalt accepted at the run of 2026-12-11.

If the request fails with `model_unavailable`, look in Window S for a line with `"event":"engine.auth_rejected"`. If it is there, Basalt refused the key: check Steps 7 to 9, then stop and report. Any other failure of Basalt is a line with `"event":"engine.request_failed"`, its code and its HTTP status. Without the first line, Basalt may still be loading the model: wait 1 minute and run the step again.

**Step 16. Send a streamed chat request.** Window A. Usually under 30 s.

```powershell
$sb = @{ model = "irl"; stream = $true; messages = @(@{ role = "user"; content = "Count from 1 to 5." }) } | ConvertTo-Json -Depth 5; $s = Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $sb -TimeoutSec 400; $s.StatusCode; @($s.Content -split "`n" | Where-Object { $_ -like "data:*" }).Count; $s.Content.TrimEnd().EndsWith("data: [DONE]")
```

Expected: `200`, a count of more than 2 (the events), and `True` (the stream ended normally).

**Step 17. Check the turn, release it, and read the records.** Window A. Instant.

```powershell
(Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).machine | Format-List state, held_by_you; Invoke-RestMethod -Method Post -Uri "$base/api/client/release" -Headers $h; (Invoke-RestMethod -Uri "$base/api/client/usage" -Headers $h).requests | Format-Table started_at, stream, outcome, prompt_tokens, completion_tokens, ttft_ms
```

Expected: `state : held` and `held_by_you : True`; then a one-column table headed `released` with the value `True`; then two request rows, one with `stream` False and one True, both `ok`, with token counts, plus a row for each attempt of Step 15 that failed. The records hold counts and timings only, never text.

**Step 18. Verify the audit log.** Window A. Instant.

```powershell
Invoke-RestMethod -Uri "$base/api/admin/audit/verify" -Headers $h | Format-List ok, checked
```

Expected: `ok : True` and `checked : <n>`, the number of entries verified. Record the count.

**Step 19 (optional). Use a stock OpenCode through the service.** Only if OpenCode is installed on the workstation. About 10 minutes.

OpenCode is a coding agent, and its default permissions let it run shell commands and edit files without asking. It therefore runs in Window C, which is not elevated, with its own device, and with every tool denied or set to ask first.

1. **Configure OpenCode** (in Window C's user profile, with Notepad). Add the service as an OpenAI-compatible provider: base URL `http://127.0.0.1:8787/v1`, model `irl`, and the API key read from an environment variable with OpenCode's `{env:IRL_DEVICE_KEY}` substitution, never written into the file. Set the model for helper requests, such as session titles, to the same model (`small_model` in OpenCode v1, `agents.title.model` in v2), and allow only this provider (`enabled_providers` in v1, the `provider.use` policy in v2), so that no request goes anywhere else. Set the tool permissions so that every tool is denied or asks first. Follow the provider and permission sections of the documentation for the installed OpenCode version, and record the version and the configuration used.
2. **Issue a code for a second device.** Window A. A few seconds.

   ```powershell
   Set-Location "$repo\service"; bun run setup issue-code --config $cfg --user <n>
   ```

   Expected: a one-time code for the owner's account `<n>` from Step 12.
3. **Enroll Window C and start OpenCode.** Window C. A dialog and a prompt; OpenCode then opens in the window.

   ```powershell
   $sid = Get-Credential -UserName "student-id" -Message "Type the student ID into the password field"; $r = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8787/api/device/enroll" -ContentType "application/json; charset=utf-8" -Body (@{ student_id = $sid.GetNetworkCredential().Password; code = (Read-Host "One-time code"); device_name = "OpenCode check"; platform = "windows" } | ConvertTo-Json); Remove-Variable sid; $r.device.id; $env:IRL_DEVICE_KEY = $r.device_key; opencode
   ```

   Ask one short question that needs no tool, then quit OpenCode. Expected: the device id, then an answer in OpenCode. If OpenCode asks to run a tool, refuse.
4. **Clean up.** Window C, then Window A. Instant.

   In Window C: `Remove-Item Env:IRL_DEVICE_KEY` and close the window. In Window A, remove the second device: `Invoke-RestMethod -Method Delete -Uri "$base/api/admin/devices/<device id>" -Headers $h`. Then delete what OpenCode kept of the check, because it holds prompt and reply text. Confirm each location for the installed version:
   - sessions, with their prompts and replies, in its SQLite database `opencode.db`, under `%USERPROFILE%\.local\share\opencode\` in the documented layout. Delete the session from OpenCode, or the database file if it holds nothing else;
   - the input history in its state folder, under `%USERPROFILE%\.local\state\opencode\`;
   - its log files, in the `log` folder of its data folder.

   Record what was deleted.

   Expected: Step 17's usage command, run again in Window A, shows at least one new `ok` row. OpenCode usually sends a separate request for the session title, so one question often adds two.

## Part 5: V-15 with all traffic through the gateway

This repeats the marker search of the workstation session (`docs/results/workstation-session.md`, V-15; Phase 0 plan, Task 8, Part E), with every request sent to the service instead of to Basalt. It adds the service's own files to what is searched: its database, its write-ahead log and its folders under `<data-dir>`. As section 12.6 requires, it also searches the Basalt account's profile, Basalt's `state` and `logs` folders and the COM crash-dump folders through a backup-mode copy (Step 29), and Basalt's two logs by name (Step 30a).

The `bench markers` command prints `seed check: <8 hex characters>` before it sends anything. The code must match the one on the paper. If it differs, press Ctrl+C at once, enter the seed again (Step 21) and rerun the command.

**Privacy report.** The results of this part go into `docs/security/privacy-verification.md` as a new section, "With the service in the path", in that report's structure: what was tried, what was found, how severe each finding is, and what was changed (section 12.6). The plain-aborted gap below is recorded there as an accepted limit. The owner writes the section after the run.

**Known gap: the plain-aborted path (accepted by the owner).** `bench markers` decides when to abort a plain request by reading the engine's `/v1/telemetry`. The gateway does not pass that endpoint through (section 7.2), so through the gateway the plain-aborted markers are not sent, and each prints `plain-aborted marker <n>: not sent: upstream never idle` after about 10 s. The command then reports those markers as failed. This is expected in this run, and recorded as such. The gateway sends every request to Basalt as a stream (Phase 1 plan, OQ-18), so an aborted plain request reaches Basalt the same way as an aborted streamed one, which the stream-aborted path covers.

**Step 20. Record the start time.** Window A. Instant.

```powershell
Set-Location $repo; $t0 = (Get-Date).ToUniversalTime().ToString("o"); $t0
```

Expected: the current time in UTC. Record it exactly as printed: if Window A is closed later, `$t0` is set again from this value (see "Session variables").

**Step 21. Enter the seed and pass the device key to the bench.** Window A. A dialog opens.

```powershell
$env:BENCH_MARKER_SEED = (Get-Credential -UserName "seed" -Message "Type the marker seed from paper into the password field").GetNetworkCredential().Password; $env:IRL_DEVICE_KEY = $key
```

Expected: no output. The bench reads the seed from `BENCH_MARKER_SEED` and the device key from `IRL_DEVICE_KEY`. Both exist only in this window's environment.

**Step 22. Send the first markers.** Window A. About 4 minutes, as at the run of 2026-12-11. After the seed check line the command prints nothing except the plain-aborted lines, about 10 s apart, until it ends.

```powershell
bun run bench markers --seed-env BENCH_MARKER_SEED --base-url http://127.0.0.1:8787 --api-key-env IRL_DEVICE_KEY --per-path 12 --out docs/results/data/session-v15-phase1-sent.json
```

Expected: `seed check:` with the code from the paper (write it there if this is the first use of the seed); twelve plain-aborted lines `not sent: upstream never idle` (indices 36 to 47); then `error: markers failed: 12 of 60 …`, followed by the JSON result as the last output. Every other index has status 200 in the output file. Record the statuses by path, as in the workstation session's V-15 table.

**Step 23. Watch the cache folders.** Window B, while Step 22's long requests run, right after its last plain-aborted line. Instant. With the present model they end within about a minute.

```powershell
Get-ChildItem -Path C:\Users -Recurse -Directory -Filter conversation-spill -ErrorAction SilentlyContinue | Select-Object FullName; Get-ChildItem -Recurse "<data-dir>" | Select-Object Name, Length
```

Expected: at most the empty `conversation-spill` folder left in the owner's profile by the workstation session's foreground run, and in `<data-dir>` only the configuration file and the database files (`irl.db`, `irl.db-wal`, `irl.db-shm`). Record the result.

**Step 24. Send the second markers.** Window A. A few minutes.

```powershell
bun run bench markers --seed-env BENCH_MARKER_SEED --base-url http://127.0.0.1:8787 --api-key-env IRL_DEVICE_KEY --per-path 4 --first-index 60
```

Expected: the same seed check code; four plain-aborted lines (indices 72 to 75), then the long requests (76 to 79) start. Type the command of Step 25 into Window B before this step, and run it as soon as the fourth plain-aborted line appears, because each long request takes only a few seconds with the present model.

**Step 25. Stop Basalt's engine during a long request.** Window B, right after the fourth plain-aborted line of Step 24. Instant.

```powershell
Get-CimInstance Win32_Process -Filter "Name='basalt.exe'" | Where-Object { $_.CommandLine -match '--serve\b' -and $_.CommandLine -notmatch ' serve ' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force; $_.ProcessId }; Get-Date
```

Expected: one process ID and the time, with no error. This stops only the engine. The launcher, whose command line has `serve` without leading dashes, keeps the task running, and Basalt's server keeps listening. At the run of 2026-12-11 the server started a new engine about 6 s after the kill, while the long request of Step 24 was in flight, and the model of that time was loaded again about 222 s after it. The present model loads its weights in about 34 s. If the long requests had already ended, the service starts the reload itself after about 10 s, with `"event":"model.wake_sent"` in Window S. `(Invoke-RestMethod http://127.0.0.1:8080/health) | Format-List loaded, loading, percent` shows the reload. A request in flight that has not yet had its first byte waits up to 300 s for it (`gateway.first_byte_timeout_seconds`), which covers the reload. If Basalt had already started replying, the gateway ends the request after 60 s without a byte (`gateway.stall_timeout_seconds`). The bench counts a request as 200 once the reply's headers arrive, so a long request cut off by the kill still counts as sent. Step 24 therefore usually ends with `error: markers failed: 4 of 20 …` (the four plain-aborted markers), followed by the JSON result; 5 of 20 means a request failed during the reload. Record which, and any `engine.` or `gateway.` error line in Window S.

**Step 26. Check what the kill left.** Window B, after Step 24 ends. Instant.

```powershell
Get-ChildItem -Path C:\Users -Recurse -Directory -Filter conversation-spill -ErrorAction SilentlyContinue | Select-Object FullName; (Get-ScheduledTask -TaskName "<engine-task>").State
```

Expected: as in Step 23, and `Running`. Record any new folder and its size.

**Step 27. Confirm the gateway answers after the reload.** Window A. Under 30 s once the model is loaded. Up to about a minute if it is still loading.

```powershell
$c = Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400; $c.choices[0].finish_reason
```

Expected: `stop`.

**Step 28. Search the disk.** Window A. About 5 to 15 minutes. The command prints the seed check, then any skipped files as it goes, and its counts at the end.

```powershell
bun run bench scan --seed-env BENCH_MARKER_SEED --count 80 --since $t0 --root C:\ --out docs/results/data/session-v15-phase1-scan.json
```

Expected: the same seed check code, and `0` hits. `--count` is 80 because indices 0 to 79 were derived (the plain-aborted indices were derived but not sent). If the workstation now has a fixed drive other than `C:`, add `--root` for it. Record `filesScanned`, `bytesScanned` and `skipped`, and copy the skipped items as categories only, as in the workstation session. If the service's database files under `<data-dir>` are among the skipped items, record it; they are searched again in Step 30. The output file name matches the `.gitignore` rule for raw scan results, so it is never committed.

**Step 29. Copy the folders the scan cannot read.** Window A. Under a minute.

```powershell
if (Test-Path "<scan-copy-dir>") { "<scan-copy-dir> already exists: choose a new folder" } else { New-Item -ItemType Directory "<scan-copy-dir>" | Out-Null; icacls "<scan-copy-dir>" /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null; robocopy "<basalt-account-dir>" "<scan-copy-dir>\basalt-account" /E /B /R:0 /W:0 /NFL /NDL /NP; robocopy "<basalt-dir>\state" "<scan-copy-dir>\basalt-state" /E /B /R:0 /W:0 /NFL /NDL /NP; robocopy "<basalt-dir>\logs" "<scan-copy-dir>\basalt-logs" /E /B /R:0 /W:0 /NFL /NDL /NP; robocopy C:\Windows\System32\Com\dmp "<scan-copy-dir>\dmp32" /E /B /R:0 /W:0 /NFL /NDL /NP; robocopy C:\Windows\SysWOW64\Com\dmp "<scan-copy-dir>\dmp64" /E /B /R:0 /W:0 /NFL /NDL /NP }
```

Expected: five robocopy summaries. In the Basalt account's profile some files in use fail to copy (773 files, 143.9 MB, at the run of 2026-12-11). Record the count. Step 30a searches Basalt's engine log and console log by name, because files in use can fail to copy and the console log is outside the copied folders. The other summaries have no failed files. If the command prints `already exists: choose a new folder`, nothing was copied: pick a path that does not exist and run the step again, because Step 30 deletes this folder. The copy folder is readable by Administrators and SYSTEM only. The rest of `<basalt-dir>` is not copied. Step 28 searches it in place. Robocopy keeps the files' times, so `--since` still applies.

**Step 30. Search the copies and the service's folder.** Window A. Under a minute.

```powershell
bun run bench scan --seed-env BENCH_MARKER_SEED --count 80 --since $t0 --root "<scan-copy-dir>" --root "<data-dir>" --out docs/results/data/session-v15-phase1-scan-copies.json; Remove-Item -Recurse -Force "<scan-copy-dir>"
```

Expected: the same seed check code, `0` hits, and no skipped files. The copy folder is then deleted. Record the counts.

**Step 30a. Search Basalt's logs by name.** Window A. A few seconds.

```powershell
$fa = @(Get-ChildItem -Recurse -File "<basalt-account-dir>\.cache\basalt" -Filter *.log | ForEach-Object FullName) + @(Get-ChildItem -File "<engine-run-dir>" -Filter *.log | ForEach-Object FullName) | ForEach-Object { "--file"; $_ }; bun run bench scan --seed-env BENCH_MARKER_SEED --count 80 @fa --out docs/results/data/session-v15-phase1-scan-logs.json
```

Expected: the same seed check code, `filesScanned` of 2 or more (the engine log and the console log), `skipped` 0, and `0` hits. Record the counts. If the command reports `give at least one --root or --file`, no log was found: check `<basalt-account-dir>` and `<engine-run-dir>`.

**Step 31. Clear the secrets from the window.** Window A. Instant.

```powershell
Remove-Item Env:BENCH_MARKER_SEED, Env:IRL_DEVICE_KEY
```

Expected: no output. V-15 through the gateway passes when Steps 28, 30 and 30a found no marker.

## Part 6: Roster import (when the owner has a roster)

The service must not be running a request at the same time, but it may stay up. A roster holds student IDs, so it is handled like a secret.

**Preparing the file (on the owner's computer).** In Excel, use the header `display_name,student_id,role`, with one person per row and the role `staff` or `admin`. Format the `student_id` column as Text before entering or pasting the IDs, so that leading zeros survive. Save with "Save as type: CSV UTF-8 (Comma delimited)". Copy the file to the workstation, outside `<repo-dir>`: the import refuses a file inside the repository. Example rows use only the IDs `0000000` and `0000001`.

**Step 32. Check the roster without writing anything.** Window A. A few seconds.

```powershell
Set-Location "$repo\service"; bun run setup import-roster --config $cfg --dry-run "<roster-file>"
```

Expected: `Dry run: nothing was written.`, the number of rows read, and `would create: <n> staff, <n> admin`. Problems are listed by line number and reason only (`student_id`, `role`, `duplicate_in_file` and so on), never with a value. Fix the file and run the step again until it reports no problem.

`name_in_use` means that an active account has this name but another student ID (PA-438 in `docs/plans/review-fixes.md`). If it is the same person, one of the two IDs is wrong: correct the file, or the account as described under "A mistyped student ID" below. If it is another person of the same name, take the row out and add them on the People screen.

**Step 33. Import the roster.** Window A. A few seconds.

```powershell
bun run setup import-roster --config $cfg "<roster-file>"
```

Expected: `created: <n> staff, <n> admin` and `already present: <n>`. For each admin account created, a line names its id and says it needs a one-time code. Running the same file again creates nothing. Delete the roster file from the workstation when it is no longer needed.

**Step 34. Issue a code for an imported admin.** Window A, when that person is ready to enroll, because a code expires after 10 minutes. A few seconds.

```powershell
Set-Location "$repo\service"; bun run setup issue-code --config $cfg --user <id>
```

Expected: `Account <id> is <display name> (admin).`, then `One-time code for account <id>: XXXX-XXXX` and its expiry. An admin always enrolls with a code (D-40), and admin routes accept only a device enrolled with one (Phase 1 plan, OQ-7).

**Without the number.** Leave out `--user <id>`, and the command asks for the student ID instead. Type it into the dialog of Step 12 and pass it to the command in the same way, so that it is not shown. In both cases the first line names the account: `Account <id> is <display name> (<role>).`

**Promotion.** When no admin can promote a person who is on the roster as staff, `create-admin` does it, with the person's student ID and with `--name` as the roster has it. If the name differs, the command changes nothing and prints the name of the account. When a staff account is promoted to admin, its devices and unused codes are removed in the same step (Phase 1 plan, OQ-8). The person enrolls again with a code from `issue-code` or from another admin.

**A mistyped student ID.** An account with a wrong student ID cannot sign in on a new laptop, while whoever has that ID can, unless the account needs a code. An admin corrects it (PA-437 in `docs/plans/review-fixes.md`): `/admin`, `1` for People, select the person, `i`, and type the right ID. Expected: `Saved. <name> signs in on a new laptop with this student ID.` The stored ID is never shown. The person's devices, bookings and history stay, and their unused codes are cancelled.

1. Open the Devices screen and remove any device of the account that is not the person's.
2. For an admin, press `c` on the People screen when the person is ready, because an admin enrolls with a code. This is also how a second admin who was created with a mistyped ID is repaired.
3. Correct the roster file as well. A file with the old ID is refused with `name_in_use`.
4. If the person tried the right ID several times before the correction, sign-in can stay refused for up to 15 minutes.

`An active account already has this student ID.` means that the right ID is on another account. Find out whose account that is before changing anything:

- **A second account of the same person,** because they were added twice. Keep the account that has the history: disable the other one on the People screen, then correct the ID. Disabling cannot be undone, and it deletes the profile and the devices of that account. An admin account can be disabled only while two others remain, so add another admin first if needed.
- **The account of another person.** The two IDs were mixed up. Disable nobody. Give one account a number that nobody has, correct the ID of the other account, then correct the ID of the first.

Without the admin screens, Window A does the same with the key of Step 13, and asks for the ID in a dialog:

```powershell
$sid = Get-Credential -UserName "student-id" -Message "Type the right student ID into the password field"; (Invoke-RestMethod -Method Patch -Uri "$base/api/admin/users/<id>" -Headers $h -ContentType "application/json; charset=utf-8" -Body (@{ student_id = $sid.GetNetworkCredential().Password } | ConvertTo-Json)).user | Format-List id, display_name, role; Remove-Variable sid
```

Expected: the account. To rename it too, use `@{ display_name = "<display name>" }` as the body of a second request.

## Part 7: V-14, part 1 (the service killed during a reply)

This is the Phase 1 part of V-14 (section 16). The service process is killed while it streams a reply, then started again. Phase 1 has no timers, so the check covers what Phase 1 restores: the open turn (section 4.5), the records and the audit chain. The Phase 2 part, a workstation restart during a booking, is in the Phase 2 acceptance runbook. Part 7 does not depend on Part 6.

**Step 35. Start a long streamed reply.** Window A. The command stays busy until Step 36 stops the service, then prints one line.

```powershell
$n0 = @((Invoke-RestMethod -Uri "$base/api/client/usage" -Headers $h).requests).Count; $lb = @{ model = "irl"; stream = $true; messages = @(@{ role = "user"; content = "Write the numbers from 1 to 3000, one per line, and nothing else." }) } | ConvertTo-Json -Depth 5; try { Invoke-WebRequest -UseBasicParsing -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $lb -TimeoutSec 400 | Out-Null; "finished before the kill: run Step 35 again and do Step 36 sooner" } catch { "cut off: " + $_.Exception.Message }
```

Expected, once Step 36 has run: a line beginning `cut off:`. If the reply finished first, the line says so. Run the step again and do Step 36 sooner.

**Step 36. Kill the service during the reply.** Window B, 10 to 20 seconds after Step 35 starts, while Window A is still busy. A few seconds.

```powershell
$p = (Get-NetTCPConnection -State Listen -LocalPort 8787).OwningProcess; Stop-Process -Id $p -Force; Start-Sleep -Seconds 2; Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue
```

Expected: no output, because nothing listens on port 8787 any more. Window S returns to its prompt with no further log line, perhaps after a message that the script exited with an error. Window A prints the `cut off:` line of Step 35. Closing the connection should stop Basalt's generation. V-04 showed this for Strata at the workstation session, and the Basalt session is to check it for Basalt (`docs/plans/phase-1-progress.md`, "Engine change", item 1).

**Step 37. Start the service again.** Window S. Run Step 10 again.

Expected: as in Step 10.

**Step 38. Check the restored turn, the records and the audit chain.** Window A. Instant.

```powershell
(Invoke-RestMethod -Uri "$base/api/client/status" -Headers $h).machine | Format-List state, held_by_you; "new request rows: " + (@((Invoke-RestMethod -Uri "$base/api/client/usage" -Headers $h).requests).Count - $n0); Invoke-RestMethod -Uri "$base/api/admin/audit/verify" -Headers $h | Format-List ok, checked
```

Expected:
- `state : held` and `held_by_you : True`. The turn that Step 35 started survived the kill.
- `new request rows: 0`. The service writes a request row when a request ends, so a reply cut off by a kill leaves none. This is the expected Phase 1 behavior, not a fault.
- `ok : True`, with a `checked` count no lower than Step 18's.

**Step 39. Confirm that the model answers, then release the turn.** Window A. Usually under 30 s.

```powershell
$c = Invoke-RestMethod -Method Post -Uri "$base/v1/chat/completions" -Headers $h -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 400; $c.choices[0].finish_reason; Invoke-RestMethod -Method Post -Uri "$base/api/client/release" -Headers $h
```

Expected: `stop`, then a one-column table headed `released` with the value `True`. The request uses `$body` from Step 15. If it fails with `model_unavailable`, wait 1 minute and run the step again, as in Step 15.

## Notes

- **Model reload after an engine crash.** When Basalt's engine stops, Basalt's server starts a new engine and reloads the model only when a request arrives (Phase 2 acceptance run, F-1). The service sends such a request itself while the model is down (`model.wake_sent`). The reload took about 222 s at the run of 2026-12-11, and the present model loads its weights in about 34 s. A request in that window waits up to the 300 s first-byte timeout for its first byte. If the reload takes longer, the request gets `model_unavailable`, and sending it again once `/health` shows `loaded : True` succeeds.
- **Stopping the service.** Ctrl+C in Window S. Nothing else needs stopping. Basalt keeps running under its task.
- **Going back to the old engine key.** In Window A, run `if (-not (Test-Path "<engine-key-file>") -or -not (Test-Path "<secrets-dir>\engine-key-before-phase-1")) { "key file or saved copy not found: check the paths" } else { icacls "<engine-key-file>" /grant "*S-1-5-32-544:(M)" | Out-Null; Get-Content -Raw "<secrets-dir>\engine-key-before-phase-1" | ForEach-Object { $_.Trim() } | Set-Content -NoNewline -Encoding ascii "<engine-key-file>"; icacls "<engine-key-file>" /remove:g "*S-1-5-32-544" | Out-Null; icacls "<engine-key-file>" }` (expected: the owner and the Basalt account, `(R)` only), then repeat Step 8.

## Results

Record the run in a results file in the form of `docs/results/workstation-session.md`: the date, the versions (Basalt, Bun, the repository commit), each step's result and recorded values, and any deviation with its reason. For V-15, copy the counts of Steps 28, 30 and 30a, the skipped categories and the number of hits by hand, and state that the seed check code matched the paper at every entry. For V-14, part 1, record the results of Steps 35 to 39. Write the V-15 part also as the new section "With the service in the path" of `docs/security/privacy-verification.md` (Part 5), including the plain-aborted gap as an accepted limit. The results contain no key, seed, seed check code, marker, student ID, account name or private path.
