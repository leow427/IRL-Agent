# Phase 5 acceptance runbook

- **Status:** Run on 2026-12-21, see `docs/results/phase-5-acceptance.md`. Passed for every step that was run, with three findings. Step 18, Steps 23 and 24 and the laptop parts of Step 29 are open. So are Steps 22a to 22g, 40a and 40b, which were added later (`docs/plans/review-fixes.md`). The week of Step 47 started on 2026-12-21, was interrupted by the installations of release 0.5.0 on 2026-12-23 and releases 0.6.0, 0.6.1 and 0.6.2 on 2026-12-24 (`docs/results/release-0.6.0-install.md`, `docs/results/release-0.6.1-install.md`, `docs/results/release-0.6.2-install.md`), and is to be started again. The owner decides when.
- **Purpose:** Show that the engineering half of Phase 5 works on the real workstation and on real laptops: the Windows service, the watchdog, signed releases, the installer, backups, alerts, and the way back from each.
- **References:** D-nn, Q-nn, V-nn and section numbers refer to ARCHITECTURE.md. PA-nn and "Gaps" refer to `docs/plans/phase-5-rollout-engineering.md`. The runbooks named here lie in this folder. "Phase 1 runbook", "Phase 2 runbook", "Phase 3 runbook" and "Phase 4 runbook" are the earlier acceptance runbooks.
- **Pass:** This part of Phase 5 is complete when every step gives its expected result. Any step that does not becomes a follow-up task.

## How to use this runbook

The run uses **the service in use and its real database**, because the move to a Windows service happens once. It uses two test releases, 0.4.90 and 0.4.91, signed with a test key. A repeat run needs two versions above the installed release in place of these, such as 0.6.90 and 0.6.91, because `install-release` refuses an older release. The next real release must then be higher than both. The real release key is the owner's (PA-461 in `docs/plans/review-fixes.md`), and the backup keys wait for Q-08.

- **Order.** Each part ends with a working service. A step that can stop it says **Way back**. Do not begin a part that cannot be finished before people need the model.
- **Windows on the workstation.** Windows PowerShell 5.1, opened with "Run as administrator". A click in a console window pauses it, and Esc continues. Both can be used over a desktop connection such as RustDesk. Not in an SSH session: there `ssh-keygen -Y verify` does not return on OpenSSH for Windows 9.5p2, so no command that checks a release signature, `install-release` included, can finish. "When only SSH is available" in `workstation-install.md` describes the way around this, which releases 0.5.0 and 0.6.0 used.

  | Name | Used for |
  |---|---|
  | **Workstation Window A** | Commands |
  | **Workstation Window S** | The Phase 4 service until Step 8, and the second service of the drill |

- **Windows on the Mac.** Terminal windows running zsh.

  | Name | Used for |
  |---|---|
  | **Window T** | The port forward, left open |
  | **Window M** | Commands |
  | **Window A** | The client of the admin who runs this |

- **Other laptops.** **Window L** is a terminal on a Linux laptop. **Window W** is PowerShell on a Windows laptop, not opened as administrator. Each has a port forward of its own in another window.
- **Accounts.** The admin uses the admin's own account. Person B is a test account with student ID `0000001`, which belongs to nobody. Student IDs are typed only into dialogs.
- **Secrets.** Student IDs, one-time codes, device keys, private keys and dashboard links never appear in a command or in the results.
- **Recording.** Create `docs/results/phase-5-acceptance.md` at the start, and record each step's result under its number (see "Results"). "Record" names what is needed beyond pass or fail.

### Values to record

Keep these in the owner's private notes, not in the repository.

| Placeholder | Meaning |
|---|---|
| `<config-dir>`, `<data-dir>`, `<secrets-dir>`, `<admin-dir>`, `<logs-dir>`, `<install-dir>`, `<engine-task>`, `<repo-dir>` | As in `workstation-install.md` |
| `<test-releases>` | A new folder on the workstation for the test releases, such as `C:\ProgramData\irl-agent-test-releases` |
| `<destination>` | A folder for the test backups that does not exist yet, such as `C:\ProgramData\irl-agent-test-backups` |
| `<drill>` | As in Part 5 of `backup-and-restore.md` |
| `<mac-repo-dir>` | The repository on the Mac |
| `<commit>` | The Phase 5 commit to accept |
| `<phase-4-commit>` | The commit of the Phase 4 client |
| `<account-id>` | The number of the admin's own account. Step 12 shows how to read it |
| `<ssh-target>` | The workstation's account and name for SSH. The account is an administrator |

Two commands are used in several steps. Both are for workstation Window A and change nothing.

**The watchdog's log:**

```powershell
Get-Content (Get-ChildItem "<admin-dir>\watchdog\watchdog.*.log" | Sort-Object LastWriteTime | Select-Object -Last 1).FullName -Tail 10
```

**The events:**

```powershell
Get-WinEvent -FilterHashtable @{ LogName = "Application"; ProviderName = "IRL Agent" } -MaxEvents 5 | Format-List TimeCreated, Id, Message
```

## Prerequisites

| Item | Expected |
|---|---|
| Phase 4 | Its acceptance run has passed, and it is merged. The service in use runs the Phase 4 code |
| Basalt | Runs with its model loaded (Phase 1 runbook, Step 9) |
| Remote access | Step 2a of the Phase 2 runbook gives its expected result for RustDesk, Tailscale, `sshd` and BitLocker. Somebody who can reach the workstation in person is available for Step 18 |
| Mac | Bun in the version that `packageManager` in `package.json` names, VS Code with its `code` command, Chrome, Safari, and age 1.4.0 or later. The folder `~/irl-acceptance` does not exist |
| Client in use | If the Mac has a client in use, leave it in place until Step 12, which moves it aside. Step 45 moves it back |
| Other laptops | A Windows and a Linux laptop that can open the port forward. If one is missing, its steps stay open in the results |

## What this run cannot test

Until the network path, the hostname and the certificate exist (Q-01, Q-04, Q-05), a laptop reaches the service through the port forward of Step 3 in the Phase 3 runbook, and `public_url` is that loopback address, `http://127.0.0.1:8787`. These remain untested: the installation over https, a dashboard link on a manager's computer, the `Secure` attribute of the dashboard's cookie, the button that opens the dashboard behind a reverse proxy, and the certificate line on the System screen. They are checked once https exists, before the first manager gets a link (Part 4 of `upgrades.md`). Since this run, release 0.5.0 was installed over https on a Mac, through an address that is reachable only inside the owner's private network (`docs/results/release-0.5.0-install.md`). The owner also opened the dashboard there with a one-time link. A dashboard link on a manager's computer, the `Secure` attribute and the certificate line are still untested.

## Part 1: Build two test releases

Everything here happens on the Mac and does not touch the service in use.

**Step 1. Make a scratch clone that cannot be pushed.** Window M.

```sh
mkdir ~/irl-acceptance && git clone --quiet <mac-repo-dir> ~/irl-acceptance/release && cd ~/irl-acceptance/release && git remote remove origin && git checkout --quiet --detach <commit> && git remote && git status --short --branch
```

Expected: `## HEAD (no branch)` and nothing else, so there is no address to push to. **Do every later command of Part 1 in this folder.**

