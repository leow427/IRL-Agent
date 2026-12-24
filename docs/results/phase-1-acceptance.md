# Phase 1 acceptance run

- **Date run:** 2026-12-11
- **Procedure:** `docs/runbooks/phase-1-acceptance.md`, Parts 1 to 5 and Part 7. Part 6 (roster import) and the optional Step 19 (OpenCode) were not run, because no roster exists and OpenCode is not installed on the workstation.
- **Versions:** repository commit `b0446b0`, copied as a `git archive` zip (SHA-256 `99021319af3d1db150b0722951ffe7a07558ee1fb5e2add3dc926b88bd3b779d`, checked on the workstation). Bun 1.4.5. Basalt 0.7.2 under the scheduled task "IRL Strata", serving model ID `qwen3.8-flash-next-iq3_s` from a locally converted IQ3_S pack (`Qwen3.8-FN-GSQ-RCO-IQ3_S-Lamina.basalt`).
- **Result:** Passed, with one finding (F-1) and the deviations below. Section 19's Phase 1 result holds on the real workstation: a device enrolls and uses the model through the service.

## Conduct and deviations

The runbook was written for Strata and for the owner at the workstation. Basalt replaced Strata on 2026-12-08 (ARCHITECTURE.md D-55), and the runbook's revision for Basalt was still to do. The run therefore adapted the Strata-specific steps as listed here.

