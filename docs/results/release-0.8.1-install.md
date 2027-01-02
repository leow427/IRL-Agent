# Installation of release 0.8.1

- **Date:** 2026-12-31. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.8.0.
- **Versions:** tag `v0.8.1` on commit `83ff201`, database schema 15, OpenCode 2.5.1. The release before it was 0.8.0, with the same schema.
- **Result:** Installed and running with one seat. The configuration, the engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.
- **Later state:** Release 0.9.0 replaced this release on 2027-01-02 (`docs/results/release-0.9.0-install.md`).

`<public-url>` stands for the https address of the service.

## What the release changes

- **A prompt during the start:** a prompt that is sent while OpenCode still starts is kept until the lab's model is there. With release 0.8.0 it could be ignored, or go to OpenCode's own free model (PA-512).
- **`irl run` on Windows:** while it waits, the person's own window shows who has the machine and the place in line. With release 0.8.0 the window stayed empty (PA-513).

Only the client changes. Both faults were found with virtual laptops and release 0.8.0 (`docs/results/four-seats-tests.md`).

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the commit of the version and for the tagged commit. On the Mac, the typecheck, the full test suite and `bun run check:opencode` (19 of 19 scenarios) passed on the files of the tagged commit. |
| `bun run release` | 128 files in the signed list, about 978 MiB. The three files more than in 0.8.0 belong to the two corrections. The installer was started on macOS with Apple silicon only. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 128 files matched after the copy, and there was no other file. |
| Trial of the client before the installation | The client of this release was installed into a test folder on a Mac and opened with the service of release 0.8.0. It showed the sign-in and the lab's model. No message was sent. |
| Use before the installation | The last request to the model was on 2026-12-27 at 09:25. No turn was open, nobody was waiting, and there was no booking. |
| Installation | Started at 11:50:18 through WMI and finished within 18 seconds. The new service started at 11:50:32. The copy of the database is `irl-0.8.0-to-0.8.1-20261231T115029Z.db`, with 888,832 bytes. |
| Afterwards | The service runs 0.8.1 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog's task names the 0.8.1 folder, and its next run ended without a fault. |
| Database | Schema 15. The numbers of accounts, turns and requests are the same as before, and SQLite's quick check found no fault. The number of seats is not set, so the default of one applies. |
| Permissions | The folders for the configuration, the data, the secrets, the administration, the logs and the installation have the same owner and entries as before. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, `/dashboard` 401 without a session, and `/book` 200. |
| Download for laptops | The list of files and its signature were downloaded through `<public-url>` and match the build. |

Release 0.8.0 is kept as the previous release. The copied release folder was deleted afterwards.

## Automatic update of a client

It was tried on a Mac with Apple silicon, in an empty home folder. The service no longer offers the files of release 0.8.0. A relay on the Mac therefore served them from the signed folder of that release, and passed every other request to `<public-url>`.

- The first start of `irl` said `Updating IRL Agent to 0.8.1. Press Ctrl+C to skip it this time.` and `IRL Agent 0.8.1 is installed.`, and then showed the sign-in. This took almost two minutes. The connection to the workstation was slow at that time.
- The second start showed the sign-in and updated nothing.
- `irl-update` of 0.8.1 answered `IRL Agent 0.8.1 is up to date.`

## The booking page

Nothing of the page changed since release 0.8.0, so its program was not replaced. The service reported `booking_site.connected` at 11:50:57, and the page showed the sign-in.

## Not done

- More than one seat in the lab. It needs the owner's approval and Part 4 of `docs/runbooks/workstation-install.md`.
- An update to 0.8.1 on Windows or Linux. The update from 0.7.1 to 0.8.0 passed on virtual machines with both systems on 2026-12-30.
- A message to the model with the installed client 0.8.1. The two corrections were tried on a virtual Windows laptop on 2026-12-30, with the same files copied into client 0.8.0.
- A real Windows laptop, and the other items under "Not done" in `docs/results/release-0.8.0-install.md`.
