# Workstation session

- **Date run:** 2026-11-30
- **Engine change:** These results are for Strata. Basalt replaced Strata on 2026-12-08 (ARCHITECTURE.md D-55). They stay as a record. By 2026-12-24, V-02 and V-15 with the service in the path had been repeated on Basalt 0.7.2, but not V-03, V-04 and V-15 for the engine alone. The model and the output cap have changed since (D-49, D-50), and the sections of ARCHITECTURE.md named below now describe Basalt.
- **Versions:** Strata v0.2.23 (Terminal build 0.1.70, engine 0.1.70 `windows-x86_64-cuda-cuda13`), Bun v1.4.5, NVIDIA driver 621.40, Windows build 26200 (version 10.0.26200)
- **Model:** Qwen3.8-Flash-Next, IQ3_S (file `Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S`, two GGUF shards; Strata model ID `qwen3.8-flash-next-iq3_s`), context 262,144 tokens, output limit 32,768 tokens (gateway cap, owner's decision; Strata's own stated limit is 262,136 tokens)
- **Procedure:** docs/plans/phase-0-benchmark-and-core-tests.md, Task 8
- **Toolkit:** repository commit `b08690d`, which includes Task 16

The session was held remotely. The owner worked in a RustDesk window on the workstation, and the commands were prepared on the owner's laptop. Part F, the offline page-file check, needs physical access and was not part of this session, as the plan states.

## Session conduct

The plan expected commands to be sent over SSH. SSH could not be used. The remote network path to the workstation does not admit SSH, and the owner chose not to change its access rules during a remote session. Every command was therefore run by the owner in PowerShell 5.1 in the RustDesk window, and the output was pasted back. No command restarted the workstation or changed RustDesk, the OpenSSH server, the firewall, Windows Update or the network settings.

The following deviations apply to the whole session:

| Deviation | Reason |
|---|---|
| Commands run over RustDesk only, not over SSH | The remote network path does not admit SSH; the owner kept its access rules unchanged. |
| The repository was copied as a `git archive` zip of commit `b08690d` (SHA-256 `54de2818b65e28e79a67f0578b3c88625853d73bff174a690e6f088abcecf7b1`), not cloned | Cloning the private repository would have placed GitHub credentials on the workstation. The zip's hash was checked on the workstation. |
| PowerShell 5.1 was used throughout, and PowerShell 7 was not installed | Each PowerShell 7 construct in the plan has a 5.1 equivalent. The API key was generated with `RandomNumberGenerator.Create().GetBytes()`. The marker seed was entered in the `Get-Credential` password dialog, because a pasted value did not reach `Read-Host -AsSecureString` over RustDesk. |
| The result files were copied to the laptop through the RustDesk clipboard, as a base64-encoded zip | The plan does not name a method. The zip passed its integrity check, and each file was compared with the console output. |

## Machine

Recorded in Step 1, before any change.

| Item | Value |
|---|---|
| Windows | 10.0.26200, build 26200 |
| GPU | NVIDIA GeForce RTX 5090, 32,607 MiB, driver 621.40 |
| System memory | 63.9 GB |
| Fixed drives | C: only, 723.5 GB free |
| Enabled local accounts | 3, recorded before the session (the Strata account created in Part C is not included) |
| Enabled administrators other than the owner | 1 |

## Strata installation and settings (Part A)

**Installation (Step 2).** Release v0.2.23 (2026-11-27) publishes a versioned installer. The installer's feed defaults to the `latest` release folder even when the installer itself is downloaded from the versioned URL. It was therefore run with `STRATA_FEED` set to the v0.2.23 release folder for that run only. The installer was read in full before it was run. It verifies the Terminal archive against the release manifest, and the release's signed feed with `strata update --check`. Both checks passed.

| File | Size | SHA-256 |
|---|---|---|
| `install.ps1` (v0.2.23) | 16,236 bytes | `231b6323ecd99b42ac645056a9c5d162b2e1610ad6d4a8956b24de996c86dde9` |
| `install-manifest.txt` (v0.2.23) | 545 bytes | `6b4261ca12cfd435272b93f22ad31cc2eda61845494c7c8099926305beb2fc89` |
| `strata-control-0.1.70-windows-x86_64.zip` (Terminal archive) | 68,055,221 bytes | `e820f85237464d8dcfbec3d65d39765a5b378a5f7de9067774c4d22781f6ed5a` |
| `bun-windows-x64.zip` (Bun 1.4.5) | 54,437,990 bytes | `815ab45ec7f549abf87e6869584b506eab088e24225683957b7e150b47d6de30` |