**Step 2. Create the test key.** Window M. It has no passphrase, because it signs only these two releases and is deleted in Step 46. A real key always has one.

```sh
ssh-keygen -q -t ed25519 -N "" -C "" -f ~/irl-acceptance/test-key && ssh-keygen -l -f ~/irl-acceptance/test-key.pub && printf 'irl-release %s\n' "$(cut -d' ' -f1,2 ~/irl-acceptance/test-key.pub)" > release/allowed_signers
```

Expected: one fingerprint that starts with `256 SHA256:`. Keep it for Steps 7 and 13.

**Step 3. Record the SHA-256 of WinSW.** Window M. Since release 0.5.0 the repository holds it, so a later run only compares the value and leaves out the second command.

```sh
curl -fsSL -o ~/irl-acceptance/winsw.exe https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe && shasum -a 256 ~/irl-acceptance/winsw.exe
```

Compute the value again on another machine and network, as "Record the pin of a tool" in `release.md` says. **If the two differ, stop.** Then write it into the scratch clone.

```sh
sed -i '' "s/\"sha256\": null/\"sha256\": \"$(shasum -a 256 ~/irl-acceptance/winsw.exe | cut -c1-64)\"/" release/pins.json && git diff release/pins.json
```

Expected: one changed line. Record the SHA-256. It is public.

**Step 4. Build 0.4.90.** Window M. The first command only defines a helper that writes the version into the three files.

```sh
set_version() { bun -e 'const v = process.argv.at(-1); for (const [p, k] of [["service/package.json", "version"], ["client/pin.json", "irl_version"], ["client/vscode/package.json", "version"]]) await Bun.write(p, (await Bun.file(p).text()).replace(new RegExp(`("${k}": ")[^"]*`), `$1${v}`));' "$1"; }
```

```sh
set_version 0.4.90 && bun install && git commit -qam "Acceptance release 0.4.90" && git tag v0.4.90 && bun run release
```

Expected: `Release 0.4.90 is built in <folder>. It is not signed yet.`, then the two commands for signing and checking. The build has downloaded WinSW, age and Bun's runtime for each platform into an empty cache. Record any platform that Bun did not compile (Gaps, item 21).

**Step 5. Build 0.4.91, and sign both.** Window M.

```sh
set_version 0.4.91 && bun install && git commit -qam "Acceptance release 0.4.91" && git tag v0.4.91 && bun run release
```

```sh
for v in 0.4.90 0.4.91; do ssh-keygen -Y sign -f ~/irl-acceptance/test-key -n irl-release dist/releases/$v/release.txt; ssh-keygen -Y verify -f release/allowed_signers -I irl-release -n irl-release -s dist/releases/$v/release.txt.sig < dist/releases/$v/release.txt; grep '^schema' dist/releases/$v/release.txt; done
```

Expected, twice: `Good "irl-release" signature for irl-release` with the fingerprint of Step 2, and the same `schema` number.

**Step 6. Look at the programs.** Window M.

```sh
file dist/releases/0.4.90/client/*/irl-install* dist/releases/0.4.90/service/*.exe
```

Expected: an installer for each platform in `client/pin.json`, each for its own system and processor, and five programs of the service. If the Mac has a client in use, start the installer of this Mac, which is `darwin-arm64` or `darwin-x64`.

```sh
dist/releases/0.4.90/client/darwin-arm64/irl-install
```

Expected: `This installation was made from the repository. Update it with the setup script.` Nothing changes. Step 13 installs with this program, and Steps 23 and 24 start the installers of Linux and Windows. Record each platform whose program was never started.

## Part 2: The one-time move to the Windows service

**Step 7. Copy and check 0.4.90.** Open Window T first, with Step 3 of the Phase 3 runbook, and leave it open for the whole run. Expected: `{"status":"ok"}` from the service in use.

Workstation Window A: Step 1 of `workstation-install.md`, with `<test-releases>\0.4.90` as `<release-dir>`. Then Window M, with forward slashes in the path:

```sh
cd ~/irl-acceptance/release && scp -r dist/releases/0.4.90 dist/releases/0.4.91 "<ssh-target>:<test-releases>/"
```

Then workstation Window A: Steps 2 to 5 of `workstation-install.md`. In Step 3, use the line of `release/allowed_signers` in the scratch clone. Expected: the results named there, with the fingerprint of Step 2. Then go to the release folder in the same window.

```powershell
Set-Location "<test-releases>\0.4.90"
```

Run the Windows commands of "Check a release on another machine" in `release.md`, items 3 and 4, there. Expected: no output from the first, and two equal numbers.

**Step 8. Move the service.** Workstation Windows A and S: Steps 6 to 9 of `workstation-install.md`, with `http://127.0.0.1:8787` as `<public-url>`. The example configuration in `service/config.example.json` does not name `admin_dir`, `logs_dir`, `install_dir` and `watchdog`. Step 7 there adds them.

Expected: `Release 0.4.90 is installed, and the service irl-agent is running.`, the name of the copy `irl-none-to-0.4.90-<time>.db`, and `Laptops get release 0.4.90 of the client from http://127.0.0.1:8787.`

**Way back:** "Going back to the foreground service" in `workstation-install.md`. It stays possible until `<repo-dir>` is deleted, but it costs everything recorded since this step, and the copy is deleted after 30 days.

**Step 9. Check the result.** Workstation Window A: Step 10 of `workstation-install.md`. Expected: the results named there. They cover the account `NT SERVICE\irl-agent`, the start type, the owner and the permissions of each folder, `irl.db`, which existed before, the name of the log file, and event 1. Then look at the watchdog.

```powershell
$t = Get-ScheduledTask "IRL Agent watchdog"; $t.Principal.UserId; 1..2 | ForEach-Object { $t | Get-ScheduledTaskInfo | Format-List LastRunTime, LastTaskResult; Start-Sleep 65 }
```

Expected: `SYSTEM` or its number `S-1-5-18`, and two start times a minute apart, each with the result `0`. The watchdog's log shows `"event":"watchdog.state"` with `"state":"loaded"`.

If the Mac has a client in use, start it in Window A with `~/.irl-agent/bin/irl`, and send a message. Expected: no sign-in, and a reply. Otherwise Step 12 sends the first message. Then close workstation Window S.

**Step 10. Install the same release again.** Workstation Window A. It must change no permission.

```powershell
$f = "<config-dir>", "<data-dir>", "<secrets-dir>", "<admin-dir>", "<logs-dir>", "<install-dir>"; $before = $f | ForEach-Object { (Get-Acl $_).Sddl }; & "<test-releases>\0.4.90\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "<test-releases>\0.4.90"; Compare-Object $before ($f | ForEach-Object { (Get-Acl $_).Sddl })
```

Expected: the two sentences about the release and the laptops, no new copy of the database, and nothing after them.

**Step 11. Open a folder in Explorer, and repair it.** On the workstation's desktop, open `<logs-dir>` in Explorer and choose **Continue**. Then run the `install-release` command of Step 10 again. Expected: `Installation failed:` with a sentence that names `logs_dir` and the accounts that may enter it. The service still runs, because the check comes first.