| Deviation | Reason |
|---|---|
| The commands were run over SSH by the agent, not over RustDesk by the owner. Each step was sent as a PowerShell script on standard input, never on the command line. | The owner delegated the run. SSH now reaches the workstation. |
| The account was a test admin with student ID `0000000`, created through standard input. The device key was kept between steps in a file in the secrets folder, readable by Administrators and SYSTEM only, and was deleted at the end. | The owner's student ID was not to pass through the agent. Each SSH call is a new session, so a session variable could not hold the key. |
| The data and secrets folders were new test folders, removed at the end of the run. The owner's real setup (Steps 4 to 13 with the owner's student ID) is still to do. | The test account should not remain in the owner's database. |
| Steps 7 and 8 (give the engine the service's key and restart it) were not run. The service's configuration pointed at the existing service key file, whose content was confirmed equal to the key file Basalt reads (`--api-key-file`). | The keys already matched, so no restart was needed. `setup init` reported the key file as "already present, left unchanged". Basalt's key file grants `(R)` only, to the owner and the Basalt account, as Strata's did. |
| Step 9 read Basalt's `/health` instead of Strata's ready file. Step 9a read Basalt's console log. | Basalt has no ready file. |
| The service ran in the background through WMI, with its output in a log file, instead of in the foreground in Window S. | The service had to outlive each SSH session. |
| Step 25 killed only Basalt's engine process, by its process ID, not every process named `strata*`. | Basalt runs as a launcher, a Python server and an engine. Killing the launcher would end the scheduled task. |
| Step 29 copied the Basalt account's profile, Basalt's `state` and `logs` folders, the engine run folder and the COM crash-dump folders, instead of Strata's per-account folder. | These are Basalt's write locations, as observed during the run. |

## Part 1: Check the machine

| Step | Result |
|---|---|
| 1 | Bun 1.4.5. The install changed nothing. `bun test`: 614 pass, 2 skip, 0 fail, 616 tests across 52 files. |
| 2 | Task `Running`. Only `127.0.0.1 8080` listened. Port 8787 was free. |
| 3 | `Mandatory Label\High Mandatory Level`, `S-1-16-12288`. |

## Part 2: Configuration and setup

| Step | Result |
|---|---|
| 4 | Folders created with inherited permissions removed. Configuration as in `config.example.json`, with the test folders and lab time zone `America/Chicago`. |
| 5 | Database created. Student ID key file `created`. Engine API key file `already present, left unchanged`. No key printed. The instruction text still names Strata's start script and `STRATA_API_KEY` (see "Follow-ups"). |
| 6 | `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM` only, on the data folder, the database, the secrets folder, the student ID key file and the engine key file. |
| 7, 8 | Not run (see "Conduct and deviations"). |
| 9 | `/health`: `loaded: true`, `api_key: true`. A chat request without the key: `keyless: 401`. |
| 9a | Console log: `slots 1 × up to 262144 ctx, others queue`. One parallel slot, as section 7.1 requires. |

## Part 3: Start the service

| Step | Result |
|---|---|
| 10 | `service.started` on `127.0.0.1:8787`, followed by `retention.ran`. No line contained a key. |
| 11 | Only `127.0.0.1 8787` listened. `/healthz` gave `{"status":"ok"}`. `/v1/models` without a key gave 401. |

## Part 4: Enroll and use the model

| Step | Result |
|---|---|
| 12 | `Created admin account 1.` and a one-time code with a 10-minute expiry. The student ID was not shown. |
| 13 | `role : admin`. The device had an empty `limited_until`. |
| 14 | `id : irl`, limits `context=262144`, `output=32768`. |
| 15 | `stop` in 2 s. 59 prompt tokens, 32 completion tokens, 29 of them reasoning. |
| 16 | `200`, 70 events, `True`. |
| 17 | `state : held`, `held_by_you : True`. `released : True`. Two request rows, both `ok`: plain (59 and 32 tokens, first token 934 ms) and streamed (60 and 74 tokens, first token 386 ms). |
| 18 | `ok : True`, `checked : 4`. |
| 19 | Not run. OpenCode is not installed on the workstation. |

## Part 5: V-15 with all traffic through the gateway

The seed was new for this run. It was sent to the workstation only inside the step scripts on standard input and was never written to its disk. The seed check code was the same at every entry (Steps 22, 24, 28 and 30). The start time `t0` was 2026-12-11 10:54:32 UTC.

**Markers sent (Steps 22 and 24).**

| Path | Indices | HTTP 200 | Not 200 |
|---|---|---|---|
| plain | 0 to 11, 60 to 63 | 16 | 0 |
| stream | 12 to 23, 64 to 67 | 16 | 0 |
| stream-aborted | 24 to 35, 68 to 71 | 16 | 0 |
| plain-aborted | 36 to 47, 72 to 75 | 0 | 16, `not sent: upstream never idle` (known gap, accepted) |
| long | 48 to 59, 76 to 79 | 15 | 1 (index 77, 503) |

Step 22 took 228 s. Step 24 ended with `markers failed: 5 of 20`, which the runbook allows. Index 76 was in flight when the engine was killed and counted as sent. Index 77 was sent during the reload and failed with 503 after exactly 180 s, the gateway's first-byte timeout (finding F-1).

**Cache folders (Steps 23 and 26).** No `conversation-spill` folder existed. The data folder held only the configuration file, `irl.db`, `irl.db-wal` and `irl.db-shm`. During the run, Basalt wrote only its totals file in its `state` folder and its engine log in the Basalt account's profile, under `.cache\basalt\<id>\engine.log`. After the kill, the task was `Running`.

**Engine kill and reload (Step 25).** Basalt's server started a new engine about 6 s after the kill, with Step 24's long request in flight. The Phase 2 acceptance run found that with no request in flight Basalt does not reload at all until one arrives (`docs/results/phase-2-acceptance.md`, F-1). The model was loaded again about 222 s after the kill. Throughout, `GET /v1/models` with the key answered 200 and listed the model, with `status.value` going from `loaded` to `unloaded` (about 2 s), then `loading` (from about 6 s) and back to `loaded`. `/health` showed the same states, with a loading percentage. Without the key, `/v1/models` answered 401. These observations are part of V-27 and set the Phase 2 model probe's rule (Phase 2 plan, PA-23).

**Step 27.** `stop`.

**Disk search (Step 28).** 399 files and 230,414,382 bytes changed since `t0` were searched. 0 hits. Skipped: the page file (in use), and the Internet cache folder `INetCache\Low\Content.IE5` in two user profiles.

**Backup-mode copies (Steps 29 and 30).** Robocopy copied the Basalt account's profile (3,926 files), Basalt's `state` (11 files) and `logs` (3 files) folders, and the two COM crash-dump folders, which were empty. It could not copy 773 files of the Basalt account's profile (143.9 MB, files in use) or the engine's console log, which Basalt holds open. The search of the copies and of the service's data folder covered 4 changed files and 156,293 bytes, with 0 hits and nothing skipped. The copy folder was then deleted.

**Engine logs searched directly.** Because the two engine logs changed during the run and the console log could not be copied, both were searched by name: the engine log in the Basalt account's profile (752,037 bytes) and the console log in the engine run folder (38,456 bytes). 0 hits.

**Result.** V-15 through the gateway passes: no marker was found on the disk, in the copies, in the engine's logs or in the service's files. The page file was not read offline (Assumption P0-19, as at the workstation session).

## Part 7: V-14, part 1

| Step | Result |
|---|---|
| 35 | 67 request rows before the kill. The long streamed reply was cut off: `Unable to read data from the transport connection`, after about 540 KB had arrived. |
| 36 | Nothing listened on port 8787 after the kill. The service's log ended with no further line, then `script "start" exited with code 255`. |
| 37 | `service.started` and `retention.ran` as in Step 10. |
| 38 | `state : held`, `held_by_you : True`. `new request rows: 0`. `ok : True`, `checked : 4`. |
| 39 | `stop`, then `released : True`. |

## Findings

**F-1. A request sent while Basalt reloads fails after the first-byte timeout.** Severity: low. Basalt's reload after an engine kill took about 222 s, longer than the gateway's default first-byte timeout of 180 s (`gateway.first_byte_timeout_seconds`), which was chosen to cover Strata's load of about 150 s. A request sent early in the reload therefore fails with `model_unavailable` (HTTP 503) instead of waiting for the model. Sending it again succeeds once the model is loaded. No data is at risk. Fixed on 2026-12-11: the default is now 300 s, and ARCHITECTURE.md section 7.2 states it. The value is a database setting, so a database created earlier keeps any value an admin set.

## Follow-ups

1. **F-1:** fixed on 2026-12-11. The default first-byte timeout is 300 s.
2. **Setup text:** fixed on 2026-12-11. `setup init` now names Basalt's key file and the task that runs Basalt.
3. **Runbook revision for Basalt:** Steps 7 to 9a, 25 and 29 are to be rewritten as they were run here. Done on 2026-12-11.
4. **The Basalt session:** V-02, V-03, V-04 and V-15 for the engine alone, the rest of V-27, the pack question (Q-24) and a new latency baseline are still to do. This run observed part of V-27 (Step 25). By 2026-12-24 the session had not been held. V-02 passed in the Phase 2 run, and Q-24 no longer applies, because the model changed (D-49).
5. **The owner's real setup:** Steps 4 to 13 with the owner's student ID, in the folders the owner chooses. Overtaken: the Phase 5 run turned the service in use into a Windows service, and an admin account was made on 2026-12-23 (`docs/results/release-0.5.0-install.md`).
