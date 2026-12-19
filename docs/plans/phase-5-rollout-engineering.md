# Phase 5: Rollout Engineering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, built test-first, reviewed by a fresh reviewer, and committed once at its end.

- **Status:** Written on 2026-12-12 during the owner's absence, under the owner's delegation. Every value this plan chose is a Proposed plan assumption (PA-301 to PA-332), decided during the owner's absence on 2026-12-12, for the owner to review. The parts of section 19's phase 5 that need an owner answer are listed under Owner Prerequisites and are not decided here. Review: three rounds by fresh reviewers. Round 1 found 2 Blockers and 16 Should fix findings, round 2 found 1 Blocker and 18 Should fix findings, and round 3, on the round 2 fixes, found 3 Blockers and 14 Should fix findings. All of them are fixed in this version, as are most Nits of rounds 2 and 3. The round 3 fixes have not been reviewed again.
- **Last updated:** 2026-12-12. Based on main at commit `b747571` (Phases 0 to 2 built and accepted, the Phase 3 and Phase 4 plans merged, the Phase 3 build in progress on another branch). The WinSW and age release facts were read from their GitHub release pages and metadata on 2026-12-12.

**Goal:** Build the engineering half of section 19's phase 5: the control service as a Windows service under its own account, the watchdog, nightly encrypted backups with a tested restore, signed releases with an installer for every platform and a Windows launcher, alerts with a first channel that needs no outside service, and the runbooks to install, upgrade, back up, restore and move between versions.

**Architecture:** The service gains a second loopback listener that reports the model monitor's state for a one-shot watchdog, which Task Scheduler runs each minute and at boot. The service runs under WinSW as a Windows virtual account, from binaries compiled with `bun build --compile` into versioned release folders under Program Files. A release is a folder whose text manifest lists every file with its SHA-256 and is signed with an SSH signature by one of two trusted keys. The workstation serves the client part of the current release at `/install/`, where a short bootstrap per operating system checks the signature and runs a compiled installer that reuses Phase 3's setup. Backups are `VACUUM INTO` snapshots encrypted with the `age` tool to public keys held off the workstation. Alerts are rows raised and cleared by conditions the service evaluates each minute, sent to channels (the log and the Windows Event Log) and shown to admins in the status line and the admin screens.

**Tech Stack:** TypeScript (strict), Bun 1.4.5 (`bun test`, `bun build --compile`, `Bun.spawn`, `bun:sqlite`), Hono 4.13.23, Zod 4.6.7, the shared schemas in `shared/`, the Phase 3 client and plugin, and three tools that are not npm packages: WinSW 2.12.0 (its .NET Framework 4.6.1 build), age 1.4.0 and the `ssh-keygen` of OpenSSH 8.1 or later, which ships with macOS, Windows 11 and current Linux systems.

**Spec:** `ARCHITECTURE.md` (sections 6, 8.2, 9.4, 9.8, 11.5 to 11.7, 12.3, 12.4, 13, 14, 16 to 19, decisions D-17, D-26, D-27, D-36 and D-57, open questions Q-01, Q-04, Q-05, Q-08, Q-10, Q-12, Q-15, Q-17 and Q-18, checks V-01, V-09, V-11, V-13, V-15 and V-24), `WORKFLOW.md`, the Phase 3 plan `docs/plans/phase-3-client.md` (Task 4's `parseServiceUrl`, Task 13's pin, launcher and setup script, Task 14's VS Code extension copy, PA-73, PA-79, PA-86, PA-87, PA-94, PA-95 and PA-99), the Phase 4 plan `docs/plans/phase-4-admin.md` (Task 11's System screen, PA-211, PA-212 and PA-214), the Phase 2 plan's Gaps item 4 (the detailed health check reports the model monitor's state), and the runbooks under `docs/runbooks/`. Names and paths of the service are those of the code at `b747571` plus the Phase 3 and Phase 4 plans' additions.

## Global Constraints

- **Dependencies.** No new npm dependency, runtime or development. Service runtime dependencies stay exactly `hono` and `zod`. Three tools outside npm are used: WinSW and age (section 14), pinned by version and SHA-256 and carried inside the signed release (PA-314), and `ssh-keygen` (PA-312). Every command is run through an injected `Run` function, never through a shell.
- **Tests stay offline and deterministic (WORKFLOW.md).** No test reaches Basalt, GitHub, Anthropic or the network. Windows commands (`schtasks`, `taskkill`, `netstat`, `sc.exe`, `icacls`, `eventcreate`, `powershell.exe`, WinSW, age) are replaced by a fake `Run` that records its calls and returns set results, so those tests run on every CI system and assert the exact arguments. Files go to temporary folders. Tests that run a real local tool (`ssh-keygen`, `sh`, `powershell.exe`, `cmd.exe`) generate their own keys and files, skip with a named reason when the tool is absent or the platform does not apply, and never touch the network. Both CI systems (ubuntu-latest and windows-latest) have `ssh-keygen`.
- **Windows behaviour (brief).** Every Windows-only behaviour is tested through an injected seam on any platform, and checked on the workstation in Task 13's acceptance runbook.
- **Privilege boundaries (Review Focus 1).** A process running as SYSTEM or as an administrator never reads a configuration, state file, script or log that the service account can write, never writes into a folder the service account can write, and never changes permissions inside one after the service account has run. There are three exceptions, each the purpose of its command. `install-release` reads the database to copy it, and `restore` writes the database's own file names, each only while the service is stopped and cannot be restarted. The earlier setup commands, such as `create-admin` and `issue-code`, open the database while the service runs (Gaps item 18). Before any of these, and before the watchdog deletes anything, the command refuses a path that is, or lies below, a reparse point (a junction or a link), and it acts on regular files only. The service account can write only its data, logs and backup folders, and can read its configuration, secrets, binaries and install folder (PA-301).
- **Privacy (D-07, section 11).** A backup holds the database, which holds personal data. On disk it exists only encrypted, apart from the service's work copy inside the restricted data folder during a run, the admin-only pre-upgrade copies and replaced files of PA-327, which are deleted after 30 days, and decrypted copies brought for a restore, which are deleted after the restore or after a day. No log line, alert text or Event Log entry holds a name, a student ID, a device key, a path inside a person's profile, or any prompt or reply.
- **Byte-exact releases (Review Focus 2).** A release manifest and an `allowed_signers` file are UTF-8 without a byte order mark and with LF line endings, and every check reads them as bytes. `.gitattributes` keeps LF for shell scripts, templates and the release fixtures, and CRLF for `.cmd` files.
- **Copy.** Messages a person reads are full sentences in plain English, with no contractions. Times are lab-local, from `lab_time_zone`. Commands that people type use PowerShell's `Stop-Service`, `Start-Service` and `Restart-Service` for the service, and `sc.exe config irl-agent start= auto` or `start= disabled` for its start type.
- **Repository text** contains no personal names, emails, home directory paths, real hostnames or internal addresses. The example student ID is `0000000` and the test person is "Person A". The service's public address is written `https://<host>`.
- **No attribution lines** in commits, files or pull requests.
- **Numbering.** Plan assumptions start at PA-301. Phase 5 adds two migrations, the next free numbers after Phase 4's, expected to be `0009` (Task 9) and `0010` (Task 11).
- **Test sketches.** A test whose body below is `/* ... */` is specified by its name and its task's Interfaces block: the worker writes the arrange, act and assert steps that prove the name, and the reviewer checks that they do.

## Review Focus

1. **A privileged process acts on something the service account controls.** The watchdog runs as SYSTEM and `irl-setup` runs elevated. If either reads a configuration or state the service account can write, or follows a junction the service account turned its data folder into, a compromised service could choose which keys an administrator trusts, which task SYSTEM ends or which files an administrator overwrites. A person expects the service account to be the least trusted part of the workstation. Tests added to Tasks 1, 3, 8 and 10 ("the configuration, admin, data, secrets, logs, install and backup folders are distinct and none lies inside another", "the trust file must lie in the configuration file's folder", "the watchdog refuses a configuration file inside a folder the service account can write", "a later run changes no permissions and refuses an existing folder it did not set up", "a folder this run creates is admin-only before anything is written into it", "a junction at data_dir is refused by install-release", "a junction at data_dir is refused by restore").
2. **The same release checks differently on another platform.** A manifest written on a Mac must verify byte for byte on Windows, after a download by PowerShell 5.1, which re-encodes text it pipes to a program and splits unquoted arguments at spaces, and after a Git checkout that may convert line endings. Tests added to Tasks 4 and 6 ("a manifest with a CR or a byte order mark is refused", "install.ps1 passes the manifest to ssh-keygen as a file, byte for byte, from a folder whose path has a space").
3. **An interrupted install, update, backup or restore.** A dropped download, a hash mismatch on the thirtieth file, a full disk during a backup, or a closed window during a restore. The previous installation must still run, no backup file may carry a final name while incomplete, and the old database must still be in place or recoverable. Tests added to Tasks 5, 9 and 10.
4. **The watchdog fights a load in progress or the service's wake, or never acts.** At boot Basalt loads for about 204 seconds, after an engine crash the service's wake reloads it in about 220 seconds, and an admin may be working on Basalt during maintenance. A restart in any of these would lose the load. A load that fails over and over must still end in a restart. Tests added to Task 3, and end to end in Task 13.
5. **Calendar edges in schedules and rotation.** The nightly backup must run once per lab day across a daylight saving change, the weekly copies must follow ISO weeks across a year end (2026-12-28 to 2027-01-03 is week 53 of 2026), and log files must be dated by the lab's day. Tests added to Tasks 1 and 9.

## Owner Decisions Recorded

- None yet. The owner is asked to review PA-301 to PA-332, the items under "Open for the owner" in Gaps and Contradictions, and the Owner Prerequisites below.

## Prerequisites

| Item | Expected |
|---|---|
| Phase 3 | Built, accepted and merged into main. The full suite passes and `bun run typecheck` is clean. |
| Phase 4 | Built, accepted and merged into main. |
| Phase 3 and 4 names | Each row of the next table exists with the shape the plans give it. |
| Basalt | 0.7.2 on the workstation, started by its scheduled task at boot (V-02 passed), with the F-1 wake working (Phase 2 acceptance). |

The Phase 3 and Phase 4 plans may change during their builds. This plan relies on the names below. Task 1 Step 1 checks each row against the merged code before any Phase 5 code is written (PA-331).

| Name | Source | Used by tasks |
|---|---|---|
| `parseServiceUrl(raw): URL` in `plugin/src/core/service-url.ts` (PA-86) | Phase 3 Task 4 | 1, 5, 6 |
| `client/pin.json` with `irl_version`, `opencode.version` and `opencode.assets` for six platforms | Phase 3 Task 13 | 4, 5, 7 |
| `runSetup(deps)` in `client/src/setup.ts`, with injected fetch, pin, plugin source, prompt, command runner, `which`, platform and processor, its plugin layout (PA-87), its D-57 offer, and its `--vscode` copy | Phase 3 Tasks 13 and 14 | 5 |
| `renderConfig(template, { serviceUrl, pluginDir, irlVersion })`, `client/config/opencode.jsonc.template`, `client/config/cli.json`, `client/launcher/irl` | Phase 3 Task 13 | 5, 7 |
| The VS Code extension copy in `client/vscode/` with its version | Phase 3 Task 14 | 4, 5, 7 |
| `statusLine` with the `client_too_old` row, the update dialog and the recommended-version toast (PA-79) | Phase 3 Tasks 7 and 8 | 5, 12 |
| `MeResponse.client` and the settings `client.min_version` and `client.recommended_version` | Phase 3 Task 1 | 13 |
| `AdminSystemResponse` with `backup: { state: "not_set_up" }`, `systemSummary(ctx, { statfs })`, `DISK_WARN_USED_PCT`, `systemView`, the System screen file `plugin/src/tui/admin-system.tsx` | Phase 4 Task 11 | 9, 11, 12 |
| `ADMIN_SCREENS` and the `/admin` menu in `plugin/src/view/admin.ts`, the System screen as number 9, `registerScreen`, `adminListScreen` | Phase 4 Tasks 4 and 11 | 12 |
| The Devices screen's removal of any device | Phase 4 Task 4 | 10 (runbook) |
| `AUDIT_ACTIONS` and `SECURITY_EVENT_TYPES` as constant lists in `shared` (PA-214) | Phase 4 Task 5 | 9, 10, 11 |
| `IrlApi`, the RPC operations and their naming rule (`admin_` plus the method name in snake case) | Phase 3 Task 5, Phase 4 | 9, 12 |
| Migrations `0006` to `0008` | Phase 4 | 9 |

## Owner Prerequisites

These are out of scope. This plan decides none of them. Each blocks the step named.

| Item | Open question or check | Blocks |
|---|---|---|
| The network path from makerspace Wi-Fi to the workstation | V-01, Q-01, Q-15 | Staff use. Until it exists, laptops reach the service through the loopback port forward of the Phase 3 runbook (PA-86). |
| The hostname and the certificate | Q-04, V-09, Q-05 | `public_url` with `https`, and the System screen's certificate line, which stays "not set up yet". The reverse proxy that holds the certificate must pass `Host` on unchanged, and must log neither paths nor `Referer` headers under `/dashboard/open/`, because the path holds a viewer's link (Phase 4 plan, Gaps item 19). |
| The usage rules text | Q-18 | Staff rollout |
| Opening hours for maintenance | Q-12 | The time of the nightly backup (PA-323 proposes 3:00 AM) and the update window in the upgrade runbook |
| Owners of accounts and keys | Q-17 | The two release signing keys (PA-312) and who keeps them |
| Backup destination and key holders | Q-08 | Turning backups on (PA-322). Until then the System screen says backups are not set up. |
| Further alert channels | Q-10 | Alerts that reach admins away from the workstation (PA-329) |
| Test laptops | V-11 | The installer check on Windows and Linux, if the owner has only a Mac |
| The pilot with two or three staff | Section 19 | Rollout |
| The penetration test | V-24 | Rollout, during the pilot. Its scope gains the unauthenticated `/install/` route (Gaps item 11). |

## Scope

In scope: the Phase 5 configuration, graceful stop, the version flag and log retention (Task 1), the detailed health check (Task 2), the watchdog (Task 3), the release manifest and its signature check (Task 4), the client installer for releases and for Windows with `irl-update` (Task 5), distribution through the service with the bootstraps (Task 6), the release build and signing procedure (Task 7), the Windows service install (Task 8), nightly encrypted backups (Task 9), restore, the backup check and the drill (Task 10), alerts on the service (Task 11) and in the client (Task 12), and the end-to-end tests with the upgrade and acceptance runbooks (Task 13).

