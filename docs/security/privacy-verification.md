# Privacy verification

This report answers the question set in section 12.6: is any prompt, reply or code left on the workstation? Marker text is placed in prompts, and the workstation is then searched for it (V-15). Each section states what was tried, what was found, how severe each finding is, and what was changed. The report contains no prompts, markers, seed, credentials, account names, host names or addresses.

**What this report covers.** Both parts were run with the model Qwen3.8-Flash-Next at IQ3_S:

| Part | Date | Engine | Control service |
|---|---|---|---|
| Strata alone | 2026-11-30 | Strata v0.2.23 | None |
| With the service in the path | 2026-12-11 | Basalt 0.7.2 | The Phase 1 service |

Since 2026-12-23 the workstation runs Basalt 0.11.0 with the model Muse Glimmer 1.5, and since 2026-12-25 release 0.7.0 of the service (`docs/results/release-0.7.0-install.md`). As of 2026-12-25 the verification has not been repeated on this setup, on Basalt alone, or with a reverse proxy in front of the service. The page file has not been searched on any setup.

## Strata alone

Basalt replaced Strata on 2026-12-08 (ARCHITECTURE.md D-55). This section stays as a record. A section for Basalt alone follows the Basalt session, which had not been held by 2026-12-24.

- **Date:** 2026-11-30
- **Scope:** Strata v0.2.23 serving Qwen3.8-Flash-Next IQ3_S from a scheduled task under a dedicated standard account, with no control service in front of it (Assumption P0-12). The repeat with the service in the path belongs to Phase 1.
- **Procedure:** docs/plans/phase-0-benchmark-and-core-tests.md, Task 8, Part E. The detailed results are in `docs/results/workstation-session.md`, section V-15.

### What was tried

1. **Markers on every request path.** Ninety distinct markers were derived from one seed. The owner entered it by hand for each run that needed it, and it was never stored on the workstation. They were sent in five ways:
   - plain requests;
   - streamed requests;
   - streamed requests aborted by the client;
   - plain requests aborted by the client;
   - long conversations of about 33,200 tokens, which are parked in the conversation cache.
2. **A forced kill.** The engine was killed with `Stop-Process -Force` while it was reading a long conversation's prompt. The path that would leave partial state or a crash dump behind was then followed through the restart that came after.
3. **Watching the cache folders.** During the marker run, every place a conversation cache could write was sampled every 5 seconds: Strata's data folders for both accounts, the Strata account's temporary folder and the service's run folder. After each batch, all of `C:\Users` was searched for a `conversation-spill` folder.
4. **A disk search while Windows runs.** Every file on the only fixed drive modified since the test began was searched for all 90 markers, in UTF-8 and UTF-16LE. The search ran as an administrator. Folders it could not open were then copied with backup privileges into a folder readable by administrators only, searched, and deleted: Strata's per-account folder and the two COM crash-dump folders.
5. **A check that the API monitor stays off.** `GET /api-monitor` was requested with the key.
6. **Not tried in this sitting: the page file read offline.** It needs someone at the machine to cut the power and boot another operating system (Part F, Assumption P0-19).

### What was found

| Item | Result |
|---|---|
| Markers on disk, search while running | 0 hits in 351 files, 810,991,166 bytes; 45 items could not be opened |
| Markers in Strata's per-account folder and the COM dump folders | 0 hits; 1 file of 1,183 bytes had changed since the start; both dump folders were empty |
| Crash dumps | None seen. Both COM dump folders were empty. Strata's per-account folder held no dump after the kill. The run folder held only its config, ready file and two logs during the marker run. The search of every file changed since the start found no marker; it reached the Windows crash-dump folders `LiveKernelReports` and `Minidump`, which were not among the skipped items. |
| Conversation cache on disk under the scheduled task | None. The engine reports `no SSD tier: its disk cannot be read (Access is denied.)`, and parked conversations stayed in RAM. |
| Conversation cache on disk under the owner's account (Step 5 foreground run, before the markers) | A per-process `conversation-spill` folder was created at start. It was removed when that engine ended; its empty parent folder remains. |
| State left by the forced kill | No spill folder, no per-process folder, and no process file of the killed engine |
| API monitor | `404` with the key |
| Page file | Not tested |

The 45 items that could not be opened while Windows runs were these:
- the page file;
- Microsoft Defender and Defender for Endpoint folders;
- System Volume Information;
- the Windows Update data store;
- locked browser cache databases;
- system-only folders such as the print spooler, the offline files cache and the registry's `BFS` folder;
- the three folders searched afterwards by copy.

Apart from the three folders searched by copy, none of them is a place where Strata writes. The page file is the exception: any process's memory can reach it.

### Severity

| Finding | Severity | Reason |
|---|---|---|
| The conversation cache writes a disk tier by default, under the account that runs the engine, when that account can write to Strata's data folder | Medium | It writes data derived from prompts to disk during a normal run. The folder is removed when the engine ends, but not after a power loss. Under the dedicated account it is inactive. That rests on a permission, not on a setting, and Strata offers no switch for this tier alone. |
| The page file was not searched | Open | Prompts in memory can reach the page file under memory pressure. System memory stood at 56.7 of 64 GB in use with the model loaded. Section 13.2 clears the page file only at a clean shutdown. The setting for this was found off on 2026-12-21 and was still off on 2026-12-24. |
| Some system folders could not be searched while Windows runs | Low | Strata has no write access to them. The page file is covered by the open item above. |