Follow "Repairing a folder that is already set up" in `workstation-install.md` for `<logs-dir>`. Expected: the results named there, and a running service. If Explorer asks nothing, record that, and leave the step.

**Way back:** the service needs no repair to run. If it was stopped for the repair, run in workstation Window A:

```powershell
sc.exe config irl-agent start= auto; Start-Service irl-agent; (Get-Service irl-agent).Status
```

## Part 3: Install the client on the Mac (V-11)

The later parts need an admin's client, so the Mac comes first. The other laptops follow in Part 6.

**Step 12. Put the Phase 4 client on the Mac.** Step 13 takes it over. The service in use now publishes 0.4.90, so the client in use can be moved aside.

1. Read the number of the admin's account, which an admin's one-time code needs. Workstation Window A. It opens the database for reading only, with the Bun of the Phase 4 service.

   ```powershell
   $env:IRL_DB = "<data-dir>\irl.db"; 'const { Database } = require("bun:sqlite"); for (const u of new Database(process.env.IRL_DB, { readonly: true }).query("SELECT id, display_name FROM users WHERE role = ? AND status = ?").all("admin", "active")) console.log(u.id, u.display_name);' | bun run -
   ```

   Expected: a number and a name for each admin. Keep the own number as `<account-id>`.
2. Quit every client and VS Code on the Mac. Window M, only if the Mac has a client in use:

   ```sh
   [ ! -e ~/.irl-agent-before ] && mv ~/.irl-agent ~/.irl-agent-before; ls -d ~/.irl-agent*
   ```

   Expected: one line, which ends in `.irl-agent-before`. The moved client does not run from there. **Way back:** item 3 of Step 45.
3. Window M. The empty file marks the time for Step 14.

   ```sh
   touch ~/irl-acceptance/before && mkdir ~/irl-acceptance/phase-4 ~/irl-acceptance/project && echo "The code word of this project is TEAL." > ~/irl-acceptance/project/AGENTS.md && cd <mac-repo-dir> && git archive <phase-4-commit> | tar -x -C ~/irl-acceptance/phase-4 && cd ~/irl-acceptance/phase-4 && bun install --frozen-lockfile && bun client/src/setup.ts --service http://127.0.0.1:8787
   ```

   Expected: the last line is `Add <home>/.irl-agent/bin to your PATH, then run irl.`