Out of scope: everything under Owner Prerequisites, the reverse proxy and its V-15 repeat (they follow the network path; what the proxy must do for the managers' dashboard is under Owner Prerequisites), the DNS mismatch alert of section 13.5 (it needs the hostname), certificate expiry (it needs the certificate), a code-signing certificate for Windows and macOS (Gaps item 6), and restarting a hung control service (PA-311).

### Coverage

Service tests live under `service/test/`, client tests under `client/test/`, plugin tests under `plugin/test/`, shared tests under `shared/test/` and release tests under `release/test/`.

| Item | Task | Test file | Test name |
|---|---|---|---|
| 13.1 Control service as a Windows service, own low-privilege account, restarts on failure | 8 | `service/test/ops/winsw.test.ts`, `service/test/ops/install-release.test.ts` | "13.1: the service is installed under its own account, starts at boot and restarts on failure" |
| 13.1 The service stops cleanly when Windows stops it | 1 | `service/test/main-signals.test.ts` | "the first signal stops the service once, writes the graceful heartbeat and exits 0" |
| 8.2 Detailed health check on loopback only | 2 | `service/test/http/health-detail.test.ts` | "the detailed check is not served on the main listener" |
| Phase 2 Gaps 4: the check reports the monitor's state | 2 | `service/test/http/health-detail.test.ts` | "the detailed check reports the monitor's state, not a probe of its own" |
| 13.1 Watchdog restarts Basalt after 60 s of failure | 3 | `service/test/watchdog/decide.test.ts` | "13.1: an engine down and not loading for 60 seconds is restarted" |
| 13.1 A load in progress is healthy, at boot and after a crash | 3, 13 | `decide.test.ts`, `release/test/e2e.test.ts` | "Review Focus 4: a load in progress is healthy, at boot and after a crash", "the watchdog and the service agree: a crash with a wake in flight is never restarted, a hang is" |
| 13.1 The watchdog stays out of maintenance, as the wake does | 3 | `decide.test.ts` | "maintenance or a block stops the watchdog, as it stops the wake" |
| 13.2 Service logs rotate after 14 days | 1, 8 | `service/test/ops/logs.test.ts`, `winsw.test.ts` | "a WinSW log file older than 14 days is deleted and today's is kept", "13.1: the service is installed ..." (daily log files) |
| 13.2 Key events in the Windows Event Log | 3, 11 | `service/test/watchdog/main.test.ts`, `service/test/alerts/channels.test.ts` | "a restart is written to the Windows Event Log", "13.2: alerts are written to the Windows Event Log with fixed IDs" |
| 13.3 Basalt crashes or hangs | 3, 13 | `decide.test.ts`, `restart.test.ts`, `e2e.test.ts` | as above, and "the restart ends the task, kills the Basalt trees and the port's holder, waits for the port, then starts the task" |
| 13.3 The control service crashes | 8 | `winsw.test.ts` | "13.1: the service is installed ..." (restart on failure) |
| 13.3 The disk is nearly full | 11 | `service/test/alerts/alerts.test.ts` | "the disk alert rises at 80 percent and clears below 78, so it does not flap" |
| 13.3 The database is damaged | 10 | `service/test/backup/restore.test.ts` | "13.3: a damaged database is replaced by the backup and kept aside" |
| 13.4 Control service: versioned release, backup, forward-only migrations, rollback | 8, 10, 13 | `install-release.test.ts`, `docs/runbooks/upgrades.md` | "13.4: the database is copied with the service stopped, before the new release starts, without being migrated", "13.4: an older release is refused unless --allow-older, and then refused while the database is newer than its schema" |
| 13.4 Client: run the installer again, rollback to the previous one | 5 | `client/test/install.test.ts` | "12.3: irl-update verifies with the installed keys, not the ones the server sends", "13.4: irl-update --previous goes back to the kept version without the network" |
| 13.4 Basalt by hand, previous release kept | 13 | `docs/runbooks/upgrades.md` | section "Basalt" |
| 13.5 Repeated enrollment failures alert the admins (5.6) | 11 | `alerts.test.ts` | "13.5 and 5.6: a rate-limited enrollment raises an alert that clears 24 hours after the last one" |
| 13.5 The System screen shows the last backup | 9 | `plugin/test/view/system.test.ts` | "the System screen shows the last backup, a pending first backup or a failing backup in words" |
| Q-10 mechanism: a channel interface and a first channel | 11, 12 | `channels.test.ts`, `plugin/test/view/alerts.test.ts` | "every channel receives raised and cleared events, and a failing channel does not stop the others", "the admin menu and the admin screens start with the alert banner while alerts are unread" |
| 11.6 Nightly copy encrypted with a public key, not readable on the workstation | 9 | `service/test/backup/backup.test.ts` | "11.6: a backup is encrypted to every configured recipient and no plain copy remains" |
| 11.6 14 daily and 8 weekly copies | 9 | `service/test/backup/rotation.test.ts` | "11.6: 14 daily and 8 weekly copies are kept" |
| 11.6 A restore practised before launch and once a term | 10, 13 | `docs/runbooks/backup-and-restore.md`, `e2e.test.ts` | section "Restore drill", "a nightly backup restores into a fresh data folder where an admin's device key still works" |
| 11.7 Theft runbook | 10 | `docs/runbooks/backup-and-restore.md` | section "Theft or loss of the workstation" |
| 9.4 One install script per OS, pinned OpenCode checked against the repo's checksum | 5, 6 | `install.test.ts`, `client/test/bootstrap-sh.test.ts`, `client/test/bootstrap-ps1.test.ts` | "a release installs with every file checked against the signed manifest", "9.4: install.sh verifies the signature, checks the installer's SHA-256 and runs it with the service URL" |
| 9.4 The plugin, configuration, launcher and VS Code extension copy | 5 | `install.test.ts` | "a release installs with every file checked against the signed manifest" |
| 9.4 The Windows launcher | 5 | `client/test/launcher-cmd.test.ts` | "irl.cmd sets the client's own folders and runs the pinned binary with --standalone" |
| 9.4 Built from tagged commits and signed, keys off shared machines | 7 | `release/test/build.test.ts`, `docs/runbooks/release.md` | "9.4: the build refuses a dirty tree, an untagged commit or a tag that does not match the version" |
| 9.4 Two trusted keys, so one can be replaced | 4, 5, 8 | `shared/test/release/verify.test.ts`, `install.test.ts`, `install-release.test.ts` | "a manifest signed by either trusted key verifies", "9.4: a release can replace one of the two trusted keys", "a release that replaces a trusted key updates the workstation's trust file" |
| 9.4 The client version is the IRL release version | 4 | `shared/test/release/versions.test.ts` | "every release version file carries the same version" |
| 9.8 and D-57 The `claude` offer | 5 | `install.test.ts` | "D-57 on win32: the claude installer runs only after a yes, through PowerShell's official command" |
| 12.3 A tampered client build | 4, 5, 6, 13 | `verify.test.ts`, `install.test.ts`, `e2e.test.ts` | "a changed byte is refused", "Review Focus 3: a file whose SHA-256 differs stops the install ...", "section 19 phase 5: a signed release is published by the service, installed, updated and refused when tampered" |
| 12.4 Advisories scanned, a checksum for every binary installed by hand | 7 | `build.test.ts` | "the build stops when bun audit reports an advisory", "12.4: a third-party download whose SHA-256 differs from the pin stops the build" |
| V-11 The installer on each platform | 13 | `docs/runbooks/phase-5-acceptance.md` | step "V-11 on macOS, Linux and Windows" |
| Section 19 phase 5 engineering exit | 13 | `e2e.test.ts` | the three end-to-end tests |

## Design

### Workstation layout and accounts (PA-301 to PA-303)

The control service runs as the Windows virtual account `NT SERVICE\irl-agent`, which exists only while the service `irl-agent` is installed, has no password, and cannot log on interactively. Binaries are compiled with `bun build --compile`, so the workstation needs no Bun installation for the service. Each release is kept whole in its own folder, so the previous build stays for rollback (section 13.4).

| Path (example) | Holds | Service account | Others |
|---|---|---|---|
| `C:\Program Files\IRL Agent\releases\<version>\` | The whole signed release, with `service\irl-service.exe`, `irl-setup.exe`, `irl-watchdog.exe`, `age.exe` and `winsw.exe` | Read and execute | Administrators and SYSTEM write, as Program Files grants |
| `C:\Program Files\IRL Agent\winsw\` | `irl-agent.exe` (WinSW) and `irl-agent.xml` | Read and execute | As above |
| `C:\ProgramData\irl-agent\` | The folders below except the backup destination | None | Created by the Phase 1 runbook with the permissions of `C:\ProgramData`, which let every local account create folders in it. No rule relies on the permissions of this folder. |
| `C:\ProgramData\irl-agent\config\` | `service.config.json`, `allowed_signers`, `folders.json` | Read | Administrators and SYSTEM only, created by the workstation runbook with the Phase 1 command that removes inherited permissions |
| `admin_dir` | `watchdog\` (state, log and task file), `pre-upgrade\`, `replaced-<stamp>\`, `restore\` | None | Administrators and SYSTEM only |
| `data_dir` | `irl.db` and its WAL, `backup-work\` | Modify | Administrators and SYSTEM only |
| `secrets_dir` | `student-id-key`, `engine-api-key` | Read | Administrators and SYSTEM only |
| `logs_dir` | WinSW's daily output files | Modify | Administrators and SYSTEM only |
| `install_dir` | The published client files and the bootstraps | Read | Administrators and SYSTEM only |
| `backup.destination_dir` | Encrypted backups | Modify | Chosen with Q-08 |

The service account can modify `data_dir`, so it could empty the folder and turn it into a junction to another folder, and a later elevated command acting on `data_dir` would then act on that folder. Three rules close this:

1. `irl-setup install-release` changes permissions on an existing folder only before the service account has ever run, and otherwise only on a folder it has just created. It keeps a record, `folders.json` beside the configuration, of the folders it has set up and of whether the service has ever been started. A folder it creates is made admin-only at once, before anything is written into it. On the first install, `data_dir`, `secrets_dir` and the configuration folder already exist, made by the runbooks with restricted permissions, and every other managed folder must not exist yet. A later run refuses an existing managed folder that the record does not list, because another account may have created it.
2. Before any elevated or SYSTEM action on a managed folder or a name inside it, the command refuses when that path, or any folder above it, is a reparse point. The watchdog lists only folders whose `lstat` is a directory and not a link.
3. Elevated and SYSTEM commands move, copy and delete regular files with a single link only, create the files they write exclusively, and remove a folder only once it is empty.

Before it acts on a folder, `install-release` also checks that the folder's owner is Administrators, SYSTEM or the person running the command, which refuses a folder the service account or another local account created. When it sets permissions, it sets the owner to Administrators, removes inherited entries, grants Administrators and SYSTEM full control by SID, and then adds the service account's entry. The service account cannot change the permissions or the owner of the managed folders. It owns what it creates inside them, so no elevated command changes permissions inside a managed folder after the service account has run.

The configuration moves out of `data_dir`, where Phase 1 put it, because the service account can modify `data_dir` and the watchdog, which runs as SYSTEM, reads the configuration.

### Service lifecycle (PA-302, PA-304, PA-305)

WinSW starts `irl-service.exe --config <path>` at boot, restarts it 10, 30 and 60 seconds after successive failures, resets the failure count after an hour, and on stop sends Ctrl+C and waits 15 seconds before it kills the process. Between a crash and its restart the service reads as stopped, so `install-release` and `restore` first set the service's start type to disabled, which stops the service manager from starting it again. `install-release` sets it back to automatic when it starts the new release. `restore` leaves it disabled and says how to enable it, so a rollback can install the older release before anything starts. WinSW creates the service with the manual start type, so a first install that stops early never starts at boot. The service handles SIGINT, SIGTERM and SIGBREAK by running `stop()` once, which writes the graceful final heartbeat, then logging `service.stopped` and exiting 0. The Phase 2 runbook's note that Ctrl+C ends the service at once no longer holds. The next start still records the time from the final heartbeat to the start as a service outage, as Phase 2 does for every restart.

WinSW writes the service's output to one file per day, `irl-agent.yyyyMMdd.out.log` and `.err.log`. WinSW deletes nothing by age, so the service deletes files of that pattern older than 14 days in its daily retention run (section 13.2). The watchdog deletes its own log files the same way.

### Detailed health check and the watchdog (PA-306 to PA-311)

The service opens a second listener on `127.0.0.1:<listen.health_port>` (8788 by default) that serves only `GET /health/detail`. A separate port means the reverse proxy, which forwards `listen.port`, can never expose it, whereas a loopback check on a shared port would pass every proxied request.

```json
{ "status": "ok", "now": "2026-12-12T15:00:00.000Z", "started_at": "2026-12-12T09:00:00.000Z",
  "model": "down", "engine": "loading", "maintenance": false }
```

`engine` is the last state Basalt's model list reported to the model monitor's own probe (`loaded`, `loading`, `unloaded` or `unreachable`, null before the first probe), so the watchdog, the paused timers and the wake all read one source (Phase 2 Gaps item 4). `maintenance` is maintenance mode or a block in force, the same condition that stops the service's wake.

The watchdog is `irl-watchdog.exe --config <path>`, run by the scheduled task `IRL Agent watchdog` as SYSTEM at boot and every minute, one instance at a time. Each run reads the detailed check, decides, acts, and saves its state in `admin_dir\watchdog\`. It restarts Basalt only:

| Condition, first match wins | Action |
|---|---|
| The service does not answer, or answers 503 or a malformed body | Nothing. Windows restarts a crashed service. A transition is logged once. |
| `model` is `available` | Nothing. Every count is reset. |
| `maintenance` is true | Nothing. Every count is reset, so the watchdog tries again after maintenance. |
| `engine` is null | Nothing. |
| Windows has been up less than 10 minutes | Nothing. The boot load took about 204 seconds (V-02). |
| The watchdog restarted Basalt less than 10 minutes ago | Nothing. A reload took about 220 seconds (F-1). |
| The watchdog has given up | Nothing, until the model is available again or maintenance starts. |
| The model has been down for 20 minutes of the watchdog's own observation, whatever the engine reports | Restart. This ends a load that fails and starts again, which resets the two rules below. |
| `engine` is `loading` | Nothing, until it has been loading for 15 minutes, then restart. |
| `engine` is `unloaded` or `unreachable` | Restart once it has been so for 60 seconds across runs (section 13.1). After an engine crash the service's wake turns `unloaded` into `loading` within seconds, so this fires only when the wake did not work or Basalt's server hangs or fails. |

After 3 restarts in a row that have not brought the model back, the watchdog gives up until the model is available again or maintenance starts. It logs `watchdog.gave_up` and writes it to the Event Log once, and the service's `model_down` alert (Task 11) tells the admins.

The restart repeats the Phase 1 runbook's full restart with programs from `System32`, run by absolute path: `schtasks /End /TN <task>`, `taskkill /F /T /IM basalt.exe`, `taskkill /F /T /PID <pid>` for each process listening on Basalt's port (read from `netstat -ano -p TCP`), a wait of up to 30 seconds for the port to be free, and `schtasks /Run /TN <task>`.

Each run also deletes, in `admin_dir`, pre-upgrade copies and replaced-file folders whose stamp is more than 30 days old, so plain copies of the database do not outlive the section 11.5 retention periods by more than that (PA-327), and files in `restore\` older than one day.

### Releases and signatures (PA-312 to PA-314)

A release is a folder built from a clean checkout of a tag `v<version>` on the signer's own machine:

```
<version>/
  release.txt                      the manifest
  release.txt.sig                  the SSH signature, added by the signer
  trust/allowed_signers            the keys the next release must be signed with
  client/<platform>/irl-install    one compiled installer per platform (.exe on Windows)
  client/plugin/...                the plugin in Phase 3's layout (PA-87)
  client/launcher/irl, irl.cmd
  client/config/opencode.jsonc.template, cli.json
  client/vscode/...                the VS Code extension copy
  client/bootstrap/install.sh.template, install.ps1.template
  service/irl-service.exe, irl-setup.exe, irl-watchdog.exe, winsw.exe, age.exe
```

```
irl-release 1
version 0.5.0
commit 0123456789abcdef0123456789abcdef01234567
opencode 2.5.1
schema 8
file 5f2c...e1 client/darwin-arm64/irl-install
file 9a1b...07 service/irl-service.exe
```

`schema` is the number of database migrations the release's service applies, so a rollback can be checked against the live database before the older release runs.

The signer runs `ssh-keygen -Y sign -f <key> -n irl-release release.txt`. Every check runs `ssh-keygen -Y verify -f <allowed_signers> -I irl-release -n irl-release -s release.txt.sig` with the manifest's bytes on standard input. `allowed_signers` holds two `ssh-ed25519` lines with the principal `irl-release`, one per key holder. A release signed by key A may carry a new `trust/allowed_signers` that replaces key B. Laptops and the workstation adopt it after verifying the release with the keys they already trust, and only from a release newer than the installed one, so one key can be replaced while the other keeps signing (section 9.4). A replacing release is signed by the key that stays, so a fresh install, which checks with the release's own keys, accepts it too. Later releases are also signed by the key that stayed until `client.min_version` reaches the replacing release, so a laptop that skipped it can still update.

### Distribution and installation (PA-315 to PA-321)

`irl-setup install-release` publishes the client part of a verified release into `install_dir`, which the service serves at `/install/` without a device key, because a person installs before signing in:

```
install_dir/
  install.sh, install.ps1          bootstraps rendered with public_url and the release's trusted keys
  release.txt, release.txt.sig     the current release
  releases/<version>/...           client/ and trust/ of the current and the previous release
```

Staff run one line, as Anthropic's own installer does:

```
curl -fsSL https://<host>/install/install.sh | sh
irm https://<host>/install/install.ps1 | iex
```

The bootstrap checks that OpenSSH is 8.1 or later, prints the fingerprints of the keys it trusts, downloads the manifest and its signature, verifies them with `ssh-keygen`, downloads the platform's installer, checks its SHA-256 against the manifest, and runs it. The installer is Phase 3's setup with a second file source: it reads every client file from `releases/<version>/` and checks each against the manifest, downloads the pinned OpenCode from GitHub checked against `client/pin.json` as Phase 3 does, lays the client out under `IRL_HOME`, keeps the release's trusted keys in `IRL_HOME/trust/allowed_signers`, and copies itself to `IRL_HOME/bin/irl-update`.

`irl-update` is the installer run again (section 13.4). It downloads the current manifest from the service, verifies it with the keys installed on the laptop, not with any key the server sends, refuses an older release, and runs the new release's installer. A compromised workstation can therefore not push a tampered client to a laptop that is already installed, as long as staff update with `irl-update` and never run the one-liner again, which the staff guide says. The first install trusts the bootstrap as served, and the printed fingerprints let a person compare them with those the admins publish. `irl-update --previous` switches back to the version kept from the last update, without the network.

`IRL_HOME` is `$HOME/.irl-agent` on macOS and Linux (Phase 3) and `%LOCALAPPDATA%\irl-agent` on Windows:

```
IRL_HOME/
  bin/irl (irl.cmd), irl-update (irl-update.exe)
  opencode/<version>/              the current and the previous version
  plugin/<irl_version>/            the current and the previous version
  config/opencode.jsonc, cli.json  rendered, pointing at the current plugin folder
  trust/allowed_signers
  install.json                     { service_url, version, platform, vscode, previous }
  data/, state/, cache/            OpenCode's and the plugin's own folders, never touched by an update
```

### Backups and restore (PA-322 to PA-327)

Once `backup.destination_dir` and `backup.recipients` are configured, the service backs up once per lab day after 3:00 AM, checking at start and every hour. An admin can also start one from the System screen. A run:

1. Removes any leftover `data_dir/backup-work/` and `irl-backup-*.partial` files in the destination, then writes `VACUUM INTO 'data_dir/backup-work/irl.db'`.
2. Opens the copy read-only and checks `PRAGMA quick_check` and the schema version.
3. Runs `age -e -r <recipient>... -o <destination>/irl-backup-YYYY-MM-DD-HHMM.db.age.partial <copy>`, checks that the output starts with `age-encryption.org/v1`, and renames it without `.partial`.
4. Writes `irl-keys.age`, the student ID key encrypted the same way, so a restore on a new machine can still match student IDs.
5. Applies rotation to the files of its own name pattern, and records the run in `backup_runs`.

The work copy and any `.partial` file are deleted on every way out of a run, failures included.

The workstation holds only public keys, so it cannot read its own backups (section 11.6). The key holders create their keys with age 1.4.0's default, which is post-quantum, and decrypt on their own machines with age 1.3.0 or later. A decrypted copy is brought to the workstation into `admin_dir\restore\`, checked with `irl-setup verify-backup`, and put in place with `irl-setup restore` while the service is stopped. The restore keeps the copy's schema, and the service migrates it at its next start. A restore on the installed service leaves the service disabled, so a rollback can install the older release before anything starts. A successful restore deletes the decrypted files it was given from `restore\`, and the watchdog deletes any left there after a day. `irl-setup install-release` also keeps a plain copy of the database in `admin_dir\pre-upgrade\` before an upgrade, which a rollback restores without a key holder.

### Alerts (PA-328 to PA-330)

The service evaluates four conditions each minute. An alert is a row raised when its condition starts and cleared when it ends, with at most one open alert of each kind.

| Kind | Raised when | Cleared when |
|---|---|---|
| `model_down` | The model has been unavailable for 10 minutes outside maintenance | The model is available, or maintenance starts |
| `backup` | Backups are configured and the newest run failed, or no run has succeeded for 36 hours, counted from the service's start when none ever has | A run succeeds |
| `disk_full` | The data folder's disk is at least 80 percent used (Phase 4's `DISK_WARN_USED_PCT`) | It is below 78 percent |
| `enroll_failures` | An `enroll_rate_limited` security event was recorded in the last 24 hours (sections 5.6 and 13.5) | No such event in the last 24 hours |

Each raise and clear goes to every channel. The first two channels need no outside service: the log (`alert.raised`, `alert.cleared`) and, on Windows, the Event Log through `eventcreate`. Admins see unread alerts in the status line, in a banner on the `/admin` menu and the admin screens, and in a list on the System screen, where they mark them read. Further channels wait for Q-10 and implement the same interface.

### File Structure

```
.gitattributes                          eol rules (Task 4)
package.json                            + workspace release, script "release" (Task 7)
shared/src/
  service-url.ts                        parseServiceUrl, moved from the plugin (Task 1)
  run.ts                                Run, RunResult, spawnRun (Task 3)
  release/manifest.ts                   formatManifest, parseManifest (Task 4)
  release/verify.ts                     verifyManifestSignature, parseAllowedSigners, keyFingerprint, checkFiles (Task 4)
  release/versions.ts                   RELEASE_VERSION_FILES (Task 4)
  api/admin-alerts.ts                   AdminAlertsResponse, AckAlertsRequest (Task 11)
  api/client.ts                         + StatusResponse.alerts (Task 11)
  api/admin-stats.ts                    + widened backup state, RunBackupResponse (Task 9)
  errors.ts                             + two InvalidStateReason values (Task 9)
service/src/
  main.ts                               + signals, health listener, backups, alerts (Tasks 1, 2, 9, 11)
  config.ts                             + every Phase 5 key, checkFolders (Task 1)
  ops/logs.ts                           logFilesToDelete, pruneLogs (Task 1)
  ops/eventlog.ts                       writeEventLog, systemTool (Task 3)
  ops/winsw.ts                          renderWinswXml (Task 8)
  ops/folders.ts                        folderFacts, folderPermissions, applyFolderPermissions (Task 8)
  ops/install-release.ts                installRelease, preUpgradeCopy (Task 8)
  http/health-detail.ts                 HealthDetail, createHealthDetailApp (Task 2)
  http/routes/install.ts                GET /install/* (Task 6)
  http/routes/admin-alerts.ts           (Task 11)
  install/publish.ts                    publishClient, renderBootstrap (Task 6)
  scheduler/model-monitor.ts            + EngineState, engineState() (Task 2)
  scheduler/index.ts                    + Sharing.maintenanceNow() (Task 2)
  watchdog/decide.ts, restart.ts, state.ts, task.ts, main.ts   (Task 3)
  backup/backup.ts, rotation.ts, schedule.ts, restore.ts       (Tasks 9, 10)
  alerts/alerts.ts, channels.ts         (Task 11)
  db/sqlite.ts                          + openReadOnly (Task 8)
  cli/setup.ts                          + install-release, verify-backup, restore (Tasks 8, 10)
client/
  src/install.ts                        runInstall, irlHome, releaseSource (Task 5)
  src/install-main.ts                   the compiled installer's entry (Task 5)
  src/setup.ts                          + ClientFileSource, versioned plugin folder, win32 (Task 5)
  launcher/irl, irl.cmd                 the launchers, with the OpenCode version as a placeholder (Task 5)
  bootstrap/install.sh.template, install.ps1.template           (Task 6)
plugin/src/
  core/service-url.ts                   re-exports the shared parseServiceUrl (Task 1)
  view/status-line.ts                   + irl-update copy (Task 5), alert count (Task 12)
  view/alerts.ts                        alertBanner, alertLines (Task 12)
  view/system.ts                        + backup lines (Task 9), alerts section (Task 12)
release/
  package.json, tsconfig.json
  pins.json                             WinSW and age (Task 7)
  allowed_signers                       the trusted public keys, placeholders until Q-17 (Task 4)
  src/build.ts                          buildRelease (Task 7)
docs/runbooks/
  release.md (Task 7), workstation-install.md (Task 8), client-install.md (Task 6),
  backup-and-restore.md (Task 10), upgrades.md and phase-5-acceptance.md (Task 13)
```

### Data model

```sql
-- 0009 (Task 9)
CREATE TABLE backup_runs (
  id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
  file TEXT,
  bytes INTEGER,
  error TEXT CHECK (error IN ('snapshot_failed', 'check_failed', 'destination_unavailable', 'encrypt_failed'))
);

-- 0010 (Task 11)
CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('model_down', 'backup', 'disk_full', 'enroll_failures')),
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  acknowledged_at INTEGER,
  acknowledged_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  details TEXT NOT NULL
);
CREATE UNIQUE INDEX alerts_open_kind ON alerts(kind) WHERE cleared_at IS NULL;
```

`file` holds a file name only, never a path. `details` holds numbers and codes only.

### Configuration added (Task 1)

Configuration, not settings (D-30), because each value is a path or a key that a compromised admin device must not be able to change.

| Key | Default | Rule |
|---|---|---|
| `listen.health_port` | 8788 | 0 to 65535, 0 meaning a free port as for `listen.port`. Not equal to `listen.port` unless both are 0. Always bound to 127.0.0.1. |
| `logs_dir` | absent | Absolute. Absent means no log pruning. |
| `admin_dir` | absent | Absolute. Required by `install-release`, the watchdog and `restore`. |
| `watchdog.engine_task_name` | required in the section | Non-empty, Basalt's scheduled task |
| `watchdog.engine_image` | `basalt.exe` | A file name ending in `.exe` |
| `install_dir` | absent | Absolute. Absent means `/install/` answers 404. |
| `public_url` | absent | As `parseServiceUrl` accepts |
| `release.allowed_signers_file` | absent | Absolute, in the configuration file's own folder. Required by `install-release`. |
| `backup.destination_dir` | absent | Absolute |
| `backup.recipients` | absent | 1 to 4 age post-quantum public keys: `age1pq1` and lowercase bech32 characters, at most 4,000 characters each. age 1.4.0 warns on the older X25519 keys, so they are refused. A line starting `AGE-SECRET-KEY` is refused with a message that a private key must never be on the workstation. |
| `backup.age_path` | `age.exe` beside the service's own executable, where the release puts it | Absolute |

`checkFolders(c: ServiceConfig, configPath: string, p: typeof path)` holds the folder rule, with `p` set to `path.win32` on Windows so the rule is tested on every CI system, as `isInside` in `service/src/cli/setup.ts` is. The managed folders `admin_dir`, `data_dir`, `secrets_dir`, `logs_dir`, `install_dir` and `backup.destination_dir` that are set are all different, none lies inside another, and paths that differ only in case are the same folder on Windows. While `admin_dir` is set, which marks the Phase 5 layout, the configuration file's folder also lies inside none of the managed folders. A configuration inside `data_dir`, where Phase 1 put it, is then refused with the sentence `Move the configuration out of the data folder first: Move-Item "<path>" "<config folder>"`, with the paths filled in. Without `admin_dir`, the Phase 1 layout and the existing test fixtures keep working. The `backup` section needs both `destination_dir` and `recipients`, or is left out. The engine port for the watchdog is the port of `engine.base_url`, whose host must be `127.0.0.1` while the `watchdog` section is set, because the watchdog reads only IPv4 listeners.

### Routes and commands added or changed

| Route | Who | Task |
|---|---|---|
| `GET /health/detail` on the health listener only | Loopback, no key | 2 |
| `GET /install/<path>` | No key | 6 |
| `POST /api/admin/backup/run` | Admin | 9 |
| `GET /api/admin/alerts` | Admin | 11 |
| `POST /api/admin/alerts/ack` | Admin | 11 |
| `GET /api/admin/system` gains the backup state | Admin | 9 |
| `StatusResponse` gains `alerts` | Every device | 11 |

| `irl-setup` command | Elevated | Task |
|---|---|---|
| `install-release --config <path> --release-dir <dir> [--allow-older]` | Yes | 8 |
| `verify-backup --from <file>` | No, it only reads the file it is given | 10 |
| `restore --config <path> --from <file> [--keys <file>]` | Yes | 10 |

---

### Task 1: Configuration, graceful stop and log retention

**Files:**
- Create: `service/src/ops/logs.ts`, `shared/src/service-url.ts`
- Modify: `service/src/main.ts`, `service/src/config.ts`, `service/src/records/retention.ts`, `plugin/src/core/service-url.ts` (re-exports the shared function), `service/config.example.json`
- Test: `service/test/ops/logs.test.ts`, `service/test/main-signals.test.ts`, `service/test/config.test.ts`, `shared/test/service-url.test.ts` (Phase 3's tests of `parseServiceUrl`, moved with it)

**Interfaces:**
- Consumes: `startService`, `stop()`, `scheduleRetention`, `createLogger`, `Clock`, `lab_time_zone`, Phase 3's `parseServiceUrl`.
- Produces:
  - Every key of the Configuration added table, with its rules, in `ServiceConfig`, and `checkFolders`, called by `loadConfig` with the platform's path module.
  - `parseServiceUrl` in `shared/src/service-url.ts`, unchanged. `plugin/src/core/service-url.ts` re-exports it, unless Step 1 finds that a file under `plugin/src/tui` or `plugin/src/view` imports it at runtime, which PA-87 forbids from `shared`. In that case the plugin keeps its file and the shared one is a copy, both under the same tests.
  - `LOG_RETENTION_DAYS = 14`.
  - `logFilesToDelete(names: readonly string[], today: string, keepDays = LOG_RETENTION_DAYS): string[]`. `today` is `YYYY-MM-DD`. Only names matching `^irl-agent\.(\d{8})\.(out|err)\.log$` or `^watchdog\.(\d{8})\.log$` are candidates, and one is returned when its date is earlier than `today` minus `keepDays` days.
  - `pruneLogs(ctx: ServiceContext, fs?: { list(dir: string): string[]; remove(path: string): void }): number`, a no-op without `logs_dir`. It logs `logs.pruned { count }` when it deletes any and `logs.prune_failed { error_name }` on an error, and is called by the daily retention schedule after `runRetention`.
  - `installSignalHandlers(proc: { on(signal: string, fn: () => void): void }, stop: () => void, exit: (code: number) => void, log: Logger): void` for `SIGINT`, `SIGTERM` and `SIGBREAK`. The first signal logs `service.stopping { signal }`, calls `stop`, logs `service.stopped`, and calls `exit(0)`. Later signals do nothing.
  - `service/config.example.json` gains the new keys with placeholders (`<admin-dir>`, `<logs-dir>`, `<install-dir>`, `<engine-task>`).

- [ ] **Step 1: Check the prerequisites (PA-331).** Confirm each row of the Prerequisites name table against main, and whether any TUI or view file imports `parseServiceUrl`. A name that changed with the same mechanism is mapped in this plan by the orchestrator and recorded in Gaps and Contradictions. A missing mechanism goes back to the owner.

- [ ] **Step 2: Write the failing tests.**

```ts
// service/test/config.test.ts (extended)
test("Review Focus 1: the configuration, admin, data, secrets, logs, install and backup folders are distinct and none lies inside another", () => {
  /* with path.win32: admin_dir inside data_dir, data_dir inside admin_dir, logs_dir equal to install_dir,
     destination inside secrets_dir: each refused; C:\A and c:\a are the same folder; the config file inside data_dir:
     refused with the Move-Item sentence while admin_dir is set, accepted without it, as in the Phase 1 layout; the
     harness fixture, whose config folder contains data_dir, is accepted */
});
test("the trust file must lie in the configuration file's folder", () => { /* inside data_dir: refused */ });
test("the engine host must be 127.0.0.1 while the watchdog section is set", () => { /* localhost and [::1] refused */ });
test("health_port defaults to 8788, may be 0, and may not equal port", () => { /* ... */ });
test("backup recipients are age post-quantum public keys, and a private key is refused", () => {
  /* one and four post-quantum keys: ok; an X25519 key: refused; "AGE-SECRET-KEY-1..." refused with the message;
     five keys: refused */
});
test("a backup section without destination or recipients is refused", () => { /* ... */ });
test("public_url follows parseServiceUrl", () => { /* https ok; http to loopback ok; http to another host refused */ });

