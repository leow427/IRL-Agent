# Phase 5: Rollout Engineering Implementation Plan

> **For agentic workers:** WORKFLOW.md governs. Each task below is one WORKFLOW task, built test-first, reviewed by a fresh reviewer, and committed once at its end. Tasks 1 and 4 are written step by step. The other tasks are briefs: they fix the goal, the behaviour, the safety rules, the failure cases that need a test and what done means. The worker chooses files, names, signatures and the remaining tests from the code as it is.

- **Status:** Written on 2026-12-12 during the owner's absence, under the owner's delegation, and reviewed in three rounds by fresh reviewers. The fixes of the third round were not reviewed again. Updated on 2026-12-20 to the code of Phases 3 and 4, and shortened: Tasks 2, 3 and 5 to 13 became briefs, and the coverage table, the file list and the self-review were removed. The shortened version had one review round, whose findings are fixed here. The owner asked on 2026-12-20 for shorter, less specific plans and a faster pace, which is why two lanes run at once: lane A builds Tasks 1 to 3 and 8 to 13, lane B Tasks 4 to 7. Every value this plan chose is a Proposed plan assumption: PA-301 to PA-332 of 2026-12-12 and PA-333 to PA-341 of 2026-12-20, all decided in the owner's absence and not reviewed by the owner. The parts of section 19's phase 5 that need an owner answer are listed under Owner Prerequisites and are not decided here.
- **Changed since (2027-01-02):** This plan was carried out and is a record. All 13 tasks are built and were merged into main on 2026-12-21. The acceptance run of that day passed for the steps that could be run (`docs/results/phase-5-acceptance.md`). Release 0.5.0 was installed on 2026-12-23, releases 0.6.0, 0.6.1 and 0.6.2 on 2026-12-24, release 0.7.0 on 2026-12-25, release 0.7.1 on 2026-12-26, release 0.8.0 on 2026-12-30, release 0.8.1 on 2026-12-31, and release 0.9.0 on 2027-01-02. The step boxes below were never ticked. The open steps are at the top of `docs/plans/review-fixes.md`, and the owner's answers under Owner Prerequisites are still missing, except the one on the release key (PA-461). `ARCHITECTURE.md`, section 13 above all, holds the present design. A reader should know these later changes: The watchdog does not give up for good (PA-414) and restarts a control service that hangs (PA-415). `release/allowed_signers` holds one key, not two (PA-461). `RELEASE_VERSION_FILES` is in `shared/src/release/manifest.ts`, and its test in `shared/test/release/manifest.test.ts`. There is no `versions.ts`. An assumption that a later plan changed says so in its row.
- **Last updated:** 2026-12-24, for the status and the remarks on later changes only. Before that on 2026-12-20, based on commit `1d0e867`: Phases 0 to 4 built, Phase 4 not yet accepted or merged. The WinSW and age release facts were read from their GitHub release pages and metadata on 2026-12-12.

**Goal:** Build the engineering half of section 19's phase 5: the control service as a Windows service under its own account, the watchdog, nightly encrypted backups with a tested restore, signed releases with an installer for every platform and a Windows launcher, alerts with a first channel that needs no outside service, and the runbooks to install, upgrade, back up, restore and move between versions.

**Architecture:** The service gains a second loopback listener that reports the model monitor's state for a one-shot watchdog, which Task Scheduler runs each minute and at boot. The service runs under WinSW as a Windows virtual account, from binaries compiled with `bun build --compile` into versioned release folders under Program Files. A release is a folder whose text manifest lists every file with its SHA-256 and is signed with an SSH signature by one of two trusted keys. The workstation serves the client part of the current release at `/install/`, where a short bootstrap per operating system checks the signature and runs a compiled installer that reuses Phase 3's setup. Backups are `VACUUM INTO` snapshots encrypted with the `age` tool to public keys held off the workstation. Alerts are rows raised and cleared by conditions the service evaluates each minute, sent to channels (the log and the Windows Event Log) and shown to admins in the status line and the admin screens.

**Tech Stack:** TypeScript (strict), Bun 1.4.5 (`bun test`, `bun build --compile`, `Bun.spawn`, `bun:sqlite`), Hono 4.13.23, Zod 4.6.7, the shared schemas in `shared/`, the Phase 3 client and plugin, and three tools that are not npm packages: WinSW 2.12.0 (its .NET Framework 4.6.1 build), age 1.4.0 and the `ssh-keygen` of OpenSSH 8.1 or later, which ships with macOS, Windows 11 and current Linux systems.

