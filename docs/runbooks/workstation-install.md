# Install the service on the workstation

This runbook moves the control service from the window it has run in since Phase 1 to a Windows service under its own account, and installs a release. It is for an administrator of the workstation. `PA-nn` refers to `docs/plans/phase-5-rollout-engineering.md`.

The workstation was moved on 2026-12-21, so Part 2 is needed again only on a new machine. Later releases need only Parts 1 and 3. The rollback of a later release is in `docs/runbooks/upgrades.md`.

## How to use this runbook

- **Window A** is a Windows PowerShell 5.1 window opened with "Run as administrator". **Window S** is the elevated window in which the Phase 4 service runs. Both can be used over a desktop connection such as RustDesk. Not directly in an SSH session: there `ssh-keygen -Y verify` does not return on OpenSSH for Windows 9.5p2, so no command that checks a release signature, `install-release` included, can finish. "When only SSH is available" below has the way around it.
- Each command is one line. Replace every placeholder before pressing Enter.
- Choose a time when nobody works or has a booking, because everyone loses the connection while the service is stopped.
- Record the results in `docs/results/`, without paths inside a person's profile, keys or names.

| Placeholder | Meaning |
|---|---|
| `<data-dir>`, `<secrets-dir>` | The folders of the service in use, from Step 4 of `docs/runbooks/phase-1-acceptance.md` |
| `<config-dir>` | A new folder for the configuration, such as `C:\ProgramData\irl-agent-config`. It must not lie inside `<data-dir>` |
| `<admin-dir>`, `<logs-dir>`, `<install-dir>` | Three folders that do **not** exist yet, such as `C:\ProgramData\irl-agent-admin`, `C:\ProgramData\irl-agent-logs` and `C:\ProgramData\irl-agent-install`. The command creates them |
| `<release-dir>` | The folder of the release on the workstation, such as `C:\ProgramData\irl-agent-release\0.6.0` |
| `<engine-task>` | The name of the scheduled task that runs Basalt. On the workstation it is `IRL Strata`, a name from before Basalt |
| `<public-url>` | The address that laptops use, `https://<host>`. Until the network path exists, an https address that is reachable only inside the owner's private network, or the loopback address of a port forward, such as `http://127.0.0.1:8787` |
| `<repo-dir>` | The repository copy that the Phase 4 service runs from. It is kept, because going back needs it |

Write each folder with its full name. A short name such as `PROGRA~1`, a drive letter made with `subst`, and a link are refused.

Choose folders below `C:\ProgramData`. The command refuses a folder when another account could rename, delete or take over a folder above it, which is normal for folders on other drives. If the command names such a folder, choose a place directly below `C:\ProgramData`, such as `C:\ProgramData\irl-agent-config`. If `<data-dir>` or `<secrets-dir>` lies below it, move that folder there while the service is stopped, change its path in the configuration, and repeat Step 8. Do not close `C:\ProgramData\irl-agent` itself with the command in Step 8, because the start script of the engine lies there.

### When only SSH is available

If only SSH is available, start Step 4 and Step 9 through WMI. Such a process does not belong to the SSH session, so the signature check finishes (`docs/results/phase-5-acceptance.md`, F-2). Use an elevated session, and write the output into the closed folder of Step 1. `<parent>` is that folder, the one that holds `<release-dir>`. The other steps run in the session itself, but Notepad opens no window there, so edit the configuration of Step 7 in another way.

The commands of items 1 and 2 were run in this form on 2026-12-23, for release 0.5.0 (`docs/results/release-0.5.0-install.md`), and releases 0.6.0, 0.6.1 and 0.6.2 were installed in the same way on 2026-12-24 (`docs/results/release-0.6.0-install.md`, `docs/results/release-0.6.1-install.md`, `docs/results/release-0.6.2-install.md`), release 0.7.0 on 2026-12-25 (`docs/results/release-0.7.0-install.md`), release 0.7.1 on 2026-12-26 (`docs/results/release-0.7.1-install.md`), release 0.8.0 on 2026-12-30 (`docs/results/release-0.8.0-install.md`), release 0.8.1 on 2026-12-31 (`docs/results/release-0.8.1-install.md`), and release 0.9.0 on 2027-01-02 (`docs/results/release-0.9.0-install.md`).

