# Upgrade the lab and go back

This runbook is for the administrators of the workstation. It covers every later change of a version: the service, the client, OpenCode, Basalt and the tools. `PA-nn` refers to `docs/plans/phase-5-rollout-engineering.md`, and section numbers refer to `ARCHITECTURE.md`.

| Part | When |
|---|---|
| 1. Upgrade the service | For each new release |
| 2. Go back to the release before | When a new release does not work, or `install-release` says `To go back to release <old>` |
| 3. Update the client on the laptops | After Part 1 |
| 4. Before the first manager gets a link | Once |
| 5. Move to a new public address | When `public_url` changes |
| 6. Raise the OpenCode version | For each new version of OpenCode |
| 7. Upgrade Basalt or change the model | For each new version of Basalt, and for another model or other limits |
| 8. Where the other versions are recorded | When WinSW, age or Bun changes |

## How to use this runbook

- **Window A** is a Windows PowerShell 5.1 window on the workstation, opened with "Run as administrator". It can be used over a desktop connection such as RustDesk. **An SSH session is not enough for Part 1:** there `ssh-keygen -Y verify` does not return on OpenSSH for Windows 9.5p2, so no command that checks a release signature can finish. `install-release` then stops after 30 seconds, says so, and changes nothing. If only SSH is available, "When only SSH is available" in `docs/runbooks/workstation-install.md` has the way around it.
- **Part 2 and Part 5 should also work in an elevated SSH session.** They install a release that is already in `C:\Program Files\IRL Agent\releases\`. Its signature was checked when it was put there, so `install-release` compares only the hashes of its files and does not start `ssh-keygen`. In an SSH session, edit the configuration in another way than with `notepad`, which opens no window there. Applying a changed configuration in this way was reported to work on 2026-12-23 (`docs/results/release-0.5.0-install.md`, O-3). **Part 2 has not been tried.** Try it over SSH once on the workstation, with a test release and before it is needed, and record the result in `docs/results/`.
- Each command is one line. Replace every placeholder before pressing Enter.
- There is one machine and no copy of it for testing. Choose a time when nobody works or has a booking, because everyone loses the connection while the service is stopped. A fixed window for updates waits for Q-12.
- One service release and one client release have the same version, because both come from the same signed folder.

| Placeholder | Meaning |
|---|---|
| `<config-dir>`, `<admin-dir>` | The folders of `docs/runbooks/workstation-install.md` |
| `<release-dir>` | The folder of the new release on the workstation, as in the same runbook |
| `<new>`, `<old>` | The version that was installed last, and the one before it, such as `0.6.0` and `0.5.0` |
| `<engine-task>` | The name of the scheduled task that runs Basalt. On the workstation it is `IRL Strata`, a name from before Basalt |

The current release and the one before it are kept in `C:\Program Files\IRL Agent\releases\`. Going back uses the folder there, so the release does not have to be copied again. The release before is the last one that came up. A release that needed more than the 60 seconds that `install-release` waits counts too, if it runs and answers when the next upgrade starts. If it does not, the upgrade keeps its folder as a third one, which the next upgrade removes.

## Part 1: Upgrade the service

1. Build, sign and check the release as `docs/runbooks/release.md` describes.
2. Copy it to the workstation and check it there by hand. Window A: `docs/runbooks/workstation-install.md`, Part 1, Steps 1, 4 and 5. Steps 2 and 3 belong to the first install only. The trust file already holds the keys, and `install-release` replaces them when a newer release brings new ones.
3. Install it. Window A.

   ```powershell
   & "<release-dir>\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "<release-dir>"
   ```

   Expected:

   ```
   Release <new> is installed, and the service irl-agent is running.
   The database from before is kept for 30 days in <admin-dir>\pre-upgrade\irl-<old>-to-<new>-<time>.db.
   Laptops get release <new> of the client from <public-url>.
   ```

   Keep the name of the copy. Part 2 needs it.
4. Check the result with Step 10 of `docs/runbooks/workstation-install.md`, and send one message from a laptop.
5. Delete the copied release. It takes about 1 GB, and nothing uses it any more, because the installed release has its own copy. Leave this out in the acceptance run of Phase 5, which installs from the same folder again. Window A.

   ```powershell
   Remove-Item -LiteralPath "<release-dir>" -Recurse; Test-Path -LiteralPath "<release-dir>"
   ```

   Expected: `False`.

From now on, use the `irl-setup.exe` of the installed release for `create-admin`, `issue-code` and `import-roster`. That of another release refuses when the schema differs, and says whether the database is newer or older than the program.

**If the command fails,** it prints one sentence that starts with `Installation failed:`.

- Without `Release <new> is in place`, the installed release was not changed. Do what the sentence says. It names the two commands that start the installed release again when the service is stopped.
- With `did not stop within 30 seconds`, the command has set the start type of the service back to automatic, so a service that still runs goes on as before. If that failed too, the sentence says that the service may still run but is disabled. Then run the command that it names at once, also while the service runs. Without it, Windows would not start the service again after a crash or a restart. When the service was stopped and disabled before the command, as in Part 2, it stays so.
- With `irl-agent.xml cannot be read`, nothing was changed. **Do not delete the file.** Follow "When irl-agent.xml is missing or cannot be read" in `docs/runbooks/workstation-install.md`.
- With `The database cannot be upgraded for this release`, the new release could not take over a copy of the lab's records. Nothing was lost. Start the installed release again with the two commands, and send the sentence to the developers. Only a corrected release or a repaired database helps.
- With `It did not end within 120 seconds`, a command of Windows hung. Run the same command again. If it hangs again, restart the workstation first.
- With `Release <new> is in place`, the new release has taken the place of the old one. Correct the cause and run the same command again. If that does not help, go back with Part 2. Do not start the service by hand when the sentence says so.
- With `The database as release <other> left it is in`, release `<other>` was installed in between and did not answer when this upgrade started. The command cannot tell whether it ever worked. If people worked with it, `<other>` is the release to go back to, and that file is the copy for item 3 of Part 2. The copy that the sentence names first lacks everything that was recorded with `<other>`.

## Part 2: Go back to the release before

Use this when release `<new>` does not work and the lab needs the service now. An older release cannot open a database that a newer one has changed. Only the start of the service changes it: `restore` and `install-release` leave its schema as it is, and the other commands of `irl-setup` refuse a database of another schema. Whether it was changed can be read from the two releases.

1. **Disable and stop the service.** Window A. It must not start before item 4, because the newer release would change the restored database again.

   ```powershell
   sc.exe config irl-agent start= disabled; Stop-Service irl-agent; Get-Service irl-agent | Format-List Status, StartType
   ```

   Expected: `Stopped` and `Disabled`.
2. **Compare the schema numbers, and check the configuration.** Window A.

   ```powershell
   "<old>", "<new>" | ForEach-Object { "$_ " + (Select-String -Path "C:\Program Files\IRL Agent\releases\$_\release.txt" -Pattern "^schema ").Line }
   ```

   Expected: two lines with the version and its schema.
   - **The numbers are equal:** both releases use the same database. Skip item 3, and nothing is lost (PA-353). Do item 3 nevertheless when the new release has damaged the records.
   - **The numbers differ:** item 3 is necessary.

   Then remove every key from the configuration that was added for `<new>`, with its value. The older `irl-setup.exe` refuses a key that it does not know, with `Unrecognized key`, so neither item 3 nor item 4 would run. From 0.6.0 to 0.5.0, the key is `booking_site_url`, and item 3 is necessary, because the schemas are 13 and 12. From 0.9.0 to an older release, the key is `notify_url`, when it is set, and item 3 is necessary, because 0.9.0 brings schema 16.

   ```powershell
   notepad "<config-dir>\service.config.json"
   ```
3. **Restore the copy from before the upgrade.** Window A. **Everything recorded since the upgrade is lost:** accounts, devices, projects, bookings, usage, settings and audit entries. List the copies first.

   ```powershell
   Get-ChildItem "<admin-dir>\pre-upgrade" | Sort-Object LastWriteTime | Format-Table Name, Length
   ```

   A name that ends in `.partial` belongs to a run that was cut short, and is of no use. Take the newest whose name starts with `irl-<old>-to-<new>-`. The time in the name is in UTC. Use the setup program of the **old** release.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\<old>\service\irl-setup.exe" restore --config "<config-dir>\service.config.json" --from "<admin-dir>\pre-upgrade\<copy>"
   ```

   Expected: `Database restored.` and `The service irl-agent is disabled.` **Do not enable or start the service now.** Go on with item 4 at once. If the command prints `Restore failed:`, the cases under item 6 of Part 3 in `docs/runbooks/backup-and-restore.md` apply.

   If it prints `Restore failed: The audit chain`, the audit log was already changed or damaged when the copy was made. Read "A broken audit chain" in the same file. When `<old>` does not know the option `--allow-broken-chain`, run the same restore with the setup program of the **new** release, and then go on with item 4.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\<new>\service\irl-setup.exe" restore --config "<config-dir>\service.config.json" --from "<admin-dir>\pre-upgrade\<copy>" --allow-broken-chain
   ```

   The watchdog deletes a copy after 30 days. After that, only a nightly backup is left, and none is made before backups are turned on (Part 2 of `docs/runbooks/backup-and-restore.md`). A key holder has to decrypt a nightly backup from before the upgrade, with items 1 to 4 and 6 of the same Part 3 and the old release's setup program.
4. **Install the old release.** Window A.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\<old>\service\irl-setup.exe" install-release --allow-older --config "<config-dir>\service.config.json" --release-dir "C:\Program Files\IRL Agent\releases\<old>"
   ```

   Expected:

   ```
   Release <old> is installed, and the service irl-agent is running.
   The database from before is kept for 30 days in <admin-dir>\pre-upgrade\irl-<new>-to-<old>-<time>.db.
   Laptops keep getting release <new> of the client.
   ```

   The command has enabled the service again.

   **If the command fails, do not start the service.** Until `Release <old> is in place` appears in the sentence, a start would bring up release `<new>`, which changes a restored database again. Correct the cause and run the same command again. If it says `The database is newer than this release. Restore the pre-upgrade copy first:` and a path, do item 3 with that copy, then this item again.
