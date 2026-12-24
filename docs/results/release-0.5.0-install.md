# Installation of release 0.5.0

- **Date:** 2026-12-23. All times are in UTC.
- **Procedure:** `docs/runbooks/release.md`, then Steps 1, 3 to 5, 9 and 10 of `docs/runbooks/workstation-install.md` with "When only SSH is available", and Steps 26a and 27a of `docs/runbooks/phase-5-acceptance.md`.
- **Versions:** tag `v0.5.0` on commit `e5c8154`, database schema 12. The release before it was the test release 0.4.91, schema 10. OpenSSH for Windows 9.5p2 on the workstation, OpenCode 2.5.1, and macOS on arm64 for the build and the client.
- **Result:** Passed. This is the first release signed with the owner's release key, and the first use of the runbook's own WMI commands in their exact form. The service runs it, the client was installed over https on a Mac, and the model answered through it. The dashboard opened through the https address.
- **Later state:** Release 0.6.0 replaced this release on 2026-12-24. `docs/results/release-0.6.0-install.md` records it, with the model and the limits in use since then.

`<public-url>` stands for the https address of the service.

## Build and signature

| Check | Result |
|---|---|
| Tests on the tagged commit | Typecheck, all tests and `bun audit` passed. `bun run check:opencode` passed 15 of 15 scenarios. CI passed on Ubuntu and Windows. |
| `bun run release` | 31 seconds. Every platform compiled, none missing. 121 files, about 976 MB. |
| Release key | The owner is the only holder and signed in their own terminal. The owner confirmed that an offline copy exists and was tested, and that the key line was compared on a second device. |
| Fingerprint | `SHA256:NO6wKSEziAcqnvgkh4QUee1kSVlERIPn5MZr4uaRZ24` |

## The https address

`tailscale serve` on the workstation passes `<public-url>` on to `127.0.0.1:8787`, with a Let's Encrypt certificate. The address is reachable only inside the owner's private Tailscale network. It is not the network path for staff, so Q-01, Q-04 and Q-05 stay open, and V-01 and V-09 have not been run.

From a laptop in that network, `/healthz` answered 200 and `/health/detail` answered 404. Ports 8787 and 8788 were closed.

## Installation on the workstation

| Step | Result |
|---|---|
| 1, 3 and 5 | Run in a plain SSH session. The copy with `scp` took 2 minutes 40 seconds. All 121 files matched. |
| 4 | Run through WMI, exactly as the runbook gives it: `0`, `Good "irl-release" signature for irl-release` with the fingerprint above, and `exit 0`. |
| 26a | `install-release` in a plain SSH session stopped after 32 seconds with `ssh-keygen did not finish the signature check. In an SSH session it never does.` and exit code 1. No `ssh-keygen` process was left, `releases` held only 0.4.90 and 0.4.91, and the service was `Running`. |
| 9 | `public_url` was changed to `<public-url>` first. Then run through WMI, as the runbook gives it: `0`, the three expected sentences and `exit 0`, after 24 seconds, at 16:17. The copy is `irl-0.4.91-to-0.5.0-20261223T161710Z.db`. |
| 27a | The schema went from 10 to 12. The database had 557,056 bytes before and 561,152 bytes after. The copy has 548,864 bytes. A listing of `pre-upgrade` showed it as the only new file, beside four older copies. The service runs. The System screen was not read, so the check that it shows schema 12 is open. |
| 10 | `Running`, `Auto`, `NT SERVICE\irl-agent`, `status : ok`, and the watchdog `Ready`. The owners and entries of all folders were as expected. Event 1 names 0.5.0. |

The copied release folder was deleted afterwards, and so was `allowed_signers.test`, the trust file of the test releases, from the configuration folder. The configuration from before is kept as `service.config.json.pre-0.5.0` in the configuration folder.

## First use

| Check | Result |
|---|---|
| Client over https, macOS on arm64: trial in a throwaway home folder | Worked, in about 1 minute 12 seconds. |
| The same, the owner's first attempt | Ended with `The lab service did not send ... (HTTP 502). Nothing was changed.` (O-1). It left nothing behind. |
| The same, the owner's second attempt | Worked. The duration was not recorded. |
| The offer to add `irl` to the `PATH` (Step 13 of `phase-5-acceptance.md`), zsh | The installer named `~/.zshrc` and the line `export PATH="$HOME/.irl-agent/bin:$PATH"`. The owner accepted, and the file holds the line afterwards. The VS Code extension was installed as well. |
| Admin account | Made with `create-admin` over `ssh -t`. The sign-in worked at 16:27. |
| Model | Four requests from 16:51, all answered with 200. |
| Dashboard through `<public-url>` | The owner opened it after 17:28 with a one-time link, and it worked. |

## Observations

- **O-1.** Running `install-release` again interrupts downloads in progress. At 16:21, separate work on the workstation ran it to apply a change of the model. That restarted the service while the client was being downloaded. Step 9 of `workstation-install.md` now says so.
- **O-2.** The default shell of SSH on the workstation is PowerShell. The path of `irl-setup.exe` contains a space and needs the form `& '...'` with single quotes. With double quotes, PowerShell split it at the space. The command is now in "When only SSH is available". The student ID is visible while it is typed: a made-up one was echoed at the prompt of `issue-code`, which is the same prompt.
- **O-3.** Since 16:21 the workstation serves the model `muse-glimmer-1.5-30b` in place of `qwen3.8-flash-next-iq3_s`. The owner asked for the change in separate work, which also raised the context at 17:34. This records the state of that day only. Decision D-49 was unchanged on that day. Since 2026-12-24 it names the new model.
  - *Checked on the workstation, read only:*
    - In the service's configuration, `model.context_tokens` is 470,588, where it was 262,144. `max_output_tokens` (32,768), the model and `public_url` are unchanged.
    - In the engine's configuration, `max-context` is 480,000, where it was 262,144, `kv` is fp16 and `spec` is 16. The engine still listens on loopback only.
    - The configuration file was written at 17:34:13, and the service started again at 17:34:24. `/healthz` through `<public-url>` answered ok afterwards.
  - *Reported by the separate work, not checked for this record:*
    - The change was applied with `install-release` from the stored 0.5.0 folder in a plain SSH session, with exit code 0.
    - The aim is that the client compacts a conversation by itself at 400,000 tokens. OpenCode 2.5.1 keeps 15 percent in reserve, and 85 percent of 470,588 is 400,000. No real client has been watched compacting at that point.
    - One test with a long context was run. At about 255,000 tokens, 4 of 4 codes were recalled and 4 of 4 bugs fixed. At about 397,000 tokens it was 7 of 7 and 7 of 7, but 4 of those 7 were repeats. After the test, 24,091 of 32,607 MiB of graphics memory were in use.
- **O-4.** The service was restarted three times on this day: by the installation at 16:17, by the change of the model at 16:21 and by the change of the context at 17:34. Step 47, the week in use (V-13), expects the same `StartTime` in every reading. The installation of 0.5.0 therefore interrupted the week that started on 2026-12-21. It is to be started again, and the owner decides when. By 2026-12-24 this had not happened.
- **O-5.** *Reported, not checked for this record:* at the owner's request, one computer of the owner reaches the engine directly, through an SSH tunnel and with the engine's API key. These requests do not pass the control service. They have no queue, booking or usage record, are missing from the dashboard's figures, and compete with staff for the one request that the engine runs at a time.

## Not done

- The System screen of Step 27a, which should show schema 12.
- The client of this release on Linux and Windows (V-11).
- Part 2 of `upgrades.md`, going back, over SSH.
- The other open steps at the top of `docs/plans/review-fixes.md`.