No marker was found anywhere the searches reached.

### What was changed

- Strata runs under a dedicated standard account with no write access to Strata's data folder in the owner's profile. That keeps the disk tier of the conversation cache inactive (section 7.1, "Conversation spill and session files: Not enabled").
- The engine log and the run config moved to a run folder that only the Strata account, SYSTEM and administrators can write.
- Proposed for section 7.1: the smoke check after every Strata upgrade confirms the startup line `no SSD tier`, because an upgrade or a changed permission could turn the tier back on without warning.
  - **Decision (owner, 2026-11-30):** Approved. Applied to the Conversation spill row of section 7.1 and to the smoke check in section 7.3.
- Proposed for section 12.6: the Phase 1 repeat includes the backup-privilege search of Strata's per-account folder and the system dump folders, which the ordinary search cannot open.
  - **Decision (owner, 2026-11-30):** Approved. Section 12.6 requires every repeat to search these folders. The Phase 1 plan chooses between the backup-privilege copy and a scanner that reads with backup semantics.
- Nothing is added to section 12.5. The page file stays open until Part F is run at a site visit.
  - **Decision (owner, 2026-11-30):** Changed. Section 12.6 requires a finding to be fixed or added to section 12.5. The disk tier finding is kept inactive by an account permission, not by a setting, so section 12.5 now lists it as an accepted risk. The page-file bullet in section 12.5 now records the observed memory use and that the page file has not yet been searched. The page file stays open until Part F is run at a site visit.

## With the service in the path

- **Date:** 2026-12-11
- **Scope:** the Phase 1 control service in front of Basalt 0.7.2, which serves Qwen3.8-Flash-Next IQ3_S from the scheduled task under its dedicated standard account. Every request went to the service with a device key, and the service forwarded it to Basalt.
- **Procedure:** `docs/runbooks/phase-1-acceptance.md`, Part 5, adapted for Basalt. The detailed results are in `docs/results/phase-1-acceptance.md`.

### What was tried

1. **Markers on every request path.** Eighty markers were derived from a new seed, which never reached the workstation's disk. Sixty-four of them were sent to the service in four of the five ways of the workstation session: plain, streamed, streamed and aborted by the client, and long conversations. The other 16, for plain requests aborted by the client, were not sent (see "What was found"). One long request, sent while the model was loading again, was answered with an error.
2. **An engine kill during a long request.** Basalt's engine process was killed while a long request was in flight. Basalt then reloaded the model.
3. **Watching the cache folders.** During and after the marker run, `C:\Users` was searched for a `conversation-spill` folder, and the service's data folder and Basalt's write locations were listed.
4. **A disk search while Windows runs.** Every file on the only fixed drive modified since the test began was searched for all 80 markers.
5. **A backup-mode search.** The Basalt account's profile, Basalt's `state` and `logs` folders, the engine run folder and the COM crash-dump folders were copied with backup privileges into a folder readable only by administrators and SYSTEM, and the copies were searched together with the service's data folder.
6. **The engine logs by name.** The engine log in the Basalt account's profile and the console log in the engine run folder were searched directly, because both changed during the run.

### What was found

| Item | Result |
|---|---|
| Markers on disk, search while running | 0 hits in 399 files, 230,414,382 bytes. 3 items could not be opened: the page file and two Internet cache folders. |
| Markers in the backup-mode copies and the service's data folder | 0 hits in 4 changed files, 156,293 bytes. 773 files of the Basalt account's profile, which were in use, could not be copied. |
| Markers in the engine log and the engine's console log | 0 hits in 790,493 bytes |
| The service's files | Only the configuration file and the database files (`irl.db`, `irl.db-wal`, `irl.db-shm`). A request record holds the account, the turn, counts, timings, the outcome and the client version, and no text. |
| Conversation cache on disk | None. No `conversation-spill` folder, the name that Strata uses, existed. Basalt would keep this cache in the model's cache folder in its account's profile, and only the engine log was written there during the run. |
| Crash dumps | None. Both COM dump folders were empty after the engine kill. |
| Plain requests aborted by the client | Not sent. The bench decides when to abort by reading the engine's telemetry, which the gateway does not pass through. |
| Page file | Not tested |

### Severity

| Finding | Severity | Reason |
|---|---|---|
| The plain-aborted path was not exercised through the gateway | Accepted limit | The gateway sends every request to the engine as a stream (Phase 1 plan, OQ-18), so an aborted plain request reaches the engine as an aborted stream, which the stream-aborted markers covered. The owner accepted this gap in the runbook. |
| The page file was not searched | Open | Unchanged from the section above. It stays open until Part F is run at a site visit. |
| 773 files in use in the Basalt account's profile could not be copied | Low | The files that changed during the run, the two engine logs, were searched directly. The disk search also read the profile in place. The only folders in user profiles that it could not open were Internet cache folders, where Basalt does not write. |

No marker was found anywhere the searches reached.

### What was changed

- Nothing in the service or the engine.
- Proposed: the Basalt session and every later repeat search the engine log in the Basalt account's profile and the engine's console log by name, in addition to the backup-mode copy, because Basalt holds the console log open and the copy cannot read it.
  - **Decision:** Pending the owner's review.