5. Check the result with Step 10 of `docs/runbooks/workstation-install.md`.
6. **After item 3 only:** do Part 4 of `docs/runbooks/backup-and-restore.md`. Every manager needs a new dashboard link, and people, devices and settings are compared with the lab's current list.

What stays as the newer release left it:

- **The client.** The workstation keeps offering release `<new>` to laptops. It works with the older service. An action that the older service does not have ends with `The lab service does not know this request.` If that client does not work, follow "A client release that does not work" in Part 3.
- **The trust file.** It keeps the keys of the newest release that was installed, so that a replaced key does not come back.

To leave the old release again, install a fixed release with a higher version, as in Part 1.

## Part 3: Update the client on the laptops

`install-release` publishes the client, so there is nothing to copy. **From that moment on, every laptop installs the release by itself the next time `irl` starts there** (D-64). Nobody can hold it back for some laptops. A laptop on release 0.6.2 or older does not do this yet: its person runs `irl-update` once, as `docs/runbooks/client-install.md` describes.

1. **Before `install-release`,** try the new client on one computer with macOS or Linux and a clone of the repository at the tag `v<new>`. It goes into a test folder and leaves the installed client alone.

   ```
   bun install --frozen-lockfile
   bun client/src/setup.ts --service <public-url> --home <test folder>
   <test folder>/bin/irl
   ```

   Send a message. This tries the client with the service that runs now, but not the update itself.