**Spec:** `ARCHITECTURE.md` (sections 6, 8.2, 9.4, 9.8, 11.5 to 11.7, 12.3, 12.4, 13, 14, 16 to 19, decisions D-17, D-26, D-27, D-36, D-57 and D-58, open questions Q-01, Q-04, Q-05, Q-08, Q-10, Q-12, Q-15, Q-17 and Q-18, checks V-01, V-09, V-11, V-13, V-15 and V-24), `WORKFLOW.md`, the Phase 3 plan `docs/plans/phase-3-client.md` (Task 4's `parseServiceUrl`, Task 13's pin, launcher and setup script, Task 14's VS Code extension copy, PA-73, PA-79, PA-86, PA-87, PA-94, PA-95 and PA-99), the Phase 4 plan `docs/plans/phase-4-admin.md` (Task 11's System screen, PA-211, PA-212 and PA-214, the managers' dashboard of D-58 in Tasks 12 to 18, and its Gaps), the Phase 2 plan's Gaps item 4 (the detailed health check reports the model monitor's state), and the runbooks under `docs/runbooks/`. Where this plan and the code at `1d0e867` disagree about a name or a path, the code is right.

## Global Constraints

- **Dependencies.** No new npm dependency, runtime or development. Service runtime dependencies stay exactly `hono` and `zod`. Three tools outside npm are used: WinSW and age (section 14), pinned by version and SHA-256 and carried inside the signed release (PA-314), and `ssh-keygen` (PA-312). Every command is run through an injected `Run` function, never through a shell.
- **Tests stay offline and deterministic (WORKFLOW.md).** No test reaches Basalt, GitHub, Anthropic or the network. Windows commands (`schtasks`, `taskkill`, `netstat`, `sc.exe`, `icacls`, `eventcreate`, `powershell.exe`, WinSW, age) are replaced by a fake `Run` that records its calls and returns set results, so those tests run on every CI system and assert the exact arguments. Files go to temporary folders. Tests that run a real local tool (`ssh-keygen`, `sh`, `powershell.exe`, `cmd.exe`) generate their own keys and files, skip with a named reason when the tool is absent or the platform does not apply, and never touch the network. Both CI systems (ubuntu-latest and windows-latest) have `ssh-keygen`.
- **Windows behaviour (brief).** Every Windows-only behaviour is tested through an injected seam on any platform, and checked on the workstation in Task 13's acceptance runbook.
- **Privilege boundaries (Review Focus 1).** A process running as SYSTEM or as an administrator never reads a configuration, state file, script or log that the service account can write, never writes into a folder the service account can write, and never changes permissions inside one after the service account has run. There are three exceptions, each the purpose of its command. `install-release` reads the database to copy it, and `restore` writes the database's own file names, each only while the service is stopped and cannot be restarted. The earlier setup commands, such as `create-admin` and `issue-code`, open the database while the service runs (Gaps item 18). Before any of these, and before the watchdog deletes anything, the command refuses a path that is, or lies below, a reparse point (a junction or a link), and it acts on regular files only. The service account can write only its data, logs and backup folders, and can read its configuration, secrets, binaries and install folder (PA-301). An elevated or SYSTEM program runs every Windows program, `ssh-keygen` included, by its absolute path under `System32`, never through `PATH` or the current folder.
- **Privacy (D-07, section 11).** A backup holds the database, which holds personal data. On disk it exists only encrypted, apart from the service's work copy inside the restricted data folder during a run, the admin-only pre-upgrade copies and replaced files of PA-327, which are deleted after 30 days, and decrypted copies brought for a restore, which are deleted after the restore or after a day. No log line, alert text or Event Log entry holds a name, a student ID, a device key, a path inside a person's profile, or any prompt or reply.
- **Byte-exact releases (Review Focus 2).** A release manifest and an `allowed_signers` file are UTF-8 without a byte order mark and with LF line endings, and every check reads them as bytes. `.gitattributes` keeps LF for shell scripts, templates and the release fixtures, and CRLF for `.cmd` files.
- **Copy.** Messages a person reads are full sentences in plain English, with no contractions. Times are lab-local, from `lab_time_zone`. Commands that people type use PowerShell's `Stop-Service`, `Start-Service` and `Restart-Service` for the service, and `sc.exe config irl-agent start= auto` or `start= disabled` for its start type.
- **Repository text** contains no personal names, emails, home directory paths, real hostnames or internal addresses. The example student ID is `0000000` and the test person is "Person A". The service's public address is written `https://<host>`.
- **No attribution lines** in commits, files or pull requests.
- **Numbering.** Plan assumptions start at PA-301. Phase 5 adds two migrations, `0009` (Task 9) and `0010` (Task 11). Phase 4 ended with `0008`, so a release with both has schema 10.
- **Compiled programs.** An elevated or SYSTEM program loads no `.env` file or `bunfig.toml` from the folder it is started in (PA-338).
- **Test sketches (Tasks 1 and 4).** A test whose body below is `/* ... */` is specified by its name and its task's Interfaces block: the worker writes the arrange, act and assert steps that prove the name, and the reviewer checks that they do.

## Review Focus

1. **A privileged process acts on something the service account controls.** The watchdog runs as SYSTEM and `irl-setup` runs elevated. If either reads a configuration or state the service account can write, or follows a junction the service account turned its data folder into, a compromised service could choose which keys an administrator trusts, which task SYSTEM ends or which files an administrator overwrites. A person expects the service account to be the least trusted part of the workstation. Tests in Tasks 1, 3, 8 and 10.
2. **The same release checks differently on another platform.** A manifest written on a Mac must verify byte for byte on Windows, after a download by PowerShell 5.1, which re-encodes text it pipes to a program and splits unquoted arguments at spaces, and after a Git checkout that may convert line endings. Tests in Tasks 4 and 6.
3. **An interrupted install, update, backup or restore.** A dropped download, a hash mismatch on the thirtieth file, a full disk during a backup, or a closed window during a restore. The previous installation must still run, no backup file may carry a final name while incomplete, and the old database must still be in place or recoverable. Tests in Tasks 5, 9 and 10.
4. **The watchdog fights a load in progress or the service's wake, or never acts.** At boot Basalt loads for about 204 seconds, after an engine crash the service's wake reloads it in about 220 seconds, and an admin may be working on Basalt during maintenance. A restart in any of these would lose the load. A load that fails over and over must still end in a restart. Tests in Task 3, and end to end in Task 13.
5. **Calendar edges in schedules and rotation.** The nightly backup must run once per lab day across a daylight saving change, the weekly copies must follow ISO weeks across a year end (2026-12-28 to 2027-01-03 is week 53 of 2026), and log files must be dated by the lab's day. Tests in Tasks 1 and 9.
6. **A restore or a rollback reopens access that was ended.** A copy of the database brings back the managers' dashboard links and browser sessions, and viewers, accounts and devices that were removed after it was made. A person expects a removed manager to stay out. The restore ends every link and session, and the runbook checks the rest (PA-333). Tests in Tasks 10 and 13.

## Owner Decisions Recorded

- **Build order, 2026-12-20.** The owner instructed that Phase 5 be built once Phase 4 is built, before Phase 4's acceptance run and merge. This decides the order of work only. Phase 4's acceptance run and its merge stay with the owner, and both come before Phase 5's own acceptance run.

When this plan was written, the owner had reviewed none of its assumptions. D-46 accepts them as Proposed defaults, and the owner has since changed some (`docs/plans/review-fixes.md`, "Owner decisions"). The owner was asked to review PA-301 to PA-341, the items under "Open for the owner" in Gaps and Contradictions, and the Owner Prerequisites below.

## Prerequisites

| Item | State on 2026-12-20 |
|---|---|
| Phase 3 | Built, merged into main in `81f5cae`, and accepted on 2026-12-16 except Part 10 of its runbook (the check from a second laptop), which is still open. |
| Phase 4 | Built on this branch's base, `1d0e867`. Its acceptance run (`docs/runbooks/phase-4-acceptance.md`) has not been done and it is not merged. Both are with the owner. |
| Phase 3 and 4 names | Checked against `1d0e867` (PA-331). No mechanism is missing. The table below lists what differs from this plan's first version. |
| Basalt | 0.7.2 on the workstation, started by its scheduled task at boot (V-02 passed), with the F-1 wake working (Phase 2 acceptance). |

| First version | In the code | Matters to tasks |
|---|---|---|
| The plugin re-exports a shared `parseServiceUrl` | The first build kept `parseServiceUrl` in the plugin. It is in `shared/src/service-url.ts` since PA-460 (`docs/plans/review-fixes.md`), and every part imports it from `shared` | 1, 5, 6 |
| `.gitattributes` is created | It exists with one rule, for `client/launcher/irl` | 4 |
| The VS Code extension is copied to the extensions folder | It is installed as a VSIX file through `code --install-extension` | 5, 7 |
| `irl` only sets folders and runs OpenCode | It also records and clears twelve variables, asks before repository plugins run, names the terminal for `irl run`, and omits `--standalone` for some subcommands | 5 |
| The client home can hold new entries | Setup refuses a home with an entry it does not know, and lays the plugin out without a version folder | 5 |
| Operation handlers in `plugin/src/server/ops.ts` | `plugin/src/server/setup.ts`. A change carries the `user_id` of the signed-in admin | 9, 12 |
| Audit actions are one list | Each action also needs a sentence and a group in `plugin/src/view/audit.ts`, and a test requires both | 9, 10, 11 |
| Screens are 80 columns wide and print their key hints as text | Text is 75 columns wide, and the keys of an admin screen are declared as actions with a label | 9, 12 |
| One frame draws every admin screen | The Projects screen has its own frame | 12 |
| The disk reading can be shared | It is private to `service/src/stats/system.ts` | 11 |
| `irl-setup` checks elevation for each command | It checks before it reads the command | 10 |

## Owner Prerequisites

These are out of scope. This plan decides none of them. Each blocks the step named.

| Item | Open question or check | Blocks |
|---|---|---|
| The network path from makerspace Wi-Fi to the workstation | V-01, Q-01, Q-15 | Staff use. Until it exists, laptops reach the service through the loopback port forward of the Phase 3 runbook (PA-86). |
| The hostname and the certificate | Q-04, V-09, Q-05 | `public_url` with `https`, and the System screen's certificate line, which stays "not set up yet". The reverse proxy that holds the certificate must pass `Host` on unchanged, and must log neither paths nor `Referer` headers under `/dashboard/open/`, because the path holds a viewer's link (Phase 4 plan, Gaps item 19). It forwards the main listener, which also serves `/dashboard` and `/install/`, and never the health port. With a loopback `Host` the dashboard's cookie has no `Secure` attribute, so a proxy that replaced `Host` would remove it. No manager gets a link before the steps of PA-340. |
| The usage rules text | Q-18 | Staff rollout |
| Opening hours for maintenance | Q-12 | The time of the nightly backup (PA-323 proposes 3:00 AM) and the update window in the upgrade runbook |
| Owners of accounts and keys | Q-17 | The first release. Answered for the release key: the owner is its only holder (PA-461 in `docs/plans/review-fixes.md`). |
| Backup destination and key holders | Q-08 | Turning backups on (PA-322). Until then the System screen says backups are not set up. |
| Further alert channels | Q-10 | Alerts that reach admins away from the workstation (PA-329) |
| Test laptops | V-11 | The installer check on Windows and Linux, if the owner has only a Mac |
| The pilot with two or three staff | Section 19 | Rollout |
| The penetration test | V-24 | Rollout, during the pilot. Its scope gains the unauthenticated `/install/` route and the managers' dashboard (Gaps item 11). |

## Scope

In scope: the Phase 5 configuration, graceful stop, the version flag and log retention (Task 1), the detailed health check (Task 2), the watchdog (Task 3), the release manifest and its signature check (Task 4), the client installer for releases and for Windows with `irl-update` (Task 5), distribution through the service with the bootstraps (Task 6), the release build and signing procedure (Task 7), the Windows service install (Task 8), nightly encrypted backups (Task 9), restore, the backup check and the drill (Task 10), alerts on the service (Task 11) and in the client (Task 12), and the end-to-end tests with the upgrade and acceptance runbooks (Task 13).

Out of scope: everything under Owner Prerequisites, the reverse proxy and its V-15 repeat (they follow the network path, and Owner Prerequisites says what the proxy must do for the managers' dashboard), the DNS mismatch alert of section 13.5 (it needs the hostname), certificate expiry (it needs the certificate), a code-signing certificate for Windows and macOS (Gaps item 6), and restarting a hung control service (PA-311).

## Design

### Workstation layout and accounts (PA-301 to PA-303)

The control service runs as the Windows virtual account `NT SERVICE\irl-agent`, which exists only while the service `irl-agent` is installed, has no password, and cannot log on interactively. Binaries are compiled with `bun build --compile`, so the workstation needs no Bun installation for the service. Each release is kept whole in its own folder, so the previous build stays for rollback (section 13.4).

| Path (example) | Holds | Service account | Others |
|---|---|---|---|
| `C:\Program Files\IRL Agent\releases\<version>\` | The whole signed release, with `service\irl-service.exe`, `irl-setup.exe`, `irl-watchdog.exe`, `age.exe` and `winsw.exe` | Read and execute | Administrators and SYSTEM write, as Program Files grants |
| `C:\Program Files\IRL Agent\winsw\` | `irl-agent.exe` (WinSW) and `irl-agent.xml` | Read and execute | As above |
| `C:\ProgramData\irl-agent\` | The folders below except the backup destination | None | Created by the Phase 1 runbook with the permissions of `C:\ProgramData`, which let every local account create folders in it. Those permissions let no other account rename, delete or take over the folder, and `install-release` requires this of every folder above a managed folder. |
| `C:\ProgramData\irl-agent\config\` | `service.config.json`, `allowed_signers`, `folders.json` | Read | Administrators and SYSTEM only, created by the workstation runbook, closed to everyone else from the first moment |
| `admin_dir` | `watchdog\` (state, log and task file), `pre-upgrade\`, `replaced-<stamp>\`, `restore\` | None | Administrators and SYSTEM only |
| `data_dir` | `irl.db` and its WAL, `backup-work\` | Modify | Administrators and SYSTEM only |
| `secrets_dir` | `student-id-key`, `engine-api-key` | Read | Administrators and SYSTEM only |
| `logs_dir` | WinSW's daily output files | Modify | Administrators and SYSTEM only |
| `install_dir` | The published client files and the bootstraps | Read | Administrators and SYSTEM only |
| `backup.destination_dir` | Encrypted backups | Modify | Chosen with Q-08 |

The service account can modify `data_dir`, so it could empty the folder and turn it into a junction to another folder, and a later elevated command acting on `data_dir` would then act on that folder. Three rules close this:

1. `irl-setup install-release` changes permissions on an existing folder only before the service account has ever run, and otherwise only on a folder it has just created. It keeps a record, `folders.json` beside the configuration, of the folders it has set up and of whether the service has ever been started. A folder it creates is admin-only from the moment it exists, because an account that opens it before it is closed could keep the right to turn it into a junction. On the first install, `data_dir`, `secrets_dir` and the configuration folder already exist, made by the runbooks with restricted permissions, and every other managed folder must not exist yet. A later run refuses an existing managed folder that the record does not list, because another account may have created it.
2. Before any elevated or SYSTEM action on a managed folder or a name inside it, the command refuses when that path, or any folder above it, is a reparse point. The watchdog lists only folders whose `lstat` is a directory and not a link.
3. Elevated and SYSTEM commands move, copy and delete regular files with a single link only, create the files they write exclusively, and remove a folder only once it is empty.

Before it acts on a folder, `install-release` also checks that the folder's owner is Administrators, SYSTEM or the person running the command, which refuses a folder the service account or another local account created. The folders above it must belong to one of these or to TrustedInstaller, and must give no other account the right to delete them, to delete what lies in them, to change their permissions or to take ownership, because such an account could put another folder in the place of the managed one. The right to delete is ignored on the root of a drive, which nobody can delete. This accepts `C:\ProgramData`. It refuses a path such as `D:\irl-agent\config`, because every signed-in account can normally rename a folder below the root of a second drive. On a folder that was set up before, the service account must have exactly the rights of the setting, so a folder that changed its role is refused. When it sets permissions, it sets the owner to Administrators, removes inherited entries, grants Administrators and SYSTEM full control by SID, and then adds the service account's entry. The service account cannot change the permissions or the owner of the managed folders. It owns what it creates inside them, so no elevated command changes permissions inside a managed folder after the service account has run.

The configuration moves out of `data_dir`, where Phase 1 put it, because the service account can modify `data_dir` and the watchdog, which runs as SYSTEM, reads the configuration.

### Service lifecycle (PA-302, PA-304, PA-305)

WinSW starts `irl-service.exe --config <path>` at boot, restarts it 10, 30 and 60 seconds after successive failures, resets the failure count after an hour, and on stop sends Ctrl+C and waits 15 seconds before it kills the process. Between a crash and its restart the service reads as stopped, so `install-release` and `restore` set the service's start type to disabled before they change anything, which stops the service manager from starting it again. `install-release` sets it back to automatic when it starts the new release. `restore` leaves it disabled and says how to enable it, so a rollback can install the older release before anything starts. WinSW creates the service with the manual start type, so a first install that stops early never starts at boot. The service handles SIGINT, SIGTERM and SIGBREAK by running `stop()` once, which writes the graceful final heartbeat, then logging `service.stopped` and exiting 0. The Phase 2 runbook's note that Ctrl+C ends the service at once no longer holds. The next start still records the time from the final heartbeat to the start as a service outage, as Phase 2 does for every restart.

WinSW writes the service's output to one file per day, `irl-agent_yyyyMMdd.out.log` and `.err.log`. WinSW deletes nothing by age, so the service deletes files of that pattern older than 14 days in its daily retention run (section 13.2). The watchdog deletes its own log files the same way.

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
| `engine` is null | Nothing, and every count is kept. After a start the service has not probed Basalt yet. |
| `engine` is `loaded` | Nothing. Every count is reset. This alone counts as recovered: for about 10 seconds after a start, `model` is `available` even if Basalt is down, so the watchdog does not use `model`. |
| `maintenance` is true | Nothing. Every count is reset, so the watchdog tries again after maintenance. |
| Windows has been up less than 10 minutes | Nothing. The boot load took about 204 seconds (V-02). |
| The watchdog restarted Basalt less than 10 minutes ago | Nothing. A reload took about 220 seconds (F-1). |
| The watchdog has given up | Nothing, until the engine is loaded again or maintenance starts. |
| The model has been down for 20 minutes of the watchdog's own observation, whatever the engine reports | Restart. This ends a load that fails and starts again, which resets the two rules below. |
| `engine` is `loading` | Nothing, until it has been loading for 15 minutes, then restart. |
| `engine` is `unloaded` or `unreachable` | Restart once it has been so for 60 seconds across runs (section 13.1). After an engine crash the service's wake turns `unloaded` into `loading` within seconds, so this fires only when the wake did not work or Basalt's server hangs or fails. |

After 3 restarts in a row that have not brought the model back, the watchdog gives up until the engine is loaded again or maintenance starts. It logs `watchdog.gave_up` and writes it to the Event Log once, and the service's `model_down` alert (Task 11) tells the admins.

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
  client/vscode/...                the built files of the VS Code extension, for its VSIX
  client/bootstrap/install.sh.template, install.ps1.template
  service/irl-service.exe, irl-setup.exe, irl-watchdog.exe, winsw.exe, age.exe
```

```
irl-release 1
version 0.5.0
commit 0123456789abcdef0123456789abcdef01234567
opencode 2.5.1
schema 10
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
  release.txt                      the manifest of the current release, whose rename alone makes it current
  releases/<version>/...           client/, trust/ and release.txt.sig of the current and the previous release
```

Staff run one line, as Anthropic's own installer does:

```
curl -fsSL https://<host>/install/install.sh | sh
irm https://<host>/install/install.ps1 | iex
```

The bootstrap checks that OpenSSH is 8.1 or later, prints the fingerprints of the keys it trusts, downloads the manifest and the signature from the folder of the version that the manifest names, verifies them with `ssh-keygen`, downloads the platform's installer, checks its SHA-256 against the manifest, and runs it. Each answer tells the browser not to guess its type, because `/install/` shares its origin with the managers' dashboard (PA-335). The installer is Phase 3's setup with a second file source: it reads every client file from `releases/<version>/` and checks each against the manifest, downloads the pinned OpenCode from GitHub checked against `client/pin.json` as Phase 3 does, lays the client out under `IRL_HOME`, keeps the release's trusted keys in `IRL_HOME/trust/allowed_signers`, and copies itself to `IRL_HOME/bin/irl-update`.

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

1. Removes any leftover `data_dir/backup-work/` and `irl-backup-*.partial` and `irl-keys-*.partial` files in the destination, stores the key id (step 4) as the database's `PRAGMA application_id`, then writes `VACUUM INTO 'data_dir/backup-work/irl.db'`.
2. Opens the copy read-only and checks `PRAGMA integrity_check`, which also compares the indexes with their tables, and the schema version.
3. Reads the copy into memory, deletes `backup-work/`, and runs `age -e -r <recipient>... -o <destination>/irl-backup-YYYY-MM-DD-HHMM-<key id>.db.age.partial` with the copy on its standard input, so that no plain file exists while age runs. It checks that the output starts with a whole age header and has the exact size that its content gives, and ends an encryption that takes longer than 4 minutes.
4. Writes `irl-keys-<key id>.age`, the student ID key encrypted the same way, so a restore on a new machine can still match student IDs. The key id is the first 8 hexadecimal digits of the SHA-256 of the key, so a machine with another key never replaces the file. Each backup names its key file by the id in its own name and holds the same id inside the database, which survives the loss of the machine and a new file name. Both files lose `.partial` only after both are complete.
5. Applies rotation to the files of its own name pattern, and records the run in `backup_runs`.

The work copy and any `.partial` file are deleted on every way out of a run, failures included.

The workstation holds only public keys, so it cannot read its own backups (section 11.6). The key holders create their keys with age 1.4.0's default, which is post-quantum, and decrypt on their own machines with age 1.3.0 or later. A decrypted copy is brought to the workstation into `admin_dir\restore\`, checked with `irl-setup verify-backup`, and put in place with `irl-setup restore` while the service is stopped. The restore keeps the copy's schema, and the service migrates it at its next start. It also ends every dashboard link and browser session in the copy and keeps the viewers, because a copy would otherwise bring back access that was used up or removed (PA-333). A restore on the installed service leaves the service disabled, so a rollback can install the older release before anything starts. A successful restore deletes the decrypted files it was given from `restore\`, and the watchdog deletes any left there after a day. `irl-setup install-release` also keeps a plain copy of the database in `admin_dir\pre-upgrade\` before an upgrade, which a rollback restores without a key holder.

### Alerts (PA-328 to PA-330)

The service evaluates four conditions each minute. An alert is a row raised when its condition starts and cleared when it ends, with at most one open alert of each kind.

| Kind | Raised when | Cleared when |
|---|---|---|
| `model_down` | The model has been unavailable for 10 minutes outside maintenance | The model is available, or maintenance starts |
| `backup` | Backups are configured and the newest run failed, or no run has succeeded for 36 hours, counted from the service's start when none ever has | A run succeeds |
| `disk_full` | The data folder's disk is at least 80 percent used (Phase 4's `DISK_WARN_USED_PCT`) | It is below 78 percent |
| `enroll_failures` | An `enroll_rate_limited` security event was recorded in the last 24 hours (sections 5.6 and 13.5) | No such event in the last 24 hours |

Each raise and clear goes to every channel. The first two channels need no outside service: the log (`alert.raised`, `alert.cleared`) and, on Windows, the Event Log through `eventcreate`. Admins see unread alerts in the status line, in a banner on the `/admin` menu and the admin screens except System, and in a list on the System screen, where they mark them read. Further channels wait for Q-10 and implement the same interface.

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

`checkFolders(c: ServiceConfig, configPath: string, p: typeof path)` holds the folder rule, with `p` set to `path.win32` on Windows so the rule is tested on every CI system, as `isInside` in `service/src/cli/setup.ts` is. The managed folders `admin_dir`, `data_dir`, `secrets_dir`, `logs_dir`, `install_dir` and `backup.destination_dir` that are set are all different, none lies inside another, and paths that differ only in case are the same folder on Windows. While `admin_dir` is set, which marks the Phase 5 layout, the configuration file's folder also lies inside none of the managed folders, and every managed path must be a plain absolute Windows path (no trailing dot, space or slash, no short name, no `\\?\`). A configuration inside `data_dir`, where Phase 1 put it, is then refused with the sentence `Move the configuration out of the data folder first: Move-Item "<path>" "<config folder>"`, with the paths filled in. Without `admin_dir`, the Phase 1 layout and the existing test fixtures keep working. The `backup` section needs both `destination_dir` and `recipients`, or is left out. The engine port for the watchdog is the port of `engine.base_url`, whose host must be `127.0.0.1` while the `watchdog` section is set, because the watchdog reads only IPv4 listeners.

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
- Create: `service/src/ops/logs.ts`
- Modify: `service/src/main.ts`, `service/src/config.ts`, `service/src/records/retention.ts`, `service/config.example.json`
- Test: `service/test/ops/logs.test.ts`, `service/test/main-signals.test.ts`, `service/test/config.test.ts`

**Interfaces:**
- Consumes: `startService`, `stop()`, `scheduleRetention`, `createLogger`, `Clock`, `lab_time_zone`, Phase 3's `parseServiceUrl`.
- Produces:
  - Every key of the Configuration added table, with its rules, in `ServiceConfig`, and `checkFolders`, called by `loadConfig` with the platform's path module.
  - `parseServiceUrl` is in `shared/src/service-url.ts` (PA-460, `docs/plans/review-fixes.md`), and every part imports it from `shared`.
  - `LOG_RETENTION_DAYS = 14`.
  - `logFilesToDelete(names: readonly string[], today: string, keepDays = LOG_RETENTION_DAYS): string[]`. `today` is `YYYY-MM-DD`. Only names matching `^irl-agent_(\d{8})\.(out|err)\.log$` or `^watchdog\.(\d{8})\.log$` are candidates, and one is returned when its date is earlier than `today` minus `keepDays` days.
  - `pruneLogs(ctx: ServiceContext, fs?: { list(dir: string): string[]; remove(path: string): void }): number`, a no-op without `logs_dir`. It logs `logs.pruned { count }` when it deletes any and `logs.prune_failed { error_name }` on an error, and is called by the daily retention schedule after `runRetention`.
  - `installSignalHandlers(proc: { on(signal: string, fn: () => void): void }, stop: () => void, exit: (code: number) => void, log: Logger): void` for `SIGINT`, `SIGTERM` and `SIGBREAK`. The first signal logs `service.stopping { signal }`, calls `stop`, logs `service.stopped`, and calls `exit(0)`. Later signals do nothing.
  - `service/config.example.json` leaves out `admin_dir`, `logs_dir`, `install_dir` and `watchdog`. The workstation runbook of Task 8 documents them.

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
  /* today "2026-12-12": irl-agent_20261127.out.log and .err.log deleted, irl-agent_20261128.out.log and
     irl-agent_20261212.err.log kept, watchdog.20261127.log deleted */
});
test("files that do not match the WinSW or watchdog pattern are never deleted", () => {
  /* irl-agent.wrapper.log, notes.txt, irl-agent_2026112.out.log, irl-agent_20261101.out.log.bak */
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

- [ ] **Step 3: Run the tests to verify they fail.** Run: `bun test service/test/config.test.ts service/test/ops/logs.test.ts service/test/main-signals.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement** the configuration, the functions, and their wiring in `main.ts`'s `import.meta.main` block and in the retention schedule.

- [ ] **Step 5: Run the tests to verify they pass.** Same command, then `bun test plugin/test/core` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add the Phase 5 configuration, stop cleanly on signals and delete old logs`.

### Task 2: Detailed health check

**Goal.** The service reports the model monitor's state on a loopback port of its own, so that the watchdog, the paused timers and the wake all read one source.

**Behaviour**
- `GET /health/detail` is served only on `127.0.0.1:<listen.health_port>`, with the answer of the Design section, checked by a strict schema in the service. Every other path on that port answers 404, and the main listener answers 404 for this path. A failing database answers 503 `{ "status": "down" }`.
- The probe of Basalt's model list tells `loaded`, `loading`, `unloaded` and `unreachable` apart. A network error, a timeout, an answer outside 2xx or an answer that is not a model list is `unreachable`. A list without the model, or with an unknown state, is `unloaded`. An entry without a state is `loaded`, as today. Only `loaded` makes the model available.
- The check reports the last probe of the monitor and never sends one of its own. `engine` is null before the first probe.
- `maintenance` is maintenance mode or a block in force, computed by the same function that stops the wake. Phase 4's `health.maintenance` on the System screen is the mode alone and stays as it is.
- `started_at` is the time telemetry already holds. `startService` also returns the bound health port, and `stop()` closes the second listener.

**Must have a test:** each engine state, no extra probe caused by a request, maintenance and a block both stopping the wake and showing as `maintenance`, 404 on the main listener, 503 on a failing database, and the loopback binding.

**Contracts:** the answer's schema and the list of engine states (Tasks 3 and 8), and the function that says whether maintenance or a block is in force (Task 11).

**Done:** test configurations that start the service use health port 0, and the existing monitor and wake tests pass.

Commit: `feat(service): add the detailed health check on a loopback port`.

### Task 3: Watchdog

**Goal.** A one-shot program, run by Task Scheduler as SYSTEM, that restarts Basalt by the Design section's table and does nothing in any other case.

**Behaviour**
- The decision is a pure function of the saved state, the health answer, the time and the Windows uptime. It follows the Design table exactly, first match wins. Maintenance resets everything except the time of the last restart. The 20 minutes count only outside maintenance and the two 10-minute graces, and a restart clears the down and loading times. Only the time between two runs in a row that both saw the engine's state is counted. Before a restart or giving up, the run waits 10 seconds, reads the health again and decides again from the same saved state, because `engine` is a single probe that a healthy engine can be slow to answer.
- The health answer is read with a 5-second limit and no redirects, and parsed with Task 2's schema. Anything else counts as a service that does not answer.
- The restart follows the Design section's order. A command that finds nothing to stop does not fail it. A port that is still held after 30 seconds stops it before the task is started. Listeners are recognised in the `netstat` output by the local address `127.0.0.1` or `0.0.0.0`, the exact port and the foreign address `0.0.0.0:0`, never by the state column, which Windows translates.
- One JSON line is logged per transition or action, not per run, to `watchdog.yyyyMMdd.log` in `admin_dir\watchdog\`. The Event Log receives ID 300 for a restart, 301 for giving up and 302 for a failed restart, with the source `IRL Agent`.
- A state file that is missing or malformed starts fresh. State is written to a temporary name and renamed.
- The scheduled task `IRL Agent watchdog` runs as SYSTEM (`S-1-5-18`) at boot and every minute, one instance at a time, for at most 5 minutes, also on batteries. Its XML file is UTF-16 LE with a byte order mark and lies in `admin_dir\watchdog\`.
- Housekeeping deletes the watchdog's own logs older than 14 days, pre-upgrade copies and `replaced-<stamp>` folders older than 30 days by the stamp in their name, and files in `admin_dir\restore\` whose creation and modification times are both more than a day old, because a copied file keeps its modification time.

**Safety rules**
- It exits with code 2 and writes nothing when the configuration is refused, which covers a configuration in a folder the service account can write, or when `watchdog` or `admin_dir` is not set.
- Every Windows program is run by its absolute `System32` path, through the injected command runner, with an argument list and never a shell.
- Housekeeping lists only real folders, never a link or a junction. It deletes regular files with a single link, removes a folder only once it is empty, never deletes recursively, and leaves every name it does not recognise.

**Must have a test:** every row of the Design table, a load at boot and after a crash left alone, a load that fails again and again restarted after 20 minutes, giving up after 3 restarts and recovering, the exact restart commands in order, a German state column, a held port, the refused configuration, a link left alone with its target untouched, and the task file's encoding and escaping.

**Contracts:** the command runner `Run` in `shared/src/run.ts` (Task 4 provides it and this task reuses it. An argument list, optional standard input, extra environment variables added to the process's own, and status 127 for a program that cannot be started), the `System32` path helper, the UTC name stamp `YYYYMMDDTHHMMSSZ` with its parser, the pre-upgrade copy's name `irl-<from>-to-<to>-<stamp>.db` with `none` for a first install, the Event Log writer, and the function that installs the task. Tasks 8, 10 and 11 use them.

**Done:** the decision, the restart and the housekeeping are tested on every CI system through fakes.

Commit: `feat(service): add the watchdog that restarts Basalt`.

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

**Goal.** The setup of Phase 3 also installs from a signed release, on Windows too, and `irl-update` keeps an installation current without trusting the server.

**Behaviour**
- Setup reads its client files from one of two sources: the repository, as today, or a release served by the service. A release file is refused when its SHA-256 differs from the verified manifest. Redirects are refused.
- The layout is the Design section's. The current and the previous OpenCode and plugin versions are kept, and older ones that the installer wrote are removed. Every file is written to a temporary name and renamed. The configuration, the launcher and `install.json` come last, so an install that stops early leaves the previous one working.
- **Install mode** (started by the bootstrap or by an update, with the service address, the manifest and its signature) verifies the manifest with `trust/allowed_signers` of the installation if it exists, and otherwise with the keys compiled into the installer. It refuses a manifest that does not match the installer's own pin, and a version older than the installed one. The trust file is replaced by the release's own only after that check. Copying the installer to `bin/irl-update` is the last step. On Windows a running `irl-update.exe` is renamed first and the old file deleted by the next run.
- **Update mode** (`irl-update`) reads `install.json`, downloads the current manifest, and verifies it with the installed trust file only. `--service <url>` uses and saves a new address, also when the version is equal. It then runs the new release's checked installer attached to the terminal and passes its exit code on. That run asks nothing and keeps the earlier VS Code choice. An equal version prints `IRL Agent {v} is up to date.` and an older one `The lab's release {v} is older than this installation ({w}). Nothing was changed.` with exit code 1. Without `install.json` it prints `This installation was made from the repository. Update it with the setup script.` with exit code 1.
- **`irl-update --previous`** switches the launcher, the configuration and `install.json` back to the kept version without the network, and prints `IRL Agent is back on {version}. Run irl-update to return to the newest release.` With nothing kept it prints `No earlier version is kept on this computer.` and exits with code 1.
- An installation made by the setup script of Phase 3 or 4 is taken over in place (PA-337). Its device key, data, state, cache, `cli.json` and `opencode.json` stay. Its unversioned plugin files are removed only after the switch to the versioned folder. Setup's list of expected entries in the home gains the new names.
- The launcher names the OpenCode version by a placeholder that the installer fills in.

**Windows**
- `irl.cmd` does everything that `client/launcher/irl` does today: the client's own folders, the recorded and cleared variables, the question before repository plugins run, the terminal for `irl run`, and the subcommands that do not take `--standalone`. Arguments with spaces and the exit code pass through. Replacing the file while it runs does not change the running launcher.
- `cmd` cannot hold an empty variable, so a recorded variable that is missing must read as "the person had none" in the plugin's shell hook, or the client's own folders would leak into shell commands. The same applies to the empty `IRL_RUN_TTY` of a run without a terminal: a paused request must still end that run (PA-336).
- `bin` is added to the user `PATH` once, through PowerShell, with the folder passed in an environment variable and never in the command text. Existing `%VAR%` entries are kept unexpanded and other programs are told of the change.
- OpenCode's archive is unpacked with a tool that Windows includes. The VS Code copy is installed as on the other systems, as a VSIX file through `code`. The D-57 offer runs `powershell.exe -NoProfile -Command "irm https://claude.ai/install.ps1 | iex"` only after a `y`.

**Copy a person reads:** the status line row `IRL · update needed · run irl-update`, the dialog `Run irl-update in a terminal to update. The lab's model is paused until then.` and the toast `IRL Agent {version} is available. Run irl-update to update.`

**Must have a test:** a full install from a signed release, a changed file that stops an update while the previous version still runs, an untrusted key refused before anything is downloaded, a server that offers its own keys refused by `irl-update`, the replacement of one of two keys (also for a laptop that skipped the replacing release), an older release refused, a failed new installer that leaves `irl-update` in place, `--previous` without a request, the take-over of a setup-script installation, data, state, cache and device key unchanged by an update, the Windows layout through an injected platform, and `irl.cmd` on Windows CI with a fake `opencode.exe`. Tests use temporary homes only.

**Contracts:** the bootstrap starts the installer with `--service <url> --manifest <path> --signature <path>` (Task 6), the served path is `/install/releases/<version>/<manifest path>` (Task 6), and the compiled entry point embeds `client/pin.json` and `release/allowed_signers` (Task 7).

**Done:** the repository setup still works on macOS and Linux, and the existing launcher and setup tests pass with the new layout.

Commit: `feat(client): install signed releases on every platform and update with irl-update`.

### Task 6: Distribution through the service and the bootstraps

**Goal.** The service serves the current signed client release, and one line per operating system installs it.

**Behaviour**
- `GET /install/<path>` needs no device key. It serves a regular file that lies inside `install_dir` after links are resolved. An unsafe path by Task 4's rule, a folder, a missing file, a link out of the folder or an unset `install_dir` answers 404 without detail. Text files are sent as `text/plain; charset=utf-8` and all others as `application/octet-stream`, each with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (PA-335). The log keeps the route only, as the service does today.
- Publishing copies the `client/` and `trust/` files of a verified release and its signature to their own version folder, then writes the top-level manifest, then the bootstraps. Each file is renamed into place, so a failed copy leaves the old release current, and the rename of the manifest is the only switch. Another build of the version that is already published is refused. The previous release stays and older ones are removed.
- The bootstraps carry `public_url`, the normalized trusted keys and their fingerprints. Rendering refuses an address that holds a quote, a backtick, `$`, `\` or white space, or that `parseServiceUrl` refuses, and a signer file that Task 4's parser refuses.
- Both bootstraps check for OpenSSH 8.1 or later, print `Release keys: {fingerprints}.`, download and verify the manifest, download the installer for this platform, compare its SHA-256 with the manifest, and only then run it. They work in a temporary folder that is removed at the end.
- `install.sh` is POSIX `sh`. The installer's standard input is the terminal when one can be opened, because `curl | sh` uses standard input for the script, and it also runs without a terminal.
- `install.ps1` runs in Windows PowerShell 5.1 inside the person's own session, so it leaves no variables or preferences behind and throws in place of exiting. It writes the keys without a byte order mark and with LF line endings, hands the manifest to `ssh-keygen` as a file and never through a pipe, and quotes every path.
- **The managers' dashboard behind https** (PA-334). The press that uses up a link is checked against cross-site requests by comparing origins. Behind the reverse proxy the service sees plain HTTP, so that comparison fails for a browser that does not send `Sec-Fetch-Site`. The check therefore also accepts the origin of `public_url` when it is set. Every other origin stays refused. `Secure` on the cookie already follows the `Host` header and does not change.

**Copy a person reads:** `IRL Agent has no build for {os} {arch}.`, `This computer's OpenSSH is older than 8.1, which the release signature needs. Update OpenSSH and run this again.`, `The release signature did not verify. Nothing was installed.` and `The installer did not match the signed release. Nothing was installed.`

**Runbook:** `docs/runbooks/client-install.md`, for staff. It gives the two one-liners with `<host>`, the comparison of the fingerprints with those the admins publish, what the installer asks, `irl-update` and `irl-update --previous`, what to do on a signature or checksum failure (stop and tell an admin), and how to remove IRL Agent. It states the rule that an installed client is updated only with `irl-update` and never by running the one-liner again (PA-318), and gives `irl-update --service <new address>` for a changed address (PA-341).

**Must have a test:** serving without a key, each refused path (encoded dots, backslash, double slash, folder, link out), a failed publish, metacharacters in the address, a bad signature and a changed installer that run nothing (both bootstraps, against a local test service), a manifest verified byte for byte from a folder whose path has a space, a PowerShell session that survives a failure, and the dashboard press from the origin of `public_url` accepted and from another origin refused.

**Contracts:** the publishing function (Task 8), and the two templates in `client/bootstrap/` with their placeholders (Task 7).

**Done:** a test release installs through each bootstrap on the CI system that has its shell.

Commit: `feat: publish the client from the service with signed bootstraps`.

### Task 7: Release build and signing procedure

**Goal.** One command builds the release folder of the Design section from a clean tag, and a runbook tells a key holder how to sign it.

**Behaviour**
- `bun run release` refuses unless the working tree is clean, the version files of Task 4 agree, the commit carries the tag `v<version>`, `release/allowed_signers` holds a key, `bun audit` passes, and the output folder for this version does not exist.
- It builds from a fresh copy of the tagged commit with its own `bun install --frozen-lockfile`, so nothing that only the person's working folder holds can enter a release.
- It compiles the installer for the six platforms of `client/pin.json`, and the service, setup and watchdog for Windows x64. It adds the plugin build, the launchers, the configuration files, the built files that the VS Code extension's VSIX needs, the bootstrap templates and the normalized trust file.
- It downloads WinSW and age, compares each with its pin, and takes `age.exe` from the archive. It then writes the manifest with the commit, the OpenCode version and the number of migrations, and prints the signing and checking commands. It never signs.
- `release/pins.json` holds the version, the address and the SHA-256 of both tools:

| Tool | Address | SHA-256 |
|---|---|---|
| WinSW 2.12.0 | `https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe` | null until the runbook's first run records it, because GitHub publishes none |
| age 1.4.0, member `age/age.exe` | `https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-windows-amd64.zip` | `127128b0b996b289f83515cf623665c720260cbfbb3546fbf5954e5f50b7b45f` |

- A pin without a SHA-256 stops the build: `Record the SHA-256 of WinSW.NET461.exe 2.12.0 in release/pins.json, as docs/runbooks/release.md describes.`
- The compiled programs do not load a `.env` file or a `bunfig.toml` from the folder they are started in, because setup runs elevated and the watchdog runs as SYSTEM (PA-338). Code that finds repository files from its own path, as `irl-setup` does, must also work in a compiled program, where that path is virtual.

**Safety rules:** tests make keys and tags only in temporary repositories. No real key, no tag in this repository and no published release. `release` becomes a workspace without a new dependency.

**Runbook:** `docs/runbooks/release.md`, for a key holder on their own machine and never on the workstation or a shared machine. It covers creating an `ssh-ed25519` key with a passphrase and adding its public line by a reviewed commit, recording a pin from the official release page, the release steps (version files and `bun.lock`, commit, install with a frozen lockfile, typecheck, tests, tag, build, sign, push the tag), checking a release on another machine, copying it to the workstation, and replacing a key. A replacing release is signed by the key that stays, and so is every later one until `client.min_version` is at or above the replacing release.

**First step:** check that Bun 1.4.5 builds each of the seven targets, with the options that switch off the loading of `.env` and `bunfig.toml`. A target that fails is left out and recorded in Gaps item 21. Without a network, this check moves to the runbook's first run.

**Must have a test:** each refusal, a download that differs from its pin, a manifest that lists every file and nothing else, the schema number, and no signing call.

**Done:** the build runs end to end with a fake compiler and a fake download, and CI's typecheck covers the new workspace.

Commit: `feat(release): build release folders from tagged commits`.

### Task 8: Windows service install

**Goal.** `irl-setup install-release --config <path> --release-dir <dir> [--allow-older]`, run elevated, installs, upgrades or rolls back the service with the accounts, folders and permissions of the Design section.

**Order.** It stops at the first failure with a sentence and exit code 1.
1. Load the configuration. Refuse one without `admin_dir`, `release.allowed_signers_file`, `logs_dir`, `install_dir`, `public_url` or `watchdog`, an engine key file outside `secrets_dir`, and an install root (`C:\Program Files\IRL Agent`) that overlaps a managed folder or the configuration folder.
2. Read the installed state. A service that is installed while `folders.json` is missing is refused.
3. Copy the release to `releases\<version>.partial\`, check the copy's signature with the configured trust file and every file with the manifest, and only then rename it. A failure removes the partial folder, so a folder under `releases\` has always passed the signature check. A release that already lies there has only its files checked, which lets a rollback use a release signed by a key that has since been replaced.
4. Refuse an older release without `--allow-older`, before the service is touched.
5. Set the start type to disabled, then stop the service and wait up to 30 seconds. Pending states are waited out. On Windows, Bun reports only the low byte of an exit status, so `sc.exe`'s 1060, 1061, 1062 and 1052 arrive as 36, 37, 38 and 28, and the fakes return the low bytes too. From here until step 12, a failure says how to enable and start the installed release again.
6. Refuse while another process still answers on the service's port.
7. Set up the folders by the rules of the Design section, and write the record.
8. With `--allow-older`, refuse while the database's schema is above the release's: `The database is newer than this release. Restore the pre-upgrade copy first: {path}`. With this flag, every failure before the switch says to run the same command again and not to start the service before that, because the newer release would migrate a restored copy again.
9. Copy the database to `admin_dir\pre-upgrade\` with `VACUUM INTO`, unless the version does not change and the release does not migrate it.
10. Write the WinSW files. Install the service when it is missing, with the manual start type. On every run set its account to `NT SERVICE\irl-agent`, still disabled. The account got its rights in step 7, by the SID that Windows derives from the service's name, so that each folder is either complete or not yet recorded as complete when a run is cut short.
11. Adopt the release's trust file, only for a first install or a release newer than every one whose file was adopted. Register the Event Log source (ID 1) and install the watchdog task.
12. Check that Windows reports the right account, record that the service has been started, set the start type to automatic and start it. Wait up to 60 seconds for `/health/detail` to answer with a `started_at` after this start. Otherwise print the way back, which is the rollback of `upgrades.md`, or on a first install the runbook section "Going back to the foreground service".
13. Publish the client, unless a newer release is published. Then remove releases other than this one and the last one that came up before it.

**Safety rules**
- Review Focus 1 and the three rules of the Design section hold for every step. The owner of a folder must be Administrators, SYSTEM or the person who runs the command. Links and junctions are refused at the folder and above it, before anything changes.
- The owner and all permissions of a folder are replaced in one PowerShell call, which leaves no entry that somebody set before, as `icacls` would. It acts on the folder itself, and Windows passes the inherited entries on to what lies inside. The accounts are named by SID. A folder that the runbooks made is refused unless only Administrators and SYSTEM have permissions on it, so that a configuration left in a shared folder never changes that folder. Paths reach PowerShell in an environment variable, never in the command text.
- A folder this run creates is admin-only from the moment it exists. It is refused if another program made it first, or if it is not empty.
- The database is read without migrating it and without trusting its schema, because the service account may have rewritten the file.
- The service never starts while Windows reports another account for it.
- The setup commands that open the database (`init`, `create-admin`, `issue-code` and `import-roster`) refuse a link or a junction at `data_dir` on Windows before they open anything.

**WinSW configuration:** the values of PA-302, the output in `logs_dir` by day, and XML-escaped paths.

**Runbook:** `docs/runbooks/workstation-install.md`, in the form of the earlier runbooks. It covers checking a release folder by hand before anything in it runs, the one-time move from the foreground start (stop window S, create the admin-only configuration folder, keep a copy of the old configuration as `service.config.json.pre-phase-5`, move it, add the new keys (`admin_dir`, `logs_dir`, `install_dir` and `watchdog` among them, which the example configuration leaves out), create `allowed_signers`, run the command), the checks afterwards, and "Going back to the foreground service": disable and stop the service, disable the watchdog task, restore the first pre-upgrade copy, put the old configuration back, and start the Phase 4 service in window S. The restore ends every dashboard sign-in, so managers need new links after it (PA-333).

**Must have a test:** the order of stop, copy, permissions and start, a foreign owner, a junction (through a fake, and on Windows CI with a real one), an existing folder that the record does not list, no permission change on a later run, a bad signature or file that leaves no release folder, an interrupted copy, a first install that stopped halfway and is finished by the next run, the older-release refusals, a rollback after a key replacement, the trust file's update, a wrong account that prevents the start, nothing published when the service does not come up, and a second run with the same release.

**Contracts:** the read-only database opener, the folder check, the install root and its WinSW file (Tasks 9 and 10).

**Done:** every order and refusal above is proved with a fake command runner on any platform.

Commit: `feat(service): install releases as a Windows service`.

### Task 9: Nightly encrypted backups

**Goal.** Once configured, the service writes one checked and encrypted copy of the database per lab day, and the System screen says how that is going.

**Behaviour**
- A run follows the five steps of the Design section. The schedule is PA-323, the rotation PA-324. `backup_runs` (migration `0009`) keeps the newest 100 runs. A failure carries one of the four codes of the Data model. A failed rotation is logged and does not fail the run.
- Files are named `irl-backup-YYYY-MM-DD-HHMM-<key id>.db.age` in lab time. Rotation deletes only names that parse as a real date and carry the key id of this machine.
- Every call on the destination folder is asynchronous, because an unreachable network share answers late.
- One run at a time. `POST /api/admin/backup/run` (admin) waits for the run and answers its file name or error code. It answers `invalid_state` with the reason `backup_running` or `backup_not_set_up` when it cannot start, and writes the audit action `backup.requested`.
- `stop()` ends the schedule and does not leave a run using a closed database.
- The backup state of `GET /api/admin/system` becomes one of `not_set_up`, `pending`, `ok` (time and file) or `failing` (since when, the error or `overdue`, and the last success). It is `failing` after a failed newest run, or when no run has succeeded for 36 hours, counted from the service's start when none ever has.
- The database includes the managers' names and the hashes of their links and browser sessions. Nothing is left out of a backup. A restore ends the links and sessions (Task 10).

**Copy a person reads:** `Last backup: {day} {time}, {file}.`, `Last backup: none yet. The first one runs after 3:00 AM.`, `Backups are failing since {day} {time}: {reason}. Last good backup: {day} {time}.` (or `none`), and `Last backup: not set up yet.` as today. The reasons are `the database copy could not be made`, `the database copy failed its check`, `the backup folder could not be written`, `the encryption tool failed` and `no backup has run`.

**System screen:** while backups are set up, `b` (`back up now`) starts a run and shows its answer. The client's normal limit of 15 seconds for a request is too short for it, so this one call has a longer limit (PA-339). Text fits the screens' 75 columns.

**Must have a test:** two recipients and no plain copy left, the encrypted student ID key, a copy that fails its check, an encryption that stops halfway and leaves neither a final name nor a plain copy, leftovers of a crash removed, an output without the age header refused, an unreachable destination, 14 daily and 8 weekly copies, ISO weeks across 2026-12-28 to 2027-01-03, files that are not backups kept, both daylight saving changes, an hourly retry, a second request during a run, a staff device refused, and the four states in words.

**Contracts:** the backup state (Task 11) and the encrypted key file's name `irl-keys-<key id>.age`, and the key id in the database's `application_id` (Task 10).

**Done:** a new audit action also needs its sentence and its group on the Audit log screen, and a new admin operation its row in the tests that list them all.

Commit: `feat: back up the database nightly, encrypted with age`.

### Task 10: Restore, the backup check and the drill

**Goal.** `irl-setup verify-backup` checks a copy, `irl-setup restore` puts one in place safely, and a runbook covers the restore, the drill and the theft of the workstation.

**`verify-backup --from <file>`** is read-only and needs neither elevation nor a configuration, so setup's elevation check must come after the command is known. It checks that the file is SQLite, its integrity, that its schema is not newer than this release, and the audit chain. It reads the file once into memory, so it writes nothing beside it, and it refuses a file that is cut short or that has a write-ahead log or a journal with content beside it. The time is in UTC, because the command knows no time zone. It prints `Backup check: schema {n} (this release {m}), integrity ok, audit chain ok ({k} entries), {a} accounts, {d} devices, newest audit entry {day} {time} UTC.` or `Backup check failed:` and the reason.

**`restore --config <path> --from <file> [--keys <file>]`**, elevated, in this order:
1. On the installed service, recognised by its data folder whatever the path or letter case of the given configuration, refuse while the service is not stopped, without changing anything. When the service is installed but its configuration cannot be read, refuse. A configuration with another data folder, as in the drill, skips this step, but is refused when one of its folders overlaps a folder of the installed service. One with the installed data folder is refused when it names another `secrets_dir` or `admin_dir` (PA-351).
2. Refuse while the configuration's service answers on either port.
3. Refuse a link or a junction at or above the configuration's folder, `data_dir`, `secrets_dir` or `admin_dir`, one of them that another account owns, could replace or may enter (PA-351), a copy that fails the check above, and a `--keys` file that is not a readable student ID key. Refuse a key that does not belong to the backup: the key id of the `--keys` file, or of the key already in `secrets_dir` when `--keys` is not given, must equal the copy's `PRAGMA application_id` (`keyId` in `service/src/ops/backup.ts`, read as a signed 32-bit number). A copy whose `application_id` is 0 was made before the first backup and is accepted. When all of this holds, and only then, disable the installed service and check again, so that a wrong file or key does not keep a working lab from starting. A service that started in between has its start type set back to automatic, and the restore refuses.
4. Delete leftover `.restoring` files together with any `-journal`, `-wal` and `-shm` file beside them, and write the new ones exclusively inside their final folders, so that nothing is ever written through a link, no old journal is replayed into the new copy, and the files take the folder's permissions. A file that stays open in `data_dir` meanwhile keeps Windows from letting anyone turn that folder into a link. In the new copy, in memory and before it is written, delete every viewer link and every browser session where those tables exist, keep the viewers (PA-333), and append the audit action `database.restored`. This does not migrate the copy, and it leaves no WAL file beside it. The service migrates at its next start.
5. Move the old database with its `-wal`, `-shm` and `-journal` files, and the old key when `--keys` is given, to `admin_dir\replaced-<stamp>\`. Only regular files with a single link are moved, and all are checked before the first one moves, together with the service, which must still be stopped and disabled. When `admin_dir` lies on another drive they are copied, then deleted, and a copy that fails is removed. Then rename the new files into place, the key last, because the service does not start without it. A moved file keeps its permissions, so the service account, if it knows the folder's name, can still change the replaced database as it could before.
6. Delete the given files when they lie in `admin_dir\restore\`. The installed service stays disabled.

A restore that stopped halfway is finished by running it again, and no copy with live links or sessions is ever in place. It prints `Database restored. The replaced files are in {folder}. Every manager needs a new dashboard link.` For the installed service it adds `The service irl-agent is disabled. To start it, run sc.exe config irl-agent start= auto, then Start-Service irl-agent. For a rollback, run install-release first, as upgrades.md says.` It also adds `The watchdog deletes the replaced files after 30 days.` A failure says `Restore failed:` and the reason. On the installed service, one before the replaced folder is made adds `Nothing was moved. To start the service irl-agent again with the old database, run sc.exe config irl-agent start= auto, then Start-Service irl-agent.`, or, when the database or the key is missing, that the service must not be started. A later one adds `The service irl-agent stays disabled until a restore succeeds. Run the restore again.`

**Runbook:** `docs/runbooks/backup-and-restore.md`
- Key holders create an age key on their own machine (age 1.3.0 or later), keep the private key off the workstation and send the public line.
- Turning backups on: add both `backup` keys without creating the destination folder, run `install-release` again with the installed release, then press `b` on the System screen.
- Decrypting on the key holder's machine, checking and restoring on the workstation, starting the service, and deleting the decrypted copy on the key holder's machine.
- **After any restore:** the copy brings back viewers, accounts and devices that were removed after it was made, and earlier roles and settings. Start the service, and before anyone else uses it compare the Viewers, People (roles included), Devices and Settings screens with the lab's current list and values, `client.min_version` included. Remove again what does not belong, and issue each remaining manager a new link.
- The drill, before launch and once a term: restore the newest backup with its keys file into new admin-only scratch folders, with a configuration that leaves out `backup`, `install_dir`, `watchdog` and `public_url` and uses unused loopback ports, the engine's included. Check `/healthz` and an admin's device key on `GET /api/client/me`, and that a manager's earlier browser session is refused. Then delete the scratch folders and the decrypted copies, and record the result in `docs/results/`.
- Theft or loss of the workstation (section 11.7): restore on the new machine with `--keys`, then revoke every device, every one-time code and the engine's API key. `irl-setup init` leaves an existing engine key file unchanged, so the old file is removed first. Remove viewers who should no longer have access. The stolen disk holds the managers' names but only hashes of their links and sessions, and the restore has ended those on the new machine. The DNS token and the TLS key wait for Q-04.
- After a replaced machine or student ID key: rotation leaves the backups made with the earlier key (PA-324). Look in the destination for `irl-backup-*` files whose key id differs from that of the newest backup, and delete them once they are 10 weeks old. Delete `irl-keys-<key id>.age` only after the last backup with that id is gone.
- Changing `backup.recipients`: each run writes the key file again for the current recipients, while older backups stay encrypted to the earlier ones. Before the change, copy the current key file to another name that does not match `irl-keys-*.partial`, such as `irl-keys-<key id>-before-<date>.age`. After the change, press `b` and let each new holder decrypt both new files. Keep the copy until the backups made for the earlier recipients have rotated out.

**Must have a test:** a damaged database replaced and kept aside, each refusal above, the race in step 1, the drill beside a running service, a folder or a second hard link in place of a database file, a `.restoring` file that is a hard link, a stale `irl.db.restoring-journal` that does not reach the new copy, a restore finished by a second run, an older schema migrated only at the next start, links and sessions ended while the viewers stay, a copy from before the dashboard (schema below 8), the audit entry with a valid chain, `verify-backup` leaving the file unchanged, and a real junction on Windows CI.

**Done:** the new audit action has its sentence and group on the Audit log screen.

Commit: `feat(service): restore and check backups`.

### Task 11: Alerts on the service

**Goal.** The service raises and clears the four alerts of the Design table and sends each change to every channel.

**Behaviour**
- Conditions are checked at start and every minute (PA-328). At most one alert of each kind is open (migration `0010`). `disk_full` stays active between 78 and 80 percent while it is open. The model's outage start comes from the pause ledger's open `model` outage.
- The channels are the log (`alert.raised`, `alert.cleared`) and, on Windows, the Event Log with the IDs 100, 110, 120 and 130 for a raise in the order of the Design table (warning) and the ID plus one for a clear (information). A channel that fails is logged once until it works again and never stops the others.
- A raise, a clear or an acknowledgement sends a new status to the open streams. `StatusResponse.alerts` is the number of open, unread alerts for an admin and null for staff. A client reads a missing value as null, so it still works with a service that was rolled back (PA-339).
- `GET /api/admin/alerts` lists open alerts first, then those cleared in the last 30 days, at most 50. `POST /api/admin/alerts/ack` takes 1 to 50 ids, marks the open, unread ones as read by the caller, and writes `alert.acknowledged` for each.
- The daily retention run deletes alerts that were cleared more than 90 days ago. `stop()` ends the checks before the database closes.

**Copy a person reads:** `The model has been down since {time}, outside maintenance.`, `Backups are failing: {reason}.` or `No backup has succeeded since {day} {time}.`, `The disk is {p} percent full.` and `Sign-ins were paused after repeated failures, most recently at {time}.`

**Safety rule:** no alert text, log line or Event Log entry holds a name, a student ID, a path or a prompt.

**Must have a test:** the thresholds of each kind from both sides, the clear by maintenance, the disk at 80, 79, 80, 78 and 77 percent, a second alert after a clear, the newest failure's time, texts without personal data, a failing channel, the fixed Event Log IDs, the acknowledgement (admin only and audited), the retention, and the status for staff and admins.

**Contracts:** the two routes' schemas and the status field (Task 12).

**Done:** the status fixtures carry the new field, and the new audit action has its sentence and group on the Audit log screen.

Commit: `feat(service): raise alerts and send them to the log and the Event Log`.

### Task 12: Alerts in the client

**Goal.** An admin notices an unread alert anywhere in the client and can read it and mark it read.

**Behaviour**
- The status line ends with ` · 1 alert` or ` · {n} alerts` when the whole row still fits in 78 columns. Otherwise it is unchanged. The line that `irl run` prints while it waits never carries the count.
- The `/admin` menu and every admin screen except System start with `1 alert is unread. Open System (9) to read it.` or `{n} alerts are unread. Open System (9) to read them.` The Projects screen has a frame of its own and needs the banner too. The banner takes the blank row at the top, so nothing below it moves. The System screen lists the alerts itself, so it keeps that row blank, and while it is open it reads again once when the unread count rises.
- The System screen starts with the section `Alerts`: open ones as `{day} {time}  {text}`, with `(read by {name})` once read, then the 5 newest cleared ones as `{day} {time}  Cleared: {text}`, with `{n} more cleared in the last 30 days.` when there are more, or `No alerts.` Text wraps at the screens' 75 columns.
- `a` (`mark alerts read`) acknowledges the open, unread alerts shown, and reloads. An alert raised since the screen was read stays unread. A refusal is shown like any other answer of an admin screen.
- Staff see no count, no banner and no alert, and the plugin refuses the operations for them, as it does every admin operation.

**Must have a test:** the row at its width limit, both banner texts on a list screen and on Projects, staff, the order and the width of the section with 80-character names, and an alert raised between the load and the key press, which stays unread.

**Done:** the two new operations have their rows in the tests that list every admin operation.

Commit: `feat(plugin): show alerts to admins`.

### Task 13: End-to-end tests, the upgrade runbook and the Phase 5 acceptance runbook

**Goal.** Show that the parts work together, and write down how the owner upgrades and accepts them.

**End-to-end tests,** offline, with generated keys and a fake compiler, OpenCode archive and age:
1. A signed release is built, published by a test service, installed, updated with `irl-update` and refused when one byte is changed, and `--previous` returns to the earlier version.
2. A backup restores into a fresh data folder. An admin's device key still works there, and a manager's earlier dashboard session and unused link do not.
3. The watchdog and the service agree: a crash with a wake in flight never leads to a restart, a hang does, and maintenance mode prevents it.

**`docs/runbooks/upgrades.md`,** for the update window of Q-12:
- Service: check the release folder, run `install-release`, check the result. Rollback: stop the service, restore the pre-upgrade copy when the two releases have different schema numbers (PA-353), then at once `install-release --allow-older` with the previous folder under the install root, both with the previous release's `irl-setup.exe`. The service must not start between the two, because the newer release would migrate the restored copy again. Every manager needs a new dashboard link after a rollback, and the checks after a restore in `backup-and-restore.md` apply.
- Client: publish with `install-release`, set `client.recommended_version`, and once staff have updated, `client.min_version`. A bad client release is answered with `irl-update --previous` and a fixed, newer release.
- **Before the first manager gets a link** (PA-340): release 0.5.0 is installed on every laptop, then `client.min_version` is 0.5.0, the network path and https work, and `/notice` names the managers. Only then is the link issued.
- **A new `public_url`** (PA-341), such as the move from loopback to the hostname: run `install-release` again with the installed release, then each person runs `irl-update --service <new address>` once.
- The OpenCode pin (D-17, with six new checksums and the client tests), Basalt by hand with maintenance mode on and the previous release kept (section 13.4), and where the WinSW, age and Bun pins are recorded.

**`docs/runbooks/phase-5-acceptance.md`,** for the owner, with an expected result and a place in `docs/results/phase-5-acceptance.md` for each step. Phase 4's acceptance run and its merge come first. Until the network path exists, laptops use the loopback port forward of the Phase 3 runbook, and `public_url` is that loopback address.
1. Build and sign 0.4.90 and 0.4.91 in a scratch clone that is never pushed, with a test key. Check 0.4.90 on the workstation by hand.
2. The one-time move with 0.4.90. Check the service's account, the start type, and each folder's owner and permissions. A second run changes no permissions.
3. A graceful stop and the recorded gap at the next start.
4. A crash: Windows starts the service again within about 10 seconds, and does not while it is disabled.
5. A restart of the workstation with no one signed in: the service starts, the model loads, the watchdog does nothing.
6. The engine alone stopped: the wake reloads it, the watchdog does nothing.
7. The process on Basalt's port ended: the watchdog restarts Basalt within about 2 minutes, with Event Log ID 300.
8. Basalt suspended: the watchdog restarts it.
9. Maintenance mode on, then step 7 again: the watchdog does nothing.
10. V-11 on macOS, Linux and Windows. The Mac comes directly after step 2, because the later steps need an admin's client: the one-liner, the fingerprints, no security warning, `irl`, `irl-update`, the take-over of a Phase 4 installation, an untouched personal OpenCode installation, and the VS Code extension (V-21 repeated).
11. The upgrade to 0.4.91, then `irl-update` and `--previous` on each laptop, and a changed plugin file in `install_dir` refused while 0.4.90 still works.
12. Backups with a test age key: `b`, decrypt on the Mac, `verify-backup`, and the drill. A browser that was signed in to the dashboard before the backup is refused by the restored service.
13. Alerts: with the watchdog task disabled, Basalt stopped for 11 minutes. The status line, the banner, the System screen and the Event Log show the alert, `a` marks it read, and it clears. Enable the task again.
14. A rollback to 0.4.90, with the restore. The published client stays 0.4.91, and a manager needs a new link. The runbook does this directly after step 11 and then installs 0.4.91 again, so that only the records of that session are lost.
15. Section 13.2's settings read without changing them.
16. V-13 goes on under the Windows service, and its week is recorded.
17. Cleanup: remove the whole `backup` section, because it needs at least one key, and apply it while the trust file still holds the test key, without which `install-release` refuses. Then rename the trust file, so that the test key is no longer trusted but a test release can still be installed again when the configuration or a folder must be repaired before 0.5.0. Remove the two test releases and the bootstraps from `install_dir`, `IRL_HOME` on the test laptops, the scratch clone and the test signing key. Record that the real keys wait for Q-17 and Q-08.

The dashboard's `Secure` cookie and its press behind the proxy can be checked only once https exists, and the runbook says so.

**Done:** the whole suite and the typecheck pass, and the runbooks name only commands that exist. The owner then runs the acceptance runbook.

Commit: `test: add the Phase 5 end-to-end tests and the rollout runbooks`.

---

## Plan Assumptions

Every assumption below is Proposed and was decided in the owner's absence, PA-301 to PA-332 on 2026-12-12 and PA-333 to PA-341 on 2026-12-20. The owner had reviewed none of them by then. D-46 accepts them as Proposed defaults.

| ID | Assumption |
|---|---|
| PA-301 | The control service runs as the virtual account `NT SERVICE\irl-agent`, with the folders and permissions of the Design table. Permissions are set on each folder itself, never recursively, after its owner is checked, and only before the service account has first run or on a folder the same run created, which is made admin-only before anything is written into it. The record of these folders lies beside the configuration. Elevated and SYSTEM commands refuse reparse points and act on regular files with a single link only. The configuration moves to an admin-only folder, because the watchdog runs as SYSTEM and reads it. A new admin-only `admin_dir` holds the watchdog's state and the plain database copies. A virtual account needs no password and no account management, and is the standard low-privilege account for one service. |
| PA-302 | WinSW 2.12.0, its .NET Framework 4.6.1 build (`WinSW.NET461.exe`), wraps the service as `irl-agent`: created with manual start, set to automatic start by `install-release` only once the service runs under its own account, restarts 10, 30 and 60 seconds after failures, the count reset after an hour, a 15-second stop timeout after Ctrl+C, and one output file per day. 2.12.0 is preferred to the newer 2.14.2 because WinSW's own 2.13.0 release notes call that revived line largely experimental. The .NET Framework build runs on the .NET Framework that Windows includes and updates, whereas that release's x64 build carries an unsupported .NET 6 runtime. `install-release` starts, stops, disables and enables the service with `sc.exe`, so only WinSW's `install` command is used. |
| PA-303 | The service, setup and watchdog are compiled with `bun build --compile`, and each release is kept whole in `C:\Program Files\IRL Agent\releases\<version>\`, so the workstation runs no Bun installation of its own for them and the previous release stays for rollback. |
| PA-304 | The service stops on SIGINT, SIGTERM and SIGBREAK with a graceful final heartbeat. While `install-release` or `restore` works, the service's start type is disabled, so the service manager cannot restart it in the middle. `install-release` refuses an older release before it stops the service, and a failure after the stop says how to start the installed release again. `restore` leaves the service disabled. |
| PA-305 | Service log files older than 14 days are deleted by the service's daily retention run, and the watchdog's by the watchdog. Only files of WinSW's and the watchdog's name patterns are touched. |
| PA-306 | The detailed health check is `GET /health/detail` on its own loopback port (8788), with the shape of the Design section. `/healthz` is unchanged. |
| PA-307 | The model probe reports Basalt's state (`loaded`, `loading`, `unloaded`, `unreachable`), and the monitor keeps its meaning: only `loaded` is available. Maintenance in the detailed check is maintenance mode or a block, the condition that also stops the wake. |
| PA-308 | The watchdog is a one-shot program run as SYSTEM by a scheduled task at boot and every minute. SYSTEM is needed to end Basalt's scheduled task and kill processes of the Basalt account. Its power is narrowed: it runs fixed programs with fixed arguments, reads a health answer checked by a strict schema, reads its configuration and keeps its state only in folders the service account cannot write, and the worst a lying service can make it do is restart Basalt, while a compromised service can already deny the model to everyone. One limit remains: `taskkill /T` follows parent process IDs, so a compromised service might get another process tree ended, which is a denial of service only. A dedicated account with rights over Basalt's processes would need the debug privilege, which is not narrower. Amended by PA-415. |
| PA-309 | The watchdog's thresholds: 10 minutes after boot, 10 minutes after its own restart, 60 seconds of `unloaded` or `unreachable`, 15 minutes of `loading`, 20 minutes of a down model whatever the engine reports, and 3 restarts in a row before it gives up until the engine is loaded or maintenance starts. Only `engine: loaded` counts as recovered. Amended by PA-414. |
| PA-310 | The restart is the Phase 1 runbook's full restart, with `schtasks`, `taskkill` and `netstat`, and a wait of up to 30 seconds for the port. Amended by PA-417. |
| PA-311 | The watchdog does not restart the control service. Windows restarts it when it crashes. A service that hangs without crashing is not detected (Gaps item 7). Amended by PA-415. |
| PA-312 | A release is a folder with a text manifest of SHA-256 values, signed with an SSH signature (`ssh-keygen -Y sign`, namespace and principal `irl-release`), and checked against an `allowed_signers` file of two `ssh-ed25519` keys, each with a passphrase on its holder's own machine. Laptops and the workstation adopt a new key file only from a newer release signed by a key they already trust. This replaces section 14's proposed minisign, because `ssh-keygen` is already installed on macOS, Windows 11 and current Linux systems, so the bootstraps can check the signature before anything of the release runs. Verification needs OpenSSH 8.1 or later, which the bootstraps check. minisign would have to be installed on every laptop first. Hardware-backed keys wait for Gaps item 16. Amended by PA-461. |
| PA-313 | A release is built on the signer's own machine from a clean checkout of the tag `v<version>`, after `bun audit`. The service and the client share one version, kept in three files. The manifest records the release's database schema number. The first Phase 5 release is 0.5.0, above the 0.3.0 that the Phase 3 and 4 clients carry. The version files are changed in the release runbook, not by a task. |
| PA-314 | WinSW 2.12.0 (`WinSW.NET461.exe`) and age 1.4.0 are pinned by version and SHA-256, downloaded by the release build, and carried inside the signed release, so the workstation installs one checked folder. age's SHA-256 is the digest GitHub publishes. WinSW's is recorded by the release runbook's first run, because GitHub publishes none for that release. Amended by PA-462. |
| PA-315 | The client is distributed from the service at `/install/`, without a device key. The repository is private, so staff cannot download from it, and the service is the one address every client must reach anyway. Folders are never listed and only safe names under `install_dir` are served. |
| PA-316 | Staff install with one line, `curl -fsSL https://<host>/install/install.sh \| sh` or `irm https://<host>/install/install.ps1 \| iex`. The first install trusts the bootstrap as served, which prints the fingerprints of its keys for comparison with those the admins publish. |
| PA-317 | The installer is compiled per platform and reuses Phase 3's setup. On Windows the home is `%LOCALAPPDATA%\irl-agent`, the launcher is `irl.cmd` (a `.cmd` file runs under every PowerShell execution policy), and `bin` is added to the user `PATH`. On macOS and Linux the installer prints the `PATH` line, as Phase 3 does. The plugin moves to a versioned folder, the current and previous OpenCode and plugin versions are kept, and every file is written by rename. Amended by PA-446. |
| PA-318 | `irl-update` is the installed installer. It verifies with the keys on the laptop and refuses an older release, so an old signed release cannot be replayed. It runs the new installer attached to the terminal, which asks nothing on an update. `irl-update --previous` switches back to the kept previous version without the network, which is section 13.4's client rollback. Once installed, staff update only with `irl-update`, never by running the one-liner again, because the one-liner trusts the server. Amended by PA-441 and PA-485. |
| PA-319 | The update copy names `irl-update`: `IRL · update needed · run irl-update`, `Run irl-update in a terminal to update. The lab's model is paused until then.` and `IRL Agent {version} is available. Run irl-update to update.` |
| PA-320 | On Windows, the D-57 offer runs `irm https://claude.ai/install.ps1 \| iex` through `powershell.exe` after a `y`, Anthropic's documented command. |
| PA-321 | The installer does not ship OpenCode's syntax-highlighting parsers. Their download from GitHub stays accepted as in PA-73, because shipping them depends on OpenCode's internal layout of a pinned version and the download carries no user content. |
| PA-322 | A backup is a `VACUUM INTO` copy in `data_dir/backup-work/`, checked, encrypted with `age` to the recipients in the configuration, written under a temporary name and renamed, with the student ID key in `irl-keys-<key id>.age` beside it. The destination and the recipients are configuration, so no admin screen can redirect backups. Recipients are age post-quantum public keys, as age 1.4.0's `age-keygen` makes them by default, and decryption needs age 1.3.0 or later. The plain work copy exists only during a run, inside the restricted data folder, and is deleted on every way out of a run. |
| PA-323 | Backups run once per lab day after 3:00 AM, checked at start and every hour, retried hourly after a failure. An admin can run one at once from the System screen. The service never runs two at once, and no elevated command writes a backup. Amended by PA-493. |
| PA-324 | Rotation keeps the newest copy of each of the 14 newest days, and of the older days the newest of each of the 8 newest ISO weeks, and deletes only files of its own name pattern. The pattern includes the key id, so a machine with a new key does not rotate away the backups of the machine it replaces. Those are deleted by hand once they are 10 weeks old, as the runbook of Task 10 says. Amended by PA-420. |
| PA-325 | A restore on the installed service, recognised by its data folder, refuses unless the service is stopped, then disables it and leaves it disabled, so a rollback can install the older release before anything starts. Every restore refuses while its configuration's service answers, checks the file's integrity, schema and audit chain, keeps the replaced files in `admin_dir`, records itself in the audit log, ends the dashboard's links and sessions (PA-333), and leaves the copy's schema for the service to migrate at its next start. `verify-backup` reports the same checks without changing anything and needs no elevation. Decrypted copies are checked and restored on the workstation, then deleted by the restore, or by the watchdog after a day. Amended by PA-418. |
| PA-326 | The restore drill restores into scratch folders and a second service on unused loopback ports, checks an admin's device key, and is recorded in `docs/results/`. Its once-a-term cadence lives in the runbook, with no reminder in the service. |
| PA-327 | Before an upgrade to another version, with the service stopped, `install-release` keeps a plain copy of the database in `admin_dir/pre-upgrade/`, for a rollback that needs no key holder. The watchdog deletes these copies and replaced files after 30 days. The current and the previous release are kept under the install root and in `install_dir`, and older ones are removed. Amended by PA-421 and PA-490. |
| PA-328 | Four alert kinds with the thresholds of the Design table: `model_down` after 10 minutes outside maintenance, `backup` on a failure or 36 hours without success, `disk_full` at 80 percent until below 78, and `enroll_failures` while a rate-limited enrollment lies in the last 24 hours. Thresholds are constants, not settings. Amended by PA-418. Amended by PA-436. |
| PA-329 | The first channels are the log and the Windows Event Log (source `IRL Agent`, IDs 100 to 131), which section 13.2 asks for and which need no outside service. The service writes the alert text, so every channel and screen says the same thing. Further channels wait for Q-10. Amended by PA-418. |
| PA-330 | Admins see the unread count in the status line when it fits in 78 columns, a banner on the `/admin` menu and the admin screens except System, and the list on the System screen, where `a` marks the open alerts shown read. Reading an alert hides it from the count and the banner, not from the list. |
| PA-331 | The Phase 3 and Phase 4 names this plan relies on were checked against `1d0e867` on 2026-12-20, and the Prerequisites table lists the differences. If Phase 4's acceptance run or merge changes the code, the affected names are checked again. A name that changed with the same mechanism is mapped by the orchestrator and recorded in Gaps and Contradictions. A missing mechanism goes back to the owner. |
| PA-332 | The acceptance runbook reads section 13.2's workstation settings without changing them, because they belong to the owner's existing configuration (section 13.2), and its test releases use versions below 0.5.0 and a test key that never leaves a scratch clone. |
| PA-333 | A restore deletes every viewer link and browser session in the copy and keeps the viewers, so every manager needs a new link after a restore or a rollback. Viewers, accounts and devices that were removed after the copy was made come back with it. The database cannot know them, so the runbook compares the screens with the lab's current list before the service is used. One-time codes last ten minutes and need no step of their own. |
| PA-334 | The cross-site check of the dashboard's press also accepts the origin of `public_url`. Behind the reverse proxy the service sees plain HTTP, so its own origin never equals the browser's. Browsers that send `Sec-Fetch-Site` pass either way. |
| PA-335 | Answers of `/install/` carry `X-Content-Type-Options: nosniff`, because the files share their origin with the dashboard, whose policy allows scripts from that origin. |
| PA-336 | `irl.cmd` does everything the `irl` launcher does. Because `cmd` cannot hold an empty variable, the plugin reads a recorded variable that is missing as "the person had none" when the launcher started it, and a run without a terminal is marked in a way that `cmd` can express. |
| PA-337 | The installer takes over an installation that the setup script of Phase 3 or 4 made, and keeps the device key and the person's data and settings. Staff do not sign in again. |
| PA-338 | The compiled programs are built with Bun's loading of `.env` and `bunfig.toml` switched off, because it is on by default and reads the folder a program is started in. |
| PA-339 | The call that runs a backup has a longer limit than the client's 15 seconds. A client reads a missing `StatusResponse.alerts` as null. A client older than 0.5.0 cannot read the new backup state on the System screen, so admins update first. |
| PA-340 | Before the first manager gets a link, in this order: release 0.5.0 on every laptop, `client.min_version` 0.5.0, the network path and https, and a `/notice` that names the managers. The clients of Phases 3 and 4 both call themselves 0.3.0, so the minimum version cannot tell them apart (Phase 4 plan, Gaps item 12). |
| PA-341 | When `public_url` changes, each person runs `irl-update --service <new address>` once. It verifies with the keys on the laptop, as every update does, and saves the new address even when the version is equal. PA-318 has no exception. |
| PA-351 | A restore accepts only folders that meet the rules of `install-release`: nobody but Administrators, SYSTEM and, where it needs the folder, the service account may enter or replace them. The drill's folders are included, because the database and the student ID key go into them. An entry that Explorer added must therefore be repaired first, as `workstation-install.md` describes. A drill may share no folder with the installed service, so a mistake in its configuration cannot replace the lab's student ID key. Proposed, 2026-12-20. |
| PA-352 | `verify-backup` and `restore` hold the whole copy in memory, as a backup does. No plain work file exists, no journal can be replayed, and the bytes that were checked are those that go into place. The limit is a database of 1 GiB, where SQLite ends one in memory. A replaced database that has an `irl.db-wal` beside it cannot be restored with the command, which refuses it. Proposed, 2026-12-20. |
| PA-353 | A rollback restores the pre-upgrade copy only when the two releases have different schema numbers, or when the newer release has damaged the records. With equal numbers the older release opens the current database, which `install-release` already allows, and nothing recorded since the upgrade is lost. Proposed, 2026-12-20. |
| PA-381 | `irl-setup import-roster` refuses a roster file in or below a folder that holds `.git` or `bun.lock`, not only in the repository it runs from. The second name covers the copies without Git that the acceptance runbooks put on the workstation. A compiled program has no repository of its own, and the first rule made it refuse every file on macOS and Linux. Proposed, 2026-12-20. |
| PA-382 | The release build does not pin the Bun runtimes that the cross-compiled programs get. It refuses another Bun version than `packageManager` names and starts with an empty cache, so Bun fetches the runtimes over HTTPS from the `@oven/bun-*` packages on registry.npmjs.org. The accepted risk is a changed package at that source. The alternative is a SHA-256 for each runtime in `release/pins.json`, passed to Bun with `--compile-executable-path` (Gaps item 13). Proposed, 2026-12-20. |

## Gaps and Contradictions in the Architecture

1. **Release signing tool.** Section 14 proposes minisign. This plan uses SSH signatures (PA-312). The row would read "SSH signatures with `ssh-keygen`, alternative minisign".
2. **Section 8.2's detailed check.** It is a second loopback port, not a second path on the service's port, because a reverse proxy on the same machine makes every request arrive from loopback (PA-306).
3. **Section 9.4's "running the installer again" and section 13.4's "the previous installer".** Running the one-liner again trusts the server again. `irl-update` runs the installed installer, which trusts the keys on the laptop, and `irl-update --previous` is the rollback (PA-318). The wording would become "Updating means running `irl-update`, the installer kept on the laptop, which can also go back to the previous version".
4. **Section 11.6 names only the database.** The backups also carry the student ID key, encrypted, because without it a restore onto a new machine could not match student IDs (PA-322).
5. **Section 13.3's disk warning.** The System screen warns at 80 percent (Phase 4). The alert clears at 78 so it does not flap (PA-328).
6. **No code-signing certificate.** Windows SmartScreen and macOS Gatekeeper are not expected to act on files downloaded by `curl` and `Invoke-WebRequest` and started from a terminal, so V-11's "without security warnings" is expected to hold, and Parts 3 and 6 of the acceptance runbook check it. Microsoft Defender may still scan the compiled programs. A paid certificate would need an owner and a budget (Q-17).
7. **A hung control service.** Windows restarts a crashed service, but not one that hangs. The watchdog could restart it too after a few minutes without an answer, and this plan leaves that out (PA-311). Changed on 2026-12-21: the watchdog restarts it (PA-415).
8. **Section 13.2's Event Log.** Windows itself records service starts, stops and crashes. The service adds alerts and the watchdog adds its restarts (PA-329). Whether the service account may write with `eventcreate` once an administrator has registered the source is checked in Part 10 of the acceptance runbook. If it may not, the channel logs its failure once and the log still carries every alert. The run of 2026-12-21 showed that it may (Step 39).
9. **Backups from a virtual account to a network share.** A virtual account reaches the network as the computer account, which has no rights on a share of a computer outside a domain, and `install-release` does not set permissions on a share. If Q-08 picks a network share, a dedicated local account or a copy by another task is needed.
10. **Restore drill reminders.** The service does not remind admins of the once-a-term drill (PA-326). An alert kind for it is a small addition if the owner wants one.
11. **A second route without a device key.** Section 12.3 says only enrollment works without a device key, and section 8.2's route groups have no public files. `/install/` serves the client release, which holds no personal data or secret, to anyone who reaches the service (PA-315). The managers' dashboard (D-58) is a third way in, with a link and a browser session in place of a device key. The penetration test (V-24) should include both: for `/install/`, paths out of the folder and changed files. For the dashboard, guessing or reusing a link, a stolen cookie, a press from another site, framing, access after a viewer is removed or a backup is restored, and links in the proxy's log. The wording of V-24 would gain both, as a proposal to the owner.
12. **Section 11.7's device keys.** The theft runbook revokes every device, as section 11.7 lists, so every person enrolls again. The service stores only SHA-256 values of random device keys, which a thief cannot reverse, so the owner may decide to drop device keys from that list and spare staff the new enrollment.
13. **Bun's cross-compiled runtimes.** `bun build --compile --target` downloads Bun's runtime for each target from the `@oven/bun-*` packages on registry.npmjs.org, and no checksum of it is recorded in the repository, which section 12.4 asks for every installed binary. The manifest covers the compiled programs, not where their runtime came from. Building each platform's installer on that platform, or recording the runtimes' checksums, would close this. PA-382 accepts it for now.
14. **Plain copies and retention.** The admin-only pre-upgrade copies and replaced files keep rows up to 30 days past their section 11.5 retention dates, and encrypted backups up to 10 weeks, which section 11.6's rotation implies. Backups made with an earlier student ID key are not rotated, so they stay until a person deletes them as the runbook of Task 10 says (PA-324). The same holds for the managers' names and the hashes of their links and sessions, and for a viewer who was removed in the meantime.
15. **OpenSSH versions.** Signature checks need OpenSSH 8.1 or later. Windows 11, current macOS and current Linux systems have it. An older Windows 10 build needs an OpenSSH update first, and the bootstrap says so.
16. **Hardware-backed signing keys.** Section 9.4 keeps the signing keys off shared machines. A hardware key (`sk-ssh-ed25519`) would also keep them off the holders' own disks, but no test can make one on CI, macOS's own OpenSSH cannot use one, and the OpenSSH of Windows 11 may not read one. This plan allows only `ssh-ed25519` keys with a passphrase. Adding hardware keys needs a signature made once with a hardware key, committed as a fixture and verified on both CI systems and the owner's Mac.
17. **Installing again with the one-liner.** It trusts the server, so a compromised workstation could replace an installed client that way. The staff guide says to update only with `irl-update` (PA-318). The bootstrap cannot enforce this, because the server serves it.
18. **Setup commands while the service runs.** `create-admin`, `issue-code` and the other setup commands of Phases 1 to 4 open the database in `data_dir` while the service runs, as those phases intend. Task 8 makes them refuse a reparse point at `data_dir` or above it first, but a compromised service account could still turn `data_dir` into a junction between that check and the open, and the elevated command would then open a database of its choosing. Closing this would mean stopping the service for these commands or moving them into the service's admin routes.

### Open for the owner

19. **Q-08 and Q-10** decide the backup destination and key holders, and further alert channels. The mechanisms are built and wait for these values. The part of Q-17 on the release key is answered (PA-461).
20. **The first Phase 5 release version.** PA-313 proposes 0.5.0 for both the service and the client. This also answers the Phase 4 plan's Gaps item 12, because the client's version has to rise before the first manager gets a link (PA-340).
21. **Bun's compile targets.** Task 7 checked on 2026-12-20 that Bun 1.4.5 builds all four programs for macOS arm64 without a network, with the options of PA-338. CI compiles and starts them on Linux x64 and Windows x64. The cross-compiled targets download Bun's runtime, so the first run of `docs/runbooks/release.md` checks them. A missing one is recorded here. Checked on 2026-12-23: the build of 0.5.0 on macOS arm64 compiled every target, and none is missing (`docs/results/release-0.5.0-install.md`).
22. **Phase 3 and Phase 4 names.** Checked on 2026-12-20. The differences are in the second table under Prerequisites, and no mechanism is missing.
23. **A restore and removed people.** Nothing outside the database records who was removed, so a restore cannot remove them again by itself. The runbook's comparison by hand is the only safeguard (PA-333). A list of removals kept in `admin_dir` would close this, if the owner wants it.