Each hash in the table is the published value. On the workstation, the installer and the Bun archive were checked against it before use, and the installer checked the Terminal archive against the manifest. `strata --version` reported `strata 0.2.23 (build 0.1.70; python 3.12.15 ...)`. The Terminal is installed per user under `%LOCALAPPDATA%\Strata\terminal`, with no administrator rights. The engine is not part of the Terminal archive. Engine 0.1.70 was already present from the desktop application, so nothing further was downloaded.

**Desktop application (Step 3).** The owner turned off the desktop application's model server and its start at login, then quit the application. The exact names of the settings were not recorded. The effect was verified: nothing listened on port 8080, no Strata process was running, and no Strata scheduled task or startup entry existed.

**Settings (Steps 4 and 5).** In the table, "foreground run" is the owner's interactive `strata serve` in Step 5. "Task" is the scheduled task from Part C, which served every later test.

| Setting (section 7.1) | Value observed | How it is set | Verified by |
|---|---|---|---|
| Listen address | `127.0.0.1:8080` | Foreground run: operator profile overrides `host` and `port`. Task: Strata's default host and `--port 8080`. | `Get-NetTCPConnection -LocalPort 8080 -State Listen` showed only `127.0.0.1` (Steps 5 and 11). |
| API key | Set | `STRATA_API_KEY` in the server's environment, read from a key file at start. The run config holds no key. | Foreground run: chat without the key gave 401, with the key 200. Both runs: startup line `API key required`. |
| `parallel` | 1 | Foreground run: operator profile override. Task: Strata's default; neither the run config nor the command sets it. | Profile's effective settings (foreground run only). |
| `api_monitor` | Off | Default; the run config has no `api_monitor` key. | `/api-monitor` gave 404 with and without the key (Steps 5 and 19). |
| Conversation spill and session files | Session files: not enabled. Spill: inactive under the task, by account permissions only. | No `slot_save_path` or spill option in the run config. See the finding below. | Engine log; folder watch in Part E. |
| `--offline` | On | `--offline` on the command line. | Server arguments. |
| `STRATA_UPDATE_CHECK` | `0` | Machine environment variable, and set again by the start script. | Value read back. |
| Tunnels, web search, MCP servers | Not configured | The run config has no such keys. | Run config keys listed. |
| Version | v0.2.23 pinned | Versioned release folder via `STRATA_FEED`; hashes above. | Installer output and `strata --version`. |

**Key file.** The key is 32 random bytes in hexadecimal, generated on the workstation straight into `%ProgramData%\irl-agent\secrets\strata-api-key.txt`. It was never displayed. The folder's inheritance was removed. The file grants read access to the owner and, from Step 8, to the Strata account, and to no one else.

**Finding: the conversation cache's disk tier.** Under the owner's account, the foreground run created a per-process folder `%USERPROFILE%\Documents\Strata\conversation-spill\<pid>-<hex>\` as soon as it was ready. That is the disk tier of the conversation cache, and it is active by default. Under the Strata account the engine log states:

> `strata serve: conversation cache sized from the free RAM: 1536 MiB for up to 4 parked conversations, so an agent's next turn reuses its prompt (--conversation-cache-mib N sets it, 0 turns it off)`
> `strata serve: conversation cache: no SSD tier: its disk cannot be read (Access is denied.)`

The tier is therefore inactive under the task, only because the Strata account cannot write to the data folder in the owner's profile. Strata's documentation (`DETAILS.md`, option table) offers no switch for the disk tier alone. `--conversation-cache-mib 0` also removes the RAM cache that lets an agent's next turn reuse its prompt. Part E found no spill folder written by the Strata account. The empty parent folder left by the foreground run remains in the owner's profile.