2. **Directly after `install-release`,** update one laptop. Close every `irl` there, start `irl` and send a message. Expected: `Updating IRL Agent to <new>. Press Ctrl+C to skip it this time.`, then `IRL Agent <new> is installed.`, and the client opens. Then close `irl` and run `irl-update`. Expected: `IRL Agent <new> is up to date.` This is the first time that the updater of `<new>` itself runs, and later updates depend on it. Other laptops may update at the same time. If the client does not work, go to "A client release that does not work" at once.
3. On a laptop of an admin, open `/admin`, press `7` for Settings, and set `Recommended client version` to `<new>`. From then on an older client says at its start: `IRL Agent <new> is available. Start irl again or run irl-update.` Clients of release 0.6.2 or older name `irl-update` instead, here and in item 4.
4. Once the staff have updated, set `Oldest client version allowed` to `<new>` on the same screen, if older clients should stop working. The dialog asks for confirmation. An older client then shows `IRL · update needed · start irl again or run irl-update`, and the lab's model is paused for that person until the update. The admin screens keep working in an older client, so an admin can lower the value again there.

   Do this soon after a release that replaces a signing key, or that corrects a security fault.

### A client release that does not work

1. If `Oldest client version allowed` is `<new>`, set it back to the version before. If `Recommended client version` is `<new>`, set it back too.
2. Tell the staff to close `irl` and run this. It needs no network. If `irl` is still open, the command asks first, because the change stops a request that waits or runs there.

   ```
   irl-update --previous
   ```

   Expected: `IRL Agent is back on <old>. Run irl-update to return to the newest release.` The laptop then stays on `<old>` when `irl` starts, because an automatic update never installs a release that a person left. Ask them not to run `irl-update` until the next release, because it would install `<new>` again.

   A laptop that has not installed `<new>` yet still gets it at its next start, because the workstation goes on offering it. Tell those people too: start `irl` once, close it, and run the same command. Ctrl+C during an update skips it for that start only.