// service/test/ops/logs.test.ts
test("a WinSW log file older than 14 days is deleted and today's is kept", () => {
  /* today "2026-12-12": irl-agent.20261127.out.log and .err.log deleted, irl-agent.20261128.out.log and
     irl-agent.20261212.err.log kept, watchdog.20261127.log deleted */
});
test("files that do not match the WinSW or watchdog pattern are never deleted", () => {
  /* irl-agent.wrapper.log, notes.txt, irl-agent.2026112.out.log, irl-agent.20261101.out.log.bak */
});
test("Review Focus 5: pruning uses the lab's date when it runs", () => {
  /* clock 2026-12-13T04:00:00Z, lab_time_zone America/Chicago: today is 2026-12-12 */
});
test("no logs_dir means no pruning and no error", () => { /* ... */ });

// service/test/main-signals.test.ts
test("the first signal stops the service once, writes the graceful heartbeat and exits 0", () => {
  /* fake proc emits SIGTERM twice: stop called once, exit(0) once, log has service.stopping then service.stopped;
     with a real context, scheduler_state.heartbeat_at equals the clock's now after the stop */
});
test("SIGBREAK is handled as SIGINT is", () => { /* ... */ });
```

- [ ] **Step 3: Run the tests to verify they fail.** Run: `bun test service/test/config.test.ts service/test/ops/logs.test.ts service/test/main-signals.test.ts shared/test/service-url.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement** the configuration, the move of `parseServiceUrl`, the functions, and their wiring in `main.ts`'s `import.meta.main` block and in the retention schedule.

- [ ] **Step 5: Run the tests to verify they pass.** Same command, then `bun test plugin/test/core` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add the Phase 5 configuration, stop cleanly on signals and delete old logs`.

### Task 2: Detailed health check

**Files:**
- Create: `service/src/http/health-detail.ts`
- Modify: `service/src/scheduler/model-monitor.ts`, `service/src/scheduler/index.ts`, `service/src/main.ts`, the test configurations that start the service
- Test: `service/test/scheduler/model-monitor.test.ts`, `service/test/http/health-detail.test.ts`

**Interfaces:**
- Consumes: `createModelMonitor`, `createEngineProbe`, `installSharing`, `blockNow`, the `/healthz` database check, `listen.health_port` (Task 1).
- Produces:
  - `type EngineState = "loaded" | "loading" | "unloaded" | "unreachable"` and `ENGINE_STATES`.
  - `type Probe = (signal: AbortSignal) => Promise<boolean | EngineState>`. `true` and `"loaded"` count as up, every other value as down, so the existing boolean probes and the harness's `FakeProbe` keep working unchanged.
  - `createEngineProbe` returns an `EngineState`: a thrown fetch, a timeout or a non-2xx answer is `unreachable`, no entry with `id === model` is `unloaded`, an entry without `status` is `loaded` (as today), and `status.value` `loaded`, `loading` or `unloaded` is itself, any other value `unloaded`.
  - `ModelMonitor.engineState(): EngineState | null`: the last probe's state, `true` read as `loaded` and `false` as `unreachable`, null before the first probe.
  - `Sharing.maintenanceNow(): boolean`, true when maintenance mode is on or a block is in force. The wake's `canWake` becomes `() => !sharing.maintenanceNow()`.
  - `HealthDetail = z.object({ status: z.literal("ok"), now: iso, started_at: iso, model: z.enum(["available", "down"]), engine: z.enum(ENGINE_STATES).nullable(), maintenance: z.boolean() }).strict()`.
  - `createHealthDetailApp(ctx: ServiceContext, startedAt: number): Hono` serving only `GET /health/detail`, with 503 `{ status: "down" }` when `SELECT 1` fails, and 404 for every other path.
  - `main.ts` serves the app with `Bun.serve({ hostname: "127.0.0.1", port: health_port, development: false })`, stops it in `stop()`, and `startService` also returns `healthPort`, the bound port. Test configurations that start the service set `health_port` to 0.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/scheduler/model-monitor.test.ts (extended)
test("the probe reports loaded, loading, unloaded and unreachable from Basalt's model list", async () => {
  /* fake fetch: status.value loaded, loading, unloaded; no entry -> unloaded; no status -> loaded;
     throw -> unreachable; 500 -> unreachable */
});
test("a boolean probe still works and maps to loaded or unreachable", async () => { /* ... */ });
test("a loading engine keeps the model unavailable, as before", async () => { /* ... */ });
test("engineState follows the probes", async () => { /* null before the first probe, then each probe's state */ });

// service/test/http/health-detail.test.ts
test("the detailed check reports the monitor's state, not a probe of its own", async () => {
  /* probe calls unchanged by GET /health/detail; engine and model match the monitor */
});
test("maintenance in the detailed check is the same condition that stops the wake", async () => {
  /* maintenance mode on -> maintenance true and no wake; a block now -> the same; neither -> false and a wake */
});
test("the detailed check is not served on the main listener", async () => { /* main app: 404 */ });
test("a failing database reads as down with 503", async () => { /* ... */ });
test("startService binds the health listener on loopback and returns its port", async () => { /* health_port 0 */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/model-monitor.test.ts service/test/http/health-detail.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the probe states, `engineState`, `maintenanceNow`, the app and the second listener, and set `health_port: 0` in the test configurations.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun test service/test` for the existing monitor, wake and start-up tests, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add the detailed health check on a loopback port`.

### Task 3: Watchdog

**Files:**
- Create: `shared/src/run.ts`, `service/src/watchdog/decide.ts`, `service/src/watchdog/restart.ts`, `service/src/watchdog/state.ts`, `service/src/watchdog/task.ts`, `service/src/watchdog/main.ts`, `service/src/ops/eventlog.ts`
- Test: `shared/test/run.test.ts`, `service/test/watchdog/decide.test.ts`, `service/test/watchdog/restart.test.ts`, `service/test/watchdog/main.test.ts`, `service/test/watchdog/task.test.ts`

**Interfaces:**
- Consumes: `HealthDetail` (Task 2), `loadConfig` and the `watchdog` and `admin_dir` keys (Task 1), `logFilesToDelete` (Task 1).
- Produces:
  - `RunResult = { status: number; stdout: string; stderr: string }` and `type Run = (cmd: string, args: readonly string[], o?: { stdin?: Uint8Array; env?: Record<string, string> }) => Promise<RunResult>`. `spawnRun: Run` uses `Bun.spawn` with an argument list, never a shell. `env` holds variables added to the process's own environment, never a replacement, because Bun gives a child only the variables it is passed. A program that cannot be started returns status 127.
  - `systemTool(name: string, env = process.env): string`: `<SystemRoot>\System32\<name>`, with `C:\Windows` when `SystemRoot` is unset, as `isElevated` runs `whoami`. The watchdog and `irl-setup` run `schtasks.exe`, `taskkill.exe`, `netstat.exe`, `eventcreate.exe`, `icacls.exe`, `sc.exe`, `whoami.exe` and `WindowsPowerShell\v1.0\powershell.exe` through it, never through a `PATH` lookup.
  - `BOOT_GRACE_MS = 600_000`, `RESTART_GRACE_MS = 600_000`, `DOWN_RESTART_MS = 60_000`, `LOAD_MAX_MS = 900_000`, `TROUBLE_MAX_MS = 1_200_000`, `MAX_CONSECUTIVE_RESTARTS = 3`, `HEALTH_TIMEOUT_MS = 5_000`, `ADMIN_COPY_KEEP_DAYS = 30`.
  - `WatchdogState = { trouble_since: number | null; down_since: number | null; loading_since: number | null; last_restart_at: number | null; consecutive_restarts: number; service_unreachable_since: number | null; gave_up: boolean }` and `INITIAL_STATE`. `trouble_since` is the first run, outside every grace and outside maintenance, that saw the model down. It is cleared when the model is available, in maintenance, and by a restart. Maintenance resets the whole state to `INITIAL_STATE` apart from `last_restart_at`.
  - `decide(state: WatchdogState, reading: HealthDetail | null, now: number, uptimeMs: number): { state: WatchdogState; action: "none" | "restart"; event: { name: "watchdog.restart" | "watchdog.gave_up" | "watchdog.service_unreachable" | "watchdog.service_back"; reason?: "down_too_long" | "load_too_long" | "unloaded" | "unreachable" } | null }`, the Design table exactly. An event is returned only on a transition or an action. A restart that fails adds the event `watchdog.restart_failed { step }`, written by `runWatchdog`.
  - `listeningPids(netstat: string, port: number): number[]`: rows whose protocol is TCP, whose local address is `127.0.0.1:<port>` or `0.0.0.0:<port>`, and whose foreign address is `0.0.0.0:0`. The state column is ignored, because Windows translates it.
  - `restartBasalt(run: Run, sleep: (ms: number) => Promise<void>, o: { taskName: string; image: string; port: number }): Promise<{ ok: true } | { ok: false; step: "port_busy" | "start" }>`, in the order of the Design section, polling `netstat` every 2 seconds for up to 30. A `taskkill` or `schtasks /End` that finds nothing to stop does not fail the restart.
  - `readState(path: string): WatchdogState` (missing or malformed reads as `INITIAL_STATE`) and `writeState(path: string, s: WatchdogState): void` (temporary file, then rename).
  - `formatStamp(at: number): string` gives the UTC stamp `YYYYMMDDTHHMMSSZ`, and `parseStamp(s: string): number | null` reads it back. Tasks 8 and 10 name their files with it.
  - `adminCopiesToDelete(names: readonly string[], now: number): string[]`: names in `admin_dir/pre-upgrade` of the form `irl-<from>-to-<to>-<stamp>.db`, where `<from>` is a version or `none` on a first install, and folder names `replaced-<stamp>`, whose stamp is more than 30 days before `now`.
  - `runWatchdog(deps: { configPath: string; fetch: typeof fetch; run: Run; sleep; now: () => number; uptimeMs: () => number; platform: NodeJS.Platform }): Promise<number>`. It refuses with exit code 2, writing nothing, when `loadConfig` throws, which covers a configuration inside a folder the service account can write, or when `watchdog` or `admin_dir` is absent. Otherwise it reads `http://127.0.0.1:<health_port>/health/detail` with a 5-second limit and `redirect: "error"`, parses it with `HealthDetail`, decides, acts, writes `admin_dir/watchdog/state.json`, appends one JSON line per event to `admin_dir/watchdog/watchdog.yyyyMMdd.log`, and does its housekeeping. It deletes its own log files older than 14 days, the admin copies `adminCopiesToDelete` names, and files in `admin_dir/restore` whose later of creation time and modification time is more than one day old, because a copied file keeps its modification time. It lists only folders whose `lstat` is a directory and not a link, skipping any other, deletes regular files with a single link only, and removes a `replaced-<stamp>` folder only once it is empty, never recursively. It returns 0.
  - `writeEventLog(run: Run, e: { type: "INFORMATION" | "WARNING" | "ERROR"; id: number; text: string }): Promise<boolean>` runs `eventcreate /L APPLICATION /SO "IRL Agent" /T <type> /ID <id> /D <text>`. The watchdog writes ID 300 for a restart, 301 for giving up and 302 for a failed restart.
  - `WATCHDOG_TASK_NAME = "IRL Agent watchdog"`. `renderWatchdogTask(o: { exePath: string; configPath: string }): string`: a Task Scheduler XML document whose principal is SYSTEM (`S-1-5-18`) with the highest run level, with a boot trigger and a time trigger repeating every minute indefinitely, `MultipleInstancesPolicy` `IgnoreNew`, `ExecutionTimeLimit` `PT5M`, start on batteries allowed, and one action running `exePath` with `--config "<configPath>"`. Paths are XML-escaped.
  - `installWatchdogTask(run: Run, xmlPath: string, xml: string): Promise<boolean>` writes the file as UTF-16 LE with a byte order mark, as Task Scheduler's own exports are, then runs `schtasks /Create /TN "IRL Agent watchdog" /XML <xmlPath> /F`. Its caller passes `admin_dir/watchdog/task.xml`, never a folder the service account can write.
  - `service/src/watchdog/main.ts` is the entry point of `irl-watchdog.exe`.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/watchdog/decide.test.ts (uptime 1 hour unless stated)