4. Issue a one-time code, because an admin always needs one to sign in. Workstation Window A.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\0.4.90\service\irl-setup.exe" issue-code --config "<config-dir>\service.config.json" --user <account-id>
   ```

   Expected: a line with your name, then `One-time code for account <account-id>:` and the code, which works once and for 10 minutes. If it expires, run the command again.
5. Window A: `cd ~/irl-acceptance/project && ~/.irl-agent/bin/irl`. Type the student ID and the code into the dialog, and send `What is the code word of this project?` Expected: an answer with `TEAL`. Quit.

**Step 13. Install 0.4.90 on the Mac.** Window A.

```sh
curl -fsSL http://127.0.0.1:8787/install/install.sh | sh
```

Expected: `Release keys:` with the fingerprint of Step 2, `Downloading IRL Agent 0.4.90.`, an offer to add `irl` to the `PATH` that names the file and the line (PA-446; none when `irl` is found already), and the questions about the VS Code extension and, if it is missing, Claude Code. Answer `y` for the `PATH` and the extension, and check that the file ends with the line. No security warning of macOS appears. Then start `~/.irl-agent/bin/irl`. Expected: no sign-in, and the conversation of Step 12 is still in the list of sessions.

**Step 14. Check that a personal OpenCode was left alone.** Window M, if OpenCode is also installed for personal use on this Mac. Do not use it between Step 12 and this step.

```sh
find ~/.config/opencode ~/.local/share/opencode ~/.local/state/opencode ~/.cache/opencode -type f -newer ~/irl-acceptance/before 2>/dev/null
```

Expected: no output.

## Part 4: The service stops, crashes and starts

**Step 15. Stop it in the ordinary way.** Workstation Window A.

```powershell
Stop-Service irl-agent; Start-Sleep 60; Start-Service irl-agent; for ($i = 0; $i -lt 60 -and "$(curl.exe -s http://127.0.0.1:8787/healthz)" -notmatch "ok"; $i++) { Start-Sleep 1 }; Start-Sleep 2; Select-String -Path "<logs-dir>\irl-agent_*.out.log" -Pattern '"event":"service\.' | Select-Object -Last 3 | ForEach-Object Line
```

The loop waits until the service answers. Expected: `service.stopping` with a signal, `service.stopped` directly after it, and `service.started` a minute later. Record the signal. Then read the gap. This opens the database for reading only, with the Bun of the Phase 4 service.

```powershell
$env:IRL_DB = "<data-dir>\irl.db"; 'const { Database } = require("bun:sqlite"); for (const o of new Database(process.env.IRL_DB, { readonly: true }).query("SELECT kind, started_at, ended_at FROM outages ORDER BY id DESC LIMIT 2").all()) console.log(o.kind, new Date(o.started_at).toISOString(), o.ended_at ? new Date(o.ended_at).toISOString() : "open");' | bun run -
```

Expected: a line `service` that starts within a second of `service.stopped` and ends at the start. If it starts up to 5 seconds earlier, the service was killed and did not stop by itself.

**Way back:** the command at the end of Step 11.

**Step 16. Let it crash.** Leave the client open in Window A on the Mac. Workstation Window A. Wait an hour after any earlier crash, because Windows waits longer after the second one.

```powershell
Get-Date; Stop-Process -Name irl-service -Force; Start-Sleep 20; (Get-Service irl-agent).Status; (Invoke-RestMethod http://127.0.0.1:8788/health/detail).started_at
```

Expected: `Running`, and a start about 10 seconds after the first time, which is local while the start is in UTC. Window A on the Mac connects again by itself.

**Step 17. Let it crash while it is disabled.** Workstation Window A.

```powershell
sc.exe config irl-agent start= disabled; Stop-Process -Name irl-service -Force; Start-Sleep 90; Get-Service irl-agent | Format-List Status, StartType
```

Expected: `Stopped` and `Disabled`. Nothing started it again. **The service is now off.** Start it with the command at the end of Step 11. Expected: `Running`.

**Step 18. Restart the workstation.** This is the only workstation, so make sure first that it can be reached again.

1. The person on site stays there until this step has ended.
2. Workstation Window A: Step 2a of the Phase 2 runbook, directly before the restart. Expected: `RustDesk`, `Tailscale` and `sshd`, each `Running` and `Automatic`, the unattended mode of Tailscale, and no BitLocker protector that the step names as blocking. **If one of these fails, do not restart.** Record the step as not run, with the reason, and go on with the next part.
3. Nobody may have a turn or a booking. Everyone signs out of Windows. Then workstation Window A:

   ```powershell
   Restart-Computer -Force
   ```

Do not sign in at the workstation. When SSH works again, run `ssh <ssh-target> powershell` in Window M, and this command in that session:

```powershell
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime; $boot; quser; Invoke-RestMethod http://127.0.0.1:8788/health/detail; Get-WinEvent -FilterHashtable @{ LogName = "Application"; ProviderName = "IRL Agent"; StartTime = $boot } -ErrorAction SilentlyContinue | Format-List Id, Message
```

Expected: `No User exists for *`, so nobody is signed in, `status : ok`, and no event 300, 301 or 302. `engine` is `loading`, then `loaded`. The present model loads its weights in about 34 s once Basalt runs. The time from the start of Windows has not been measured. This also shows that the engine's start script still works after the installation has checked the folder above it. Open Window T again, and send a message in Window A. Expected: a reply.

Then close the SSH session, sign in on the workstation's desktop, and open workstation Window A there again as administrator. Later steps open Notepad, which shows nothing in an SSH session. The new window has lost its variables.

**Way back:** if the workstation does not answer, the person on site looks at it. If only the model is missing, use Step 8 of the Phase 1 runbook.

## Part 5: The engine and the watchdog

For this part, Window A on the Mac shows `/admin`, `9`, the System screen. `r` reads it again.

**Step 19. Stop the engine only.** Workstation Window A: the command of Step 23 in the Phase 4 runbook. Expected: one process ID. The service wakes the engine by itself, and after about a minute the System screen shows `Model: available.` The watchdog's log shows no line `watchdog.restarting`. It can show the state `unloaded` or `loading` before `loaded`, but the watchdog runs once a minute and may miss so short a reload.

**Way back, for every step of this part:** Step 8 of the Phase 1 runbook restarts Basalt by hand.

**Step 20. End the process on Basalt's port.** Workstation Window A.

```powershell
Get-Date; (Get-NetTCPConnection -State Listen -LocalPort 8080).OwningProcess | Select-Object -Unique | ForEach-Object { taskkill /F /PID $_ }
```

Expected: within about 2 to 3 minutes the watchdog's log shows `watchdog.restarting` and `watchdog.restarted`, and the events show 300, `The watchdog restarted Basalt because the model was not available.` After the load, `Model: available.` Record the time from the command to event 300.

**Step 21. Suspend Basalt, so that it hangs.** **Wait until 10 minutes after event 300,** because the watchdog leaves a new load alone for that time. Workstation Window A.

```powershell
Add-Type -Namespace Irl -Name Native -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);'; Get-Date; (Get-NetTCPConnection -State Listen -LocalPort 8080).OwningProcess | Select-Object -Unique | ForEach-Object { [Irl.Native]::NtSuspendProcess((Get-Process -Id $_).Handle) }
```

Expected: `0`, then the same as in Step 20. The suspended process is gone.

**Step 22. Do the same during maintenance.** Wait again until 10 minutes after event 300, and until the model is available. Window A: `/admin`, `3`, `m`, `Turn it on`. Expected: `Maintenance mode: on.` Run the command of Step 20, and wait 5 minutes. Expected: the watchdog's log shows the state `maintenance`, and there is no new event 300.

Turn maintenance mode off with `m`. Expected: the watchdog restarts Basalt within about 2 to 3 minutes, as in Step 20. **Do not leave maintenance mode on,** because it keeps everyone out.

**Steps 22a to 22f check the changes PA-414 to PA-417 of `docs/plans/review-fixes.md`.** They need a release that holds them, installed with Step 9 of `workstation-install.md`. Nobody can use the model during Steps 22b, 22d, 22e and 22f.

**Step 22a. Read the numbers of Windows.** Workstation Window A. The commands only read.

```powershell
$s = Get-Service irl-agent; [int]$s.Status; [int]$s.StartType; schtasks /Query /TN "<engine-task>" /XML | Select-String "<Settings>|Enabled|AllowStartOnDemand"; "exit $LASTEXITCODE"; schtasks /Query /TN "no such task" /XML; "exit $LASTEXITCODE"; netstat -ano -p TCP | Select-String ":8788 "; (Get-Process irl-service).Id
```

Expected: `4`, `2`, the settings of the task with `<Enabled>true</Enabled>` and without a `false` for `AllowStartOnDemand`, `exit 0`, an error with `exit 1`, and one line for port 8788 in the listening state whose last number is the process ID of `irl-service`. The System screen shows `Watchdog: last run less than a minute ago.` or `1 minute ago`.

**Step 22b. Let the control service hang.** **Wait until Windows has been up for 10 minutes,** and until the watchdog's log shows an answer of the service. Start a long reply in Window A. Workstation Window A.

```powershell
Add-Type -Namespace Irl -Name Native -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr process);'; $old = (Get-Process irl-service).Id; Get-Date; [Irl.Native]::NtSuspendProcess((Get-Process -Id $old).Handle); $old
```

Expected: `0`, and after 5 to 8 minutes event 303. The watchdog's log shows `watchdog.service_restarting` and `watchdog.service_restarted` once. `(Get-Process irl-service).Id` is a new number, the old process is gone, `Get-Service irl-agent` shows `Running`, and the client continues by itself. Record the time from the command to event 303, and how long the stop took: the time between the two log lines. There is no event 300, because Basalt was not touched.

**Way back:** `Restart-Service irl-agent`, or a restart of Windows.

**Step 22c. Stop the service on purpose.** Workstation Window A. Wait 10 minutes after the first command.

```powershell
sc.exe config irl-agent start= disabled; Stop-Service irl-agent; Get-Service irl-agent | Format-List Status, StartType
```

```powershell
Get-Service irl-agent | Format-List Status, StartType; sc.exe config irl-agent start= auto; Start-Service irl-agent
```

Expected: `Stopped` and `Disabled` both times, and no event 303, 304 or 305. Then repeat with `Stop-Service irl-agent` alone. Expected: the service stays stopped for 10 minutes. Start it again.

Then let it refuse its start: stop the service, rename `<data-dir>\irl.db` **and every file whose name starts with `irl.db-`** by adding `.aside`, start the service, and wait 15 minutes. Expected: `service.start_failed` in the service's log about once a minute, and no event 303, 304 or 305. Give the files their names back while the service is disabled and stopped, set it to `auto` and start it.

**Step 22d. A wrong and a disabled task.** Workstation Window A. Change `engine_task_name` in the configuration to a name that does not exist, and run Step 9 of `workstation-install.md` with the installed release. Expected: `Installation failed: Windows does not find the scheduled task that watchdog.engine_task_name names.`, and the service keeps running with the same process ID.

Leave the wrong name in place, wait 2 minutes, and end Basalt as in Step 20. Expected: event 302, which says that Basalt was not stopped. Put the right name back. Then turn maintenance mode on, wait 2 minutes and turn it off. Expected: event 300 at the earliest 10 minutes after event 302, and a loaded model. Last, run `Disable-ScheduledTask -TaskName "<engine-task>"` and Step 9 again. Expected: a refusal that says `is disabled`. **Enable the task again.**

**Step 22e. A refused configuration.** Workstation Window A. Add an unknown key such as `"typo": 1` to the configuration, and wait 11 minutes. Do not restart the service meanwhile. Expected: the System screen shows `Warning: the watchdog has not run since <time>.`, and the task's `LastTaskResult` is `2`. Remove the key. Expected: `Watchdog: last run` within a minute or two.

**Step 22f. A failure that lasts.** Rename the start script that `<engine-task>` runs, and end Basalt as in Step 20. Expected within about 40 minutes: event 300 three times, then event 301 once. Leave it for 5 hours. Expected: two more pairs of `watchdog.restarting` and `watchdog.restarted` in the log, about 2 hours apart, no other new line for them, no new event 300, and one open alert on the System screen whose time has not changed. Restart Windows. Expected: event 300 again 10 to 15 minutes after the start. Then give the script its name back. Expected: the model loads after the next attempt without any other action, and the alert is cleared. Record the lines of the log.

**Step 22g. Capture the raw end of a reply (PA-449, PA-451).** Do this while nobody uses the model, because the requests go to Basalt itself and not through the control service. The prompts are made up. The second one has about 40,000 tokens, which the present model reads in about 4 s. For a longer reading time, raise `4000` in the command to `30000`, about 300,000 tokens. Workstation Window A.

```powershell
$m = (Get-Content -Raw "<config-dir>\service.config.json" | ConvertFrom-Json).engine.upstream_model; $tool = @{ type = "function"; function = @{ name = "write"; description = "Writes a file"; parameters = @{ type = "object"; properties = @{ path = @{ type = "string" }; content = @{ type = "string" } }; required = @("path", "content") } } }; $ask = @("Say hello.", (("The quick brown fox jumps over the lazy dog. " * 4000) + "Say hello."), "Call the tool write once, for numbers.txt. The content is the numbers from 1 to 1500 in words, one on each line."); [IO.File]::WriteAllText("<secrets-dir>\raw.header", "Authorization: Bearer " + (Get-Content -Raw "<secrets-dir>\engine-api-key").Trim()); 0..2 | ForEach-Object { $b = @{ model = $m; stream = $true; stream_options = @{ include_usage = $true }; messages = @(@{ role = "user"; content = $ask[$_] }) }; if ($_ -eq 2) { $b.tools = @($tool) }; [IO.File]::WriteAllText("<secrets-dir>\raw-$_.json", ($b | ConvertTo-Json -Depth 9)); Get-Date -Format "HH:mm:ss.f" | Set-Content "<secrets-dir>\raw-$_.txt"; curl.exe --raw -isSN -H "@<secrets-dir>\raw.header" -H "Content-Type: application/json" --data-binary "@<secrets-dir>\raw-$_.json" http://127.0.0.1:8080/v1/chat/completions | ForEach-Object { (Get-Date -Format "HH:mm:ss.f") + " " + $_ } | Add-Content "<secrets-dir>\raw-$_.txt" }; Remove-Item "<secrets-dir>\raw.header"
```

```powershell
0..2 | ForEach-Object { "=== $_"; Get-Content "<secrets-dir>\raw-$_.txt" -TotalCount 14; "..."; Get-Content "<secrets-dir>\raw-$_.txt" -Tail 14; "comments:"; Select-String -Path "<secrets-dir>\raw-$_.txt" -Pattern '^\S+ :' | ForEach-Object Line | Select-Object -First 20 }
```

Expected for each of the three: status `200`, `Content-Type: text/event-stream`, and at the end a chunk with a `finish_reason` that is not `null`, or `data: [DONE]`, or both. Record for each: the headers `Transfer-Encoding` and `Connection`, which of the two signs came and in which order, whether an empty line follows the last one, and the line `0` that ends a chunked reply. Record also whether lines that start with `:` appear, with the time between them, and whether they appear before the first chunk, while Basalt reads the long prompt, and while it writes the tool call. The longest time without any line must be well below the stall limit of 60 seconds after the first one.

**If a reply ends with neither sign, stop and report.** The control service would record every such reply as `cut_off` and end it with the error `The model is not available right now.`

Then delete the files: `Remove-Item "<secrets-dir>\raw-*"`.

## Part 6: Other laptops and VS Code (V-11, V-21)

**Step 23. Install on Linux.** Add Person B first: Window A, `/admin`, `1`, `a`, `Person B`, `0000001`, `Staff`. Window L: the line of Step 13, then step 4 of "Install" in `client-install.md`, and `irl` in a new terminal. Sign in as Person B and send a message. Expected: as in Step 13, without a security warning, and a reply.

**Step 24. Install on Windows.** Window W.

```powershell
irm http://127.0.0.1:8787/install/install.ps1 | iex
```

Expected: as in Step 13, with no warning of SmartScreen or Defender. After `y` for the extension, VS Code's `code.cmd` installs it. `Open a new terminal, then run irl.` In a new Window W, run `irl`, sign in as Person B and send a message. Record the versions of Windows and of OpenSSH, which `ssh -V` shows.

Then try `irl run` while somebody else has the machine.

1. Window W: `/release`, then quit. Window A: send a message as the admin, which takes the machine.
2. Window W: `irl run "Say hello."` Expected: a line that names who has the machine and the place in the queue, written to the console.
3. Window W: press Ctrl+C, and answer `Y` or `N` to `Terminate batch job (Y/N)?`, which Windows asks. Expected: the command ends, and the window takes commands as before. Window A, `/queue`: after a moment, nobody waits.
4. Window A: end the turn in `/queue`. Window W: `irl run "Say hello." > reply.txt; Get-Content reply.txt`. Expected: only the reply in the file.

If a Windows with an OpenSSH older than 8.1 is available, run the line there too. Expected: `This computer's OpenSSH is older than 8.1, which the release signature needs. Update OpenSSH and run this again.`, and nothing installed. Otherwise record that this was not tested.

**Step 25. Use the client in VS Code (V-21).** Window M, after quitting VS Code:

```sh
export PATH="$HOME/.irl-agent/bin:$PATH"; cd ~/irl-acceptance/project && code .
```

Then Step 37 of the Phase 3 runbook from `Open AGENTS.md` on. Expected: the results named there. For the card, Person B sends a message in Window L or Window W and so holds the machine, the admin presses `j` in `/queue` in VS Code, and Person B runs `/release`. Without another laptop, leave out the card and record that. Quit VS Code at the end.

## Part 7: Upgrade, and go back

Do Parts 7 and 8 in one sitting. Part 8 deletes everything recorded since Step 27.

**Step 26. Prepare two dashboard links.** Window A: `/admin`, `0`, then `a` for `Viewer A`. Open the link in Chrome and press `Open the dashboard`. Expected: the dashboard. Add `Viewer B`, open that link in Safari, and **do not press the button.** Leave both pages open.

**Step 26a. Let the signature check run out of time (PA-419).** This shows that Windows ends an `ssh-keygen` that hangs. The release must not be in `C:\Program Files\IRL Agent\releases` yet, because the signature of one that is there is not checked again. So do this **before Step 27**. Window M: `ssh <ssh-target> powershell`, and in that session the command of item 3 in Part 1 of `upgrades.md`.

Expected after 30 seconds: `Installation failed: ssh-keygen did not finish the signature check. In an SSH session it never does.` and the advice to use the desktop. Then, in the same session:

```powershell
Get-Process ssh-keygen -ErrorAction SilentlyContinue; Get-ChildItem "C:\Program Files\IRL Agent\releases" | ForEach-Object Name; (Get-Service irl-agent).Status
```

Expected: no process, no folder `0.4.91` or `0.4.91.partial`, and `Running`. If the check succeeds instead, OpenSSH no longer has the fault. Record its version, and leave out Step 27, which this has done.

**Step 27. Upgrade the service to 0.4.91.** Workstation Window A: Part 1 of `upgrades.md`, with `<test-releases>\0.4.91`, which is already copied. Expected: the three sentences of item 3 there. Record the name of the copy. On the System screen, `Service 0.4.91`.

**Way back:** Part 2 of `upgrades.md`, which Step 31 tries in any case.

**Step 27a. Upgrade across a change of the schema (PA-421).** Only for a pair of releases whose `release.txt` files name different schemas. After Step 27, the service runs, the System screen shows the new schema, and the copy in `<admin-dir>\pre-upgrade` is the only new file there. Record the size of the database and how long the command took.

**Step 28. Change one file that laptops download.** Workstation Window A.

```powershell
$f = "<install-dir>\releases\0.4.91\client\plugin\server.js"; Copy-Item $f "<admin-dir>\server.js.saved" -ErrorAction Stop; Add-Content $f "//"
```

Quit every client on the Mac. Window M: `~/.irl-agent/bin/irl-update`. Expected: `client/plugin/server.js does not match the signed release. Nothing was changed.` The client in Window A still starts, and `cat ~/.irl-agent/install.json` still names 0.4.90.

Put the file back. Workstation Window A:

```powershell
Copy-Item "<admin-dir>\server.js.saved" $f -ErrorAction Stop; Remove-Item "<admin-dir>\server.js.saved"; (Get-FileHash $f).Hash.ToLower(); Select-String -Path "<install-dir>\release.txt" -Pattern "client/plugin/server.js$" | ForEach-Object Line
```

Expected: the same value twice.

**Step 29. Update each laptop.** Quit every client first. Windows M, L and W: `irl-update`, then `irl-update` again. On the Mac, write `~/.irl-agent/bin/irl-update`. Expected: `IRL Agent 0.4.91 is installed.`, then `IRL Agent 0.4.91 is up to date.` No question is asked, and the sign-in stays. On Windows, the program has replaced itself while it ran. After the second run, `Get-ChildItem "$env:LOCALAPPDATA\irl-agent\bin"` shows no `irl-update.exe.old`.

Then go back and forward on each laptop: `irl-update --previous`. Expected: `IRL Agent is back on 0.4.90. Run irl-update to return to the newest release.`

**Step 30. Ask for the update.** **Do this only when nobody works.** From item 2 to item 4, every client older than 0.4.91 is locked out of the model, which includes every staff laptop with the client of an earlier phase.

1. Window A: `/admin`, `7`, and set `Recommended client version` to `0.4.91`. Start `irl` in Window L or W, which runs 0.4.90. Without another laptop, use the Mac, whose admin screens keep working. Expected: `IRL Agent 0.4.91 is available. Run irl-update to update.`
2. Window A: set `Oldest client version allowed` to `0.4.91`, and send a message in the other client. Expected: the dialog `IRL Agent needs an update`, and `IRL · update needed · run irl-update`.
3. Quit every client, then run `irl-update` on every laptop of this run, the Mac included, and start the client, in Window A too. Expected: the client works again.
4. **Empty both settings, in the client that was started again in Window A.** Expected: both show `none (default)`. **Do not leave this step before they do,** because the staff stay locked out until then.

## Part 8: Go back to 0.4.90

**Step 31. Roll back.** Make a booking for tomorrow in Window A first. It shows later that the older database is in place. Workstation Window A: Part 2 of `upgrades.md`, with `0.4.90` as `<old>` and `0.4.91` as `<new>`. No key was added to the configuration for 0.4.91. The schema numbers are equal, so item 3, the restore, would not be needed. **Do it nevertheless,** because a later release may need it.

Expected: `Database restored.`, then `Release 0.4.90 is installed, and the service irl-agent is running.`, `The database from before is kept for 30 days in <admin-dir>\pre-upgrade\irl-0.4.91-to-0.4.90-<time>.db.` and `Laptops keep getting release 0.4.91 of the client.`

**If it stops halfway,** the service is disabled. Run the same item again, as its text says. Do not start the service by hand between items 3 and 4.

**Step 32. Check what came back.**

1. Window A: the client works without a new sign-in. The booking of Step 31 is gone. On the System screen, `Service 0.4.90`. The Audit log is `intact` and shows `The setup tool replaced the database with an earlier copy.`
2. Chrome: reload the dashboard. Expected: `This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.`
3. Safari: press `Open the dashboard` on the page that was left open. Expected: the same sentence.
4. Window A: `/admin`, `0`, then `c` on Viewer A. Expected: the link at once, without a question, because the restore has ended every link and sign-in. Open it in Chrome and press the button. Expected: the dashboard.
5. Do the comparison in Part 4 of `backup-and-restore.md`.

**Step 33. Install 0.4.91 again.** Workstation Window A: item 3 of Part 1 of `upgrades.md`. Expected: as in Step 27. The rest of the run uses 0.4.91.

## Part 9: Backups

**Step 34. Create a test key and turn backups on.** Window M:

```sh
age-keygen -o ~/irl-acceptance/backup-key.txt
```

Expected: `Public key: age1pq1` and a long line. Then Part 2 of `backup-and-restore.md`, items 2 to 5, with `<destination>` and this one key. The installed release is `C:\Program Files\IRL Agent\releases\0.4.91`. Expected: `Backup finished:` on the System screen. `<destination>` holds the file that it names, `irl-keys-<key id>.age`, and usually one earlier backup, which the service made when it started. This shows that the real age works under the service account. Record how long the backup took, and its size.

If Q-08 has been answered with a network share, do this step with the share as well, and record whether the service account can write to it (Gaps, item 9). If `<admin-dir>` lies on another drive than `<data-dir>`, Step 31 has also shown that replaced files move between drives. Record which case applied.

**Way back:** if the service does not start with the new section, remove `backup` from the configuration and run `install-release` again with the installed release.

**Step 35. Make a backup that takes minutes.** A small database is backed up in seconds, so a stand-in waits before it starts the real age. Its name holds the seconds. Window M:

```sh
cd ~/irl-acceptance && printf '%s\n' 'await Bun.sleep(Number(/-(\d+)\.exe$/i.exec(process.execPath)[1]) * 1000); const p = Bun.spawn(["C:\\Program Files\\IRL Agent\\releases\\0.4.91\\service\\age.exe", ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"], windowsHide: true }); process.exit(await p.exited);' > slow.ts && bun build --compile --target=bun-windows-x64 --outfile slow-90.exe slow.ts && scp slow-90.exe "<ssh-target>:<test-releases>/"
```

Workstation Window A. The service account may only start programs from a folder such as one below `C:\Program Files`.

```powershell
New-Item -ItemType Directory "C:\Program Files\IRL Agent Test" | Out-Null; 90, 150 | ForEach-Object { Copy-Item "<test-releases>\slow-90.exe" "C:\Program Files\IRL Agent Test\slow-$_.exe" }; notepad "<config-dir>\service.config.json"
```

1. Add `"age_path": "C:/Program Files/IRL Agent Test/slow-90.exe"` to the `backup` section, and run `install-release` again with the installed release. On the System screen, press `b`. A backup starts age twice, so this takes about 3 minutes. Expected: `The backup is running. This can take a few minutes.`, then `Backup finished:`. The client stays usable meanwhile.
2. Change `slow-90` to `slow-150`, apply it, and press `b`. Expected after 4 minutes: `The backup failed: the encryption tool failed.`, no `.partial` file in `<destination>`, and no process `slow-150` in `Get-Process`. Within a minute, the alert `Backups are failing: the encryption tool failed.`
3. Remove `age_path`, apply it, and press `b`. Expected: `Backup finished:`, and the alert clears.

This shows the limits with a stand-in. Record that the real age was never stopped halfway.

**Step 36. Decrypt a backup on the Mac.** Chrome must be signed in to the dashboard of Viewer A (Step 32), because Step 37 needs a browser that was signed in before the backup. Press `b` once more. Window M, with the newest name and forward slashes:

```sh
cd ~/irl-acceptance && scp "<ssh-target>:<destination>/irl-backup-*.age" "<ssh-target>:<destination>/irl-keys-*.age" . && age -d -i backup-key.txt -o irl.db irl-backup-<date>-<time>-<key id>.db.age && age -d -i backup-key.txt -o student-id-key irl-keys-<key id>.age && ls -l irl.db student-id-key
```

Expected: both files, and no error.

**Step 37. Do the drill.** Part 5 of `backup-and-restore.md`, with the files of Step 36. Start the second service of item 5 in **workstation Window S**, so that workstation Window A stays free. Expected: the results named there. In item 7, Chrome, which is signed in at port 8787, is refused at port 28787. The service in use runs during the whole drill. **Do Step 38 before item 8, which deletes the folders.**

**Step 38. Put a replaced database back by hand, in the drill.** The commands for this have never run on a real machine, so they are tried where nothing can be lost.

1. Workstation Window A: kill the second service, and only that one, so that it leaves its newest changes beside the database.

   ```powershell
   Stop-Process -Id (Get-NetTCPConnection -State Listen -LocalPort 28787).OwningProcess -Force; Get-ChildItem "<drill>\data"; (Get-Service irl-agent).Status
   ```

   Expected: `irl.db` and `irl.db-wal`, and `Running` for the service in use.
2. Copy the two decrypted files to `<drill>\admin\restore\` again, and run the restore of item 4 of the drill again. Expected: `Database restored.`, and the new `replaced-<time>` folder holds `irl.db`, `irl.db-wal` and `student-id-key`.
3. Workstation Window A: both commands of item 4 under "To go back to the replaced database" in `backup-and-restore.md`, with `<drill>\data`, `<drill>\secrets`, `<drill>\admin` and `<drill>\admin\aside` as the folders. Leave out items 1 and 7 there, which concern the service in use. Expected: the results named there.
4. Workstation Window S: start the second service again, as in item 5 of the drill. Expected: `service.started`. Repeat item 6 of the drill. Expected: the same answers.

Then finish the drill with item 8.

## Part 10: Alerts

**Step 39. Keep the model down for more than 10 minutes.** Nobody can use the model meanwhile. Workstation Window A: switch the watchdog off, so that it does not repair the fault.

```powershell
Disable-ScheduledTask "IRL Agent watchdog" | Format-List State
```

Expected: `Disabled`. After 10 minutes the System screen also warns that the watchdog has not run. Then stop Basalt with the first command of Step 24 in the Phase 4 runbook, and wait 11 minutes.

Expected, in Window A on the Mac:

1. The status line ends with `· 1 alert`, when the whole line has room for it.
2. `/admin` shows `1 alert is unread. Open System (9) to read it.`
3. The System screen shows `The model has been down since <time>, outside maintenance.` Press `a`. Expected: `(read by <name>)` after the sentence, and the banner and the count disappear.

Workstation Window A, the events: 100 with the same sentence. The service account wrote it. If it is missing, look for `alert.` in the service's log (Gaps, item 8).

**Step 40. Bring the model and the watchdog back.** Workstation Window A. **Do not leave this step out.**

```powershell
Start-ScheduledTask -TaskName "<engine-task>"; Enable-ScheduledTask "IRL Agent watchdog" | Format-List State
```

Expected: `Ready` or `Running`. When the model is loaded, the System screen shows `Cleared:` before the sentence, and the events show 101.

**Step 40a. Break the audit chain, in the drill (PA-418).** Never do this to the database in use. Do Step 37 up to item 4 with fresh copies of the decrypted files. Before item 5, delete one entry in the drill's database. Workstation Window A:

```powershell
$env:IRL_DB = "<drill>\data\irl.db"; 'const { Database } = require("bun:sqlite"); const db = new Database(process.env.IRL_DB); console.log(db.query("DELETE FROM audit_log WHERE id = (SELECT id FROM audit_log ORDER BY id LIMIT 1 OFFSET 1) RETURNING id").get()); db.close();' | bun run -
```

1. Start the second service (item 5 of the drill). Expected: a line `alert.raised` with `The audit log was changed or damaged at entry <n>`, where `<n>` is the entry after the deleted one. The events show 140 with the same sentence.
2. Stop it with Ctrl+C. Copy the database to `<drill>\admin\restore\irl.db`, and run `verify-backup` on it. Expected: `audit chain BROKEN at entry <n>`, and `$LASTEXITCODE` is `3`.
3. Run the restore of item 4 of the drill without `--keys`. Expected: `Restore failed: The audit chain of this copy is broken at entry <n>`. Run it again with `--allow-broken-chain`. Expected: `Warning:` and then `Database restored.`
4. Finish with item 8 of the drill.

**Step 40b. Unmatched sign-ins, in the drill (PA-436 in `docs/plans/review-fixes.md`).** Step 40a deleted the drill, so do Step 37 up to item 5 with fresh copies of the decrypted files. In a second elevated window, send 20 attempts whose student IDs have a letter, so that none can be a person's:

```powershell
1..20 | ForEach-Object { try { Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:28787/api/device/enroll" -Headers @{ "X-IRL-Client-Version" = "99.0.0" } -ContentType "application/json" -Body (@{ student_id = "drill$_"; device_name = "Drill"; platform = "windows" } | ConvertTo-Json) } catch { [int]$_.Exception.Response.StatusCode } }
```

Expected: `401` 20 times. Within a minute, the service prints `alert.raised` with `20 sign-in attempts within 24 hours used a student ID that no account has, most recently at <time>.`, and event 130 has the same sentence. No line holds `drill1`. Finish with item 8 of the drill.

**When this alert appears in use,** somebody may be guessing student IDs, or a person's ID was stored wrong and they keep trying. Look at the security events on the System screen and ask who had trouble signing in. Correct a wrong ID with `i` on the People screen. Otherwise look on the Audit log screen for devices enrolled since the attempts began, ask their owners, and remove a device that nobody knows. A person can require a one-time code for new devices in `/devices`. Then mark the alert as read. It comes back after 20 more such attempts. `Sign-ins were paused after repeated failures` is the same alert for attempts that reached a limit.

## Part 11: The settings of Windows

**Step 41. Read the settings of section 13.2.** Workstation Window A. Every command only reads. Compare each result with the list, change nothing in this step, and record each difference as a follow-up. Record numbers of accounts, not their names.

| Setting | Command | Expected |
|---|---|---|
| No sleep, no hibernation | `powercfg /query SCHEME_CURRENT SUB_SLEEP` | `0x00000000` for sleep and hibernation on AC power |
| Power after a failure | None. It is set in the firmware | The owner confirms that the machine powers on by itself |
| Restarts by Windows Update | `Get-ItemProperty HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings \| Format-List ActiveHours*` | Restarts only outside lab hours. The window waits for Q-12 |
| Clock | `Get-Service W32Time \| Format-List Status, StartType; w32tm /query /status` | `Running`, with a recent synchronization |
| Screen lock | `Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System \| Format-List InactivityTimeoutSecs` | A number above 0, or the owner names the other setting that locks it |
| Accounts | `Get-LocalUser \| Where-Object Enabled \| Measure-Object; Get-LocalGroupMember -SID S-1-5-32-544 \| Measure-Object` | Only the accounts that the owner knows, and no other administrator |
| Defender | `Get-MpComputerStatus \| Format-List RealTimeProtectionEnabled, AntivirusSignatureLastUpdated` | `True`, and a recent date |
| Page file | `(Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management").ClearPageFileAtShutdown` | `1` |

In the table, `\|` stands for `|`.

## Part 12: Clean up

The workstation keeps running the test release 0.4.91 until the real 0.5.0 is installed. That happened on 2026-12-23 (`docs/results/release-0.5.0-install.md`). In a repeat run, the next real release takes its place here and in Steps 44 and 46. **Keep the order of these steps.** After Step 44, `install-release` refuses to run, because its trust file is missing.

**Step 42. Remove the backup section.** Workstation Window A: delete the whole `backup` section from the configuration. A section without a key is refused, so the section goes with the test key. Run `install-release` again with the installed release. Expected: the service runs, and the System screen shows `Last backup: not set up yet.` **From now on there is no nightly backup** until a real key exists.

**Step 43. Withdraw the test client.** Workstation Window A. Until a real release is installed, nobody can install or update a client.

```powershell
Remove-Item -LiteralPath "<install-dir>\release.txt", "<install-dir>\install.sh", "<install-dir>\install.ps1"; Remove-Item -LiteralPath "<install-dir>\releases" -Recurse; curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:8787/install/release.txt
```

Expected: `404`.

**Step 44. Stop trusting the test key.** Workstation Window A. The file is renamed and not deleted, because it is needed again if the test release has to be installed once more.

```powershell
Rename-Item "<config-dir>\allowed_signers" "allowed_signers.test"; Test-Path "<config-dir>\allowed_signers"; (Get-Service irl-agent).Status
```

Expected: `False` and `Running`. The service does not read this file.

**Until 0.5.0 is installed, every `install-release` needs three things,** whether it repairs a folder, applies a changed configuration or goes back to 0.4.90. Without the first, it answers `release.allowed_signers_file cannot be used.` and changes nothing, so a service that was stopped for the repair stays down.

1. Rename the file back. Workstation Window A:

   ```powershell
   Rename-Item "<config-dir>\allowed_signers.test" "allowed_signers"
   ```

2. Run the command.
3. Repeat Steps 43 and 44, because the command publishes the test client again.

**Step 45. Remove the test data.**

1. Window A: check that maintenance mode is off and that the Settings screen shows the values from before the run. Disable Person B on the People screen, and remove Viewer A and Viewer B. Then remove the admin's device of this run on the Devices screen. It is the one marked `this device`, and it comes last, because its removal signs this client out. **Keep the device of the client that was moved aside,** which was enrolled earlier.
2. Each test laptop: items 2 to 5 of "Remove" in `client-install.md`. A laptop whose client stays in use needs the real keys later, as "When the release keys were replaced" in the same guide says.
3. The Mac: quit every client and VS Code, then do items 2, 3 and 5 of "Remove" in `client-install.md` there too. Item 2 takes out only the `PATH` line that the test installer added. Item 3 deletes `~/.irl-agent`, which is the test client. Item 5 comes before the next command, because VS Code does not replace an extension with an older one by itself.

   If a client was moved aside, bring it back. Window M:

   ```sh
   [ ! -e ~/.irl-agent ] && mv ~/.irl-agent-before ~/.irl-agent && cd ~/irl-acceptance/phase-4 && bun client/src/setup.ts --service http://127.0.0.1:8787 --vscode
   ```

   Answer `y` for the extension if that client had it. Then start `~/.irl-agent/bin/irl` in Window A. Expected: no sign-in, and the earlier conversations.
4. Workstation Window A. Check each path before pressing Enter, because this cannot be undone. Do **not** delete `C:\Program Files\IRL Agent`.

   ```powershell
   Remove-Item -LiteralPath "<destination>", "<test-releases>", "C:\Program Files\IRL Agent Test" -Recurse
   ```

   Choose another folder than `<destination>` for the real backups.

**Step 46. Delete the keys and the scratch clone.** Window M. This deletes the test signing key, the test backup key and the decrypted database, and cannot be undone.

```sh
rm -rf ~/irl-acceptance
```

Stop the port forwards. Record in the results that the backup destination and its keys wait for Q-08.

**When the real 0.5.0 is ready,** install it with Steps 1 and 3 to 5 of `workstation-install.md` and then Step 9. Step 3 says "only for the first install". It is needed once more here, because the trust file was renamed. When 0.5.0 runs, delete the old file. Workstation Window A:

```powershell
Remove-Item "<config-dir>\allowed_signers.test"
```

## Part 13: A week in use (V-13)

**Step 47. Let the service run for a week.** It starts after Step 46. People use the service as usual. Workstation Window A, at the start, once in between and at the end:

```powershell
Get-Date; Get-Process irl-service | Format-List StartTime, WorkingSet64, HandleCount; Get-WinEvent -FilterHashtable @{ LogName = "System"; ProviderName = "Service Control Manager"; Id = 7031, 7034; StartTime = (Get-Date).AddDays(-7) } -ErrorAction SilentlyContinue | Where-Object { $_.Message -match "IRL Agent" } | Format-List TimeCreated, Message
```

Expected: the same `StartTime` each time, a `WorkingSet64` that does not keep growing, and no crash after the start of the week. The crashes of Steps 16 and 17 can appear in the first reading. A restart of Windows explains a new `StartTime`. Record the three readings. If the service crashes or its memory keeps growing, the fallback in section 14 applies.

After 14 days, check that `<logs-dir>` and `<admin-dir>\watchdog` hold no log file that is older than 14 days.

## Results

Record the run in `docs/results/phase-5-acceptance.md`, in the form of `docs/results/phase-3-acceptance.md`: the date, the versions (macOS, Linux, Windows on both machines, OpenSSH, VS Code, Basalt, Bun, age, the repository commit), each step's result and recorded values, and any deviation with its reason. List what was not tested, with the reason. The results contain no private key, code or link, no student ID other than `0000001`, no name other than those used here, and no private path or address.
