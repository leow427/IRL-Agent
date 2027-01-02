# Installer and Operations State Fixes

- **Status:** built on 2026-12-26 at the request of the owner, who delegated the details, and merged into main the same day with the owner's approval, because it touches releases and the installation on the workstation. The owner accepted every decision below on 2026-12-26, so each one is Confirmed.
- **Origin:** a review of the implicit state machines in the whole code. An implicit state machine is a set of states that the code moves through without naming them, such as "the new files are in place, and the record still names the old version". The review looked for stops, failures and simultaneous actions that leave such a set in a state from which nothing leads on. The findings on the service and the plugin are in `docs/plans/state-machine-fixes.md`, which is a change of its own.

## Goal

An installation, an upgrade, a backup or a watchdog run that is cut short, or that meets another one, leaves a state that works, and the next run finishes the rest.

## What was wrong

| Area | Problem | Decision |
|---|---|---|
| Client | An update brought the VS Code extension back after a person had removed it | PA-485 |
| Client | An installation without a terminal stored "no" to a question that nobody had seen | PA-486 |
| Client | On a slow network, the check at the start blamed `ssh-keygen` and SSH | PA-487 |
| Client | A stop in the middle of an update could leave the new version recorded with the old updater, or an extension that was never installed | PA-488 |
| Client | A first installation that stopped early could leave an `irl` that could never update itself | PA-488 |
| Client | `irl-update --previous`, `--remove-path` and the setup script could write during another update, and so could an installer whose `irl-update` was killed | PA-489 |
| Workstation | A release that needed more than 60 seconds to start was not recorded as working. The next upgrade then removed its folder and named the wrong release and the wrong database copy as the way back | PA-490 |
| Workstation | A service that did not stop stayed disabled, so Windows would not have started it again after a crash | PA-491 |
| Workstation | An `irl-agent.xml` that could not be read had one obvious remedy, its deletion, which made `install-release` forget the release before | PA-492 |
| Workstation | One backup whose program or network share never answered blocked every later backup without an alert | PA-493 |
| Workstation | A damaged state file switched the watchdog's hang watch off while the service hung | PA-494 |

## Decisions

| ID | Decision |
|---|---|
| PA-485 | Amends PA-318. Before an update writes anything, it asks VS Code with `code --list-extensions` whether the extension is still there. If it is not, the record says so, and no later update installs it. If VS Code cannot be asked, the earlier yes stands. An extension that VS Code has not taken yet, because the `code` command was missing or failed, does not count as removed. The record keeps it as open, every update tries it again, and so does `irl-update` once the `code` command exists. |
| PA-486 | A question about the VS Code extension that nobody could answer, because there was no terminal, stays open in `install.json`. The next `irl-update` in a terminal asks it once. Automatic updates go on meanwhile. The new field is optional, so release 0.7.0 reads the record. |
| PA-487 | Amends PA-445 for the check at the start of `irl`. When the requests to the service used more than three quarters of the 4 seconds, a signature check that is then cut short counts as a slow network and stays silent. |
| PA-488 | The large copy of the updater is written before the version is switched, so a full disk leaves the earlier version whole. The record is written after everything that belongs to the version, so a stop before it has the update made again. A first installation puts the updater and the record in place before the launcher. The launchers give an `irl-update.old` its name back when the updater is missing. When a launcher does so in the middle of an update, the installer moves that file away again. `irl-update` also installs again when the files of the recorded version are missing. |
| PA-489 | Amends D-64's rule for two starts at the same moment. A second lock, `trust/irl-install.lock`, is held by the process that writes. Every command that writes takes it, in a fixed order after `irl-update.lock`. Both end with their process. |
| PA-490 | Amends PA-327. Before `install-release` stops the service, an installed release that is on no record counts as the release before, when Windows reports it as running and it answers within 60 seconds. If it does not answer, nobody can tell whether it ever worked. Its folder then stays as a third one until the next upgrade, and a failure also names the copy of the database that it left. |
| PA-491 | When the service does not stop, `install-release` sets its start type back to automatic. If that fails too, the message names the command. A service that was stopped and disabled before stays so. |
| PA-492 | When `irl-agent.xml` cannot be read, `install-release` and `restore` name a section of `docs/runbooks/workstation-install.md` that writes the file again. The message says not to delete it. The file and `irl-agent.exe` are flushed to the disk before they get their names. |
| PA-493 | Amends PA-323. A backup that has not ended 5 seconds after its limit of 4 minutes counts as failed, which raises the alert, and later backups run. They use other temporary names, so a late one does not disturb them. After three that never ended, no other one starts until one of them ends or the service restarts, because each holds a copy of the database in memory. A backup is not called overdue while it runs. |
| PA-494 | Amends PA-415. When `state.json` is damaged and `folders.json` shows that a release has come up, the hang watch stays on. A missing file still means that the service has never answered. The file is flushed at each run. Event 303 is also written when a later run finishes the restart. |

Smaller corrections: `irl-setup init` repeats the instruction about the engine's key when it finishes a first set-up. The files that laptops download are flushed before they get their names. Ctrl+C during the build of a release removes its folders. The cancel probe of `irl-bench` refuses to start while the engine works on another request.

## Limits that remain

- An unrecorded release that is stopped when the upgrade starts is named by the first failure only. A second run no longer knows it. A field in `folders.json` could keep it, but the setup program of an older release would refuse that file, which would break the way back.
- A record of release 0.7.0 or earlier does not say whether VS Code took the extension. Where it did not, the first update to this version takes the extension for a removed one.
- A "no" that release 0.7.0 or earlier stored without a terminal looks like a real one, so those people are not asked again.
- An `irl-update --previous` that is cut short between its two writes is repaired by `irl-update`, not by itself.
- The counts of the watchdog have no date, so after a gap it can restart Basalt once more than PA-414 says.

## Verification

- Each correction has a test that failed on the earlier code.
- An installer of this version was started by the updater code of release 0.7.0, with records that release wrote.
- Not tried: a real power cut, a real dead network share, a real hanging `age` and a real VS Code. The tests replace them. The lines for Windows run in CI.

## Checks on real machines

- **Open:** on a real Windows laptop, update to a new release once, and start `irl` twice. On a virtual Windows laptop the update from 0.7.1 to 0.8.0 passed on 2026-12-30 (`docs/results/four-seats-tests.md`). On a Mac the update passed on 2026-12-26 (`docs/results/release-0.7.1-install.md`), 2026-12-30 (`docs/results/release-0.8.0-install.md`), 2026-12-31 (`docs/results/release-0.8.1-install.md`) and 2027-01-02 (`docs/results/release-0.9.0-install.md`).
- **Done on 2026-12-26:** the PowerShell lines of "When irl-agent.xml is missing or cannot be read" were run on the workstation against a damaged copy of the file.
