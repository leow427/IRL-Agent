# Automatic updates of the client

**Status:** built on 2026-12-24 at the request of the owner (D-64). The owner delegated the details, so they are Proposed.

## Goal

A laptop with macOS, Linux or Windows gets the lab's newest release without a command. `irl` looks for a release when it starts, installs it, and opens the new version. A person does nothing.

## Behavior

1. **When.** `irl` checks each time the full client starts. Subcommands such as `irl run`, `irl mini` and `irl mcp` never update, because scripts and editors use them.
2. **What it trusts.** The same as `irl-update`: the release keys on the laptop, not the server. The signature, every checksum and the refusal of older releases stay as they are.
3. **Nothing new.** The check is silent and short. A service that does not answer within a few seconds does not hold up the start.
4. **A newer release.** One line says that the update runs. Afterwards the new version opens in the same terminal, with the same arguments, in the same folder, and with the person's own environment.
5. **A failure.** The installed version starts. One line names the cause. A laptop that is merely offline says nothing.
6. **Another `irl` is open.** Nothing is installed and nothing is asked. The next start tries again.
7. **Two starts at the same moment.** One of them updates. The other never works on the same files, and both open a working client.
8. **After `irl-update --previous`.** The release that the person left does not come back by itself. A release newer than every one installed so far does.
9. **No questions.** An automatic update never waits for an answer. A first install whose questions are still open is left to `irl-update`.
10. **An installation from the repository** never updates itself.

`irl-update` keeps its present behavior for a person who runs it.

## Risks that need care

- **The launcher replaces itself while it runs.** `sh` and `cmd` read a script as they go. `irl.cmd` already ends in one line that `cmd` has read in full, for this reason.
- **The launcher changes the environment.** It records and clears the person's own variables. The check therefore runs before that, or the second start would record the cleared values.
- **An endless loop.** An update that reports success and leaves the old version in place must not start again and again.
- **Text for staff.** The notice, the dialog and the status line tell people to run `irl-update`. Starting `irl` again is now enough.

## Out of scope

- The control service on the workstation. An admin installs a release there, with its own backup and checks.
- An update in the background while the client is open, a schedule, a delay per laptop and a setting to turn updates off. None was asked for.

## Done when

- Tests cover each numbered point, on macOS, Linux and Windows. The launcher tests run both `irl` and `irl.cmd`, and CI runs Windows.
- A compiled installer of one test release updates itself to a second one through a real launcher on macOS, with a throwaway key and a temporary folder.
- `ARCHITECTURE.md` section 9.4 and the rule on self-updaters in section 12, the staff guide, the upgrade runbook and the decision register describe it.
