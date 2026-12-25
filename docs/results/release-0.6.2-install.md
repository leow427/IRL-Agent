# Installation of release 0.6.2

- **Date:** 2026-12-24. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.6.1.
- **Versions:** tag `v0.6.2` on commit `c950b52`, database schema 14, OpenCode 2.5.1. The release before it was 0.6.1, with schema 13.
- **Later state:** Release 0.7.0 replaced this release on 2026-12-25 (`docs/results/release-0.7.0-install.md`).
- **Result:** Installed and running. The booking page asks for a student ID. The configuration, the engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.

`<public-url>` stands for the https address of the service.

## What the release changes

- **Booking page:** people sign in with their student ID and need no laptop for it (D-63). A code from `/browser` still works. Sign-ins with a student ID are limited per student ID, per address and for the whole page.
- **Client:** commands in the project run without a question. The agent still asks before the commands that `docs/runbooks/client-settings.md` lists. Laptops get this with `irl-update`.
- **Database:** migration 0014 ties a browser that is signed in to the booking page to the person, and no longer to a laptop only.

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the commit of the version. On the Mac, the typecheck and the full test suite passed on the tagged commit, and `bun run check:opencode` passed 16 of 16 scenarios. |
| `bun run release` | 124 files in the signed list, about 978 MiB. The installer was started on macOS with Apple silicon only. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 124 files matched after the copy, and there was no other file. |
| Use before the installation | The last request to the model was at 13:53. No turn was open, nobody was waiting, and there was no booking. |
| Installation | Started at 15:21:58 through WMI and finished within 18 seconds. The new service started at 15:22:12. The schema went from 13 to 14. The copy of the database is `irl-0.6.1-to-0.6.2-20261224T152209Z.db`, with 589,824 bytes. |
| Afterwards | The service runs 0.6.2 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog runs from the 0.6.2 folder. |
| Permissions | The folders for the configuration, the data, the secrets, the administration, the logs and the installation have the owner and the entries that Step 10 of `workstation-install.md` expects. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, and `/dashboard` 401 without a session. |
| Download for laptops | The list of files and its signature were downloaded through `<public-url>` and are valid. Three files of the client were downloaded and match the list. |

Release 0.6.1 is kept as the previous release. The copied release folder was deleted afterwards.

## The booking page

The program of the page was replaced after the service, with the one built from the tagged commit. The program from 0.6.0 is kept beside it as `irl-booking-site-0.6.0.exe`. The new one has the same permissions, runs as `LOCAL SERVICE`, and listens on `127.0.0.1:8790` only. The service logged `booking_site.unreachable` with `status 502` at 15:23:01, while the page was stopped, and `booking_site.connected` at 15:23:36.

Through `<public-url>`, `/book` answered 200 with a field for a student ID and one for a code. A made-up code was refused with the message for a wrong code, which shows that the workstation answers through the page. No browser was signed in to the page before the installation, so none had to sign in again.

## Not done

- A sign-in with a student ID, a booking and a cancellation through the page on the workstation. They were tried on a local copy of the page with made-up people, at the size of a phone and of a desktop.
- An update of a laptop to client 0.6.2.
- The items under "Not done" in `docs/results/release-0.6.1-install.md`.
