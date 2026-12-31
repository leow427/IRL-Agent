# Installation of release 0.8.0

- **Date:** 2026-12-30. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.7.1. The booking page was updated with Part 5 of `docs/runbooks/booking-site.md`.
- **Versions:** tag `v0.8.0` on commit `42f308a`, database schema 15, OpenCode 2.5.1. The release before it was 0.7.1, with schema 14.
- **Result:** Installed and running with one seat. The configuration, the engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.
- **Later state:** Release 0.8.1 replaced this release on 2026-12-31 (`docs/results/release-0.8.1-install.md`).

`<public-url>` stands for the https address of the service.

## What the release changes

- **Several seats:** up to four people can use the machine at the same time, when an administrator raises the setting (S-21, `docs/plans/four-seats.md`). The default is one seat.
- **The lab's model works alone:** it is not offered subagents, and its shell commands `irl run` and `opencode run` are refused (D-65).
- **Permissions:** OpenCode's own folder for temporary files needs no permission.
- **Installer on Windows:** it removes its temporary folder also when Windows holds it for a moment.
- **Database:** an index that allowed one open turn now allows one for each person. Release 0.7.1 cannot open the changed database, so going back to it needs the copy that is named below (`docs/runbooks/upgrades.md`, Part 2).

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the commit of the version and for the tagged commit. On the Mac, the typecheck, the full test suite and `bun run check:opencode` (17 of 17 scenarios) passed on the files of the tagged commit. The rules for several seats were tried on the real engine before (`docs/results/four-seats-tests.md`). |
| `bun run release` | 125 files in the signed list, about 978 MiB. The installer was started on macOS with Apple silicon only. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 125 files matched after the copy, and there was no other file. |
| Trial of the client before the installation | The client of this release was installed into a test folder on a Mac and opened with the service of release 0.7.1. It showed the sign-in. No message was sent. |
| Use before the installation | The last request to the model was on 2026-12-27 at 09:25. No turn was open, nobody was waiting, and there was no booking. |
| Installation | Started at 11:23:53 through WMI and finished within 18 seconds. The new service started at 11:24:07. The copy of the database is `irl-0.7.1-to-0.8.0-20261230T112404Z.db`, with 892,928 bytes. |
| Afterwards | The service runs 0.8.0 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog's task names the 0.8.0 folder, and its next run ended without a fault. |
| Database | Schema 15. The numbers of accounts, turns and requests are the same as before, and SQLite's quick check found no fault. The number of seats is not set, so the default of one applies. |
| Permissions | The folders for the configuration, the data, the secrets, the administration, the logs and the installation have the same owner and entries as before. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, `/dashboard` 401 without a session, and `/book` 200. |
| Download for laptops | The list of files and its signature were downloaded through `<public-url>` and match the build. |

Release 0.7.1 is kept as the previous release. The copied release folder was deleted afterwards.

## Automatic update of a client

It was tried on a Mac with Apple silicon, in an empty home folder. The service no longer offers the files of release 0.7.1. A relay on the Mac therefore served them from the signed folder of that release, and passed every other request to `<public-url>`.

- The first start of `irl` said `Updating IRL Agent to 0.8.0. Press Ctrl+C to skip it this time.` and `IRL Agent 0.8.0 is installed.`, and then showed the sign-in.
- The second start showed the sign-in and updated nothing.
- `irl-update` of 0.8.0 answered `IRL Agent 0.8.0 is up to date.`

## The booking page

Its program was built from the tagged commit and replaced after the installation. The restart was at 11:24:31, and the service reported `booking_site.connected` at 11:25:06. The page showed the sign-in. The program before it is kept beside it as `irl-booking-site-0.7.1.exe`.

## Not done

- More than one seat in the lab. It needs the owner's approval and Part 4 of `docs/runbooks/workstation-install.md`.
- An update of a Windows laptop, with two starts of `irl` after it (`docs/plans/installer-state-fixes.md`). The update was tried in CI on Windows with test releases.
- An update of a laptop in use, and any update from this service on Windows. On Linux and on Windows the automatic update passed later on the same day, on virtual machines (`docs/results/four-seats-tests.md`).
- A message to the model with client 0.8.0 through the installed service. On the same day, four virtual laptops used the same program with a test database (`docs/results/four-seats-tests.md`).
- A sign-in to the new booking page.
- The items under "Not done" in `docs/results/release-0.7.1-install.md`, except those named here.