**Toolkit (Step 6).** `bun install --frozen-lockfile` and `bun test` passed on the workstation: 185 tests passed and 0 failed, with 8,849 `expect()` calls across 15 files, in 12.48 s.

**Deviations.**
- The installer was run from an elevated window as the owner. It installs into the owner's profile either way.
- The names of the desktop application's settings changed in Step 3 were not recorded. Only their effect was verified.
- Section 7.1's settings were verified on the foreground run. Under the task, these were checked again:
  - the listen address (Step 11);
  - the startup line `API key required`;
  - `/api-monitor` giving 404 (Step 19);
  - `--offline` and `STRATA_UPDATE_CHECK=0` in the start script.

  The keyless 401 was not repeated under the task, and `parallel` there is Strata's default, not an observed value.

**Consequences for ARCHITECTURE.md:**
- Section 7.1, Version row (Proposed): pin a release by running the versioned `install.ps1` with `STRATA_FEED` set to that release's folder, and record the installer, manifest and Terminal archive hashes. A plain run of the versioned installer still installs `latest`.
  - **Decision (owner, 2026-11-30):** Approved. Applied to section 7.1, Version row, which remains Proposed with the rest of section 7.1.
- Section 7.1, Conversation spill row (Proposed): record that the disk tier is on by default and has no switch of its own. The row is met by the Strata account having no write access to the data folder. Add a check of the startup line `no SSD tier` to the smoke check after every Strata upgrade.
  - **Decision (owner, 2026-11-30):** Approved. The owner considered turning the conversation cache off with `--conversation-cache-mib 0` and rejected it, because every agent turn would then read its whole prompt again. Applied to section 7.1, Conversation spill row, and to the smoke check in section 7.3. The finding is also added to section 12.5 (see V-15).
- Section 7.1, upgrade paragraph (Proposed): an upgrade must also refresh the Strata account's copy of the engine component and the paths in the edited run config (Part C).
  - **Decision (owner, 2026-11-30):** Approved. Applied to the upgrade paragraph of section 7.1.
- Section 13.2 (Proposed): Step 1 found one enabled administrator other than the owner. Section 13.2 states that any other account is not an administrator. The owner reviews that account.
  - **Decision (owner, 2026-11-30):** No change to section 13.2. The owner reviews the account at the next sitting at the workstation, and removes its administrator rights or disables it. Listed under "What stays open".
- Added at close-out (Task 18): the Listen address and `parallel` rows of section 7.1 describe Strata's defaults. Under the scheduled task, `parallel` is left to Strata's default and was not read back, and the request without the key was not repeated (see Deviations above).
  - **Decision (owner, 2026-11-30):** No change to section 7.1. Both are checked at the next sitting at the workstation. Listed under "What stays open".

## Model limits (Part B)

