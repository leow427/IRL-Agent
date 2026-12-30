# Installation of release 0.7.1

- **Date:** 2026-12-26. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.7.0. The booking page was updated with Part 5 of `docs/runbooks/booking-site.md`.
- **Versions:** tag `v0.7.1` on commit `7c33650`, database schema 14, OpenCode 2.5.1. The release before it was 0.7.0, also with schema 14.
- **Result:** Installed and running. The configuration, the engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.
- **Later state:** Release 0.8.0 replaced this release on 2026-12-30 (`docs/results/release-0.8.0-install.md`).

`<public-url>` stands for the https address of the service.

## What the release changes

- **Service, client and booking page:** the corrections of `docs/plans/state-machine-fixes.md` (PA-464 to PA-484).
- **Installer, installation of releases, backups and watchdog:** the corrections of `docs/plans/installer-state-fixes.md` (PA-485 to PA-494).

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the commit of the version and for the tagged commit. On the Mac, the typecheck, the full test suite and `bun run check:opencode` (16 of 16 scenarios) passed on the commit of the version, whose files are the same as those of the tagged commit. |
| `bun run release` | 125 files in the signed list, about 978 MiB. The installer was started on macOS with Apple silicon only. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 125 files matched after the copy, and there was no other file. |
| Trial of the client before the installation | The client of this release was installed into a test folder on a Mac and opened with the service of release 0.7.0. It showed the sign-in. No message was sent. |
| Lines for a damaged `irl-agent.xml` | Items 1 and 2 of "When irl-agent.xml is missing or cannot be read" in `docs/runbooks/workstation-install.md` were run on the workstation. Item 2 wrote to a copy whose content had been replaced by zeros. The copy then named the installed program and its configuration. The real file was not changed, and `install-release` was not run with the copy. |
| Use before the installation | The last request to the model was on 2026-12-25 at 09:23. No turn was open, nobody was waiting, and there was no booking. |
| Installation | Started at 10:05:42 through WMI and finished within 18 seconds. The new service started at 10:05:56. The copy of the database is `irl-0.7.0-to-0.7.1-20261226T100553Z.db`, with 753,664 bytes. |
| Afterwards | The service runs 0.7.1 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog's task names the 0.7.1 folder. |
| Permissions | The folders for the configuration, the data, the secrets, the administration, the logs and the installation have the same owner and entries as before. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, `/dashboard` 401 without a session, and `/book` 200. |
| Download for laptops | The list of files, its signature and four files of the client were downloaded through `<public-url>` and match the build. |

Release 0.7.0 is kept as the previous release. The copied release folder was deleted afterwards.

## Automatic update of a client

This was the first automatic update against the lab's service. It was tried on a Mac with Apple silicon, in an empty home folder. Client 0.7.0 was installed through `<public-url>` before the service was upgraded.

- The first start of `irl` said `Updating IRL Agent to 0.7.1. Press Ctrl+C to skip it this time.` and `IRL Agent 0.7.1 is installed.`, and then showed the sign-in.
- The second start showed the sign-in and updated nothing.
- `irl-update` of 0.7.1 ran for the first time against the service and answered `IRL Agent 0.7.1 is up to date.`

## The booking page

Its program was built from the tagged commit and replaced after the installation. The restart was at 10:08:05, and the service reported `booking_site.connected` at 10:08:39. The page showed the sign-in, refused a wrong code through the service, and answered a booking without a sign-in with its new message. The program before it is kept beside it as `irl-booking-site-0.6.2.exe`.

## A restart of the workstation on 2026-12-25

The workstation was restarted at 11:14, while release 0.7.0 was installed. The service started without help. The booking page was connected 50 seconds after the service started, and the model was available on 2026-12-26. Who or what restarted the workstation was not looked into.

## Not done

- An update of a Windows laptop from 0.7.0, with two starts of `irl` after it (`docs/plans/installer-state-fixes.md`). The update was tried in CI on Windows with test releases.
- An update of a laptop in use, and any update from this service on Windows or Linux.
- A message to the model with client 0.7.1.
- A sign-in to the new booking page, and a cancelled booking on it.
- The items under "Not done" in `docs/results/release-0.7.0-install.md`, except the automatic update.