test("a model that is available resets every count", () => { /* ... */ });
test("13.1: an engine down and not loading for 60 seconds is restarted", () => {
  /* unreachable at t: none, down_since t; t+59 s: none; t+60 s: restart, reason unreachable */
});
test("Review Focus 4: a load in progress is healthy, at boot and after a crash", () => {
  /* unloaded at t then loading at t+60 s (the F-1 wake): none; loading for 14 min 59 s: none */
});
test("a load longer than 15 minutes is restarted", () => { /* reason load_too_long */ });
test("Review Focus 4: a load that keeps failing and starting again is restarted after 20 minutes", () => {
  /* alternate unloaded (30 s) and loading (4 min) runs: no restart before 20 min, restart at 20 min, reason down_too_long */
});
test("nothing happens in the first 10 minutes after boot", () => { /* uptime 599 s, unreachable for 5 min: none */ });
test("nothing happens within 10 minutes of the watchdog's own restart", () => { /* ... */ });
test("maintenance or a block stops the watchdog, as it stops the wake", () => {
  /* maintenance true: none; counts, tracking and gave_up reset */
});
test("an unreachable service changes nothing on Basalt", () => {
  /* reading null: none; one watchdog.service_unreachable event, then none until watchdog.service_back */
});
test("after 3 restarts without recovery the watchdog gives up until the model is available again or maintenance starts", () => {
  /* one watchdog.gave_up event; available resets consecutive_restarts and gave_up */
});
test("an unknown engine state changes nothing", () => { /* engine null */ });

// service/test/watchdog/restart.test.ts
test("the restart ends the task, kills the Basalt trees and the port's holder, waits for the port, then starts the task", async () => {
  /* exact calls, each by its System32 path: schtasks /End /TN Basalt; taskkill /F /T /IM basalt.exe; netstat -ano -p TCP;
     taskkill /F /T /PID 4242; netstat (free); schtasks /Run /TN Basalt */
});
test("listeningPids reads listeners on loopback or any address and ignores connections and other ports", () => {
  /* includes a German state column "ABHÖREN", an ESTABLISHED row to :8080, 127.0.0.1:18080, and [::1]:8080 */
});
test("a port still held after 30 seconds stops the restart before the task is started", async () => { /* step port_busy */ });
test("commands that find nothing to stop do not fail the restart", async () => { /* taskkill status 128 */ });

// service/test/watchdog/main.test.ts
test("a state file that is missing or malformed starts fresh", async () => { /* ... */ });
test("Review Focus 1: the watchdog refuses a configuration file inside a folder the service account can write", async () => {
  /* config inside data_dir, logs_dir, install_dir or the destination: exit 2 and no file written */
});
test("only transitions and actions are logged, not every run", async () => { /* 10 healthy runs: empty log */ });
test("the watchdog deletes its own log files older than 14 days, admin copies older than 30 days and restore files older than a day", async () => {
  /* a restore file modified two days ago but created a minute ago is kept */
});
test("Review Focus 1: the watchdog deletes regular files only and never follows a link", async () => {
  /* a replaced-<stamp> folder holding a symbolic link to a file outside: the link is left, its target is untouched,
     the folder stays; a replaced-<old stamp> entry that is itself a link to a folder: skipped, its target's files kept
     (skipped where links need rights; on Windows the second case uses a junction made with mklink /J) */
});
test("formatStamp and parseStamp round-trip, and other names are never deleted", () => { /* irl-none-to-0.5.0-<stamp>.db */ });
test("a failed restart is logged and written to the Event Log", async () => { /* port_busy: watchdog.restart_failed, ID 302 */ });
test("a restart is written to the Windows Event Log", async () => {
  /* fake run sees eventcreate /L APPLICATION /SO "IRL Agent" /T WARNING /ID 300 /D ... */
});

// service/test/watchdog/task.test.ts
test("the task runs as SYSTEM every minute and at boot, one instance at a time, for at most 5 minutes", () => { /* ... */ });
test("the task file is UTF-16 LE with a byte order mark and the paths are XML-escaped", async () => {
  /* a path containing & and an apostrophe */
});