3. Publish a fixed release with a higher version, with Part 1 of this runbook. The workstation never offers an older client than it has already offered, so going back with Part 2 does not withdraw a client. Every laptop, also one on `<old>`, installs the fixed release by itself at its next start. The exception is a laptop whose `<old>` is 0.6.2 or older, which needs `irl-update` by hand. The update runs before OpenCode opens, so this also works when only OpenCode or the plugin of `<new>` fails.

   It does not work when the launcher or `irl-update` of `<new>` is the broken part:

   - **`irl` does not start, but `irl-update` works.** Each person runs `irl-update` by hand once the fixed release is published, or `irl-update --previous` before that.
   - **`irl-update` does not work.** Neither command helps, and the laptop stays on `<new>` until the fixed release is published. Then each person closes `irl` and runs the line for the first install once more, with the address from an admin and not from the workstation (`docs/runbooks/client-install.md`, "Install"). This is the one exception to the rule that nobody runs that line again. The line trusts the service that sends it, so the person compares the fingerprints. The installer itself still accepts only a release signed with a key that is already on the laptop. The sign-in, the conversations and the personal settings stay.

## Part 4: Before the first manager gets a link

A manager sees who used the machine, when and for which project. The staff must have been told so first (PA-340). Do these in order, and do not issue a link before the last one.

1. Install release 0.5.0 or a later one on every staff laptop. The clients of Phases 3 and 4 both call themselves `0.3.0`, so the service cannot tell them apart, and only the newer one shows the notice about the managers.
2. Set `Oldest client version allowed` to `0.5.0` (Part 3, item 4).
3. Make sure that the network path and https work: the dashboard opens at `https://<host>` on a computer in the makerspace network that is not the workstation. The network path, the hostname and the certificate for staff wait for Q-01, Q-04 and Q-05. The https address in use since 2026-12-23 is reachable only inside the owner's private network, so it does not meet this condition.
4. Open `/notice` in a client. Expected: the default text, or a text of the lab that names the managers as people who can see these records. The Viewers screen warns when the text is not the default.
5. Open `/admin`, press `0` for Viewers, and press `a` to add the manager. The dialog shows the link once.

## Part 5: Move to a new public address

This applies to every change of `public_url`, such as the move from the loopback address to the hostname (PA-341). The address is not a secret, and the release keys stay the same.

1. Make sure that the service answers at the new address. From a laptop, `curl -sS <new address>/healthz` prints `{"status":"ok"}`.
2. Change `public_url` in the configuration. Window A.

   ```powershell
   notepad "<config-dir>\service.config.json"
   ```

