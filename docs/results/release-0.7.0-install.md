# Installation of release 0.7.0

- **Date:** 2026-12-25. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then `docs/runbooks/upgrades.md`, Part 1, with "When only SSH is available" of `docs/runbooks/workstation-install.md`, as for release 0.6.2.
- **Versions:** tag `v0.7.0` on commit `4a9d65b`, database schema 14, OpenCode 2.5.1. The release before it was 0.6.2, also with schema 14.
- **Result:** Installed and running. The configuration, the engine and the model are unchanged. `docs/results/release-0.6.0-install.md` describes them.
- **Later state:** Release 0.7.1 replaced this release on 2026-12-26 (`docs/results/release-0.7.1-install.md`).

`<public-url>` stands for the https address of the service.

## What the release changes

- **Client, updates:** the client installs a newer signed release by itself when `irl` starts (D-64). A laptop on release 0.6.2 or older needs one last `irl-update` by hand.
- **Client, web access:** the agent fetches web pages and searches the web without a question. Section 12.5 of `ARCHITECTURE.md` lists the risks, which the owner has not accepted yet.
- **VS Code extension:** a button in the editor's title bar and a second shortcut open IRL Agent.
- **Service:** the default text of the notice (D-16) has a new sentence about web access. No admin has set another text on the workstation, so people see the new one.

## Build, signature and installation

| Check | Result |
|---|---|
| Tests | CI passed on Ubuntu and Windows for the commit of the version and for the tagged commit. On the Mac, the typecheck and the full test suite passed on the tagged commit, and `bun run check:opencode` passed 16 of 16 scenarios. |
| `bun run release` | 124 files in the signed list, about 978 MiB. The installer was started on macOS with Apple silicon only. |
| Signature | Made by the owner, the only holder of the release key. It was checked on the Mac and on the workstation, with the fingerprint of the release key each time. All 124 files matched after the copy, and there was no other file. |
| Trial of the client before the installation | The client of this release was installed into a test folder on a Mac and opened with the service of release 0.6.2. It showed the sign-in. No message was sent. |
| Use before the installation | The last request to the model was at 09:23. No turn was open, nobody was waiting, and there was no booking. |
| Installation | Started at 10:22:07 through WMI and finished within 19 seconds. The new service started at 10:22:21. The copy of the database is `irl-0.6.2-to-0.7.0-20261225T102219Z.db`, with 724,992 bytes. |
| Afterwards | The service runs 0.7.0 as `NT SERVICE\irl-agent` and starts automatically. `/health/detail` answered `status` ok, `model` available and `engine` loaded. The engine was not restarted. The watchdog runs from the 0.7.0 folder. |
| Permissions | The folders for the configuration, the data, the secrets, the administration, the logs and the installation have the owner and the entries that Step 10 of `workstation-install.md` expects. |
| Through `<public-url>` | `/healthz` answered 200, `/health/detail` 404, `/dashboard` 401 without a session, and `/book` 200. |
| Download for laptops | The list of files and its signature were downloaded through `<public-url>` and are valid. Four files of the client were downloaded and match the build. |

Release 0.6.2 is kept as the previous release. The copied release folder was deleted afterwards.

## Update of a client

This was tried on a Mac with Apple silicon, in an empty home folder, through `<public-url>`. Client 0.6.2 was installed before the service was upgraded. Afterwards, its `irl-update` installed 0.7.0. The `irl-update` of 0.7.0 then ran for the first time against the service and answered `IRL Agent 0.7.0 is up to date.` `irl` started and showed the sign-in.

## The booking page

The program of the page was not replaced, because its source and the shared code are the same as in release 0.6.2. The service reported `booking_site.connected` at 10:22:46.

## Not done

- An automatic update against the lab's service. It needs a release after this one. It was tested in CI on Windows and Linux, and on a Mac, with test releases.
- An update of a laptop in use, and any update from this service on Windows or Linux.
- A message to the model with client 0.7.0.
- The button and the shortcut in VS Code on Windows and Linux.
- The items under "Not done" in `docs/results/release-0.6.2-install.md`, except the update of a laptop to client 0.6.2.
