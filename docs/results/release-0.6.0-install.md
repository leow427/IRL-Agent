# Installation of release 0.6.0 and state of the workstation

- **Date:** 2026-12-24. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/workstation-install.md` with "When only SSH is available", as for release 0.5.0 (`docs/results/release-0.5.0-install.md`).
- **Versions:** tag `v0.6.0` on commit `d914d79`, database schema 13, OpenCode 2.5.1. The release before it was 0.5.0, schema 12.
- **Result:** Installed and running. The managers' dashboard has its new look. The booking page runs on the workstation, but no other device could open it at that time. The model engine is now Basalt 0.11.0 with Muse Glimmer 1.5, in place of Basalt 0.7.2 with Qwen3.8-Flash-Next.
- **Later state:** Release 0.6.1 replaced this release later on 2026-12-24 (`docs/results/release-0.6.1-install.md`). The engine, the model and the settings below are still in use. That record also has the opening of the booking page and the first start of Basalt with the new rights of its folder.
- **Sources:** the workstation was read over SSH between 10:05 and 10:20, without changing anything. What was not checked in that session is marked as reported.

`<public-url>` stands for the https address of the service.

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the tagged commit. Reported for the commit before the merge, which holds the same files: 2,667 tests passed, 26 skipped, none failed, and `bun run check:opencode` passed 15 of 15 scenarios. |
| `bun run release` | 123 files in the signed list, about 978 MB. |
| Signature | Made by the owner, the only holder of the release key. Reported: checked on the Mac and on the workstation, and all 123 files matched after the copy. |
| Installation | At 09:05, through WMI. The service was down for about 5 seconds. The schema went from 12 to 13. The copy is `irl-0.5.0-to-0.6.0-20261224T090509Z.db`, with 659,456 bytes. |
| Afterwards | The service runs 0.6.0 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The watchdog runs from the 0.6.0 folder, with the last result 0. Release 0.5.0 is kept as the previous release. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, and `/dashboard` 401 without a session. |

The service was started again at 09:20, when the address of the booking page was added to its configuration, and at 09:36, when the output cap was raised.

## The engine and the model

The owner chose Muse Glimmer 1.5 in place of Qwen3.8-Flash-Next (D-49). It has served since 2026-12-23, 16:21.

| Item | Value |
|---|---|
| Engine | Basalt 0.11.0 (build `14a54d7236`), from `basalt-v0.11.0-windows-x64.zip`, SHA-256 `9858b53058cb57808cb44b49049cc90360767dee3efe430eceeefa06fdb1db65` |
| Model pack | `Muse-Glimmer-1.5-30B-NVFP4.basalt`, 19,307,681,408 bytes, SHA-256 `81e22de281e86879333edc91f5a0b1c9e0bbd98c58f9a6da013921260cab385e`, published as `jesdga/Muse-Glimmer-1.5-Basalt` |
| Model name | `muse-glimmer-1.5-30b`, set with `alias` |
| Start | The scheduled task "IRL Strata" at startup, as the account `irl-strata`, with highest privileges. The task, the account, the start script and the key file keep the names they had under Strata. |
| Listener | `127.0.0.1:8080` only. The engine itself had no connection to another computer when it was read (see O-4 for the way in over SSH). |
| Engine settings | `max-context` 600,000, `fit-max-tokens` on, `kv` fp16, `spec` 16, `vision` dynamic, `totals-file` none. Everything else has Basalt's default, so one request runs at a time and the disk tier of the conversation cache is off. |
| Service settings | `context_tokens` 470,588 and `max_output_tokens` 131,072 (D-50). `request_stream_usage` is off. |
| Load | 16.3 GiB of weights in 34 seconds. The service had the model back 46 seconds after the engine's task started. |
| Memory | About 20,000 of 32,607 MiB of graphics memory after the load. About 54 GiB of system memory stayed free. |
| Going back | Basalt 0.7.2, its configuration, its pack and its start script are kept on the workstation. |

The limits changed in steps, each at the owner's request:

| Time | Engine context | Context told to clients | Output cap |
|---|---|---|---|
| Until 2026-12-23, 17:34 | 262,144 | 262,144 | 32,768 |
| 2026-12-23, 17:34 | 480,000 | 470,588 | 32,768 |
| 2026-12-24, 09:26 | 600,000 | 470,588 | 32,768 |
| 2026-12-24, 09:36 | 600,000 | 470,588 | 131,072 |

OpenCode 2.5.1 keeps 15 percent of the context in reserve, so a client told 470,588 tokens compacts a conversation at about 400,000. No real client has been watched at that point.

*Reported by the work that made these changes, not repeated for this record:* in one test, every code and planted bug was found again at about 402,000 tokens (4 of 4 and 4 of 4) and at about 560,000 tokens (7 of 7 and 7 of 7, of which 4 were repeats). After it, 26,053 MiB of graphics memory were in use.

The engine's console log of the same test shows a prompt of 45,589 tokens read in 4.0 seconds and one of 399,193 tokens in 114 seconds, both without a cache. Finished replies of 15 tokens or more ran at 67 to 277 tokens per second. This is a log of one test. It does not replace the latency baseline, which was measured under Strata.

## The booking page

The booking page (D-62) is planned for a public server. Until then, the owner has it run on the workstation, for the owner's private network only.

| Item | State |
|---|---|
| Program | `irl-booking-site.exe`, compiled from the tagged commit. It is not part of the signed release. |
| Start | The scheduled task "IRL Booking Page" at startup, as `LOCAL SERVICE`, without elevated rights |
| Listener | `127.0.0.1:8790` only, about 33 MB of memory |
| On the workstation | `/book` answers 200. |
| Through `<public-url>` | At the time of this record, `/book` answered 404, because `tailscale serve` had no path to it, and the service logged `booking_site.unreachable` with `status 404`. Since 13:50 it works (`docs/results/release-0.6.1-install.md`). |

No booking has been made through the page.

## Settings of the workstation

| Item | State |
|---|---|
| Windows | Windows 11 Pro 10.0.26200, last started on 2026-12-11. It has not restarted since the control service became a Windows service. |
| Admin settings | All at their defaults |
| Backups | None. The configuration has no `backup` section, because nobody holds the backup keys yet (Q-08). |
| Sleep and hibernation | Both off |
| `ClearPageFileAtShutdown` | `0`. Section 13.2 of `ARCHITECTURE.md` asks for `1`. |
| Disk encryption | Off, as decided (D-36) |
| Defender and the Windows Time service | Running |
| Strata | No installation found |

## Observations

- **O-1.** Basalt and its model packs lie in a folder at the root of the drive. It had the rights that Windows gives such a folder, so every local account, the engine's own account included, could change the engine and the model files. The design gives that account read and execute access only (section 13.1 of `ARCHITECTURE.md`). **Corrected later on the same day:** the entry for "Authenticated Users" was removed from the folder, and the rights that it inherited from the drive were made its own. A test without administrator rights could write a file there before the change and was refused after it, and could still read the configuration. Basalt kept running with the model loaded. It was started again at 13:51 with the new rights, without a problem (`docs/results/release-0.6.1-install.md`). The old rights are saved in `C:\Basalt\rights-before-2026-12-24.txt`.
- **O-2.** The restarts on this day interrupted the week in use again (Step 47 of `docs/runbooks/phase-5-acceptance.md`, V-13). The owner accepted this. The week has to start again.
- **O-3.** The program that listens on port 8080 appears as `python`, because Basalt's server is a Python program that `basalt.exe` starts. The engine is a second `basalt.exe`.
- **O-4.** An SSH session held a connection to the engine's port, which is the direct access of O-5 in `docs/results/release-0.5.0-install.md`. Requests that come this way do not pass the control service, so they need no turn and leave no usage record.

## Not done

- The first booking through the booking page.
- The checks of the engine on Basalt 0.11.0 with Muse Glimmer 1.5: the latency baseline, V-02, V-03, V-04, V-15 and V-26.
- A reply near the output cap, and a conversation near the compaction point, in a real client.
- The restart of Windows with the installed service (Step 18 of `docs/runbooks/phase-5-acceptance.md`).
- The other open steps at the top of `docs/plans/review-fixes.md`.