3. Apply it with the installed release. Window A. The service stops for a moment, which also ends client downloads in progress.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\<new>\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "C:\Program Files\IRL Agent\releases\<new>"
   ```

   Expected: `Laptops get release <new> of the client from <new address>.`
4. Each person runs this once, with `irl` closed.

   ```
   irl-update --service <new address>
   ```

   Expected: `IRL Agent <new> is up to date.`, or an update. The command checks the release with the keys on the laptop and saves the new address. **Nobody runs the line for the first install again,** because that line trusts whatever the address sends.
5. Issue a new link to each manager. The admin who issues the links does item 4 first, because a link carries the address of the client that made it. A browser's sign-in belongs to the address at which it was made.

To go back, put the old address in again and repeat items 3 and 4 with it. Keep the old address working until everyone has changed.

## Part 6: Raise the OpenCode version

The version moves monthly, or sooner for a security fix (D-17, Proposed). It is a change of the repository and reaches the laptops with the next release.

1. Read the release notes of every version in between, at `https://github.com/anomalyco/opencode/releases`.
2. On a branch, change `opencode.version` in `client/pin.json` and all six SHA-256 values in the same file. They cover macOS, Linux and Windows, each for `arm64` and `x64`. Use the values that the release page shows, or download each archive and compute its value. Repeat this on a second machine and another network, and compare the values.
3. Compare what the code takes from OpenCode by name with the new version:
   - the subcommands and their aliases in `client/launcher/irl` and `client/launcher/irl.cmd`,
   - the configuration and the file rules, with `docs/runbooks/client-settings.md`,
   - the plugin interface that `plugin/` uses.
4. Change the version that `client/test/pin.test.ts` expects, then run the tests.

   ```
   bun run typecheck
   bun test
   ```

5. **Required:** install the new version of OpenCode on a machine with macOS or Linux, or unpack its archive into a folder, and check the client on the real program (PA-459). The check refuses a version that `client/pin.json` does not name.

   ```
   IRL_CHECK_OPENCODE=<path to the new program> bun run check:opencode
   ```

   The last line must start with `PASSED`. If a scenario fails, follow "When the check on OpenCode fails" in `docs/runbooks/release.md`, and do not merge before the whole check passes.
6. Install the client from the branch into a test folder, and go through the compatibility checklist in Step 40 of `docs/runbooks/phase-3-acceptance.md`. If the new version breaks the plugin, the plugin is corrected first.

   ```
   bun client/src/setup.ts --service <public-url> --home <test folder>
   ```

7. Merge, and make a release. A laptop keeps the version of OpenCode before it, so `irl-update --previous` also goes back to that.

## Part 7: Upgrade Basalt or change the model

Basalt is upgraded by hand and outside lab hours, with the previous version kept beside the new one (sections 7.1 and 13.4). Maintenance mode keeps people out, and it also keeps the service and the watchdog from starting Basalt while it is being changed. A change of the model or of its limits follows the same items, without the new folder of item 1.

The version, the model and the settings in use are in `docs/results/release-0.6.0-install.md`. The files on the workstation are:

| Placeholder | Meaning | On the workstation |
|---|---|---|
| `<engine-dir>` | The folder of one version of Basalt | `C:\Basalt\engine\basalt-v0.11.0-windows-x64` |
| `<engine-config>` | Basalt's configuration file, which names the model pack, its `alias`, `max-context` and the port | `C:\Basalt\basalt_config.muse.json` |
| `<start-script>` | The script that `<engine-task>` runs. It names `<engine-dir>`, `<engine-config>` and the file with the API key | `C:\ProgramData\irl-agent\start-strata.ps1` |
| `<engine-run-dir>` | The folder of the console log `serve-console.log` | `C:\ProgramData\irl-agent\run` |

Only administrators and SYSTEM can change the files in `C:\Basalt`, so the steps on them need an elevated window. The Basalt account can read and execute them, and can change only the subfolder `state`. A new folder inside `C:\Basalt` inherits these rights. A folder that is moved there from another place on the same drive keeps its old rights, so unpack or copy a new version there and do not move it.

1. Read the release notes. Download `basalt-v<X.Y.Z>-windows-x64.zip`, record its SHA-256, and unpack it into a **new** `<engine-dir>` beside the old one. Build its virtual environment there with `uv`, and check it. This changes nothing that runs.

   ```powershell
   Set-Location "<engine-dir>"; uv sync; .\bin\basalt.exe doctor; .\bin\basalt.exe config check "<engine-config>"; "config check: $LASTEXITCODE"
   ```

   Expected: `doctor` names no problem apart from a missing FFmpeg, which only video needs, and `config check: 0`. If it names cuBLAS, copy `cublas64_13.dll` and `cublasLt64_13.dll` beside `basalt.exe`. The Basalt account must be able to read and execute the new folder and the Python that its `.venv` uses.