| Value | Observed | Source |
|---|---|---|
| Model ID | `qwen3.8-flash-next-iq3_s` (setup ID `iq3_s`) | `strata models list --installed --output json`; `GET /v1/models` |
| Model file | `Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S-00001-of-00002.gguf` and `-00002-of-00002.gguf`, under `%USERPROFILE%\Documents\Strata\models\IQ3_S\` | Profile plan (`engine_argv`); `strata models inspect` |
| Model file SHA-256 | Not reported by Strata (`integrity: unverified_no_manifest_hashes`) | `strata models inspect iq3_s --output json` |
| Run config | `%LOCALAPPDATA%\Strata\install\strata-iq3_s.json`, SHA-256 `20e00154a093518f59679248edc22bd448d7fb7c5aa86e8006abfb23f58b2993` | `strata models list --installed` |
| Context | 262,144 tokens | `context_tokens` in the model list; `--max-context 262144` in the engine arguments; the ready line; `context_length` in `/v1/models` |
| Output limit stated by Strata | 262,136 tokens (`limit.output`, the context less 8); none stated by `models inspect` | `GET /v1/models`; `strata models inspect` |
| Output cap for the gateway | 32,768 tokens, the owner's decision | Owner, Step 7 |

The owner chose the cap from three options, 16,384, 32,768 and 65,536, weighing how long one reply holds the GPU (about 5 minutes at 32,768 tokens and 100 to 120 tokens per second) against the room left for the conversation (229,376 tokens). Reasoning counts towards `max_tokens`. The chat request that revived the engine in Part E was sent with `max_tokens` 8. It ended while still thinking, and the engine log suggested `reasoning_budget_tokens`. Strata's `answer_room` setting is on by default (`DETAILS.md`, run config table). For a request with thinking on, no reasoning budget and `max_tokens` of 1,024 or more, it ends the thinking when a quarter of the cap is left. At a cap of 32,768, thinking is therefore wrapped up after about 24,576 tokens, and about 8,192 tokens remain for the answer, so a reply is not cut off mid-thought. After discussion, the owner kept 32,768. The cap is a configuration value and is to be reviewed against the output token counts that Phase 1 records (section 11.2).

**Consequences for ARCHITECTURE.md:**
- Section 7.3 (Proposed): record the model file `Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S` (two shards), the Strata ID `qwen3.8-flash-next-iq3_s`, context 262,144 and output cap 32,768. Note that Strata reports no checksum for the model files.
  - **Decision (owner, 2026-11-30):** Approved. Applied to section 7.3. The output cap is recorded as decision D-50, Confirmed, in section 17.
- Section 7.2 (Proposed): the output cap covers reasoning and answer together, and Strata's `answer_room` reserves a quarter of it for the answer. Strata's documentation advises clients not to cap a reply far below what the context allows. The 32,768 cap is a deliberate limit on how long one reply holds the machine, to be reviewed with Phase 1's output counts. Whether the gateway also sets a reasoning budget is left to Phase 1.
  - **Decision (owner, 2026-11-30):** Approved. Applied to section 7.2 as a new bullet.

## V-02: Strata at boot with no one logged in

- **Verdict:** Inconclusive
- **Criterion:** "The model answers after a cold restart, and the privileges it needs are documented." The session did not restart the workstation (Task 8, "Remote session"). The scheduled task was started by hand, so the start ran in the non-interactive session 0, but the startup trigger during a real boot was not observed.
- **Observations:**

  The Strata account is a dedicated standard local account (Assumption P0-18). It belongs to Users only, is not an administrator, and its password never expires. The owner created it and set its password.

  | Item | Value |
  |---|---|
  | Account type | Standard local account, member of Users only, not an administrator |
  | User rights | "Log on as a batch job", granted by the owner in `secpol.msc`. `Register-ScheduledTask` did not grant it: the first start was refused with logon status `0xc000015b` (logon type not granted). |
  | Task | `IRL Strata`: trigger at startup; action `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File %ProgramData%\irl-agent\start-strata.ps1`; no execution time limit; 3 restarts at 1-minute intervals; start when available; priority 4 (normal); "Run with highest privileges" |
  | Start script | Reads the key file into `STRATA_API_KEY`, sets `STRATA_UPDATE_CHECK=0`, then runs `strata serve --profile %ProgramData%\irl-agent\run\strata-iq3_s.json --port 8080 --offline --ready-file %ProgramData%\irl-agent\run\strata-ready.json`, with its console output written to `%ProgramData%\irl-agent\run\serve-console.log`. The script holds no secret, and the key is never in a process argument. |
  | Engine | The Strata account's own copy of engine 0.1.70, copied from the owner's component folder into the account's `%LOCALAPPDATA%\Strata\components` (8 files, 679.20 MB; identical by `robocopy /L`) |
  | Run config | A copy of the desktop application's run config in `%ProgramData%\irl-agent\run\`, with two paths changed: the image encoder now points at the account's own engine copy, and the engine log at `%ProgramData%\irl-agent\run\strata-iq3_s.log`. SHA-256 of the copy `f3fedf0f942f535773828ed364a531c507cd139e9ebae965bc077f8a1d5dd4e4` |
  | GPU in session 0 | Works: the engine appears in `nvidia-smi`'s process list, and generation succeeded |
  | Task start to ready | 151 s (expert load 46.84 GiB at 0.51 GiB/s, the same rate as the foreground run) |
  | Process owner and session | Server (`python`) and engine (`strata`) both run as the Strata account, in session 0 |
  | Ready file | Written 151 s after `Start-ScheduledTask` |
  | `bench usage` | Answered: [`data/session-v02-usage.json`](data/session-v02-usage.json) |

  File grants to the Strata account:

  | Path | Right |
  |---|---|
  | `%LOCALAPPDATA%\Strata\terminal` (the Terminal and its Python) | Read and execute, inherited |
  | `%USERPROFILE%\Documents\Strata\models` | Read and execute, inherited |
  | `%USERPROFILE%\Documents\Strata\packs` | Read and execute, inherited |
  | `%USERPROFILE%\Documents\Strata\dflash2` | Read and execute, inherited |
  | `%LOCALAPPDATA%\Programs\Strata\control` (the engine's working folder) | Read and execute, inherited |
  | `%LOCALAPPDATA%\Programs\Strata\control\data\expert-profile.bin` | Read (granted before the folder grant; still present) |
  | `%ProgramData%\irl-agent\secrets\strata-api-key.txt` | Read |
  | `%ProgramData%\irl-agent\run` | Modify, inherited. Inheritance removed; SYSTEM and Administrators full control; owner read. |

- **Deviations:**
  - The plan grants read access to the folders where the files sit. Strata resolves its engine through the running account's own `%LOCALAPPDATA%\Strata\components`, writes its log next to the run config, and makes its own data folder private to the running account. The account therefore received its own engine copy, which needed `robocopy /B` because the folder was private, and an edited copy of the run config. This is the "reinstall elsewhere" case that Step 8 allows for, limited to the engine component and the run config. The temporary read grant on the owner's component folder was removed again.
  - `-RunLevel Highest` and priority 4 replace the plan's `-RunLevel Limited` and the default priority 7. Strata's documentation (`DETAILS.md`, "Running it at startup (Task Scheduler)") measures an expert load about 30 times slower under the defaults. For a standard account, "highest privileges" adds no administrator rights.
  - The first registration failed with `0x8007052e` (wrong password). The password typed through RustDesk at account creation differed from the one typed at registration, most likely because of keyboard mapping. A single `Get-Credential` prompt was then used to set the password and register the task, and the owner chose an alphanumeric password.
  - The task's action is a PowerShell start script, not `strata.exe` with arguments as in Step 9. The script reads the key from the key file into its own environment. It replaces the plan's `STRATA_API_KEY` set for the Strata account, and keeps the key out of the registry and out of the task's arguments.
  - The task's `--profile` names the edited run config copy, not the operator profile of Step 5. That profile lives in the owner's roaming profile, where the Strata account cannot read it.
  - Step 12 was not needed, because the dedicated standard account worked.
- **Consequences for ARCHITECTURE.md:**
  - Section 13.1, Strata row, "Runs as" (Proposed): "A dedicated standard local account, holding 'Log on as a batch job', read and execute access to the Strata Terminal, the model, pack and draft folders and the desktop application's control folder, read access to the key file, modify access to its own run folder (run config copy, engine log, console log and ready file), and its own copy of the engine component."
    - **Decision (owner, 2026-11-30):** Approved, labelled Proposed until a cold restart is observed. The table cell names the account type, and the rights are listed in a paragraph below the table in section 13.1.
  - Section 13.1 (Proposed): the Strata task runs with "Run with highest privileges" and normal priority, as Strata's documentation requires for a fast model load.
    - **Decision (owner, 2026-11-30):** Approved. Applied to the same paragraph of section 13.1.
  - Added at close-out (Task 18): the Strata account reads the model, pack and draft files and the desktop application's control folder from the owner's profile. The service therefore depends on that profile, and an update of the desktop application can change files that the running task uses.
    - **Decision (owner, 2026-11-30):** Recorded in section 13.1, together with the Strata Terminal, which is also in the owner's profile. Whether the files move to a shared folder is open question Q-22 in section 18.1 (since resolved, section 18.2).
  - Section 8, secrets (Proposed): Strata's configuration holds no key. Strata reads `STRATA_API_KEY` from its environment, which the start script fills from a file readable by the Strata account and the owner only.
    - **Decision (owner, 2026-11-30):** Approved. Applied to section 8.6.
  - V-02 stays open. The first restart that happens anyway completes it, with the Step 11 checks and the ready file's time compared against the first logon.
    - **Decision (owner, 2026-11-30):** Approved. Stated in the status paragraph added to section 16.

## V-03: Strata's token counts

- **Verdict:** Pass
- **Criterion:** "Counts are present on streamed and plain replies, or a fallback is chosen."
- **Observations:** [`data/session-v03-usage.json`](data/session-v03-usage.json). The prompt was the probe's fixed counting prompt, with `max_tokens` 256.

  | Reply | `usage` | `timings` | Prompt tokens | Completion tokens | Decode rate (tokens/s) |
  |---|---|---|---|---|---|
  | Plain | Present | Present | 65 | 87 | 186.3 |
  | Streamed with `stream_options.include_usage` | Present | Present | 65 | 94 | 217.0 |
  | Streamed without the option | Present | Present | 65 | 90 | 228.0 |

  The reasoning field is `reasoning_content`. The same results appear in the V-02 run, [`data/session-v02-usage.json`](data/session-v02-usage.json), whose first plain reply decoded at 44.2 tokens per second, the first request after the engine started.
- **Deviations:** None.
- **Consequences for ARCHITECTURE.md:** Section 7.2 (Proposed): no fallback is needed. Assumption P0-17's proposal, that the gateway add `include_usage`, is not required, though it is harmless. The gateway reads reasoning from `reasoning_content`.
  - **Decision (owner, 2026-11-30):** Approved. Applied to section 7.2 as a new bullet. Assumption P0-17 is not changed in the plan; the gateway is not required to add the option.

## V-04: The connection is closed mid-reply

- **Verdict:** Pass
- **Criterion:** "Strata stops generating within a few seconds." Within 5 s (Assumption P0-09).
- **Observations:** [`data/session-v04-cancel-stream.json`](data/session-v04-cancel-stream.json) and [`data/session-v04-cancel-plain.json`](data/session-v04-cancel-plain.json).

  | Run | Streamed: active during | Streamed: stopped after (s) | Plain: active during | Plain: stopped after (s) |
  |---|---|---|---|---|
  | 1 | 1 | 0.126 | 1 | 0.106 |
  | 2 | 1 | 0.120 | 1 | 0.125 |
  | 3 | 1 | 0.126 | 1 | 0.113 |
  | 4 | 1 | 0.125 | 1 | 0.126 |
  | 5 | 1 | 0.107 | 1 | 0.113 |

  During the runs the owner watched `strata monitor` and took one screenshot. It shows the in-flight request as generating, at 146 of 8,192 tokens, and the cut-off requests finished so far, each listed as "Done", not as cancelled, after about 3.0 s. A run-by-run match between the monitor's count and the probe's readings of `work.active` was not recorded. The probe's own readings are in the data files.
- **Deviations:** None.
- **Consequences for ARCHITECTURE.md:** Section 7.2 (Proposed): plain requests stop as quickly as streamed ones, so the gateway does not need to stream to Strata for plain client requests.
  - **Decision (owner, 2026-11-30):** Approved. Applied to the streaming bullet of section 7.2.

## V-15: Marker search, Strata alone

- **Verdict:** Pass for the scans run while Windows was running. The page-file part is Not tested, because it needs physical access (Part F, deferred).
- **Criterion:** "The markers are found nowhere, including Strata's logs, temporary folders and crash dumps." This sitting covers Strata alone (Assumption P0-12).
- **Observations:**

  Ninety markers, indices 0 to 89, were sent down the five request paths under the scheduled task. All markers derive from one seed. The owner entered it by hand for each run that needed it, and it was never stored on the workstation. The seed check code matched the owner's paper at every entry: Step 17, Step 20, and the second scan. The Step 18 batches ran as background jobs of the Step 17 window and inherited its seed.

  | Run | Indices | Plain | Streamed | Streamed, aborted | Plain, aborted | Long (about 33,200 tokens) |
  |---|---|---|---|---|---|---|
  | Step 17, [`data/session-v15-sent.json`](data/session-v15-sent.json) | 0–59 | 0–11: 200 | 12–23: 200 | 24–35: 200 | 36–47: clean abort | 48–59: 200 |
  | Step 18, first batch | 60–79 | 60–63: 200 | 64–67: 200 | 68–71: 200 | 72–75: clean abort | 76–79: 200 |
  | Step 18, forced kill | 80–89 | 80–81: 200 | 82–83: 200 | 84–85: 200 | 86–87: clean abort | 88–89: 200; the engine was killed during 88 |

  The two Step 18 batches were sent with their results printed to the console only. The table above records them.

  | Scan | Roots | Since | Files scanned | Bytes scanned | Skipped | Hits |
  |---|---|---|---|---|---|---|
  | While Windows runs (Step 20), elevated | `C:\` | 2026-11-30T10:01:03.460Z | 351 | 810,991,166 | 45 | 0 |
  | Folders the first scan could not read, as a backup-mode copy | The Strata account's `%LOCALAPPDATA%\Strata` (without the unchanged engine copy); `C:\Windows\System32\Com\dmp`; `C:\Windows\SysWOW64\Com\dmp` | Same | 1 | 1,183 | 0 | 0 |

  Skipped by the first scan, by category:
  - the page file (in use);
  - Microsoft Defender and Defender for Endpoint data, cache, scan and platform folders;
  - System Volume Information;
  - the Windows Update data store;
  - browser cache databases and protected cache folders of two user profiles;
  - the offline files cache, print spooler folders, COM+ registration log, theme cache, WMI back-up logs, registry `BFS` folder, a service profile's Ngc folder and other system-only folders;
  - the two COM crash-dump folders;
  - the Strata account's `%LOCALAPPDATA%\Strata`, which Strata makes private to that account.

  The second scan covers the last two categories. The Strata account's Strata folder held only two update-state files older than the start time, and the current engine's process file, which was scanned. Both COM dump folders were empty. The backup-mode copy was made in a folder readable by Administrators and SYSTEM only, and deleted after the scan.

  **Cache folders (Steps 17 and 18).** A watcher sampled every 5 s during the Step 17 run, using backup-mode listings:

  | Location | Files and size during the run |
  |---|---|
  | The owner's `Documents\Strata\conversation-spill` | 0 files, 0 bytes throughout (empty parent folder left by the Step 5 foreground run) |
  | The Strata account's `Documents` | 0 files |
  | The Strata account's `%LOCALAPPDATA%\Strata` | 10 files, 712,201,812 bytes, unchanged (the engine copy and state files) |
  | The Strata account's `%LOCALAPPDATA%\Temp` | 0 files |
  | `%ProgramData%\irl-agent\run` | 4 files; only the logs grew, from 36,266 to 72,329 bytes |

  A search of `C:\Users` after Step 17 and after each Step 18 batch found no `conversation-spill` folder except the owner's empty one. Parked conversations stayed in RAM (engine log: `parked 33313 tokens ... bytes=827903272`). After the forced kill, no spill or per-process folder was left behind, and no process file of a killed engine remained.

  **Forced kill (Step 18).** `Stop-Process -Name strata* -Force` matches only the engine process. The server process kept running and listening, and the task stayed in the Running state. Three behaviours were observed:
  - **With a request in flight,** which here was the engine reading marker 88's prompt, 3 s in, the server started a new engine at once and completed the request with HTTP 200.
  - **With no request in flight,** the engine was not restarted. `GET /v1/models` listed no model until a chat request arrived. That request was answered after 143 s, the time of one model load.
  - The scheduled task never needed to restart the server.
- **Deviations:**
  - The first Step 18 batch was cut short of its purpose. The kill was first issued from the non-elevated window, which was refused with "Access is denied", and by the time it was repeated elevated, the long requests had finished. The second attempt stopped before sending anything, because the probe found `GET /v1/models` empty after the earlier kill. The third attempt killed the engine automatically on the first long-prompt line in the console log. The scan count, 90, covers every index sent.
  - Step 18.3's fallback, `Start-ScheduledTask`, was not used. The task was still running, because the server process survived the kill, so the engine was brought back by a chat request instead.
  - The second, backup-mode scan is an addition to the plan. The scanner does not use backup semantics, and it cannot read Strata's private per-account folder.
  - The seed was entered through `Get-Credential` instead of `Read-Host -MaskInput` (see Session conduct).
  - Part F was not run. The page-file part is Not tested, with the reason "needs physical access".
- **Consequences for ARCHITECTURE.md:**
  - Section 12.6 and Assumption P0-12 (Proposed): the V-15 procedure needs a backup-mode copy step for Strata's per-account folder and for system-only dump folders. Alternatively, the scanner could read with backup semantics. This applies to the Phase 1 repeat.
    - **Decision (owner, 2026-11-30):** Approved. Section 12.6 requires every repeat to search these folders. The Phase 1 plan chooses between the copy step and a scanner that reads with backup semantics.
  - Section 13.1, watchdog (Proposed): after an engine crash the server stays up without a model until the next request, and `/v1/models` is then empty. A reload takes about 140 to 150 s. The watchdog should treat an empty model list as "loading on demand", not as a hang, and should allow at least one model load before it restarts Strata. The 60-second rule is shorter than a reload.
    - **Decision (owner, 2026-11-30):** Changed. Waiting for the next request would leave the first person after a crash on a request held for about 2.5 minutes. Instead, when the service sees an empty model list, it starts the reload itself with a minimal request and answers `model_unavailable` until the model is loaded. The watchdog treats a load in progress as healthy and allows at least one model load, at boot and after a crash, before it restarts Strata. Applied to sections 13.1 and 13.3, as Proposed.
  - Section 7.2, `model_unavailable` (Proposed): the gateway answers `/v1/models` itself. While Strata's list is empty, a request is answered after up to one model load, so the gateway's stall timeout for the first request after a crash must allow for that time.
    - **Decision (owner, 2026-11-30):** No edit to section 7.2. Under the watchdog decision above, the service answers `model_unavailable` while Strata loads, which the existing row covers. How the stall timeout treats a request that was in flight when the engine stopped is left to Phase 1.
  - Section 12.5: nothing is proposed. No marker was found, and the untested page file stays open under Part F.
    - **Decision (owner, 2026-11-30):** Changed. Section 12.6 requires a finding to be fixed or added to section 12.5. The conversation cache's disk tier is kept inactive by an account permission, not by a setting, so it is added to section 12.5. The page-file bullet in section 12.5 also records the observed memory use (56.7 of 64 GB with the model loaded) and that the page file has not yet been searched.

## What stays open

This list is the state of 2026-11-30. By 2026-12-24, Basalt had passed V-02 at a restart (`docs/results/phase-2-acceptance.md`), and Strata was no longer installed, so the settings under its task no longer matter. Two administrator accounts were enabled, both used by the owner. The page file had still not been read offline.

- **V-02 cold restart.** At the first restart that happens anyway, run Step 11's checks and compare the ready file's time with the first logon. Use a RustDesk logon for that, because `query user` does not show SSH logons.
- **Part F, the page file read offline.** It needs someone at the machine (Steps 21 to 23). It also needs the seed from the owner's paper, because the offline scan searches for today's markers too.
- **Settings under the task.** Under the scheduled task, `parallel` is left to Strata's default and was not read back, and the request without the key was not repeated. Both are checked at the next sitting at the workstation, at the latest at the V-15 repeat at the end of Phase 1.
- **The other administrator account.** Step 1 found one enabled administrator other than the owner, which section 13.2 does not allow. The owner reviews it at the next sitting, and removes its administrator rights or disables it.

## Close-out (Task 18)

The owner decided every proposal above on 2026-11-30. Each decision is recorded under its proposal. Three further edits did not come from a Consequences line:

- **Section 7.3, latency baseline:** approved. The baseline in `docs/results/latency-baseline.md` replaces the "for scale only" figure.
- **Section 16:** approved. A paragraph states the session's verdicts and what stays open. The table and its IDs are unchanged.
- **README.md:** Phase 0 is ticked in the roadmap. Section 19 defines Phase 0's result as the toolkit, reached with Task 16. The workstation session belongs to Phase 1's acceptance (section 16), so V-02's cold restart and Part F remain open there.
- **Section 11.3:** approved after the review. It now states that the disk tier is kept inactive by the Strata account's permissions, not by a setting, in line with sections 7.1 and 12.5.
- **README.md, open-question count:** changed from fourteen to fifteen with the addition of Q-22.
- **README.md and ARCHITECTURE.md status lines:** not changed. They still describe the project as unbuilt. The owner left their update to the Phase 1 work.