1. Prepare the command. For Step 4:

   ```powershell
   $out = "<parent>\out.txt"; $c = "cmd.exe /d /v:on /s /c `"`"%SystemRoot%\System32\OpenSSH\ssh-keygen.exe`" -Y verify -f `"<config-dir>\allowed_signers`" -I irl-release -n irl-release -s `"<release-dir>\release.txt.sig`" < `"<release-dir>\release.txt`" > `"$out`" 2>&1 & echo exit !errorlevel! >> `"$out`"`""
   ```

   For Step 9:

   ```powershell
   $out = "<parent>\out.txt"; $c = "cmd.exe /d /v:on /s /c `"`"<release-dir>\service\irl-setup.exe`" install-release --config `"<config-dir>\service.config.json`" --release-dir `"<release-dir>`" > `"$out`" 2>&1 & echo exit !errorlevel! >> `"$out`"`""
   ```

2. Start it, wait for it and read the output.

   ```powershell
   $p = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $c }; $p.ReturnValue; Wait-Process -Id $p.ProcessId -Timeout 600 -ErrorAction SilentlyContinue; Get-Content $out
   ```

   Expected: `0`, which means that the process started, then the output that the step names, and `exit 0` as the last line. If there is no `exit` line, the command is still running. Do not start it again. If the session drops, the process goes on: read the file again later with `Get-Content "<parent>\out.txt"`.

`create-admin` checks no signature, so it runs in an SSH session. It asks for the student ID, and `-t` opens a terminal for the answer. From a terminal on macOS or Linux, when the default shell of SSH on the workstation is PowerShell:

```
ssh -t <ssh-target> "& 'C:\Program Files\IRL Agent\releases\<version>\service\irl-setup.exe' create-admin --config '<config-dir>\service.config.json' --name '<display name>'"
```

`<ssh-target>` is the workstation's account and name for SSH, and `<version>` is the installed release. Keep the single quotes around the path: with double quotes, PowerShell splits it at the space. An apostrophe in the name is doubled (`''`). The student ID is visible while it is typed. Expected: `Student ID: `, then the number of the account and a one-time code, which is valid for 10 minutes.

## Part 1: Check the release by hand

The programs of a release run with administrator rights, and a program cannot vouch for itself. So the release is checked with Windows' own tools before anything in it is started.

**Step 1. Make a folder that only administrators can write, and copy the release into it.** Window A.

```powershell
$parent = Split-Path "<release-dir>"; $a = New-Object Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"); [IO.Directory]::CreateDirectory($parent, $a) | Out-Null; "Owner: " + (Get-Acl $parent).Owner; icacls $parent
```

Expected: `Owner: BUILTIN\Administrators`, and `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM` with `(OI)(CI)(F)`, and nobody else. The command creates the folder already closed and does not change one that exists. **If the owner or the list differs, choose a new folder.** The owner of a folder can always change its permissions, and so replace a program in it.

Then copy the complete release folder, with `release.txt.sig`, to `<release-dir>`.

**Step 2. Create the folder for the configuration.** Window A. Only for the first install.

```powershell
if (Test-Path "<config-dir>") { "<config-dir> exists already: choose a new folder" } else { $a = New-Object Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"); [IO.Directory]::CreateDirectory("<config-dir>", $a) | Out-Null; "Owner: " + (Get-Acl "<config-dir>").Owner; icacls "<config-dir>" }
```

Expected: the same owner and the same two entries as in Step 1.

**Step 3. Write the trust file.** Window A. Only for the first install, and when the only release key was lost or exposed (`release.md`). The line comes from `release/allowed_signers` in a reviewed clone of the repository, **never from the release folder**. It has three words: `irl-release`, `ssh-ed25519` and the key.

```powershell
[IO.File]::WriteAllText("<config-dir>\allowed_signers", "<line>`n"); Get-Content "<config-dir>\allowed_signers" | ForEach-Object { $_.Substring(12) | & "$env:SystemRoot\System32\OpenSSH\ssh-keygen.exe" -l -f - }
```

Expected: one line that starts with `256 SHA256:`. Compare the fingerprint with the one that the owner wrote down when the key was created. **If it differs, stop.** While a key is being replaced, the file in the repository holds two lines. Then write both, with `` `n `` between them, and compare both fingerprints.

**Step 4. Check the signature.** Window A. `Start-Process` hands the file to the program as it is. The pipe of PowerShell 5.1 would change it.

```powershell
(Start-Process "$env:SystemRoot\System32\OpenSSH\ssh-keygen.exe" -ArgumentList '-Y verify -f "<config-dir>\allowed_signers" -I irl-release -n irl-release -s "<release-dir>\release.txt.sig"' -RedirectStandardInput "<release-dir>\release.txt" -NoNewWindow -Wait -PassThru).ExitCode
```

Expected: `Good "irl-release" signature for irl-release`, with the fingerprint of Step 3, and `0`.

**Step 5. Check every file.** Window A.

```powershell
$dir = "<release-dir>"; $want = Get-Content "$dir\release.txt" | Where-Object { $_ -like "file *" } | ForEach-Object { $_.Substring(5) }; $have = Get-ChildItem $dir -Recurse -File -Force | ForEach-Object { $name = $_.FullName.Substring($dir.Length + 1).Replace("\", "/"); if ($name -notin "release.txt", "release.txt.sig") { (Get-FileHash -LiteralPath $_.FullName).Hash.ToLower() + " " + $name } }; $bad = Compare-Object $want $have; if ($bad) { $bad } else { "All $($want.Count) files match, and there is no other file" }
```

Expected: the line that starts with `All`. Any other line names a file that is missing, changed or not part of the release. **If a check fails, do not run anything from this folder.** Delete it and copy the release again.

## Part 2: Move from the window to the service

Do this once.

**Step 6. Stop the service in Window S** with Ctrl+C. Nothing may use the database from here on. Expected, in Window A: no output from

```powershell
Get-NetTCPConnection -State Listen -LocalPort 8787,8788 -ErrorAction SilentlyContinue
```

**Step 7. Move the configuration out of the data folder.** Window A. The service account will be able to change `<data-dir>`, and the watchdog, which runs as SYSTEM, reads the configuration.

```powershell
Copy-Item "<data-dir>\service.config.json" "<config-dir>\service.config.json.pre-phase-5" -ErrorAction Stop; Move-Item "<data-dir>\service.config.json" "<config-dir>\service.config.json" -ErrorAction Stop; notepad "<config-dir>\service.config.json"
```

In Notepad, add these keys beside `data_dir`, and leave the others as they are. Write paths with forward slashes, because JSON requires a backslash to be doubled.

```json
"admin_dir": "<admin-dir>",
"logs_dir": "<logs-dir>",
"install_dir": "<install-dir>",
"public_url": "<public-url>",
"watchdog": { "engine_task_name": "<engine-task>" },
"release": { "allowed_signers_file": "<config-dir>/allowed_signers" },
```

If the configuration has a section named `strata`, as a configuration made before 2026-12-08 does, rename it to `engine` in the same edit. The service refuses the old name.

`engine.api_key_file` must lie in `<secrets-dir>`. If it points somewhere else, copy that file into `<secrets-dir>` and change the value. Do not add the `backup` section yet. It is described in `docs/runbooks/backup-and-restore.md`.

**Step 8. Check the permissions of the three folders.** Window A.

```powershell
"<config-dir>", "<data-dir>", "<secrets-dir>" | ForEach-Object { "Owner: " + (Get-Acl $_).Owner; icacls $_ }
```

Expected: `BUILTIN\Administrators` or your own account as the owner, then `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM` with `(OI)(CI)(F)`, and nobody else. **If another account owns a folder, stop:** it could have changed what the folder holds. Find out whose account it is. If an administrator set up the folder with it and confirms that, run the command below for the folder, which makes Administrators the owner. Otherwise do not install: follow items 3 and 4 of "Going back to the foreground service", and have the contents of the folder examined first.

The command refuses a folder that lets in anyone else. If a list is longer, run this for that folder and check it again. **Use it only before the first install.** Later it would, except on `<admin-dir>`, also remove the entry of the service account, and "Repairing a folder that is already set up" applies instead. `icacls` is not enough here, because it can keep an entry that the folder inherited.

```powershell
$a = New-Object Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)", "Owner, Access"); [IO.Directory]::SetAccessControl("<folder>", $a)
```

## Part 3: Install the release

**Step 9. Run the command.** Window A.

```powershell
& "<release-dir>\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "<release-dir>"
```

Expected:

```
Release <version> is installed, and the service irl-agent is running.
The database from before is kept for 30 days in <admin-dir>\pre-upgrade\irl-none-to-<version>-<time>.db.
Laptops get release <version> of the client from <public-url>.
```

`<version>` is the version of the release. For a later release, the name of the copy starts with `irl-<old>-to-<version>-`, where `<old>` is the version installed before.

The command first checks that Windows has the scheduled task named in `watchdog.engine_task_name`, that it is enabled, and that it can be started on demand. Otherwise it refuses, and the service keeps running.

If it fails, it prints one sentence that starts with `Installation failed:` and says what to do. After the cause is corrected, the same command goes on where it stopped. Do not start the service by hand when the sentence says so.

To apply a changed configuration later, run the same command again with the installed release. It stops the service for a moment and changes no permission of a folder that exists. It makes no copy of the database, so the second sentence is missing. The stop ends replies and client downloads that are in progress. An installation or update that was downloading then stops with an error, such as `The lab service did not send ... (HTTP 502)`. It has changed nothing, and the person repeats the command.

**Step 10. Check the result.** Window A.

```powershell
Get-CimInstance Win32_Service -Filter "Name='irl-agent'" | Format-List State, StartMode, StartName, PathName; Invoke-RestMethod http://127.0.0.1:8788/health/detail; (Get-ScheduledTask "IRL Agent watchdog").State
```

Expected: `Running`, `Auto`, `NT SERVICE\irl-agent` and a path that ends in `winsw\irl-agent.exe`, then `status : ok` with a `started_at` of this start, then `Ready` or `Running`.

```powershell
"<config-dir>", "<data-dir>", "<secrets-dir>", "<admin-dir>", "<logs-dir>", "<install-dir>" | ForEach-Object { (Get-Acl $_).Owner; icacls $_ }; icacls "<data-dir>\irl.db"
```

Expected: `BUILTIN\Administrators` as every owner, and Administrators and SYSTEM with `(F)` on every folder. `NT SERVICE\irl-agent` has `(M)` on `<data-dir>` and `<logs-dir>`, `(R)` on `<config-dir>`, `<secrets-dir>` and `<install-dir>`, and no entry on `<admin-dir>`. No other account appears. `irl.db` shows the same three accounts as `<data-dir>`, with `(I)`.

```powershell
Get-ChildItem "<logs-dir>"; Get-WinEvent -FilterHashtable @{ LogName = "Application"; ProviderName = "IRL Agent" } -MaxEvents 5 | Format-List Id, Message
```

Expected: a file `irl-agent_<date>.out.log` that holds a `service.started` line, and an entry with ID 1 that names the release.

**Step 11. Sign in on a laptop** and send one message. Then close Window S. Keep `<repo-dir>` and `service.config.json.pre-phase-5` until the new setup has proved itself.

## Part 4: Allow several people at once, and go back to one

By default the machine has one seat: one person uses it at a time. The setting `People who can hold it at once` allows up to four (S-21, sections 4.8 and 7.1 of `ARCHITECTURE.md`). **It needs the owner's approval,** and release 0.8.0 or later. The test V-28, which must come first, passed on 2026-12-28 (`docs/results/four-seats-tests.md`).

The setting and three settings of Basalt belong together. **When the number is raised, Basalt is changed first.** With more seats than Basalt has slots, people who have a seat wait for each other. The other way round does no harm: a Basalt with four slots serves one seat as well.

| Setting of Basalt | Place in `<engine-config>` | One seat | Four seats |
|---|---|---|---|
| `max-running` | `engine` | not set, which means 1 | `4` |
| `conversation-cache-mib` | `engine` | not set | `16384` |
| `kv` | the model | `fp16` | `int8` |

`<engine-config>` and the other placeholders of Basalt are in Part 7 of `docs/runbooks/upgrades.md`.

**To allow four people:**

1. Write a new configuration file beside `<engine-config>`, with the three values for four seats and everything else unchanged. Then follow Part 7 of `docs/runbooks/upgrades.md`, items 2 to 7, for a change of a setting of Basalt. It turns maintenance mode on and off again, and bookings that start meanwhile are cancelled.
2. Check the number of slots with Step 9a of `docs/runbooks/phase-1-acceptance.md`. Expected: a line with `slots 4` in place of `slots 1`.
3. On a laptop of an admin, open `/admin`, press `7` for Settings, and set `People who can hold it at once` to `4`. It takes effect at once. Expected: the status line ends with `of 4 seats in use`.
4. Let two people send a request at the same time. Expected: both get an answer at once, and `/queue` names both.
5. Record the values and the result in `docs/results/`.

Clients that still run release 0.7.1 or earlier keep working, but they show one holder only, and their agents can still start subagents. The gateway runs the requests of one person one after the other in any case. A client updates itself at its next start.

**To go back to one person:**

1. Set `People who can hold it at once` to `1` first. The setting is refused while bookings overlap, and the message names the first such time. Cancel bookings there, or wait until they are over. It is also refused for a few minutes while a booking or an offer waits for its person, because someone would lose their turn at once.
2. The setting ends nobody's turn. Wait until the Bookings screen (`/admin`, `3`) shows one turn at most, or end turns there.
3. Put Basalt's old configuration back, as in "To go back" in Part 7 of `docs/runbooks/upgrades.md`. This can wait for a quiet time.

If Basalt itself fails with four slots, turn maintenance mode on before item 1. It ends every turn, so item 2 falls away.

**Known limits:**

- A computer that reaches Basalt directly, through an SSH tunnel and with the engine's key, passes by the control service (section 12.5). The seats do not count or limit its requests. While four people work, each such request takes one of the four slots from them.
- When Basalt has to read one person's long conversation from the beginning, for example after a long break or a restart of the engine, the next step of the other people can wait until that read ends. With four people at work, this took about 13 seconds for a conversation of 100,000 tokens, 38 seconds for 200,000 and up to 130 seconds for 390,000 (measured on 2026-12-27 with Basalt 0.11.0, which has no setting for it). Answers that are already being written continue more slowly. In the workstation's log, 83 of 4,806 requests read more than 50,000 tokens from the beginning.

## Part 5: Receive reports, questions and alerts by email

From release 0.9.0 on, the service can send every problem report, every question and every alert to one mailbox, for an admin who is not looking at the client (section 13.5 of `ARCHITECTURE.md`). It is off until the configuration names the address of a form at Formspree, a company that turns a form into an email. The service sends no names there.

**Whoever knows the form's address can send false messages.** Never write it into this repository or a ticket.

1. **Prepare the form.** On `formspree.io`, open the form, or create one whose email is the mailbox for reports. In its settings, **turn reCAPTCHA off**, because a program cannot answer it, and leave `Restrict to Domain` empty. The form's address looks like `https://formspree.io/f/<form-id>`.
2. **Add the address to the configuration,** beside `data_dir`. Window A.

   ```powershell
   notepad "<config-dir>\service.config.json"
   ```

   ```json
   "notify_url": "https://formspree.io/f/<form-id>",
   ```

3. **Apply it with the installed release.** Window A. The service stops for a moment.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\<version>\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "C:\Program Files\IRL Agent\releases\<version>"
   ```

   Expected: an email with the text `IRL Agent has started on the workstation.` If none arrives within a few minutes, look into the spam folders of the form and of the mailbox, and mark the message there as no spam. Then look for `outside.unreachable` in the newest file in `<logs-dir>`. It names the status that Formspree answered, or `NOT_JSON` when a page came back, for example because reCAPTCHA is still on. From the sixth start within 24 hours on, a start sends no email.
4. **Name the mailbox as the contact.** On the Settings screen (`/admin`, `7`), set `Whom to ask for help` to the address of that mailbox. People see it when a report cannot be sent and when their sign-in is refused, also before they have signed in. Use an address that is meant for this, and no private one.
5. In a client, send a question with `/report`. Expected: an email with the subject `IRL Agent: report <number>` and the whole text. `/admin`, `p` shows the same number with the name. Mark the report done there.

The free plan of Formspree sends 50 messages a month as emails. It keeps the ones above that without an email, and it writes to the owner of the account when that begins. Every start of the service, every alert and the end of an alert count too.

To stop the messages, or to change the address, remove or edit the key and repeat item 3. No message arrives while the workstation is off or has no network. Reports that were sent meanwhile follow when it is back.

## What the watchdog does and reports

The scheduled task `IRL Agent watchdog` runs every minute. It restarts Basalt when the model does not come back by itself, and the control service when it runs but has not answered for 5 minutes. After 3 restarts without success it tries once every 2 hours. A restart of Windows brings the quick attempts back, and so does a loaded model.

The System screen (`/admin`, `9`) shows `Watchdog: last run <time> ago.` **After 10 minutes without a run it shows a warning.** Then look at the scheduled task, and start the watchdog by hand in Window A to read what is wrong:

```powershell
Get-ScheduledTaskInfo "IRL Agent watchdog" | Format-List LastRunTime, LastTaskResult; $i = (Get-ScheduledTask "IRL Agent watchdog").Actions[0]; Start-Process $i.Execute -ArgumentList $i.Arguments -NoNewWindow -Wait
```

`LastTaskResult` is `0` after a normal run, `2` when the configuration is refused, and another number when the watchdog failed, for example because it cannot write its file `<admin-dir>\watchdog\state.json`. It does nothing then.

| Event | Meaning | What to do |
|---|---|---|
| 300 | Basalt was restarted | Nothing, unless it repeats |
| 301 | Basalt did not load after 3 restarts. One attempt every 2 hours follows, which only the watchdog's log names | Find the cause in Basalt's log. After the repair, turn maintenance mode on for 2 minutes and off again, or restart Windows, and the watchdog tries again, at the earliest 10 minutes after its last attempt |
| 302 | Basalt could not be restarted. The sentence says why | If the scheduled task is named, Basalt was not stopped. Correct the task, or `engine_task_name` and run Step 9 again |
| 303 | The control service was restarted because it did not answer. After event 304, it says that the service was started after all | Nothing, unless it repeats. Replies that were running have ended |
| 304 | The control service could not be restarted | The watchdog starts it as soon as Windows allows it. Look at the newest files in `<logs-dir>` |
| 305 | The control service stopped answering again after 3 restarts. One attempt every 2 hours follows | Find the cause in `<logs-dir>`. Restarting Windows brings the quick attempts back |

**To keep the control service stopped,** set it to disabled before you stop it, as the commands in the runbooks do. The watchdog never starts or stops a service whose start type is not automatic, and it leaves a stopped service alone unless its own restart stopped it.

## Repairing a folder that is already set up

Use this when `install-release` says that a folder must let in only certain accounts. It happens when someone opens a folder of the service in Explorer and confirms with **Continue**, which gives that person a lasting entry. If a path in the configuration was changed instead, put the old value back and leave the permissions alone.

1. **Disable and stop the service.** Window A. Its account can write some of the folders, so a check of a folder counts only while the service is stopped.

   ```powershell
   sc.exe config irl-agent start= disabled; Stop-Service irl-agent; Get-Service irl-agent | Format-List Status, StartType; (Get-Item "<folder>" -Force).Attributes
   ```

   Expected: `Stopped`, `Disabled` and `Directory`. **If the last line also says `ReparsePoint`, stop:** the folder is a link, and the next command would change the folder that it leads to. When the first install stopped before it created the service, an error that says that the service does not exist is expected as well.

2. **Set the whole list again.** Window A. The long number is the SID of `NT SERVICE\irl-agent`. Windows derives it from the name of the service, so it is the same on every computer.

   ```powershell
   $a = New-Object Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;<rights>;;;S-1-5-80-1896942392-1474332446-2322736157-2527784554-1449090472)", "Owner, Access"); [IO.Directory]::SetAccessControl("<folder>", $a); icacls "<folder>"
   ```

   | Folder | `<rights>` |
   |---|---|
   | `<data-dir>`, `<logs-dir>` and the backup folder | `0x1301bf` (Modify) |
   | `<config-dir>`, `<secrets-dir>` and `<install-dir>` | `FR` (Read) |
   | `<admin-dir>` | The service account has no entry. Use the command of Step 8 instead |

   Expected: `BUILTIN\Administrators` and `NT AUTHORITY\SYSTEM` with `(OI)(CI)(F)`, the service account with `(OI)(CI)(M)` or `(OI)(CI)(R)`, and nobody else. `icacls /grant` is not used here, because it does not know the account when the first install stopped before it created the service.

3. **Run the same `install-release` command again.** It checks every folder and starts the service.

## When irl-agent.xml is missing or cannot be read

`C:\Program Files\IRL Agent\winsw\irl-agent.xml` says which release is installed and with which configuration. `install-release` refuses to work when it cannot read the file, and `restore` also when the file is missing. A power cut during an upgrade can damage it. **Do not delete the file.** Without it, `install-release` takes the workstation for one without a release, forgets the release before and removes its folder. The only place that asks for its deletion is "Going back to the foreground service".

1. **Find the installed version.** Window A.

   ```powershell
   Get-Process irl-service -ErrorAction SilentlyContinue | Format-List Path; Select-String -Path "<config-dir>\folders.json" -Pattern '"release"' | ForEach-Object Line; (Get-ChildItem "C:\Program Files\IRL Agent\releases").Name
   ```

   If a path is shown, the service runs, and `<version>` is the version in that path. Otherwise it is the value of `release`, the last release that came up. If that is `null`, no release has come up yet, and it is the version of the only folder in the list.
2. **Write the file again.** Window A. If the path of the configuration contains `&`, write `&amp;` in its place.

   ```powershell
   Set-Content -LiteralPath "C:\Program Files\IRL Agent\winsw\irl-agent.xml" -Encoding UTF8 -ErrorAction Stop -Value '<service><executable>C:\Program Files\IRL Agent\releases\<version>\service\irl-service.exe</executable><arguments>--config "<config-dir>\service.config.json"</arguments></service>'
   ```

   This is enough for `install-release` and `restore`, but not for the start of the service.
3. **If the database has to be restored,** do that now, with Part 3 of `docs/runbooks/backup-and-restore.md` or Part 2 of `docs/runbooks/upgrades.md`. In Part 3, do the next item in place of its item 7.
4. **Install the same version again.** It writes the whole file and starts the service. Leave this out when Part 2 of `docs/runbooks/upgrades.md` has installed the older release.

   ```powershell
   & "C:\Program Files\IRL Agent\releases\<version>\service\irl-setup.exe" install-release --config "<config-dir>\service.config.json" --release-dir "C:\Program Files\IRL Agent\releases\<version>"
   ```

   Expected: `Release <version> is installed, and the service irl-agent is running.` After that, an upgrade that was cut short can be repeated.

## Going back to the foreground service

Use this when the first install does not work and the lab needs the model now. Everything recorded since Step 9 is lost: accounts, devices, projects, bookings, usage, settings and audit entries. If the release never started, nothing was recorded.

1. **Disable and stop the service, then the watchdog.** Window A. A step that finds nothing to stop reports an error, which is expected when the install ended early.

   ```powershell
   sc.exe config irl-agent start= disabled; Stop-Service irl-agent; Disable-ScheduledTask "IRL Agent watchdog"; Get-Service irl-agent -ErrorAction SilentlyContinue | Format-List Status, StartType
   ```

   Expected: `Stopped` and `Disabled`, or no output when the service was never installed. The service must be disabled before anything below, because its account can write `<data-dir>`.

2. **Restore the newest copy whose name starts with `irl-none-to-`.** It was made at the last move from the window to the service. The time in its name, in UTC, must be that of the move. Skip this when no copy has the time of this move, because the database was then not changed.

   ```powershell
   & "<release-dir>\service\irl-setup.exe" restore --config "<config-dir>\service.config.json" --from "<admin-dir>\pre-upgrade\<copy>"
   ```

   The restore ends every dashboard sign-in, so each manager needs a new link afterwards (PA-333). The checks after a restore in `docs/runbooks/backup-and-restore.md` apply.

3. **Put the old configuration back.**

   ```powershell
   Copy-Item "<config-dir>\service.config.json.pre-phase-5" "<data-dir>\service.config.json" -ErrorAction Stop
   ```

4. **Start the Phase 4 service** in Window S.

   ```powershell
   Set-Location "<repo-dir>\service"; bun run start -- --config "<data-dir>\service.config.json"
   ```

   Expected: `service.started` on port 8787.

The disabled service, its folders and `<config-dir>` stay.

To try again later:

1. Stop the service in Window S, and delete `<data-dir>\service.config.json`.
2. Delete the file that says which release is installed. Without it, Step 9 always makes a new `irl-none-to-` copy. With it, the copy can be left out, and going back a second time would restore an old database.

   ```powershell
   Remove-Item "C:\Program Files\IRL Agent\winsw\irl-agent.xml"
   ```

3. Run Step 9, which also enables the watchdog again.

Leave `<config-dir>\folders.json` where it is: the command needs it.