2. On a laptop of an admin, open `/admin`, press `3` for Bookings, then `m`, and choose `Turn it on`. Expected: `Maintenance mode: on.` Wait until the screen shows no current turn. **Bookings that start during maintenance are cancelled.**
3. Stop Basalt. Window A: the first command of Step 24 in `docs/runbooks/phase-4-acceptance.md`. Expected: `Basalt is stopped`.
4. Make the change. Window A.
   - **The version:** copy `<start-script>` to a second name in the same folder. Then change the original to the new `<engine-dir>`.
   - **The model or a setting of Basalt:** write a new configuration file beside `<engine-config>`, check it with `config check` as in item 1, and name it in the start script, which is copied first as above. The old file stays for going back.
   - **The service's configuration,** when the name or the limits of the model change. `engine.upstream_model` must be the `alias` in Basalt's configuration. `model.context_tokens` must not be larger than `max-context`. `model.max_output_tokens` is the longest reply, reasoning included (D-50). The service reads its configuration only when it starts, so apply the change as in Part 5, item 3. Clients take over new limits at their next start.
   - **`watchdog.engine_task_name`,** if the scheduled task gets a new name. Apply it in the same way. With a wrong name, or while the task is disabled, `install-release` refuses and the watchdog does not restart Basalt.
5. Start Basalt. Window A.

   ```powershell
   Start-ScheduledTask -TaskName "<engine-task>"; (Get-ScheduledTask -TaskName "<engine-task>").State
   ```

   Expected: `Running`. Muse Glimmer 1.5 took about 34 seconds to load on 2026-12-24. Qwen3.8-Flash-Next, which is much larger, took about 220 seconds. When the model is loaded, Steps 9 and 9a of `docs/runbooks/phase-1-acceptance.md` give their expected results: `loaded : True`, `keyless: 401` and one slot. Then check that the service finds the model under its name.

   ```powershell
   Invoke-RestMethod http://127.0.0.1:8788/health/detail
   ```

   Expected: `model : available` and `engine : loaded`. If `engine` stays `unloaded` while Basalt says `loaded : True`, `engine.upstream_model` is not the `alias`.
6. Turn maintenance mode off: `m`, then `Turn it off`. **Do this only when `engine` is `loaded`.** Outside maintenance, the watchdog restarts a Basalt that does not answer, or that does not offer the model under its name, after about a minute. Events 300 to 305 are explained in "What the watchdog does and reports" in `docs/runbooks/workstation-install.md`.
7. Run the smoke check of section 7.3 before people return. Send a few real requests through a client, and note the time to the first token and the tokens per second. Check that the disk tier of the conversation cache is still off, because it would write conversations to the disk: `<engine-config>` does not set `conversation-cache-disk-mib`, or sets it to `0`. Record the version, the model, the SHA-256 values and the limits in `docs/results/`.

**To go back:** turn maintenance mode on, stop Basalt, and put the copy of the start script back. If the service's configuration was changed, put its old values back and apply them as in Part 5, item 3. Start Basalt, and turn maintenance mode off when the model is loaded. Delete the previous version only when the new one has proved itself. Basalt 0.7.2, its configuration file, its model pack and its start script are kept on the workstation for this.

## Part 8: Where the other versions are recorded

| Tool | Where | How to change it |
|---|---|---|
| WinSW and age | `release/pins.json`: version, address and SHA-256 | "Record the pin of a tool" in `docs/runbooks/release.md`. Both reach the workstation with the next release. |
| Bun | `packageManager` in `package.json`, and `@types/bun` beside it | Its runtime is part of every program of a release. The build refuses any other version. Install it on the machine that builds the releases first. |
| npm packages | `bun.lock` | `bun audit` must pass, because the build refuses a release without it. CI also runs it every Monday, and GitHub sends an e-mail to the person who last changed the schedule when it fails. |
| OpenCode | `client/pin.json` | Part 6 |
| Basalt and the model | The start script of `<engine-task>` and Basalt's configuration file on the workstation. The model's name and limits are also in the service's configuration | Part 7 |
| The booking page | The program on the machine that runs it, which is the workstation for now. It is built from this repository and is not part of a release | `docs/runbooks/booking-site.md`, Part 5 |

A new version of age must still read the backups that exist. Decrypt one with it before the release is made.