// shared/test/run.test.ts
test("spawnRun passes arguments without a shell and returns the exit status", async () => {
  /* runs process.execPath with -e and an argument containing spaces, quotes and $HOME: printed unchanged */
});
test("spawnRun feeds stdin and reports 127 for a program that does not exist", async () => { /* ... */ });
test("spawnRun's env adds to the process's environment", async () => { /* env { IRL_PATH: "x" }: the child sees IRL_PATH and PATH */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/watchdog shared/test/run.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `run.ts`, then the decision, the restart, the state, the housekeeping, the task, the Event Log writer and `runWatchdog`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add the watchdog that restarts Basalt`.

### Task 4: Release manifest and signature check

**Files:**
- Create: `shared/src/release/manifest.ts`, `shared/src/release/verify.ts`, `shared/src/release/versions.ts`, `release/allowed_signers`, `.gitattributes`
- Modify: `service/package.json` (its version, to equal `client/pin.json`'s `irl_version`)
- Test: `shared/test/release/manifest.test.ts`, `shared/test/release/verify.test.ts`, `shared/test/release/versions.test.ts`

**Interfaces:**
- Consumes: `Run` (Task 3).
- Produces:
  - `ReleaseManifest = { version: string; commit: string; opencode: string; schema: number; files: Array<{ sha256: string; path: string }> }`.
  - `formatManifest(m: ReleaseManifest): string`: the lines `irl-release 1`, `version <v>`, `commit <40 hex>`, `opencode <v>`, `schema <n>`, then `file <64 hex> <path>` sorted by path, each ending in LF, UTF-8 without a byte order mark.
  - `parseManifest(text: string): ReleaseManifest`, throwing on a CR, a byte order mark, a missing or repeated header line, an unknown line, a version that is not `MAJOR.MINOR.PATCH`, a schema that is not a positive integer, a repeated path, or an unsafe path. A safe path is relative, uses `/`, and has segments of `[A-Za-z0-9._-]+` that are neither `.` nor `..`.
  - `SIGNATURE_NAMESPACE = "irl-release"`, `SIGNER_PRINCIPAL = "irl-release"`.
  - `parseAllowedSigners(text: string): string[]`: accepts lines `irl-release ssh-ed25519 <base64>`, each optionally followed by a comment, and blank and `#` lines. It refuses any other principal, any other key type (hardware-backed `sk-` keys wait for Gaps item 16), any option field, a private key, and a file with no key. It returns the key lines normalized to `irl-release <type> <base64>`, with comments removed, which is the only form written to a trust file or a bootstrap.
  - `keyFingerprint(keyLine: string): string`: `SHA256:` and the unpadded base64 of the SHA-256 of the key blob, as `ssh-keygen -l` prints it.
  - `verifyManifestSignature(o: { manifest: Uint8Array; signaturePath: string; allowedSignersPath: string; run: Run; sshKeygen?: string }): Promise<boolean>`: runs `ssh-keygen -Y verify -f <allowed> -I irl-release -n irl-release -s <sig>` with the manifest as standard input, true only on exit status 0.
  - `checkFiles(dir: string, m: ReleaseManifest, prefixes: readonly string[]): Promise<{ ok: true } | { ok: false; path: string }>`: the SHA-256 of every listed file under the prefixes, and no file under them that the manifest does not list.
  - `RELEASE_VERSION_FILES`: `service/package.json` (`version`), `client/pin.json` (`irl_version`) and `client/vscode/package.json` (`version`).
  - `release/allowed_signers`: a comment that the two keys are added when Q-17 is answered, and no key line.
  - `.gitattributes`: `*.sh`, `*.template`, `client/launcher/irl`, `release/allowed_signers` and `shared/test/release/fixtures/**` with `eol=lf`, `*.cmd` with `eol=crlf`.

- [ ] **Step 1: Write the failing tests.**

```ts
// shared/test/release/manifest.test.ts
test("formatManifest and parseManifest round-trip, with files sorted by path", () => { /* ... */ });
test("Review Focus 2: a manifest with a CR or a byte order mark is refused", () => { /* ... */ });
test("unsafe paths are refused", () => {
  /* "../x", "/abs", "a//b", "a/./b", "a\\b", ".", "client/%2e%2e/x", "a b" */
});
test("an unknown line, a repeated path, a bad version or a missing schema is refused", () => { /* ... */ });

// shared/test/release/verify.test.ts (real ssh-keygen with keys generated in a temp folder; skipped without it)
test("a manifest signed by either trusted key verifies", async () => { /* allowed_signers with keys A and B */ });
test("a manifest signed by an untrusted key is refused", async () => { /* ... */ });
test("a changed byte is refused", async () => { /* ... */ });
test("a signature made for another namespace is refused", async () => { /* signed with -n file */ });
test("parseAllowedSigners accepts ssh-ed25519 keys of the irl-release principal only, with no options, and strips comments", () => {
  /* a comment "key of Person A's laptop; $(x)" is removed from the normalized line; an sk-ssh-ed25519 line is refused */
});
test("keyFingerprint matches ssh-keygen -l", async () => { /* ... */ });
test("checkFiles finds a changed file and a file the manifest does not list", async () => { /* ... */ });

// shared/test/release/versions.test.ts
test("every release version file carries the same version", () => { /* reads the three files from the repository */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test shared/test/release`. Expected: FAIL.

- [ ] **Step 3: Implement** the three modules, the placeholder `allowed_signers` and `.gitattributes`, and align `service/package.json`'s version.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS. CI runs the signature tests on Windows as well.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(shared): add the release manifest and its signature check`.

### Task 5: Client installer for releases and Windows

**Files:**
- Create: `client/src/install.ts`, `client/src/install-main.ts`, `client/launcher/irl.cmd`
- Modify: `client/src/setup.ts`, `client/launcher/irl`, `plugin/src/view/status-line.ts`, the plugin files holding the update dialog and the recommended-version toast
- Test: `client/test/install.test.ts`, `client/test/launcher-cmd.test.ts`, `client/test/setup.test.ts`, `plugin/test/view/status-line.test.ts` and the plugin tests of the dialog and the toast

**Interfaces:**
- Consumes: Phase 3's `runSetup`, `renderConfig`, `client/pin.json`, `client/launcher/irl`, the plugin layout (PA-87) and the VS Code copy, the shared `parseServiceUrl` (Task 1), Task 4's `parseManifest`, `verifyManifestSignature`, `parseAllowedSigners`, Task 3's `Run`.
- Produces:
  - `ClientFileSource = { version: string; list(prefix: string): string[]; read(path: string): Promise<Uint8Array> }`. `runSetup` takes one. `repoSource(...)` is Phase 3's behaviour, building the plugin from the repository. `releaseSource(serviceUrl: URL, m: ReleaseManifest, fetch): ClientFileSource` reads `<service>/install/releases/<version>/<path>` with `redirect: "error"` and throws on a SHA-256 that differs from the manifest.
  - Layout (both sources): OpenCode in `opencode/<version>/` and the plugin in `plugin/<irl_version>/`. The current and the previous version of each are kept, and older folders the installer wrote are removed. Every file is written to a temporary name in its folder and renamed into place. The configuration, the launcher and `install.json` are written last, so an install that stops earlier leaves the previous one working.
  - `irlHome(platform: NodeJS.Platform, env: Record<string, string | undefined>): string`: `IRL_HOME` when set, else `%LOCALAPPDATA%\irl-agent` on `win32` and `$HOME/.irl-agent` elsewhere.
  - Launchers: Phase 3's `client/launcher/irl` names its OpenCode folder as `{{OPENCODE_VERSION}}` in place of the pinned version, and the installer renders it with the current version, so `--previous` can render it with the previous one. `client/launcher/irl.cmd`, rendered the same way, does what `irl` does, with `set` in place of `export`, and runs `opencode.exe --standalone %*` from that folder on the same line as its `exit /b`, so `cmd` reads nothing after OpenCode returns and an update that replaces the file cannot change a running launcher. OpenCode's exit code is passed on.
  - Windows setup: `bin` is added to the user `PATH` once, by `powershell.exe -NoProfile -NonInteractive -Command <script>`, with the folder passed in an environment variable, never inside the command text. The script reads the `Path` value of `HKCU\Environment` with `DoNotExpandEnvironmentNames`, writes it back as an expandable string, so existing `%VAR%` entries stay as they were, and then announces the change to other programs as `[Environment]::SetEnvironmentVariable` does. The VS Code copy goes to `%USERPROFILE%\.vscode\extensions\`. The D-57 offer runs `powershell.exe -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"` after a `y`.
  - `runInstall(deps: { argv: string[]; env: Record<string, string | undefined>; platform: NodeJS.Platform; arch: string; execPath: string; pin: Pin; fetch: typeof fetch; run: Run; runAttached: (cmd: string, args: readonly string[]) => Promise<number>; prompt; which; embeddedSigners: string; out: (line: string) => void }): Promise<number>`, in three modes. `runAttached` starts a program with the terminal's own input and output, as `Bun.spawn` with `stdio: "inherit"` does.
    - Install, `--service <url> --manifest <path> --signature <path> [--update]`: verifies the manifest with `IRL_HOME/trust/allowed_signers` if it exists, else with the keys compiled into the installer. It refuses a manifest whose `version` is not the pin's `irl_version` or whose `opencode` is not the pin's `opencode.version`, and a version older than an installed one, with the update mode's message. On success it runs `runSetup` with `releaseSource` and the pin, writes the release's `trust/allowed_signers` as the new trust file after `parseAllowedSigners` accepts it, writes `install.json` (`{ service_url, version, platform, vscode, previous }`, with `vscode` recording whether the VS Code copy was installed and `previous` naming the replaced version's OpenCode and plugin folders, or null), and copies `execPath` to `bin/irl-update` (`.exe` on Windows) as its last step. On Windows, where the running `irl-update.exe` cannot be replaced, it first renames that file to `irl-update.old.exe`, which the next run deletes. With `--update` it asks nothing: it keeps the VS Code choice of `install.json` and does not repeat the D-57 offer.
    - Update, when started as `irl-update` with no `--manifest`: reads `install.json` (missing: `This installation was made from the repository. Update it with the setup script.`, exit 1), downloads `<service>/install/release.txt` and `.sig` to a temporary folder, and verifies them with the installed trust file only. An older version prints `The lab's release {v} is older than this installation ({w}). Nothing was changed.` (exit 1). The same version prints `IRL Agent {v} is up to date.` (exit 0). A newer version downloads `client/<platform>/irl-install`, checks its SHA-256, runs it in install mode with `--update` through `runAttached`, so its output reaches the person, and passes on its exit code.
    - Previous, `irl-update --previous`: rewrites the launcher, the configuration and `install.json` to the kept previous version, swapping current and previous, and prints `IRL Agent is back on {version}. Run irl-update to return to the newest release.` With no previous version it prints `No earlier version is kept on this computer.` and exits 1. It uses no network.
  - Update copy (PA-319): the status line row `IRL · update needed · run irl-update`, the dialog body `Run irl-update in a terminal to update. The lab's model is paused until then.`, and the toast `IRL Agent {version} is available. Run irl-update to update.`
  - `client/src/install-main.ts` calls `runInstall` with the real dependencies and `process.exit` with its result. `embeddedSigners` is the content of `release/allowed_signers` at build time, imported as text, and `pin` is `client/pin.json`, imported at build time.

- [ ] **Step 1: Write the failing tests.**

```ts
// client/test/install.test.ts (temp IRL_HOME; fake fetch serving a test release signed with a generated key;
// a fake OpenCode archive whose checksum is in a fake pin; real ssh-keygen, skipped without it)
test("a release installs with every file checked against the signed manifest", async () => {
  /* the plugin, configuration, launcher, VS Code copy (after y), install.json, trust/allowed_signers, bin/irl-update */
});
test("Review Focus 3: a file whose SHA-256 differs stops the install and the previous installation still runs", async () => {
  /* install 0.5.0, then 0.5.1 with one plugin file changed: launcher, config and install.json still name 0.5.0,
     and plugin/0.5.0 is intact */
});
test("a manifest signed by a key that is not trusted is refused before anything is downloaded", async () => { /* ... */ });
test("a manifest whose version or OpenCode version differs from the installer's pin is refused", async () => { /* ... */ });
test("12.3: irl-update verifies with the installed keys, not the ones the server sends", async () => {
  /* the server now serves a release signed by key X whose trust file names X: refused, nothing changed */
});
test("9.4: a release can replace one of the two trusted keys", async () => {
  /* trust {A, B}; 0.5.1 signed by A carries {A, C}; 0.5.2 signed by C is accepted; 0.5.2 signed by B is refused */
});
test("a laptop two releases behind a key replacement updates", async () => {
  /* on 0.5.0 with {A, B}; the server serves 0.5.2, signed by A as release.md requires, carrying {A, C}: accepted, trust {A, C} */
});
test("irl-update refuses an older release and reports an equal one as up to date", async () => { /* ... */ });
test("Review Focus 3: an update whose new installer fails leaves irl-update and the installation in place", async () => {
  /* win32: the new installer stops on a changed file; bin/irl-update.exe still exists and install.json is unchanged */
});
test("an update runs the new installer attached to the terminal and asks nothing", async () => {
  /* runAttached called with --update; prompt never called; the VS Code copy follows install.json */
});
test("13.4: irl-update --previous goes back to the kept version without the network", async () => {
  /* after 0.5.0 then 0.5.1: --previous names 0.5.0 in launcher, config and install.json; fetch never called;
     a second --previous returns to 0.5.1; with nothing kept it refuses */
});
test("on win32 the launcher is irl.cmd, the home is under LOCALAPPDATA and bin is added to the user PATH", async () => {
  /* injected platform win32: the PATH command carries the folder in an environment variable only */
});
test("D-57 on win32: the claude installer runs only after a yes, through PowerShell's official command", async () => { /* ... */ });
test("the installer keeps the current and previous OpenCode and plugin versions and removes older ones", async () => { /* ... */ });
test("an update never touches data, state, cache or the device key", async () => { /* files hashed before and after */ });

// client/test/setup.test.ts (Phase 3's tests, kept, with two changes): the plugin folder assertions name
// plugin/<irl_version>/, and "setup refuses win32 with a message naming Phase 5" is replaced by
test("setup lays out the Windows client on win32", async () => { /* injected platform win32 and processor x64 */ });

// client/test/launcher-cmd.test.ts (Windows only)
test("irl.cmd sets the client's own folders and runs the pinned binary with --standalone", async () => {
  /* a fake opencode.exe compiled once with bun build --compile for the host, which prints its arguments and environment */
});
test("the person's own values are kept in IRL_ORIGINAL_* and arguments with spaces pass through", async () => { /* ... */ });
test("rewriting irl.cmd while it runs does not change the running launcher, and the exit code passes through", async () => {
  /* the fake waits for a marker file; the test replaces irl.cmd, writes the marker; the fake exits 3; the launcher exits 3
     and runs nothing from the new file */
});

// plugin/test/view/status-line.test.ts (changed row), and the dialog and toast tests
test("PA-319: the update copy names irl-update", () => { /* the three strings exactly */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test client/test plugin/test/view/status-line.test.ts`. Expected: FAIL on the new tests and the two changed ones.

- [ ] **Step 3: Implement** the file source in `setup.ts`, the versioned layout, the Windows parts, `install.ts`, `install-main.ts`, `irl.cmd` and the copy.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(client): install signed releases on every platform and update with irl-update`.

### Task 6: Distribution through the service and the bootstraps

**Files:**
- Create: `service/src/http/routes/install.ts`, `service/src/install/publish.ts`, `client/bootstrap/install.sh.template`, `client/bootstrap/install.ps1.template`, `docs/runbooks/client-install.md`
- Modify: `service/src/http/app.ts`
- Test: `service/test/http/install.test.ts`, `service/test/install/publish.test.ts`, `client/test/bootstrap-sh.test.ts`, `client/test/bootstrap-ps1.test.ts`

**Interfaces:**
- Consumes: Task 4's manifest, `parseAllowedSigners` and `keyFingerprint`, the shared `parseServiceUrl`, `install_dir` and `public_url` (Task 1).
- Produces:
  - `GET /install/<path>`: no device key. The path must be safe by Task 4's rule. The file is served when it lies inside `install_dir` after `realpath`, and is a regular file. A folder, a missing file, an unsafe path, a link out of the folder or an unset `install_dir` answers 404 with no body detail. `Content-Type` is `text/plain; charset=utf-8` for `.sh`, `.ps1`, `.txt`, `.sig`, `.json`, `.jsonc` and `allowed_signers`, else `application/octet-stream`. `Cache-Control: no-store`. Requests are not logged with their path.
  - `renderBootstrap(template: string, v: { serviceUrl: URL; allowedSigners: string }): string`: replaces `{{SERVICE_URL}}`, `{{ALLOWED_SIGNERS}}` (the normalized lines of `parseAllowedSigners`) and `{{FINGERPRINTS}}`. It refuses a URL that `parseServiceUrl` refuses or whose text holds a quote, a backtick, `$`, `\` or white space, and a signer file that `parseAllowedSigners` refuses.
  - `publishClient(o: { releaseDir: string; manifest: ReleaseManifest; manifestBytes: Uint8Array; signature: Uint8Array; installDir: string; publicUrl: URL }): void`: copies the manifest's `client/` and `trust/` files into `installDir/releases/<version>/`, with `release.txt` and `release.txt.sig` beside them, then writes the top-level `release.txt` and `release.txt.sig`, then the two bootstraps rendered with the release's own verified `trust/allowed_signers`. Each file is written to a temporary name and renamed. The previous release's folder stays, and older ones are removed.
  - `install.sh.template` (POSIX `sh`, `set -eu`, a temporary folder removed on exit): maps `uname -s` and `uname -m` to `darwin-arm64`, `darwin-x64`, `linux-x64` or `linux-arm64`, and otherwise prints `IRL Agent has no build for {os} {arch}.` It names `curl` or `ssh-keygen` when missing, and when `ssh -V` reports OpenSSH older than 8.1 prints `This computer's OpenSSH is older than 8.1, which the release signature needs. Update OpenSSH and run this again.` It prints `Release keys: {fingerprints}.`, writes the trusted keys to a file, downloads `release.txt` and its signature, verifies them, finds the `file` line of `client/<platform>/irl-install`, downloads it, compares `sha256sum` or `shasum -a 256`, makes it executable with `chmod 755`, and runs it with `--service`, `--manifest` and `--signature`. Because `curl | sh` uses standard input for the script, the installer's standard input is `/dev/tty` when that can be opened, tested with `if (: </dev/tty) 2>/dev/null`, since the file exists without a terminal on Linux and opening it then fails. Failures print `The release signature did not verify. Nothing was installed.` or `The installer did not match the signed release. Nothing was installed.` and exit 1.
  - `install.ps1.template` (Windows PowerShell 5.1): the same steps for `windows-x64` and `windows-arm64` from `PROCESSOR_ARCHITECTURE`, with the whole body inside `& { ... }`, so its preferences and variables do not stay in the person's session after `iex`, `$ProgressPreference = 'SilentlyContinue'`, the OpenSSH version read with `cmd.exe /d /c "ssh.exe -V 2>&1"` from the folder of `ssh-keygen.exe`, because PowerShell 5.1 turns a program's standard error into error records, `Invoke-WebRequest -UseBasicParsing -OutFile`, `ssh-keygen.exe` from `System32\OpenSSH` or the `PATH`, the trusted keys written with `[IO.File]::WriteAllText` as UTF-8 without a byte order mark and with LF line endings, verification through `Start-Process -RedirectStandardInput <manifest> -NoNewWindow -Wait -PassThru` with every path argument in double quotes, because PowerShell 5.1 joins `-ArgumentList` without quoting, `Get-FileHash -Algorithm SHA256`, and `throw` in place of `exit`, because `irm | iex` runs inside the person's own session.
  - `docs/runbooks/client-install.md`: for staff, the two one-liners with `<host>`, comparing the printed fingerprints with those the admins publish, what the installer asks, `irl-update` and `irl-update --previous`, the rule that once IRL Agent is installed it is updated only with `irl-update` and never by running the one-liner again (PA-318), what to do on a signature or checksum failure (stop and tell an admin), and how to remove IRL Agent.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/http/install.test.ts
test("files under install_dir are served without a device key", async () => { /* ... */ });
test("unsafe paths, folders, links out of the folder and missing files answer 404", async () => {
  /* "..%2f", "%2e%2e/x", "a\\b", "a//b", "releases/", a symlink to a file outside (skipped where links need rights) */
});
test("no install_dir means 404", async () => { /* ... */ });

// service/test/install/publish.test.ts
test("publishing lays out the release and writes the top-level release.txt after the release folder", async () => {
  /* a failing copy of one release file leaves the old top-level release.txt unchanged */
});
test("the previous release folder is kept and older ones are removed", async () => { /* ... */ });
test("renderBootstrap refuses a service URL with shell or PowerShell metacharacters", () => {
  /* https://h/$(x), https://h/`x`, https://h/'x, and an http URL whose host is not loopback */
});
test("the bootstrap carries the release's keys, without comments, and their fingerprints", () => { /* ... */ });

// client/test/bootstrap-sh.test.ts (skipped on win32, and without sh or ssh-keygen; a test service on loopback serving
// a signed test release whose installer is a small script that records its arguments)
test("9.4: install.sh verifies the signature, checks the installer's SHA-256 and runs it with the service URL", async () => { /* ... */ });
test("install.sh stops on a bad signature and runs nothing", async () => { /* ... */ });
test("install.sh stops on a changed installer and runs nothing", async () => { /* ... */ });
test("install.sh runs the installer without a terminal", async () => { /* the test runs sh with no controlling terminal, as CI does */ });

// client/test/bootstrap-ps1.test.ts (Windows only; the fake installer is compiled once with bun build --compile)
test("install.ps1 verifies the signature, checks the installer's SHA-256 and runs it with the service URL", async () => { /* ... */ });
test("Review Focus 2: install.ps1 passes the manifest to ssh-keygen as a file, byte for byte, from a folder whose path has a space", async () => {
  /* TEMP set to a folder named "IRL test space"; the LF manifest verifies */
});
test("install.ps1 stops on a bad signature without closing the session", async () => {
  /* run with -Command: an error, no exit, and $ErrorActionPreference unchanged afterwards */
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/http/install.test.ts service/test/install client/test/bootstrap-sh.test.ts client/test/bootstrap-ps1.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the route, the publisher, the renderer, the two templates and the staff guide.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: publish the client from the service with signed bootstraps`.

### Task 7: Release build and signing procedure

**Files:**
- Create: `release/package.json` (with a `typecheck` script), `release/tsconfig.json`, `release/pins.json`, `release/src/build.ts`, `docs/runbooks/release.md`
- Modify: root `package.json` (workspace `release`, script `"release": "bun run release/src/build.ts"`), `bun.lock`
- Test: `release/test/build.test.ts`

**Interfaces:**
- Consumes: Task 4's manifest and `RELEASE_VERSION_FILES`, `MIGRATIONS`, the entry points of Tasks 1, 3, 5 and 6 and `service/src/cli/setup.ts`, Phase 3's plugin build and VS Code build, `client/pin.json`.
- Produces:
  - `release/pins.json`:
    ```json
    { "winsw": { "version": "2.12.0", "url": "https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe",
                 "sha256": null },
      "age": { "version": "1.4.0", "url": "https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-windows-amd64.zip",
               "sha256": "127128b0b996b289f83515cf623665c720260cbfbb3546fbf5954e5f50b7b45f", "member": "age/age.exe" } }
    ```
    The age value is the digest GitHub publishes for that file. GitHub publishes none for WinSW 2.12.0, so its SHA-256 is recorded by the release runbook's first run and committed for review. The build refuses a pin whose `sha256` is null: `Record the SHA-256 of WinSW.NET461.exe 2.12.0 in release/pins.json, as docs/runbooks/release.md describes.` The .NET Framework 4.6.1 build runs on the .NET Framework 4.8 that Windows 10 and 11 include and Windows Update maintains, whereas the `WinSW-x64.exe` of that release carries a .NET 6 runtime that is no longer supported.
  - `CLIENT_TARGETS`: the six platforms of `client/pin.json` with their Bun targets (`darwin-arm64` to `bun-darwin-arm64`, and so on). `SERVICE_TARGET = "bun-windows-x64"`.
  - `buildRelease(deps: { repoRoot: string; outRoot: string; run: Run; fetch: typeof fetch; compile: (entry: string, target: string, outfile: string) => Promise<void>; out: (line: string) => void }): Promise<{ dir: string; manifest: ReleaseManifest }>`:
    1. Refuses unless `git status --porcelain` is empty, every file of `RELEASE_VERSION_FILES` has the same version, `git describe --exact-match --tags HEAD` prints `v<version>`, `release/allowed_signers` holds at least one key, and `bun audit` exits 0 (section 12.4).
    2. Refuses when `outRoot/<version>` exists.
    3. Compiles `client/src/install-main.ts` for each client target, and `service/src/main.ts`, `service/src/cli/setup.ts` and `service/src/watchdog/main.ts` for the service target.
    4. Lays out the plugin with Phase 3's build, the launchers, the configuration files, the built VS Code extension, the two bootstrap templates and `trust/allowed_signers` (normalized).
    5. Downloads WinSW and the age archive, refuses on a SHA-256 that differs from the pin, and extracts `age/age.exe` with `unzip -p`.
    6. Writes `release.txt` with `git rev-parse HEAD` as the commit, `opencode.version` from the pin and `MIGRATIONS.length` as the schema, then prints the signing and verification commands. It never signs.
  - `docs/runbooks/release.md`, for a key holder on their own machine:
    - Creating a signing key, never on the workstation or a shared machine: `ssh-keygen -t ed25519` with a passphrase, on the key holder's own machine. Adding its public line to `release/allowed_signers` by a reviewed commit.
    - Recording a pin: downloading the file from its official release page, computing its SHA-256, and committing it.
    - Releasing: set the version in the three version files, commit, create the tag, push, run `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, then `bun run release`, then sign.
    - Verifying a release on another machine. Moving the WinSW or age pin. Copying the signed folder to the workstation.
    - Replacing a key: the replacing release is signed by the key that stays, and so is every later release until `client.min_version` is at or above the replacing release, so that a laptop which skipped it can still update.

- [ ] **Step 1: Check Bun's targets.** Run `bun build --compile --target=<target>` for each of the seven targets on a one-line file. A target Bun 1.4.5 refuses is dropped from `CLIENT_TARGETS` and recorded in the report and in Gaps. If the worker has no network, this check moves to the release runbook's first run.

- [ ] **Step 2: Write the failing tests.**

```ts
// release/test/build.test.ts (fake run answering git and bun audit, fake fetch, fake compile writing a small file, temp folders)
test("9.4: the build refuses a dirty tree, an untagged commit or a tag that does not match the version", async () => { /* ... */ });
test("the build refuses while release/allowed_signers holds no key", async () => { /* ... */ });
test("the build stops when bun audit reports an advisory", async () => { /* bun audit exits 1 */ });
test("12.4: a third-party download whose SHA-256 differs from the pin stops the build", async () => { /* ... */ });
test("a pin with no recorded SHA-256 stops the build with the runbook's name", async () => { /* ... */ });
test("the release lists every file with its SHA-256 and holds nothing unlisted", async () => { /* checkFiles over the output */ });
test("the manifest's schema is the service's number of migrations", async () => { /* ... */ });
test("client targets are the platforms of client/pin.json", () => { /* ... */ });
test("the build prints the signing command and does not sign", async () => { /* no ssh-keygen -Y sign call */ });
```

- [ ] **Step 3: Run the tests to verify they fail.** Run: `bun test release/test`. Expected: FAIL.

- [ ] **Step 4: Implement** the workspace, the build and the runbook.

- [ ] **Step 5: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(release): build release folders from tagged commits`.

### Task 8: Windows service install

**Files:**
- Create: `service/src/ops/winsw.ts`, `service/src/ops/folders.ts`, `service/src/ops/install-release.ts`, `docs/runbooks/workstation-install.md`
- Modify: `service/src/cli/setup.ts`, `service/src/db/sqlite.ts`
- Test: `service/test/ops/install-release.test.ts`, `service/test/ops/folders.test.ts`, `service/test/ops/folders-windows.test.ts` (Windows only), `service/test/ops/winsw.test.ts`, `service/test/db/sqlite.test.ts`, `service/test/cli/setup.test.ts`

**Interfaces:**
- Consumes: Task 3's `Run`, `systemTool`, `formatStamp`, `renderWatchdogTask`, `installWatchdogTask`, `writeEventLog`, Task 1's `checkFolders`, Task 4's checks, Task 6's `publishClient`, `isElevated`, `isInside`.
- Produces:
  - `openReadOnly(path: string): Db` in `sqlite.ts`, opened read-only with no migration and with `PRAGMA trusted_schema = OFF`, because an elevated process reads a file the service account may have rewritten.
  - `SERVICE_ID = "irl-agent"`, `SERVICE_ACCOUNT = "NT SERVICE\\irl-agent"`, `INSTALL_ROOT = "C:\\Program Files\\IRL Agent"`, `RELEASES_KEPT = 2`.
  - `renderWinswXml(o: { serviceExe: string; configPath: string; logsDir: string }): string` with `<id>irl-agent</id>`, `<name>IRL Agent control service</name>`, a description, the executable, `<arguments>--config "<configPath>"</arguments>`, `<startmode>Manual</startmode>`, `<onfailure action="restart" delay="10 sec"/>`, `30 sec` and `60 sec`, `<resetfailure>1 hour</resetfailure>`, `<stoptimeout>15 sec</stoptimeout>`, `<logpath>`, and `<log mode="roll-by-time"><pattern>yyyyMMdd</pattern></log>`. Values are XML-escaped. WinSW creates the service as LocalSystem with this start type, so a run that stops before `sc.exe config` leaves a service that does not start at boot.
  - `FolderFacts = { exists: boolean; reparse: boolean; owner: string | null }`. `folderFacts(run: Run, path: string): Promise<FolderFacts>` runs one `powershell.exe -NoProfile -NonInteractive -Command <script>` with the path in the environment variable `IRL_PATH`. The script reports whether the path or any folder above it is a reparse point, from `(Get-Item -Force -LiteralPath $p).Attributes`, and, when none is, the owner's SID from `(Get-Acl -LiteralPath $p).GetOwner([Security.Principal.SecurityIdentifier]).Value`, as JSON.
  - `folderPermissions(c: ServiceConfig, configDir: string): Array<{ path: string; service: "RX" | "M" | null }>`: `M` for `data_dir`, `logs_dir` and a local `backup.destination_dir`, `RX` for `configDir`, `secrets_dir` and `install_dir`, and null for `admin_dir`. A destination starting with `\\` is left to the owner (Gaps item 9).
  - `applyFolderPermissions(run: Run, path: string): Promise<boolean>` and `grantService(run: Run, path: string, right: "RX" | "M"): Promise<boolean>`, never with `/T` and always with `/L`, so `icacls` never acts on a link's target: `icacls <path> /setowner *S-1-5-32-544 /L`, then `icacls <path> /inheritance:r /grant:r *S-1-5-32-544:(OI)(CI)F *S-1-5-18:(OI)(CI)F /L`, and for `grantService` `icacls <path> /grant "NT SERVICE\irl-agent:(OI)(CI)<right>" /L`.
  - `FolderRecord = { folders: string[]; service_started: boolean }`, kept in `folders.json` in the configuration folder, which no configuration edit can move. It is written to a temporary name and renamed.
  - `preUpgradeCopy(dataDir: string, adminDir: string, from: string, to: string, now: number): string | null`: with `openReadOnly`, `VACUUM INTO` `adminDir/pre-upgrade/irl-<from>-to-<to>-<formatStamp(now)>.db`, with `from` set to `none` on a first install. `VACUUM INTO` refuses a target that exists. Null when there is no database yet.
  - `installRelease(deps: { configPath: string; releaseDir: string; installRoot: string; allowOlder: boolean; run: Run; fetch: typeof fetch; now: () => number; sleep; out: (line: string) => void }): Promise<number>`, in this order, stopping at the first failure with a sentence and exit 1. Every Windows program is run through `systemTool`.
    1. Loads the configuration with `loadConfig`, whose folder rule gives the `Move-Item` sentence for a configuration still inside `data_dir`. It refuses a configuration without `admin_dir`, `release.allowed_signers_file`, `logs_dir`, `install_dir`, `public_url` or `watchdog`, one whose `engine.api_key_file` is not inside `secrets_dir`, and an install root that lies inside, or contains, the configuration folder or a managed folder.
    2. Reads the installed state. The service is installed unless `sc.exe query irl-agent` exits with 1060, the installed release is the one whose folder `irl-agent.xml` names, and the record is `folders.json`. On a first install there is no installed release. A service that is installed without a record is refused: `The service irl-agent is installed but folders.json is missing. Restore the record from the configuration folder's backup or remove the service first.`
    3. Brings the release into `installRoot/releases/<version>/`, the version read from its `release.txt`. When `--release-dir` already lies there, it passed the signature check when it was copied, so only its files are checked against its own manifest, which lets a rollback use a release signed by a key that has since been replaced. When `<version>/` already holds the same `release.txt`, its files are checked and nothing is copied. Otherwise it removes any leftover `<version>.partial/`, copies the folder there, verifies the copy's `release.txt` with the configured trust file, checks every file under `service/`, `client/` and `trust/`, and only then renames the folder to `<version>/`. On any failure it deletes `<version>.partial/`, so a folder under `releases/` has always passed the signature check.
    4. Compares versions with the installed release, before the service is touched. An older release is refused without `--allow-older`.
    5. When the service is installed, runs `sc.exe config irl-agent start= disabled`, so the service manager cannot restart it, then `sc.exe stop irl-agent`, and waits up to 30 seconds for `sc.exe query irl-agent` to report state 1 (stopped). Exit 1062 (not started) is fine, and 1061 and 1052 (a stop or a start pending) are waited out and the stop repeated. From here until step 15 starts the service, a failure ends with `The service irl-agent is stopped and disabled. To run the installed release again, run sc.exe config irl-agent start= auto, then Start-Service irl-agent.`
    6. Refuses while `GET /healthz` on `listen` answers, because another process, such as a foreground service still running in window S, holds the port.
    7. Sets up the folders of `folderPermissions` and the configuration folder. Each is checked with `folderFacts`: a reparse point is refused, and so is an owner other than Administrators (`S-1-5-32-544`), SYSTEM (`S-1-5-18`) or the person running the command, read with `whoami /user`, because under UAC a folder created in an elevated session belongs to that person. A missing folder is created with a non-recursive `mkdir` that fails when the folder already exists, made admin-only at once with `applyFolderPermissions`, and refused if it is not empty afterwards. An existing folder is set up with `applyFolderPermissions` only while the record says the service has never started, and only when it is `data_dir`, `secrets_dir` or the configuration folder, or the record lists it. Any other existing managed folder that the record does not list is refused, so on a first install `admin_dir`, `logs_dir`, `install_dir` and the destination must not exist yet. The record is then written with every folder set up so far.
    8. With `--allow-older`, the live database's `user_version`, read with `openReadOnly`, must not be above the release's manifest `schema`, or it prints `The database is newer than this release. Restore the pre-upgrade copy first: {path}` and stops.
    9. Takes the pre-upgrade copy, unless the installed and the new version are the same.
    10. Writes `irl-agent.xml` for the new release and copies `service/winsw.exe` to `installRoot/winsw/irl-agent.exe` when it differs. When the service is not installed it runs `irl-agent.exe install`. On every run it then runs `sc.exe config irl-agent start= disabled obj= "NT SERVICE\irl-agent"`, so a run that stopped after `install` is finished by the next one.
    11. Runs `grantService` on each folder this run gave `applyFolderPermissions` and whose `service` right is not null.
    12. When the release is newer than the installed one, or this is the first install, and the release's `trust/allowed_signers` differs from the configured trust file, writes it there and prints `The trusted release keys were updated from this release.` An older release never changes the trust file.
    13. Registers the Event Log source with `writeEventLog` (type INFORMATION, ID 1, `IRL Agent {version} installed.`).
    14. Installs the watchdog task for the new release's `irl-watchdog.exe`, with its task file in `admin_dir/watchdog/task.xml`.
    15. Checks that `sc.exe qc irl-agent` reports `SERVICE_START_NAME` as `NT SERVICE\irl-agent`, marks the record as `service_started`, runs `sc.exe config irl-agent start= auto` and `sc.exe start irl-agent`, and waits up to 60 seconds for `GET /health/detail` on the health port to answer with a `started_at` at or after the moment of `sc.exe start`. If it does not, it prints the rollback commands of `docs/runbooks/upgrades.md` with the paths filled in, or on a first install the section "Going back to the foreground service" of `docs/runbooks/workstation-install.md`, and exits 1.
    16. Publishes the client with `publishClient`, unless the release is older than the installed one.
    17. Removes the folders under `installRoot/releases/` other than this release and the one installed before it.
  - `irl-setup install-release` calls it, elevated, with `INSTALL_ROOT`.
  - `irl-setup`'s commands that open the database (`init`, `create-admin`, `issue-code`, `import-roster` and those Phases 3 and 4 add) first run `folderFacts` on `data_dir` on `win32` and refuse a reparse point, before `openContext` opens anything.
  - `docs/runbooks/workstation-install.md`, in the form of the Phase 1 and 2 runbooks:
    - Verify a release folder by hand with `ssh-keygen` before running anything from it.
    - The one-time move from the foreground start: stop window S with Ctrl+C, create `C:\ProgramData\irl-agent\config` with the Phase 1 command that removes inherited permissions, copy the configuration to `service.config.json.pre-phase-5` in that folder, move the configuration there, add the new keys, create `allowed_signers` from the key holders' public lines, and run `install-release`.
    - The checks after it: `sc.exe qc irl-agent`, `/healthz`, `/health/detail`, `schtasks /Query /TN "IRL Agent watchdog" /V`, the Event Log entry, the daily log file, and `icacls` of each folder, whose owner is Administrators.
    - "Going back to the foreground service", the way back from a first install: `sc.exe config irl-agent start= disabled`, `Stop-Service irl-agent`, `schtasks /Change /TN "IRL Agent watchdog" /DISABLE`, `irl-setup restore` with the first pre-upgrade copy, `service.config.json.pre-phase-5` copied back into `data_dir` under its old name, then the Phase 4 service in window S as the Phase 4 runbook starts it.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/ops/winsw.test.ts
test("13.1: the service is installed under its own account, starts at boot and restarts on failure", () => {
  /* XML values above, with Manual; and in install-release.test.ts the sc.exe config call with obj= "NT SERVICE\irl-agent",
     and start= auto only in step 15 */
});

// service/test/ops/folders.test.ts
test("Review Focus 1: the service account can modify only the data, logs and backup folders", () => {
  /* folderPermissions: M for data_dir, logs_dir, destination; RX for config, secrets, install; null for admin_dir */
});
test("permissions are set on each folder itself, never recursively, and never through a link", async () => {
  /* exact icacls arguments, each with /L; no /T anywhere */
});

// service/test/ops/install-release.test.ts (fake run, temp folders standing for Program Files and ProgramData,
// a release folder signed with a generated key)
test("Review Focus 1: permissions are set on the first install only after each owner is checked", async () => {
  /* owners S-1-5-32-544, S-1-5-18 and the person's SID from whoami /user pass; S-1-5-80-... is refused before any change */
});
test("Review Focus 1: a later run changes no permissions and refuses an existing folder it did not set up", async () => {
  /* record says service_started: no applyFolderPermissions on existing folders; a new logs_dir that this run creates is
     made admin-only, then granted; one that already exists is refused */
});
test("Review Focus 1: a folder this run creates is admin-only before anything is written into it", async () => {
  /* admin_dir: mkdir, then icacls, then the pre-upgrade copy; a folder that is not empty after icacls is refused */
});
test("on a first install only data_dir, secrets_dir and the configuration folder may exist already", async () => {
  /* an existing admin_dir is refused before any change */
});
test("Review Focus 1: a reparse point at a managed folder or above it is refused before anything changes", async () => {
  /* folderFacts reports reparse for data_dir: exit 1; no copy, no icacls */
});
test("Review Focus 1: a config file inside data_dir is refused with the command that moves it", async () => { /* ... */ });
test("the engine key file must lie in secrets_dir, and the install root apart from every managed folder", async () => { /* ... */ });
test("an installed service without folders.json is refused", async () => { /* ... */ });
test("a release whose signature or any file fails the check installs nothing and leaves no folder under releases", async () => {
  /* no <version>/ and no <version>.partial/; no sc.exe call follows; a second run copies and checks again */
});
test("Review Focus 3: an interrupted release copy is redone, never used", async () => {
  /* a leftover <version>.partial with half the files: removed, copied again, checked, renamed */
});
test("Review Focus 3: a first install that stopped after the service was created is finished by the next run", async () => {
  /* run 1: sc.exe config fails after irl-agent.exe install, whose XML says Manual; run 2 runs sc.exe config ... obj= again
     and checks sc.exe qc before sc.exe start; the service is never started while qc names another account */
});
test("the service manager cannot restart the service during an install", async () => {
  /* start= disabled precedes sc.exe stop; start= auto comes only after the permissions, the trust file and the task */
});
test("an older release given by mistake is refused before the service is touched", async () => { /* no sc.exe call */ });
test("a failure after the service was stopped says how to start it again", async () => {
  /* the schema check refuses: the output ends with the sc.exe config ... start= auto sentence */
});
test("stop and start pending answers are waited out", async () => { /* sc.exe stop exits 1061, then 1052, then 0 */ });
test("another process answering on the service's port stops the install before the folders change", async () => { /* ... */ });
test("the new service must answer with a start time after its own start", async () => {
  /* /health/detail with an earlier started_at is ignored until the timeout */
});
test("13.4: the database is copied with the service stopped, before the new release starts, without being migrated", async () => {
  /* sc.exe stop precedes the copy; the copy lies in admin_dir/pre-upgrade with the old user_version and a formatStamp name,
     irl-none-to-<version>-... on a first install; the live file is unchanged until the new service starts */
});
test("13.4: an older release is refused unless --allow-older, and then refused while the database is newer than its schema", async () => { /* ... */ });
test("a rollback to a release under the install root, after a key replacement, checks its files and not its signature", async () => { /* ... */ });
test("a release that replaces a trusted key updates the workstation's trust file", async () => { /* ... */ });
test("an older release changes neither the trust file nor the published client", async () => { /* ... */ });
test("the watchdog task and the Event Log source are installed with the release", async () => { /* task file in admin_dir/watchdog */ });
test("the client is published, with bootstraps rendered from public_url, only after the service answers", async () => { /* ... */ });
test("the command prints the way back when the service does not come up", async () => {
  /* nothing is published; an upgrade prints the upgrades.md rollback, a first install the foreground section */
});
test("running it twice with the same release copies nothing new, takes no second pre-upgrade copy and restarts the service", async () => { /* ... */ });
test("only the current and the previous release are kept under the install root", async () => { /* ... */ });

// service/test/cli/setup.test.ts (extended)
test("setup commands that open the database refuse a reparse point at data_dir on win32", async () => {
  /* fake run: folderFacts reports reparse; create-admin opens nothing */
});

// service/test/ops/folders-windows.test.ts (Windows only, real PowerShell, temp folders)
test("Review Focus 1: a junction at data_dir is refused by install-release", async () => {
  /* data_dir made a junction with mklink /J to another temp folder: folderFacts reports reparse; install-release exits 1 and
     the target folder's permissions are unchanged */
});

// service/test/db/sqlite.test.ts (extended)
test("openReadOnly neither migrates nor writes, and does not trust the schema", () => {
  /* user_version unchanged, a write throws, PRAGMA trusted_schema reads 0 */
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/ops service/test/db/sqlite.test.ts service/test/cli/setup.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `openReadOnly`, the XML, the permissions, the copy, `installRelease`, the command and the runbook.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): install releases as a Windows service`.

### Task 9: Nightly encrypted backups

**Files:**
- Create: `service/src/backup/backup.ts`, `service/src/backup/rotation.ts`, `service/src/backup/schedule.ts`
- Modify: `service/src/db/migrations.ts` (`0009`), `service/src/main.ts`, `service/src/stats/system.ts`, `service/src/http/routes/admin-stats.ts` (or the file serving `GET /api/admin/system`), `shared/src/api/admin-stats.ts`, `shared/src/errors.ts` (`InvalidStateReason` gains `backup_running` and `backup_not_set_up`), the shared `AUDIT_ACTIONS` list, `plugin/src/view/system.ts`, `plugin/src/tui/admin-system.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/backup/backup.test.ts`, `service/test/backup/rotation.test.ts`, `service/test/backup/schedule.test.ts`, `service/test/stats/system.test.ts`, `plugin/test/view/system.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `Run`, `openReadOnly`, `MIGRATIONS`, `STUDENT_ID_KEY_FILE`, `Clock`, `lab_time_zone`, the `backup` keys (Task 1), Phase 4's `AdminSystemResponse` and `systemView`.
- Produces:
  - `BACKUP_LOCAL_HOUR = 3`, `BACKUP_CHECK_MS = 3_600_000`, `BACKUP_DAILY = 14`, `BACKUP_WEEKLY = 8`, `BACKUP_OVERDUE_MS = 129_600_000` (36 hours), `BACKUP_RUNS_KEPT = 100`, `AGE_HEADER = "age-encryption.org/v1"`.
  - `BackupError = "snapshot_failed" | "check_failed" | "destination_unavailable" | "encrypt_failed"`.
  - `backupFileName(now: number, tz: string): string` gives `irl-backup-YYYY-MM-DD-HHMM.db.age` in lab time, and `parseBackupFileName(name: string): { date: string; stamp: string } | null`.
  - `backupsToDelete(names: readonly string[]): string[]`: among names that parse, keep the newest file of each date, then the 14 newest dates, then, among older dates, the newest date of each ISO week (Monday to Sunday) for the 8 newest such weeks. Every other parsed name is returned. Names that do not parse are never returned.
  - `backupDue(now: number, tz: string, last: { attemptAt: number | null; successAt: number | null }): boolean`: true when lab time is at or after 3:00 AM today, no run has succeeded since 3:00 AM today, and no run was attempted in the last hour.
  - `runBackup(ctx: ServiceContext, deps: { run: Run; fs? }): Promise<{ ok: true; file: string; bytes: number } | { ok: false; error: BackupError }>`, the steps of the Design section. Each recipient is one `-r` argument. The run is recorded in `backup_runs`, rows beyond the newest 100 are deleted, and it logs `backup.done { file, bytes }` or `backup.failed { error }`. A rotation failure is logged as `backup.rotation_failed` and does not fail the run.
  - `createBackups(ctx: ServiceContext, deps): { start(): void; stop(): void; runNow(): Promise<RunBackupResponse> }`: at start and every hour on `ctx.clock`, runs `runBackup` when configured and due. Only one run at a time: `runNow` during a run answers `invalid_state` with reason `backup_running`, and without the `backup` section with reason `backup_not_set_up`.
  - `POST /api/admin/backup/run` (admin): runs `runNow`, writes the audit action `backup.requested`, and answers `RunBackupResponse = { ok: true; file: string } | { ok: false; error: BackupError }`.
  - `backupState(ctx: ServiceContext): AdminSystemResponse["backup"]`, the widened schema: `{ state: "not_set_up" } | { state: "pending" } | { state: "ok"; last_success_at: iso; file: string } | { state: "failing"; since: iso; error: BackupError | "overdue"; last_success_at: iso | null }`. `failing` holds when the newest run failed or no run has succeeded for 36 hours (counted from the service's start when none ever has), with `since` the first failure after the last success, or the end of those 36 hours.
  - `systemView` lines: `Last backup: {day} {time}, {file}.`, `Last backup: none yet. The first one runs after 3:00 AM.`, `Backups are failing since {day} {time}: {reason}. Last good backup: {day} {time}.` (or `none`), and `Last backup: not set up yet.` as Phase 4 has it. The reasons are `the database copy could not be made`, `the database copy failed its check`, `the backup folder could not be written`, `the encryption tool failed` and `no backup has run`. While backups are set up, the screen adds `Press b to back up now.`, and `b` runs `admin_run_backup` and shows its answer.
  - `IrlApi.adminRunBackup()`, RPC operation `admin_run_backup`.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/backup/backup.test.ts (fake run standing for age: writes AGE_HEADER and the input's bytes)
test("11.6: a backup is encrypted to every configured recipient and no plain copy remains", async () => {
  /* two -r arguments; the destination holds irl-backup-...db.age starting with the header; backup-work is gone */
});
test("the student ID key is backed up encrypted beside the database", async () => { /* irl-keys.age */ });
test("a backup that fails its integrity check is not written", async () => { /* a corrupt work copy: check_failed */ });
test("Review Focus 3: an interrupted backup leaves no file with the final name and no plain copy", async () => {
  /* fake age writes half a file and exits 1: no .db.age, no .partial and no backup-work left, error encrypt_failed */
});
test("a partial file left by a crash is removed by the next run", async () => { /* irl-backup-...db.age.partial present at start */ });
test("an output without the age header is refused", async () => { /* encrypt_failed */ });
test("an unreachable destination fails with destination_unavailable", async () => { /* ... */ });
test("backups stay not set up until the backup section is configured", () => { /* backupState not_set_up */ });
test("only the newest 100 backup runs are kept", async () => { /* ... */ });
test("an admin can run a backup now, and a second request during a run is refused", async () => {
  /* POST /api/admin/backup/run twice at once: one ok, one invalid_state backup_running; a staff device: forbidden;
     the audit log has backup.requested */
});

// service/test/backup/rotation.test.ts
test("11.6: 14 daily and 8 weekly copies are kept", () => { /* 120 consecutive days: 14 + 8 kept */ });
test("Review Focus 5: weeks follow ISO weeks across the year end", () => {
  /* 2026-12-28 to 2027-01-03 is one week */
});
test("of several copies in one day, the newest is kept", () => { /* ... */ });
test("files that are not backups are never deleted", () => { /* irl-keys.age, notes.txt, irl-backup-2026-13-01-0300.db.age */ });

// service/test/backup/schedule.test.ts
test("Review Focus 5: backups are due once per lab day after 3:00 AM lab time, across a daylight saving change", () => {
  /* America/Chicago 2026-11-01 and 2027-03-14 */
});
test("a failed run is retried at the next hourly check", () => { /* ... */ });

// service/test/stats/system.test.ts and plugin/test/view/system.test.ts (extended)
test("the system summary reports the backup state", () => { /* each of the four */ });
test("the System screen shows the last backup, a pending first backup or a failing backup in words", () => { /* ... */ });
test("no backup line is wider than 80 columns", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_run_backup validates its answer", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/backup service/test/stats/system.test.ts plugin/test/view/system.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the migration, the backup, the rotation, the schedule, the route, the state, the lines, the key and the operation.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: back up the database nightly, encrypted with age`.

### Task 10: Restore, the backup check and the drill

**Files:**
- Create: `service/src/backup/restore.ts`, `docs/runbooks/backup-and-restore.md`
- Modify: `service/src/cli/setup.ts`, `service/src/db/sqlite.ts` (`openDb` gains `{ migrate: false }`), the shared `AUDIT_ACTIONS` list
- Test: `service/test/backup/restore.test.ts`, `service/test/ops/folders-windows.test.ts` (extended)

**Interfaces:**
- Consumes: `openReadOnly`, `openDb`, `verifyAuditChain`, `MIGRATIONS`, the existing audit writer, `STUDENT_ID_KEY_FILE`, `readStudentIdKey`, `Run`, `systemTool`, `formatStamp`, `admin_dir` (Task 1), `folderFacts` and `INSTALL_ROOT` (Task 8).
- Produces:
  - `checkBackupFile(path: string): { ok: true; schema: number; current: number; auditEntries: number; accounts: number; devices: number; newestAuditAt: number | null } | { ok: false; reason: "not_sqlite" | "integrity" | "schema_newer" | "audit_chain" }`, read-only.
  - `restoreDatabase(o: { config: ServiceConfig; installRoot: string; from: string; keys?: string; now: number; fetch: typeof fetch; run: Run; platform: NodeJS.Platform }): Promise<{ ok: true; keptIn: string; disabledService: boolean } | { ok: false; message: string }>`:
    1. On `win32`, when `installRoot/winsw/irl-agent.xml` exists, loads the installed configuration from its `--config` argument, and refuses if it cannot. The restore is on the installed service when the given configuration's `data_dir` equals the installed one's, compared with `path.win32` and ignoring case, so a copy of the configuration at another path counts too. Then it queries the service and refuses one that is not in state 1 (stopped) without changing anything: `The service irl-agent is running. Stop it first with Stop-Service irl-agent.` A stopped service is disabled with `sc.exe config irl-agent start= disabled`, so the service manager cannot restart it during the restore, and queried again. If it is no longer stopped, its start type is set back to automatic and the restore refuses. A scratch configuration with another `data_dir`, as the drill uses, skips this step.
    2. Refuses while `GET /healthz` on `listen` or `GET /health/detail` on the health port of the given configuration answers: `The service is running or restarting. Stop it first with Stop-Service irl-agent.`
    3. Refuses when `folderFacts` reports a reparse point at `data_dir`, `secrets_dir` or `admin_dir` or above them, a file `checkBackupFile` refuses, with the reason in words, and a `keys` file that `readStudentIdKey` cannot read, such as a still encrypted `irl-keys.age`.
    4. Deletes any leftover `.restoring` files, then copies `from` to `data_dir/irl.db.restoring` (and `keys` to `secrets_dir/student-id-key.restoring`), each created exclusively (`COPYFILE_EXCL`).
    5. Moves `irl.db`, `irl.db-wal` and `irl.db-shm` that exist, and with `keys` the current key file, into `admin_dir/replaced-<formatStamp(now)>/`. It moves only regular files with a single link, checked with `lstat`, and refuses anything else before anything moves.
    6. Renames the `.restoring` files into place.
    7. Opens the database with `openDb(path, { migrate: false })` and appends the audit action `database.restored` with `{ schema }`. The audit table has no constraint on its actions, and the service migrates at its next start, so any release's `irl-setup` can restore a copy whose schema is not newer than its own, which a rollback needs.
    8. Deletes `from` and `keys` when they lie in `admin_dir/restore/`. A service that step 1 disabled stays disabled, so a rollback can install the older release before anything starts.
  - `irl-setup verify-backup --from <file>` prints `Backup check: schema {n} (this release {m}), integrity ok, audit chain ok ({k} entries), {a} accounts, {d} devices, newest audit entry {day} {time}.` or the reason. It needs no configuration and no elevation.
  - `irl-setup restore --config <path> --from <file> [--keys <file>]` calls `restoreDatabase` with `INSTALL_ROOT` and prints `Database restored. The replaced files are in {folder}.` When it disabled the service it adds `The service irl-agent is disabled. To start it, run sc.exe config irl-agent start= auto, then Start-Service irl-agent. For a rollback, run install-release first, as upgrades.md says.` A restore that fails after step 1 disabled the service says `The service irl-agent stays disabled until a restore succeeds. Run the restore again.`
  - `docs/runbooks/backup-and-restore.md`:
    - Key holders: install age 1.3.0 or later on their own machine, create a key pair with `age-keygen -o <key file>` (post-quantum by default), keep the private key off the workstation, and send the public line to the admin who edits `backup.recipients`.
    - Turning backups on: add `backup.destination_dir` and `backup.recipients` without creating the destination folder, run `install-release` again with the installed release's folder under the install root, which creates and sets up the destination and restarts the service, then press `b` on the System screen and read the line it shows.
    - Decrypting: `age -d -i <key file> -o irl.db <backup>.age` on the key holder's machine, copying the result to the workstation into `admin_dir\restore\`, and `irl-setup verify-backup --from` it there.
    - Restoring on the workstation: `Stop-Service irl-agent`, `irl-setup restore`, `sc.exe config irl-agent start= auto`, `Start-Service irl-agent`, then deleting the decrypted copy on the key holder's machine. The restore deletes the workstation's copy itself.
    - Restore drill, before launch and once a term: decrypt the newest backup and the keys file, and restore into a scratch configuration that leaves out `backup`, `install_dir`, `watchdog` and `public_url`, whose `data_dir`, `secrets_dir`, `logs_dir` and `admin_dir` are new folders created with the Phase 1 command that removes inherited permissions, and whose `listen.port`, `listen.health_port` and `engine.base_url` use unused loopback ports. Start `irl-service.exe` on it in a window, check that `/healthz` answers and that an admin's device key reads `GET /api/client/me`, stop it, delete the scratch folders and the decrypted copies, and record the result in `docs/results/`.
    - Theft or loss of the workstation (section 11.7): restore onto the new machine with `--keys`, then revoke what section 11.7 lists that exists now: every device (from the Devices screen, so every person enrolls again), every one-time code, and the engine's API key (a new one with `irl-setup init`'s key step and Basalt's key file). The DNS token and the TLS key wait for Q-04.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/backup/restore.test.ts
test("13.3: a damaged database is replaced by the backup and kept aside", async () => {
  /* the live file overwritten with garbage; restore from a good copy; the garbage is in admin_dir/replaced-<stamp>/ */
});
test("restore refuses while the service answers", async () => { /* fake fetch answers /healthz */ });
test("a restore on the installed service refuses a running service without changing it", async () => {
  /* temp installRoot with irl-agent.xml; sc.exe query reports state 4: refused, no sc.exe config call */
});
test("a restore on the installed service disables it first, and one that starts meanwhile is re-enabled and refused", async () => {
  /* query state 1, config start= disabled, query state 2, config start= auto: refused */
});
test("a copy of the installed configuration at another path is treated as the installed service", async () => {
  /* same data_dir written as C:\IRL\Data and c:\irl\data */
});
test("a restore leaves the installed service disabled and deletes the decrypted files from admin_dir/restore", async () => {
  /* no start= auto call; --from and --keys under restore/ are gone; a --from outside restore/ is kept */
});
test("the drill's scratch configuration restores while the installed service runs", async () => {
  /* sc.exe query reports state 4 for irl-agent; the scratch data_dir differs: no sc.exe call, restore succeeds */
});
test("restore moves regular files with a single link only", async () => {
  /* irl.db-wal is a folder: refused; irl.db has a second hard link: refused; nothing moved in either case */
});
test("a leftover restoring file is replaced, never written through", async () => {
  /* irl.db.restoring is a hard link to another file: that file is unchanged after the restore */
});
test("a keys file that is not a student ID key is refused before anything moves", async () => { /* the encrypted irl-keys.age */ });
test("restore refuses a file that is not SQLite, fails its integrity check, is newer than this release or has a broken audit chain", async () => { /* ... */ });
test("an older backup keeps its schema and the service migrates it at start", async () => {
  /* a copy one migration behind: user_version unchanged after restore; startService on it migrates */
});
test("the student ID key is restored with --keys and the old one kept aside", async () => { /* ... */ });
test("verify-backup prints the schema, the integrity result, the audit chain and the counts without changing the file", async () => {
  /* file hash unchanged; no elevation check */
});
test("a restore is recorded in the audit log", async () => { /* database.restored, chain verifies */ });
test("Review Focus 3: a restore that stops after moving the old files can be finished by running it again", async () => {
  /* the rename fails once: irl.db absent, the old files in replaced-<stamp>/, irl.db.restoring present;
     a second run succeeds */
});

// service/test/ops/folders-windows.test.ts (extended, Windows only)
test("Review Focus 1: a junction at data_dir is refused by restore", async () => {
  /* data_dir made a junction with mklink /J: restore exits with a message and nothing in the target folder changes */
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/backup/restore.test.ts service/test/ops/folders-windows.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the check, the restore, the two commands, the audit action and the runbook.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): restore and check backups`.

### Task 11: Alerts on the service

**Files:**
- Create: `service/src/alerts/alerts.ts`, `service/src/alerts/channels.ts`, `shared/src/api/admin-alerts.ts`, `service/src/http/routes/admin-alerts.ts`
- Modify: `service/src/db/migrations.ts` (`0010`), `shared/src/api/client.ts`, `service/src/scheduler/status.ts`, `service/src/main.ts`, `service/src/records/retention.ts`, the shared `AUDIT_ACTIONS` list, `service/src/stats/system.ts` (exporting its disk reading as `diskUsage` if Phase 4 kept it private)
- Test: `service/test/alerts/alerts.test.ts`, `service/test/alerts/channels.test.ts`, `service/test/http/admin-alerts.test.ts`, `service/test/scheduler/status.test.ts`

**Interfaces:**
- Consumes: `sharingOf(ctx).model.available()`, the pause ledger's open `model` outage (its `startedAt`, from `outages(now, now)`), `maintenanceNow()`, `backupState`, `countSecurityEvents`, Phase 4's disk reading and `DISK_WARN_USED_PCT`, `writeEventLog`, `scheduler.reconcile`.
- Produces:
  - `ALERT_KINDS = ["model_down", "backup", "disk_full", "enroll_failures"] as const`, `ALERT_CHECK_MS = 60_000`, `MODEL_DOWN_ALERT_MS = 600_000`, `DISK_ALERT_CLEAR_PCT = 78`, `ENROLL_ALERT_WINDOW_MS = 86_400_000`, `ALERT_KEEP_DAYS = 90`.
  - `readConditions(ctx: ServiceContext, o?: { statfs? }): Record<AlertKind, { active: boolean; details: Record<string, number | string> }>`, the Design table. `disk_full` is active at 80 percent or more, and stays active while an alert is open until the use is below 78.
  - `applyConditions(ctx, conditions, channels: readonly AlertChannel[]): Promise<void>`: raises and clears rows, sends each event to every channel, and after any change runs `scheduler.reconcile({ changed: true })` so open streams receive a new status.
  - `alertText(kind: AlertKind, details, tz: string): string`: `The model has been down since {time}, outside maintenance.`, `Backups are failing: {reason}.` or `No backup has succeeded since {day} {time}.`, `The disk is {p} percent full.`, `Sign-ins were paused after repeated failures, most recently at {time}.` No name, student ID or path.
  - `AlertEvent = { type: "raised" | "cleared"; kind: AlertKind; at: number; text: string }`, `AlertChannel = { name: string; send(e: AlertEvent): Promise<void> }`. `logChannel(log: Logger)` logs `alert.raised` or `alert.cleared` with `kind`. `eventLogChannel(run: Run)` uses `writeEventLog` with type WARNING and IDs 100, 110, 120 and 130 for a raise of the four kinds in order, and type INFORMATION and the ID plus one for a clear. A channel that fails is logged once as `alert.channel_failed { channel }` until it succeeds again, and never stops the other channels.
  - `startAlerts(ctx: ServiceContext, o: { channels: readonly AlertChannel[]; statfs? }): { stop(): void; checkNow(): Promise<void> }`, at start and every minute on `ctx.clock`. `main.ts` passes `[logChannel, eventLogChannel]` on `win32` and `[logChannel]` elsewhere.
  - `AdminAlertsResponse = { now: iso; time_zone: string; alerts: Array<{ id: number; kind: AlertKind; text: string; raised_at: iso; cleared_at: iso | null; acknowledged_at: iso | null; acknowledged_by: string | null }> }`: open alerts first, newest first, then alerts cleared in the last 30 days, at most 50. `GET /api/admin/alerts`.
  - `AckAlertsRequest = { ids: number[] }` (1 to 50). `POST /api/admin/alerts/ack` marks each open, unread alert of the list read by the caller, writes the audit action `alert.acknowledged { alert_id, kind }` for each, and answers `{ acknowledged: number }`.
  - `StatusResponse.alerts: number | null`: for an admin, the count of open alerts not yet read, for staff null.
  - The retention run deletes alerts cleared more than 90 days ago.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/alerts/alerts.test.ts (FakeClock, fake probe, injected statfs)
test("13.5 and 5.6: a rate-limited enrollment raises an alert that clears 24 hours after the last one", async () => { /* ... */ });
test("a model down for 10 minutes outside maintenance raises an alert, and maintenance or recovery clears it", async () => {
  /* 9 min 59 s: none; 10 min: raised; maintenance on: cleared */
});
test("a failed or overdue backup raises an alert that the next success clears", async () => { /* ... */ });
test("the disk alert rises at 80 percent and clears below 78, so it does not flap", async () => { /* 80, 79, 80, 78, 77 */ });
test("one open alert per kind, and a new one after it clears", async () => { /* ... */ });
test("alert text carries no names, student IDs, paths or prompts", () => { /* Person A, 0000000, data_dir */ });
test("a raise, clear or acknowledgement pushes a new status to open streams", async () => { /* ... */ });
test("cleared alerts older than 90 days are deleted by the retention run", () => { /* ... */ });

// service/test/alerts/channels.test.ts
test("every channel receives raised and cleared events, and a failing channel does not stop the others", async () => {
  /* one failure logged once across three failing sends */
});
test("13.2: alerts are written to the Windows Event Log with fixed IDs", async () => { /* 120 WARNING, 121 INFORMATION */ });

// service/test/http/admin-alerts.test.ts
test("acknowledging is admin-only, audited, and removes the alert from the count", async () => { /* ... */ });
test("the alert list puts open alerts first and keeps cleared ones for 30 days", async () => { /* ... */ });

// service/test/scheduler/status.test.ts (extended)
test("the status carries the unread alert count for admins and null for staff", () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/alerts service/test/http/admin-alerts.test.ts service/test/scheduler/status.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the migration, the conditions, the channels, the schedule, the routes, the status field and the retention step, and update existing status fixtures for the new field.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): raise alerts and send them to the log and the Event Log`.

### Task 12: Alerts in the client

**Files:**
- Create: `plugin/src/view/alerts.ts`
- Modify: `plugin/src/view/status-line.ts`, `plugin/src/view/admin.ts`, Phase 4's shared admin screen frame, `plugin/src/view/system.ts`, `plugin/src/tui/admin-system.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/alerts.test.ts`, `plugin/test/view/status-line.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `StatusResponse.alerts`, `AdminAlertsResponse`, `AckAlertsRequest` (Task 11), Phase 3's `statusLine` and width helpers, Phase 4's menu, frame and System screen.
- Produces:
  - `alertBanner(count: number | null): string | null`: null for null or 0, `1 alert is unread. Open System (9) to read it.`, or `{n} alerts are unread. Open System (9) to read them.`
  - `statusLine` appends ` · 1 alert` or ` · {n} alerts` when `alerts` is above 0 and the whole line stays within 78 columns. Otherwise the line is unchanged, and the banner carries the alert.
  - The `/admin` menu and every screen drawn by Phase 4's shared frame show the banner as their first line while alerts are unread.
  - `alertLines(r: AdminAlertsResponse, width = 80): string[]`: the section `Alerts`, with open alerts as `{day} {time}  {text}` and `(read by {name})` when read, then cleared ones as `{day} {time}  Cleared: {text}`, wrapped, or `No alerts.` It ends with `Press a to mark the open alerts as read.` while one is unread.
  - `systemView` shows `alertLines` first. The System screen's `a` key reads the alerts again, sends `POST /api/admin/alerts/ack` with the ids of the open unread ones, and reloads.
  - `IrlApi.adminAlerts()`, `IrlApi.adminAckAlerts(ids: number[])`, RPC operations `admin_alerts` and `admin_ack_alerts`.

- [ ] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/status-line.test.ts (extended)
test("the status line shows the unread alert count to admins when it fits in 78 columns", () => {
  /* "IRL · free · nothing booked · 2 alerts" */
});
test("a status line that would pass 78 columns keeps its own text and drops the count", () => {
  /* the "Another model" row with a 41-character model name */
});
test("staff never see an alert count", () => { /* alerts null */ });

// plugin/test/view/alerts.test.ts
test("the admin menu and the admin screens start with the alert banner while alerts are unread", () => { /* ... */ });
test("the System screen lists open alerts first, then cleared ones, in words", () => { /* ... */ });
test("no alert line is wider than 80 columns", () => { /* 80-character names, long texts */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_alerts and admin_ack_alerts validate their answers", async () => { /* ... */ });
test("pressing a acknowledges the open alerts after a fresh read and reloads", async () => {
  /* an alert raised between the screen's load and the key press is acknowledged too, because the ids come from the fresh read */
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the views, the key, the API methods and the operations.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): show alerts to admins`.

### Task 13: End-to-end tests, the upgrade runbook and the Phase 5 acceptance runbook

**Files:**
- Create: `release/test/e2e.test.ts`, `docs/runbooks/upgrades.md`, `docs/runbooks/phase-5-acceptance.md`
- Modify: any wiring gap the tests find, inside `service/src/main.ts`, `service/src/cli/setup.ts`, `client/src/install.ts` or `release/src/build.ts`

**Interfaces:**
- Consumes: everything above. The test imports the service harness, the installer and the build by relative path.

- [ ] **Step 1: Write the failing tests.**

```ts
// release/test/e2e.test.ts
test("section 19 phase 5: a signed release is published by the service, installed, updated and refused when tampered", async () => {
  /* buildRelease with a fake compile and a fake git, signed with a generated key; publishClient into a test service's
     install_dir; runInstall in-process against the service with a fake OpenCode archive; 0.5.1 published and installed by
     irl-update; a 0.5.2 with one changed byte refused and 0.5.1 still installed; irl-update --previous returns to 0.5.0 */
});
test("a nightly backup restores into a fresh data folder where an admin's device key still works", async () => {
  /* a fake age that writes the header and the bytes; runBackup; strip the header; restoreDatabase into a new
     configuration with --keys; startService on it; GET /api/client/me with the admin's device key answers 200 */
});
test("the watchdog and the service agree: a crash with a wake in flight is never restarted, a hang is", async () => {
  /* the harness with a probe stepping unloaded, loading, loaded: decide over each minute's /health/detail never restarts;
     a probe stuck on unreachable restarts after two runs; maintenance mode on: no restart */
});
```

- [ ] **Step 2: Run the tests to verify they fail, then fix the wiring.** Run: `bun test release/test/e2e.test.ts`. Expected: FAIL on any gap, then PASS.

- [ ] **Step 3: Write `docs/runbooks/upgrades.md`.** In the form of the Phase 1 and 2 runbooks, for the update window of Q-12:
  - Control service: verify the release folder, `irl-setup install-release`, the checks, and the rollback: `Stop-Service irl-agent`, `irl-setup restore --from <pre-upgrade copy>`, which leaves the service disabled, then at once `install-release --allow-older --release-dir` the previous folder under `C:\Program Files\IRL Agent\releases\`, which starts it, both with the previous release's `irl-setup.exe`. The service must not be started between the two, because the newer release would migrate the restored copy past the older release's schema. A previous release under the install root passed its signature check when it was copied, so the rollback also works after the trusted keys were replaced.
  - Client: publish the release with `install-release`, then set `client.recommended_version`, and once staff have updated, `client.min_version`. A bad client release is answered by `irl-update --previous` on each laptop and then a fixed, newer release, because `irl-update` refuses older releases.
  - OpenCode pin move (D-17): the compatibility checklist, the six new checksums in `client/pin.json` from the release's `SHA256SUMS`, the client tests, a new IRL release.
  - Basalt (section 13.4): by hand, the previous release kept beside the new one, the smoke check, with maintenance mode on so the watchdog and the wake stay out.
  - The WinSW, age and Bun pins: where each is recorded and what checks follow a move.

- [ ] **Step 4: Write `docs/runbooks/phase-5-acceptance.md`.** Steps for the owner on the workstation and on laptops, each with its expected result and where to record it (`docs/results/phase-5-acceptance.md`). Until the network path exists, laptops reach the service through the loopback port forward of the Phase 3 runbook, and `public_url` is that loopback address (PA-86).
  1. In a scratch clone that is never pushed, add a test key to `release/allowed_signers`, record the WinSW pin, set the version to 0.4.90, tag it locally, build and sign. Repeat for 0.4.91. These versions sit below the first real release, 0.5.0. Verify the 0.4.90 folder on the workstation by hand.
  2. The one-time move of `workstation-install.md` with 0.4.90 and the test key in the workstation's trust file. `sc.exe qc irl-agent` shows `NT SERVICE\irl-agent` and automatic start. Each managed folder's owner is Administrators and its permissions match the Design table, and `admin_dir` has no entry for Users. Running `install-release` with 0.4.90 again changes no permissions.
  3. Graceful stop: `Stop-Service irl-agent` writes `service.stopped`. At the next start, the recorded restart gap begins at the final heartbeat written at the stop.
  4. Crash: `taskkill /F` of `irl-service.exe`. Windows starts it again within about 10 seconds. Then `sc.exe config irl-agent start= disabled` and the same `taskkill`: Windows does not start it. Set it back with `sc.exe config irl-agent start= auto` and `Start-Service irl-agent`.
  5. Restart the workstation with no one signed in. The service starts, the model loads, and the watchdog log shows no restart.
  6. Engine crash: stop Basalt's engine only. The service's wake reloads it, and the watchdog does nothing.
  7. Server failure: end the process holding Basalt's port. The watchdog restarts Basalt within about 2 minutes, logs it and writes Event Log ID 300.
  8. Hang: suspend Basalt's server process in Resource Monitor. The watchdog restarts Basalt.
  9. Maintenance mode on, then step 7 again: the watchdog does nothing.
  10. V-11 on macOS, Linux and Windows: the one-liner, the fingerprints, no security warning, `irl` works, `irl-update` reports up to date, a personal OpenCode installation is untouched, and VS Code runs `irl` from the extension (V-21 repeated).
  11. Upgrade the workstation to 0.4.91 with `install-release`, following `upgrades.md`, which also publishes its client. On each laptop run `irl-update`, then `irl-update --previous`. Change one byte of a plugin file under `install_dir\releases\0.4.91\` by hand and run `irl-update`: it is refused and 0.4.90 still works. Put the byte back and run `irl-update` again.
  12. Backups with the owner's own test age key: `b` on the System screen, decrypt on the Mac, `verify-backup` on the workstation, and the restore drill of `backup-and-restore.md`.
  13. Alerts: disable the watchdog with `schtasks /Change /TN "IRL Agent watchdog" /DISABLE`, so it does not restart Basalt, then stop Basalt with the Phase 1 runbook's full stop for 11 minutes outside maintenance. The status line, the banner, the System screen and the Event Log show the alert, and `a` marks it read. Start Basalt again, check that the alert clears, and enable the watchdog with `/ENABLE`.
  14. A rollback of the workstation from 0.4.91 to 0.4.90 following `upgrades.md`. The published client stays 0.4.91.
  15. Section 13.2's list, read without changing anything: sleep off, the update window, the time service, Defender on, `ClearPageFileAtShutdown` set, daily log files.
  16. V-13 continues under the Windows service, and its week is recorded.
  17. After the run: remove the test key from the workstation's trust file and the test age key from `backup.recipients`, remove the 0.4.90 and 0.4.91 folders and the bootstraps from `install_dir`, which the first real release publishes again, delete `IRL_HOME` on the test laptops, whose trust file holds only the test key, delete the scratch clone and the test signing key, and record that the real keys wait for Q-17 and Q-08.

- [ ] **Step 5: Run the whole suite.** Run: `bun test`, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Read the whole diff, check `git status`. Commit: `test: add the Phase 5 end-to-end tests and the rollout runbooks`.

- [ ] **Step 8: Owner acceptance.** The owner runs `docs/runbooks/phase-5-acceptance.md` and records the results.

## Plan Assumptions

Every assumption below is Proposed, decided during the owner's absence on 2026-12-12.

| ID | Assumption |
|---|---|
| PA-301 | The control service runs as the virtual account `NT SERVICE\irl-agent`, with the folders and permissions of the Design table. Permissions are set on each folder itself, never recursively, after its owner is checked, and only before the service account has first run or on a folder the same run created, which is made admin-only before anything is written into it. The record of these folders lies beside the configuration. Elevated and SYSTEM commands refuse reparse points and act on regular files with a single link only. The configuration moves to an admin-only folder, because the watchdog runs as SYSTEM and reads it. A new admin-only `admin_dir` holds the watchdog's state and the plain database copies. A virtual account needs no password and no account management, and is the standard low-privilege account for one service. |
| PA-302 | WinSW 2.12.0, its .NET Framework 4.6.1 build (`WinSW.NET461.exe`), wraps the service as `irl-agent`: created with manual start, set to automatic start by `install-release` only once the service runs under its own account, restarts 10, 30 and 60 seconds after failures, the count reset after an hour, a 15-second stop timeout after Ctrl+C, and one output file per day. 2.12.0 is preferred to the newer 2.14.2 because WinSW's own 2.13.0 release notes call that revived line largely experimental. The .NET Framework build runs on the .NET Framework that Windows includes and updates, whereas that release's x64 build carries an unsupported .NET 6 runtime. `install-release` starts, stops, disables and enables the service with `sc.exe`, so only WinSW's `install` command is used. |
| PA-303 | The service, setup and watchdog are compiled with `bun build --compile`, and each release is kept whole in `C:\Program Files\IRL Agent\releases\<version>\`, so the workstation runs no Bun installation of its own for them and the previous release stays for rollback. |
| PA-304 | The service stops on SIGINT, SIGTERM and SIGBREAK with a graceful final heartbeat. While `install-release` or `restore` works, the service's start type is disabled, so the service manager cannot restart it in the middle. `install-release` refuses an older release before it stops the service, and a failure after the stop says how to start the installed release again. `restore` leaves the service disabled. |
| PA-305 | Service log files older than 14 days are deleted by the service's daily retention run, and the watchdog's by the watchdog. Only files of WinSW's and the watchdog's name patterns are touched. |
| PA-306 | The detailed health check is `GET /health/detail` on its own loopback port (8788), with the shape of the Design section. `/healthz` is unchanged. |
| PA-307 | The model probe reports Basalt's state (`loaded`, `loading`, `unloaded`, `unreachable`), and the monitor keeps its meaning: only `loaded` is available. Maintenance in the detailed check is maintenance mode or a block, the condition that also stops the wake. |
| PA-308 | The watchdog is a one-shot program run as SYSTEM by a scheduled task at boot and every minute. SYSTEM is needed to end Basalt's scheduled task and kill processes of the Basalt account. Its power is narrowed: it runs fixed programs with fixed arguments, reads a health answer checked by a strict schema, reads its configuration and keeps its state only in folders the service account cannot write, and the worst a lying service can make it do is restart Basalt, while a compromised service can already deny the model to everyone. A dedicated account with rights over Basalt's processes would need the debug privilege, which is not narrower. |
| PA-309 | The watchdog's thresholds: 10 minutes after boot, 10 minutes after its own restart, 60 seconds of `unloaded` or `unreachable`, 15 minutes of `loading`, 20 minutes of a down model whatever the engine reports, and 3 restarts in a row before it gives up until the model is available or maintenance starts. |
| PA-310 | The restart is the Phase 1 runbook's full restart, with `schtasks`, `taskkill` and `netstat`, and a wait of up to 30 seconds for the port. |
| PA-311 | The watchdog does not restart the control service. Windows restarts it when it crashes. A service that hangs without crashing is not detected (Gaps item 7). |
| PA-312 | A release is a folder with a text manifest of SHA-256 values, signed with an SSH signature (`ssh-keygen -Y sign`, namespace and principal `irl-release`), and checked against an `allowed_signers` file of two `ssh-ed25519` keys, each with a passphrase on its holder's own machine. Laptops and the workstation adopt a new key file only from a newer release signed by a key they already trust. This replaces section 14's proposed minisign, because `ssh-keygen` is already installed on macOS, Windows 11 and current Linux systems, so the bootstraps can check the signature before anything of the release runs. Verification needs OpenSSH 8.1 or later, which the bootstraps check. minisign would have to be installed on every laptop first. Hardware-backed keys wait for Gaps item 16. |
| PA-313 | A release is built on the signer's own machine from a clean checkout of the tag `v<version>`, after `bun audit`. The service and the client share one version, kept in three files. The manifest records the release's database schema number. The first Phase 5 release is 0.5.0. The version files are changed in the release runbook, not by a task. |
| PA-314 | WinSW 2.12.0 (`WinSW.NET461.exe`) and age 1.4.0 are pinned by version and SHA-256, downloaded by the release build, and carried inside the signed release, so the workstation installs one checked folder. age's SHA-256 is the digest GitHub publishes. WinSW's is recorded by the release runbook's first run, because GitHub publishes none for that release. |
| PA-315 | The client is distributed from the service at `/install/`, without a device key. The repository is private, so staff cannot download from it, and the service is the one address every client must reach anyway. Folders are never listed and only safe names under `install_dir` are served. |
| PA-316 | Staff install with one line, `curl -fsSL https://<host>/install/install.sh \| sh` or `irm https://<host>/install/install.ps1 \| iex`. The first install trusts the bootstrap as served, which prints the fingerprints of its keys for comparison with those the admins publish. |
| PA-317 | The installer is compiled per platform and reuses Phase 3's setup. On Windows the home is `%LOCALAPPDATA%\irl-agent`, the launcher is `irl.cmd` (a `.cmd` file runs under every PowerShell execution policy), and `bin` is added to the user `PATH`. On macOS and Linux the installer prints the `PATH` line, as Phase 3 does. The plugin moves to a versioned folder, the current and previous OpenCode and plugin versions are kept, and every file is written by rename. |
| PA-318 | `irl-update` is the installed installer. It verifies with the keys on the laptop and refuses an older release, so an old signed release cannot be replayed. It runs the new installer attached to the terminal, which asks nothing on an update. `irl-update --previous` switches back to the kept previous version without the network, which is section 13.4's client rollback. Once installed, staff update only with `irl-update`, never by running the one-liner again, because the one-liner trusts the server. |
| PA-319 | The update copy names `irl-update`: `IRL · update needed · run irl-update`, `Run irl-update in a terminal to update. The lab's model is paused until then.` and `IRL Agent {version} is available. Run irl-update to update.` |
| PA-320 | On Windows, the D-57 offer runs `irm https://claude.ai/install.ps1 \| iex` through `powershell.exe` after a `y`, Anthropic's documented command. |
| PA-321 | The installer does not ship OpenCode's syntax-highlighting parsers. Their download from GitHub stays accepted as in PA-73, because shipping them depends on OpenCode's internal layout of a pinned version and the download carries no user content. |
| PA-322 | A backup is a `VACUUM INTO` copy in `data_dir/backup-work/`, checked, encrypted with `age` to the recipients in the configuration, written under a temporary name and renamed, with the student ID key in `irl-keys.age` beside it. The destination and the recipients are configuration, so no admin screen can redirect backups. Recipients are age post-quantum public keys, as age 1.4.0's `age-keygen` makes them by default, and decryption needs age 1.3.0 or later. The plain work copy exists only during a run, inside the restricted data folder, and is deleted on every way out of a run. |
| PA-323 | Backups run once per lab day after 3:00 AM, checked at start and every hour, retried hourly after a failure. An admin can run one at once from the System screen. The service never runs two at once, and no elevated command writes a backup. |
| PA-324 | Rotation keeps the newest copy of each of the 14 newest days, and of the older days the newest of each of the 8 newest ISO weeks, and deletes only files of its own name pattern. |
| PA-325 | A restore on the installed service, recognised by its data folder, refuses unless the service is stopped, then disables it and leaves it disabled, so a rollback can install the older release before anything starts. Every restore refuses while its configuration's service answers, checks the file's integrity, schema and audit chain, keeps the replaced files in `admin_dir`, records itself in the audit log, and leaves the copy's schema for the service to migrate at its next start. `verify-backup` reports the same checks without changing anything and needs no elevation. Decrypted copies are checked and restored on the workstation, then deleted by the restore, or by the watchdog after a day. |
| PA-326 | The restore drill restores into scratch folders and a second service on unused loopback ports, checks an admin's device key, and is recorded in `docs/results/`. Its once-a-term cadence lives in the runbook, with no reminder in the service. |
| PA-327 | Before an upgrade to another version, with the service stopped, `install-release` keeps a plain copy of the database in `admin_dir/pre-upgrade/`, for a rollback that needs no key holder. The watchdog deletes these copies and replaced files after 30 days. The current and the previous release are kept under the install root and in `install_dir`, and older ones are removed. |
| PA-328 | Four alert kinds with the thresholds of the Design table: `model_down` after 10 minutes outside maintenance, `backup` on a failure or 36 hours without success, `disk_full` at 80 percent until below 78, and `enroll_failures` while a rate-limited enrollment lies in the last 24 hours. Thresholds are constants, not settings. |
| PA-329 | The first channels are the log and the Windows Event Log (source `IRL Agent`, IDs 100 to 131), which section 13.2 asks for and which need no outside service. The service writes the alert text, so every channel and screen says the same thing. Further channels wait for Q-10. |
| PA-330 | Admins see the unread count in the status line when it fits in 78 columns, a banner on the `/admin` menu and the admin screens, and the list on the System screen, where `a` marks the open alerts read. Reading an alert hides it from the count and the banner, not from the list. |
| PA-331 | Task 1 Step 1 checks the Phase 3 and Phase 4 names this plan relies on. A name that changed with the same mechanism is mapped by the orchestrator and recorded in Gaps and Contradictions. A missing mechanism goes back to the owner. |
| PA-332 | The acceptance runbook reads section 13.2's workstation settings without changing them, because they belong to the owner's existing configuration (section 13.2), and its test releases use versions below 0.5.0 and a test key that never leaves a scratch clone. |

## Gaps and Contradictions in the Architecture

1. **Release signing tool.** Section 14 proposes minisign. This plan uses SSH signatures (PA-312). The row would read "SSH signatures with `ssh-keygen`, alternative minisign".
2. **Section 8.2's detailed check.** It is a second loopback port, not a second path on the service's port, because a reverse proxy on the same machine makes every request arrive from loopback (PA-306).
3. **Section 9.4's "running the installer again" and section 13.4's "the previous installer".** Running the one-liner again trusts the server again. `irl-update` runs the installed installer, which trusts the keys on the laptop, and `irl-update --previous` is the rollback (PA-318). The wording would become "Updating means running `irl-update`, the installer kept on the laptop, which can also go back to the previous version".
4. **Section 11.6 names only the database.** The backups also carry the student ID key, encrypted, because without it a restore onto a new machine could not match student IDs (PA-322).
5. **Section 13.3's disk warning.** The System screen warns at 80 percent (Phase 4). The alert clears at 78 so it does not flap (PA-328).
6. **No code-signing certificate.** Windows SmartScreen and macOS Gatekeeper are not expected to act on files downloaded by `curl` and `Invoke-WebRequest` and started from a terminal, so V-11's "without security warnings" is expected to hold, and step 10 of the acceptance runbook checks it. Microsoft Defender may still scan the compiled programs. A paid certificate would need an owner and a budget (Q-17).
7. **A hung control service.** Windows restarts a crashed service, but not one that hangs. The watchdog could restart it too after a few minutes without an answer, and this plan leaves that out (PA-311).
8. **Section 13.2's Event Log.** Windows itself records service starts, stops and crashes. The service adds alerts and the watchdog adds its restarts (PA-329). Whether the service account may write with `eventcreate` once an administrator has registered the source is checked in acceptance step 13. If it may not, the channel logs its failure once and the log still carries every alert.
9. **Backups from a virtual account to a network share.** A virtual account reaches the network as the computer account, which has no rights on a share of a computer outside a domain, and `install-release` does not set permissions on a share. If Q-08 picks a network share, a dedicated local account or a copy by another task is needed.
10. **Restore drill reminders.** The service does not remind admins of the once-a-term drill (PA-326). An alert kind for it is a small addition if the owner wants one.
11. **A second route without a device key.** Section 12.3 says only enrollment works without a device key, and section 8.2's route groups have no public files. `/install/` serves the client release, which holds no personal data or secret, to anyone who reaches the service (PA-315). The penetration test (V-24) should include it.
12. **Section 11.7's device keys.** The theft runbook revokes every device, as section 11.7 lists, so every person enrolls again. The service stores only SHA-256 values of random device keys, which a thief cannot reverse, so the owner may decide to drop device keys from that list and spare staff the new enrollment.
13. **Bun's cross-compiled runtimes.** `bun build --compile --target` downloads Bun's runtime for each target from Bun's own release, and no checksum of it is recorded in the repository, which section 12.4 asks for every installed binary. The manifest covers the compiled programs, not where their runtime came from. Building each platform's installer on that platform, or recording the runtimes' checksums, would close this.
14. **Plain copies and retention.** The admin-only pre-upgrade copies and replaced files keep rows up to 30 days past their section 11.5 retention dates, and encrypted backups up to 10 weeks, which section 11.6's rotation implies.
15. **OpenSSH versions.** Signature checks need OpenSSH 8.1 or later. Windows 11, current macOS and current Linux systems have it. An older Windows 10 build needs an OpenSSH update first, and the bootstrap says so.
16. **Hardware-backed signing keys.** Section 9.4 keeps the signing keys off shared machines. A hardware key (`sk-ssh-ed25519`) would also keep them off the holders' own disks, but no test can make one on CI, macOS's own OpenSSH cannot use one, and the OpenSSH of Windows 11 may not read one. This plan allows only `ssh-ed25519` keys with a passphrase. Adding hardware keys needs a signature made once with a hardware key, committed as a fixture and verified on both CI systems and the owner's Mac.
17. **Installing again with the one-liner.** It trusts the server, so a compromised workstation could replace an installed client that way. The staff guide says to update only with `irl-update` (PA-318). The bootstrap cannot enforce this, because the server serves it.
18. **Setup commands while the service runs.** `create-admin`, `issue-code` and the other setup commands of Phases 1 to 4 open the database in `data_dir` while the service runs, as those phases intend. Task 8 makes them refuse a reparse point at `data_dir` or above it first, but a compromised service account could still turn `data_dir` into a junction between that check and the open, and the elevated command would then open a database of its choosing. Closing this would mean stopping the service for these commands or moving them into the service's admin routes.

### Open for the owner

19. **Q-17, Q-08 and Q-10** decide the signing keys and their holders, the backup destination and key holders, and further alert channels. The mechanisms are built and wait for these values.
20. **The first Phase 5 release version.** PA-313 proposes 0.5.0 for both the service and the client.
21. **Bun's compile targets.** Task 7 Step 1 checks that Bun 1.4.5 builds all seven targets. A missing one is recorded here.
22. **Phase 3 and Phase 4 names.** Renames found in Task 1 Step 1 are recorded here.

## Self-Review

1. **Spec coverage.** Section 13.1's processes map to Tasks 2, 3 and 8, section 13.2 to Tasks 1, 3, 8 and 11, section 13.3's rows within scope to Tasks 3, 8, 10 and 11, section 13.4 to Tasks 5, 8 and 13, section 13.5 to Tasks 2, 9, 11 and 12, section 11.6 to Tasks 9 and 10, section 11.7's runbook to Task 10, section 9.4 and D-26 to Tasks 4 to 8, D-57 to Task 5, sections 12.3 and 12.4 to Tasks 4 to 7, and V-11 to Task 13. The coverage table names a test for each. Items that need an owner answer are under Owner Prerequisites, and the departures from the architecture are in Gaps and Contradictions.
2. **Step scan.** Each test step names its tests and the values they check. Each code step names its signatures, its files and the values the spec or this plan pins. Copy a person reads is given in full. Script bodies are left to the worker, with every behaviour and failure message named.
3. **Type consistency.** `Run`, `RunResult`, `spawnRun`, `systemTool`, `FolderFacts`, `FolderRecord`, `EngineState`, `HealthDetail`, `WatchdogState`, `ReleaseManifest`, `ClientFileSource`, `BackupError`, `RunBackupResponse`, `AlertKind`, `AlertEvent`, `AlertChannel`, `AdminAlertsResponse` and `AckAlertsRequest` are each defined once and used by those names. Every configuration key is added in Task 1, before any task uses it. Setup commands are kebab case, and RPC operations follow Phase 4's rule.
4. **Review Focus.** Each of the five lines has a named test in the task that owns the code: Tasks 1, 3, 8 and 10 (1), Tasks 4 and 6 (2), Tasks 5, 9 and 10 (3), Tasks 3 and 13 (4), Tasks 1 and 9 (5).
5. **Proportion.** The plan gives interfaces, rules, copy and test names, and no function bodies. Its length is close to the Phase 4 plan's for a comparable number of tasks.
