# Installation of release 0.6.1

- **Date:** 2026-12-24. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.6.0.
- **Versions:** tag `v0.6.1` on commit `2bc80a3`, database schema 13, OpenCode 2.5.1. The release before it was 0.6.0, also with schema 13.
- **Result:** Installed and running. The configuration, the engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.

`<public-url>` stands for the https address of the service.

## What the release changes

The client waits up to 3,600 seconds behind a long reply of somebody else, instead of 900 (PA-63 in `docs/plans/phase-3-client.md`). The service differs from 0.6.0 in its version and in comments only.

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the tagged commit. On the Mac, 2,573 tests passed, 26 were skipped and none failed, and `bun run check:opencode` passed 15 of 15 scenarios. |
| `bun run release` | 123 files in the signed list, about 931 MiB. The installer was started on macOS with Apple silicon only. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 123 files matched after the copy, and there was no other file. |
| Use before the installation | The last request to the model was about 20 hours old. No reply was running, no booking was active or due within two hours, and nobody was waiting. |
| Installation | Started at 12:56:24 through WMI and finished within 18 seconds. The service was down for about 5 seconds. The copy of the database is `irl-0.6.0-to-0.6.1-20261224T125635Z.db`, with 593,920 bytes. |
| Afterwards | The service runs 0.6.1 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog runs from the 0.6.1 folder. |
| Permissions | The folders for the configuration, the data, the secrets, the administration, the logs and the installation have the owner and the entries that Step 10 of `workstation-install.md` expects. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, and `/dashboard` 401 without a session. |
| Download for laptops | The list of files and its signature were downloaded through `<public-url>` and are valid. Three files of the client were downloaded and match the list. |
| First laptop | The owner's Mac was updated from 0.5.0 to 0.6.1 with `irl-update`, with the VS Code extension. All 101 files of the plugin match the signed list. By 13:32, the service had recorded 17 requests to the model from client 0.6.1, all answered. |

Release 0.6.0 is kept as the previous release. The copied release folder was deleted afterwards.

## Not done

- A wait of more than 900 seconds in a real client. A test with a simulated clock covers it.
- The items under "Not done" in `docs/results/release-0.6.0-install.md`. The booking page is still without a path in `tailscale serve`, so the service goes on logging `booking_site.unreachable` with `status 404`.
