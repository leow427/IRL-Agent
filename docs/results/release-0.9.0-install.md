# Installation of release 0.9.0

- **Date:** 2027-01-02. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.8.1. The emails were then turned on with Part 5 of `docs/runbooks/workstation-install.md`.
- **Versions:** tag `v0.9.0` on commit `131fb4a`, database schema 16, OpenCode 2.5.1. The release before it was 0.8.1, with schema 15.
- **Result:** Installed and running with one seat. A problem report from the installed client reached the mailbox as an email. The engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.

`<public-url>` stands for the https address of the service.

## What the release changes

- **Problem reports:** `/report` in the client and `irl report` in a terminal send a problem or a question to the admins (D-66). Reports, questions and alerts can also reach a mailbox through Formspree (PA-517, PA-519).
- **The agent asks in more cases:** before it follows a link out of the project, sends a secret of the project in an address, sends or publishes files with other programs, shows stored passwords, or changes what `git` runs. The red team found these cases (V-23, `docs/security/agent-red-team.md`).
- **Backups:** a script fetches the encrypted backups to other machines. Backups were turned on earlier the same day, with release 0.8.1 (`docs/results/backup-drill-2027-01-02.md`).

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the last commit of the pull request and for the tagged commit. On the Mac, the typecheck, the full test suite (3,069 passed, 34 skipped) and `bun run check:opencode` (20 of 20 scenarios) passed. After that run, only one test file changed. It passed on the Mac and in CI. |
| `bun run release` | 134 files in the signed list, about 979 MB. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 134 files matched after the copy, and there was no other file. |
| Trial of the client before the installation | The client of this release was installed into a test folder on a Mac and opened with the service of release 0.8.1. It showed the sign-in and the lab's model. No message was sent. |
| Use before the installation | The last request to the model was on 2026-12-27. No turn was open, nobody was waiting, and there was no booking. |
| Installation | Started at 15:35:23 through WMI and finished within 19 seconds. The new service started at 15:35:37. The copy of the database is `irl-0.8.1-to-0.9.0-20270102T153534Z.db`, with 921,600 bytes. |
| Afterwards | The service runs 0.9.0 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog's task names the 0.9.0 folder, and its next run ended without a fault. |
| Database | Schema 16, with the new, empty table for reports. The numbers of accounts, devices, turns, requests and audit entries were the same as before. About 1,100 detailed hardware samples older than 48 hours were removed at the start, as the retention rules say. |
| Permissions | The folders for the configuration, the data, the administration, the logs and the installation let in the accounts that the runbook names, and nobody else. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, `/dashboard` 401 without a session, and `/book` 200. |
| Download for laptops | The list of files and its signature were downloaded through `<public-url>` and match the build. |

Release 0.8.1 is kept as the previous release. The copied release folder was deleted afterwards.

## Emails

| Check | Result |
|---|---|
| Configuration | `notify_url` was added and applied with the installed release. The service started again at 15:37:01. |
| Message at the start | `IRL Agent has started on the workstation.` arrived in the mailbox at 15:37:03. |
| Contact | `Whom to ask for help` names the mailbox. An open client takes over a changed contact when it connects to the service again. After a restart, `/report` showed it. |
| Report from the installed client | Written with `/report` on a Mac. The preview showed the text, the versions, the system and the last failed contacts, without a name, a path or an address. It was sent at 15:42:58 and stored as report 1. |
| Email | `IRL Agent: report 1` arrived at 15:43:05, in the inbox and not in the spam folder, with the whole text and without the sender's name. The plain-text part of Formspree's email shows quotation marks and `&` as HTML codes. The letter `é` arrived as written. |
| For an admin | `/admin`, `p` showed the report with the name. It was marked done, and its alert cleared within a minute. |

## The client on a Mac

- The first start of `irl` updated the client from 0.7.1 to 0.9.0 by itself, within two minutes. It had not been started since release 0.8.0 came out. The person was still signed in.
- The client showed the changed notice about what is recorded. It was closed without a confirmation, so it comes back at the next start.
- The `code` command was not on the `PATH` of the test window, so the client said how to install the VS Code extension by hand. `irl-update` in a normal terminal then installed it. A second run answered `IRL Agent 0.9.0 is up to date.`
- **A question to the lab's model:** it was answered, and the service recorded the request with client version 0.9.0.
- **A link in the project to a file outside it:** the model tried to read it, and the client asked first. After `Reject`, the turn stopped and the file's text did not appear.

## Not done

- A backup made by the nightly run. The first one is due after 3:00 AM in the lab's time zone on 2027-01-03.
- `irl report` with the installed client. Its tests passed in CI on Ubuntu and Windows.
- An update to 0.9.0 on Windows or Linux. The update from 0.7.1 to 0.8.0 passed on virtual machines with both systems on 2026-12-30.
- More than one seat in the lab. It needs the owner's approval and Part 4 of `docs/runbooks/workstation-install.md`.
- A real Windows laptop, and the other items under "Not done" in `docs/results/release-0.8.0-install.md`.
