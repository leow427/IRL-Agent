# Back up and restore the database

This runbook is for the administrators of the workstation and for the key holders, who can read the backups. `PA-nn` refers to `docs/plans/phase-5-rollout-engineering.md`, and section numbers refer to `ARCHITECTURE.md`.

**Backups have been on since 2027-01-02** (Q-08, `docs/results/backup-drill-2027-01-02.md`). The owner holds the only key. The service writes each backup on the workstation, and the key holder's computer fetches it from there and passes it on to a second machine.

The service writes an encrypted copy of its database every night. The workstation can write these copies but cannot read them, because it holds only the public keys. A restore therefore always needs a key holder, except for a rollback, which uses a plain copy from before the upgrade.

| Part | When |
|---|---|
| 1. Create a backup key | Once for each key holder |
| 2. Turn backups on | Once |
| 3. Restore a backup | After the loss or damage of the database |
| 4. Check after every restore | After Part 3, and after a rollback |
| 5. The drill | Before launch, and once a term |
| 6. Theft or loss of the workstation | When it happens |
| 7. Upkeep | When the key holders, the machine or the student ID key change |

## How to use this runbook

- **Window A** is a Windows PowerShell 5.1 window on the workstation, opened with "Run as administrator".
- Each command is one line. Replace every placeholder before pressing Enter.
- A decrypted backup holds names and usage history, and a decrypted key file makes the student IDs recoverable. Keep both only in the folders named here, and delete them as the steps say. Never send them by mail or chat.

| Placeholder | Meaning |
|---|---|
| `<config-dir>`, `<data-dir>`, `<secrets-dir>`, `<admin-dir>`, `<logs-dir>` | The folders of `docs/runbooks/workstation-install.md` |
| `<irl-setup>` | `C:\Program Files\IRL Agent\releases\<version>\service\irl-setup.exe` of the installed release |
| `<destination>` | `backup.destination_dir` |
| `<key id>` | The last eight characters before `.db.age` in a backup's name |
| `<private key>` | The key holder's own key file, on the key holder's machine |

## Part 1: Create a backup key

On the key holder's own machine, never on the workstation.

1. Install age 1.4.0 or later from `https://github.com/FiloSottile/age/releases`. Decryption needs at least age 1.3.0.
2. Create the key.

   ```
   age-keygen -o irl-backup-key.txt
   ```

   Expected: `Public key: age1pq1` and about 2,000 more characters. A line that starts with `age1` but not with `age1pq1` comes from an older age, and the service refuses it.
3. Move `irl-backup-key.txt` to a place that only you can read, and keep a second copy offline. Without a private key no backup can be read.
4. Send the public line to the administrator. It is not a secret, but it must arrive unchanged, so the administrator compares its last ten characters with you by another way. `age-keygen -y irl-backup-key.txt` prints it again.

## Part 2: Turn backups on

1. Choose a destination that does **not** exist yet, such as `C:\ProgramData\irl-agent-backups`. A backup that stays inside the workstation, on a second drive too, is stolen or burns with it, so item 7 takes the copies to other machines. `install-release` creates a local folder and sets its permissions. It does not set the permissions of a network share (Gaps, item 9).
2. Open the configuration in Window A.

   ```powershell
   notepad "<config-dir>\service.config.json"
   ```

   Add both keys, with one line in `recipients` for each key holder.

   ```json
   "backup": { "destination_dir": "<destination>", "recipients": ["<public line>", "<public line>"] },
   ```

3. Save, and run `install-release` again with the installed release, as in Step 9 of `docs/runbooks/workstation-install.md`. The service stops for a moment.
4. On a laptop, open `/admin`, the System screen, and press `b`. Expected: `Backup finished: irl-backup-<date>-<time>-<key id>.db.age.`
5. Look in the destination. Expected: that file, `irl-keys-<key id>.age`, and usually one earlier backup, which the service made when it started in item 3.
6. Each key holder decrypts the file that `b` named and the `irl-keys` file once, as in Part 3, items 1 and 2, and deletes the result. A backup that nobody has opened is not yet a backup.
7. Take the copies to other machines. `service/tools/fetch-backups.sh` runs on the key holder's own computer, with macOS or Linux, and needs `age`, `rsync` and an SSH sign-in to the workstation with an administrator account that asks for no password. Each run copies what is new, decrypts it once without writing the result anywhere, and passes it on to a second machine, if one is named. That machine gets no key.

   ```
   service/tools/fetch-backups.sh <workstation> <destination> <private key> <folder here> <second machine>:<folder>
   ```

   Write `<destination>` with forward slashes. Expected: `ok: 2 new, newest irl-backup-<date>-<time>-<key id>.db.age, also on the second machine`.

   Then let the computer run it every 6 hours. On macOS, copy the script to a folder of its own and write `~/Library/LaunchAgents/local.irl-backup-fetch.plist` with `ProgramArguments` (`/bin/bash`, the script and its five values), `StartInterval` 21600, `RunAtLoad` true, and `StandardOutPath` and `StandardErrorPath` for a log. Load it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.irl-backup-fetch.plist`. A run that is due while the computer sleeps starts when it wakes.

   The copies follow these rules:
   - A backup that disappears from the workstation stays on the other machines, and a file that the key cannot open is not taken, so whoever takes over the workstation can neither remove nor replace the copies.
   - A copy is deleted after 10 weeks, as the notice promises. The newest one stays, however old it is.
   - A failed run is only written to the log. After three days without a good run, or when the workstation has made no backup for two days and no run was good for three, macOS shows a notification on that computer.

From then on the service makes a backup each night after 3:00 AM in the lab's time zone (`lab_time_zone`), which can differ from the time zone of Windows. A backup made with `b` deletes no other one. The nightly run removes what is no longer kept: of each day before it, only the newest backup stays. After an accident, copy that morning's backup to another folder before the next night. The System screen shows the last one, and admins get an alert when one fails. A backup that has not ended after about 4 minutes counts as failed, also when `age` or the destination does not answer at all, and the service tries again every hour. After three backups that never ended, it starts no other one until one of them ends or the service is restarted. `b` then says that a backup is already running, and the alert stays.

## Part 3: Restore a backup

**On the key holder's machine**

1. Copy the newest `irl-backup-*.db.age` from the destination. If the machine or its student ID key was lost, copy `irl-keys-<key id>.age` with the same key id too.
2. Decrypt what you copied.

   ```
   age -d -i <private key> -o irl.db <backup file>
   age -d -i <private key> -o student-id-key <keys file>
   ```

3. Copy the decrypted files to `<admin-dir>\restore\` on the workstation over SSH, with an administrator account. If the folder does not exist, create it first in Window A with `New-Item -ItemType Directory "<admin-dir>\restore"`. The watchdog deletes files that stay there for more than a day.

**On the workstation, in Window A**

4. Check the copy. This changes nothing.

   ```powershell
   & "<irl-setup>" verify-backup --from "<admin-dir>\restore\irl.db"
   ```

   Expected: `Backup check: schema`, then `integrity ok`, `audit chain ok`, and numbers of accounts and devices that fit the lab. The newest audit entry, in UTC, shows how old the copy is.
   - **`Backup check failed`:** the copy cannot be used. **Stop** and use the backup before it.
   - **`audit chain BROKEN at entry <n>`:** the copy is complete, but its audit log was changed or damaged. Read "A broken audit chain" below before you go on.
5. Disable and stop the service. Everyone loses the connection.

   ```powershell
   sc.exe config irl-agent start= disabled; Stop-Service irl-agent; (Get-Service irl-agent).Status
   ```

   Expected: `Stopped`.
6. Restore. Add `--keys "<admin-dir>\restore\student-id-key"` only when the key file was decrypted too.

   ```powershell
   & "<irl-setup>" restore --config "<config-dir>\service.config.json" --from "<admin-dir>\restore\irl.db"
   ```

   Add `--allow-broken-chain` only after "A broken audit chain" below. Without it, the command refuses such a copy and changes nothing.

   Expected: `Database restored. The replaced files are in <admin-dir>\replaced-<time>. Every manager needs a new dashboard link.` and `The service irl-agent is disabled.` The command has deleted the decrypted files from `restore\`.

   If it prints `Restore failed:`, the text names the cause.
   - **With `irl-agent.xml` or `The file of WinSW`:** the command cannot tell which configuration the service uses. Follow "When irl-agent.xml is missing or cannot be read" in `docs/runbooks/workstation-install.md`.
   - **With `Nothing was moved`:** the old database is still in place. Correct the cause and run the same command again, or start the service again with the two commands that the text gives.
   - **Without it:** do not start the service before a restore has succeeded, because its database may be missing. Correct the cause and run the same command again, which finishes a restore that stopped halfway.
   - **When a file could not be moved or deleted:** a process that was left behind may hold it open. Run `sc.exe config irl-agent start= disabled`, restart the workstation, and run the restore again.
7. Start the service. **For a rollback, follow `docs/runbooks/upgrades.md` instead**, because the older release must be installed before anything starts.

   ```powershell
   sc.exe config irl-agent start= auto; Start-Service irl-agent; Invoke-RestMethod http://127.0.0.1:8788/health/detail
   ```

   Expected: `status : ok`. Repeat the last command if the service needs a moment.
8. Do Part 4 at once. Laptops reconnect by themselves as soon as the service starts.

**On the key holder's machine**

9. Delete `irl.db` and `student-id-key`, and empty the trash.

### The replaced files

The old database, and the old student ID key when `--keys` was given, are in `<admin-dir>\replaced-<time>\`, with the time in UTC. They are not encrypted. The watchdog looks every minute and deletes them once that time is more than 30 days ago, the key included. It does not do so while its scheduled task is disabled, and it leaves a file that has a second name. To keep something longer, copy it to another folder that only administrators can enter. If backups made with the old key are still needed, make sure that `irl-keys-<key id>.age` with its key id is in the destination before the 30 days end.

**To go back to the replaced database:**

Do this only after a restore has printed `Database restored.` If it stopped halfway, finish it first by running it again. Otherwise the newest changes can still be in `<data-dir>`, and they would be lost without a message.

1. Disable and stop the service in Window A.

   ```powershell
   sc.exe config irl-agent start= disabled; Stop-Service irl-agent; (Get-Service irl-agent).Status
   ```

2. Find the folder. If the restore ran twice because the first run stopped halfway, there are two. Look at both **before anything else**, because a database without its `irl.db-wal` passes every check and lacks its newest changes.
   - Only one of them holds an `irl.db`: the files belong together. Copy those of the other folder into the one with `irl.db`.
   - Both hold an `irl.db`: the earlier folder is complete. The later one holds the copy that the first run had put in place.
3. If the folder holds neither an `irl.db-wal` nor an `irl.db-journal`, run the command of item 6 above with `--from "<admin-dir>\replaced-<time>\irl.db"`, and with `--keys "<admin-dir>\replaced-<time>\student-id-key"` if that file is there. Then go on with item 7.
4. If it holds one of them, the command refuses, because the newest changes are in that second file. Put the files back by hand. `<aside>` is a new folder below `<admin-dir>`.

   ```powershell
   New-Item -ItemType Directory "<aside>" -ErrorAction Stop | Out-Null; Move-Item "<data-dir>\irl.db*" "<aside>" -ErrorAction Stop; Copy-Item "<admin-dir>\replaced-<time>\irl.db*" "<data-dir>" -ErrorAction Stop; Get-ChildItem "<data-dir>"
   ```

   Expected: every `irl.db*` file of the `replaced-` folder, with the same sizes. After an error, do not start the service. Correct the cause and run the line again with another new `<aside>`.

   If the folder also holds a `student-id-key`, it goes back to `<secrets-dir>`, **never to `<data-dir>`**, which the service account can change.

   ```powershell
   Move-Item "<secrets-dir>\student-id-key" "<aside>" -ErrorAction Stop; Copy-Item "<admin-dir>\replaced-<time>\student-id-key" "<secrets-dir>" -ErrorAction Stop; Get-ChildItem "<secrets-dir>"
   ```

   Expected: `student-id-key` is in the list. If only the copy failed, run the `Copy-Item` part again.

   Then go on with item 7. The dashboard links and browser sessions of the old database work again after this. Nothing deletes `<aside>` by itself, so delete it when the lab runs as it should.

### The service does not start because its database is missing

The service never creates a database. When `irl.db` is missing or empty, it writes a line with `service.start_failed` and `The database <data-dir>\irl.db is missing or empty` to `<logs-dir>\irl-agent_<date>.out.log` and ends. Windows starts it again and again, after the third time once a minute, and each try writes the same line and changes nothing. So it comes up by itself once the cause is corrected, unless it is disabled.

1. Look at `data_dir` in the configuration. If it names the wrong folder, correct it, and run `install-release` again with the installed release.
2. If a restore stopped halfway, run the same restore again. The files that it had already moved are in `<admin-dir>\replaced-<time>`.
3. Otherwise restore the newest backup with this part.

Run `irl-setup init` only for a new installation. Everyone would have to be added again, and backups of the empty database would in time replace the good ones.

### A broken audit chain

Each entry of the audit log carries a check value of the entry before it. The service checks this chain at each start and every night after 3:00 AM. When an entry was changed, or one before it is missing, admins get the alert `The audit log was changed or damaged at entry <n>`, and the Application log gets event 140. The cause can be a repair of the database by hand, a fault, or somebody who wanted to hide an action. Entries that were removed at the end of the log leave no gap, so they are not found.

The service keeps running, and the nightly backups are still made. They hold the same break.

1. Copy the newest backup from before the alert, with its `irl-keys` file, to a folder outside the destination. Rotation would delete it in time, and it holds the log as it was before.
2. Find out who changed the database or could have. On the Audit log screen, look at the entries around `<n>`. Do not rely on the log alone for the time before the alert.
3. Decide between the two:
   - **Keep the present database.** Mark the alert as read. It stays in the list until the entry is so old that the service deletes it. A break at another entry raises a new alert. Entries deleted directly before `<n>` do not, because the break stays at `<n>`.
   - **Restore the backup from before the alert** with Part 3. Everything recorded since then is lost.

If the database is lost and every copy has the break, restore the newest one with `--allow-broken-chain`. The command prints a warning, and the audit log records `whose audit log was already changed or damaged at entry <n>`. Entries after the restore form a whole chain again, but the old break stays visible: the alert comes back, the Audit log screen names the same entry, and a later restore of such a backup needs the option again.

## Part 4: Check after every restore

The copy brings back everything that was true when it was made. That includes viewers, accounts and devices that were removed since, and earlier roles and settings. The service cannot know about them, so a person compares them. The restore has already ended every dashboard link and every browser session. People who use the booking page sign in there again with `/browser`.

1. On a laptop of an admin, open `/admin`.
2. Compare these screens with the lab's current list, and correct what differs:
   - **Viewers:** remove every manager who should no longer have access.
   - **People:** disable every account that should be disabled, and check each role. Correct again, with `i`, every student ID that was corrected after the copy was made. The screen cannot show which ones are wrong.
   - **Devices:** remove every device that is lost, returned or unknown.
   - **Settings:** check every value, the oldest client version allowed (`client.min_version`) included.
3. Open the Audit log. Expected: `intact`, or after `--allow-broken-chain` the entry that `verify-backup` named, and `The setup tool replaced the database with an earlier copy.` as one of the newest entries. The entry before it has the time of the copy, and every change made after that time is missing.
4. Issue a new link to each remaining viewer.
5. Tell people who enrolled a laptop after the copy was made that they have to enroll it again.

## Part 5: The drill

The drill proves that a backup can be read and used. It runs beside the service in use and does not touch it. Do it before launch and once a term.

1. A key holder decrypts the **newest** backup and its `irl-keys-<key id>.age`, as in Part 3, items 1 and 2.
2. In Window A, create new folders that only administrators can enter. `<drill>` is a folder that does not exist yet, such as `C:\ProgramData\irl-agent-drill`.

   ```powershell
   if (Test-Path "<drill>") { "<drill> exists already: choose a new folder" } else { $a = New-Object Security.AccessControl.DirectorySecurity; $a.SetSecurityDescriptorSddlForm("O:BAD:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"); "", "\config", "\data", "\secrets", "\admin", "\admin\restore" | ForEach-Object { [IO.Directory]::CreateDirectory("<drill>$_", $a) | Out-Null }; [IO.File]::WriteAllText("<drill>\secrets\engine-api-key", "drill"); Get-ChildItem "<drill>" -Recurse | ForEach-Object FullName }
   ```

3. Write the configuration in Window A, and answer `Yes` when Notepad offers to create the file.

   ```powershell
   notepad "<drill>\config\service.config.json"
   ```

   Copy `lab_time_zone` and `model` from the configuration in use. Leave out `backup`, `booking_site_url`, `notify_url`, `install_dir`, `logs_dir`, `watchdog`, `release` and `public_url`. No program may use the three ports, so the drill never reaches the real engine.

   ```json
   {
     "listen": { "port": 28787, "health_port": 28788 },
     "data_dir": "<drill>/data",
     "secrets_dir": "<drill>/secrets",
     "admin_dir": "<drill>/admin",
     "lab_time_zone": "America/Chicago",
     "engine": { "base_url": "http://127.0.0.1:28080", "api_key_file": "<drill>/secrets/engine-api-key", "upstream_model": "drill" },
     "model": { "context_tokens": 1000, "max_output_tokens": 100 }
   }
   ```

   Write the paths with forward slashes. Check the ports with `Get-NetTCPConnection -State Listen -LocalPort 28787,28788,28080 -ErrorAction SilentlyContinue`. Expected: no output.
4. Copy the two decrypted files to `<drill>\admin\restore\` over SSH, as in Part 3, item 3. Check the copy, and keep the line for the record.

   ```powershell
   & "<irl-setup>" verify-backup --from "<drill>\admin\restore\irl.db"
   ```

   Expected: `Backup check: schema`, as in Part 3, item 4. Then restore it.

   ```powershell
   & "<irl-setup>" restore --config "<drill>\config\service.config.json" --from "<drill>\admin\restore\irl.db" --keys "<drill>\admin\restore\student-id-key"
   ```

   Expected: `Database restored.`, with no sentence about the service `irl-agent`.
5. Start a second service in this window.

   ```powershell
   & (Join-Path (Split-Path "<irl-setup>") "irl-service.exe") --config "<drill>\config\service.config.json"
   ```

   Expected: `service.started` with port 28787. Messages that the engine cannot be reached are expected. If the drill runs for longer than 10 minutes, it may write `The model has been down since` to the Application log, which says nothing about the real engine.
6. On an admin's Mac, forward the port in one terminal, and ask the drill's service in another. The command reads the device key from the client's own file, so the key is never shown or typed.

   ```
   ssh -N -L 28787:127.0.0.1:28787 <workstation>
   ```

   ```
   for p in /healthz /api/client/me /api/admin/viewers; do curl -sS "http://127.0.0.1:28787$p" -H @<(printf 'Authorization: Bearer %s' "$(plutil -extract device raw "$HOME/.irl-agent/data/irl/state.json")") -H 'X-IRL-Client-Version: 99.0.0'; echo; done
   ```

   Expected: `"status":"ok"`, then the admin's own name and `"role":"admin"`, then every manager with `"browsers":0` and no link. The device must be older than the backup. The version in the command lets it pass a minimum client version in the copy.
7. Check that an earlier browser session of a manager is refused. In a browser in which a manager's dashboard is open through `http://127.0.0.1:8787`, open `http://127.0.0.1:28787/dashboard`. Expected: `This browser is not signed in`. If no browser is signed in at this address, the `0` in the step before is the result.
8. Stop the second service with Ctrl+C, and end the port forward. Then delete the folders, whose only use was the drill, and check that the service in use still runs.

   ```powershell
   Remove-Item -LiteralPath "<drill>" -Recurse -Force; Test-Path "<drill>"; (Get-Service irl-agent).Status
   ```

   Expected: `False` and `Running`.
9. The key holder deletes the decrypted files.
10. Record the result in `docs/results/backup-drill-<date>.md`: the date, the release, the age of the backup, the line of `verify-backup` from item 4 without its numbers of accounts and devices, and each step that did not give its expected result. Write no name, key, address or private path.

## Part 6: Theft or loss of the workstation

The disk is not encrypted (D-36). Whoever has it can read the names, the usage history, the hashes of device keys, codes, links and sessions, the engine's API key, the key of the booking page, and the student IDs, whose hashes lie beside their key (section 11.7). It holds no conversation content. It also holds the managers' names, but only hashes of their links and sessions, which the restore ends on the new machine.

1. Set up the new machine, in this order. The configuration is in no backup, so it is written again.
   1. Install Basalt and its scheduled task (section 13.1 of `ARCHITECTURE.md`).
   2. `docs/runbooks/workstation-install.md`, Part 1, Steps 1 to 5: check the release, and make the configuration folder and the trust file.
   3. `docs/runbooks/phase-1-acceptance.md`, Part 2, Steps 4 to 9: write the configuration, run `init`, check the permissions, give the new engine key to Basalt, and restart and check Basalt. Step 4 needs a copy of the repository for the example configuration. Run `$repo = "<repo-dir>"` in Window A first, because this path skips the step that sets it. Without Bun, run Step 5 as `& "<release-dir>\service\irl-setup.exe" init --config "<data-dir>\service.config.json"`. Use new folders. If a folder was copied from the old machine nevertheless, delete its `engine-api-key` **before** Step 5, because `init` leaves an existing key unchanged.
   4. `docs/runbooks/workstation-install.md`, Steps 7 to 10: move the configuration, check the permissions, install the release and check the result. Leave the `backup` section out for now, because the new service would write a backup of its empty database beside the old ones. Leave out `booking_site_url` too: without the file `booking-site-key`, which is in no backup, the service does not start with it.

   Do **not** create an admin account on the new machine, and skip Step 11. The restore brings back the accounts, and it would replace a new one.
2. Restore the newest backup from before the loss, with the `irl-keys` file of its key id, as in Part 3 and with `--keys`. The new machine has a student ID key of its own, and without the old one no student ID would match.
3. Do Part 4. Remove viewers who should no longer have access.
4. Add the `backup` section again with Part 2 of this runbook, items 1 to 5.
5. On the Devices screen, remove **every** device, and your own **last**, because it ends your access to the screens. Each person enrolls again.
6. One-time codes end ten minutes after they are issued, so those in the copy no longer work. Issue one for yourself in Window A, and enroll your laptop with it. Type your student ID into the dialog. Issue the others from the People screen.

   ```powershell
   $a = Get-Credential -UserName "student-id" -Message "Type the student ID into the password field"; $a.GetNetworkCredential().Password | & "<irl-setup>" issue-code --config "<config-dir>\service.config.json"; Remove-Variable a
   ```

   Expected: `Student ID: Account <n> is <your name> (admin).`, then the code. With the number of the account, `--user <n>` does the same without the dialog.
7. The engine's API key was replaced in item 1. Make sure that no other machine still accepts the old one. If the booking page is used, create its key again with Part 1 of `docs/runbooks/booking-site.md`, put the new hash on the page's server, and then do Part 3 of the same runbook.
8. Revoke the DNS token and the TLS key. How this is done waits for Q-04.
9. Tell the key holders. Their private keys were never on the workstation, so the backups stay safe.

## Part 7: Upkeep

**After a replaced machine or student ID key.** Rotation deletes only backups with the key id in use, so earlier ones stay (PA-324). Look in the destination for `irl-backup-*` files whose key id differs from that of the newest backup. Delete each once it is 10 weeks old. Delete `irl-keys-<key id>.age` only after the last backup with that key id is gone, because a backup without its key cannot match student IDs.

**Changing the key holders.** Each run writes the key file again for the current recipients, while older backups stay encrypted to the earlier ones.

1. Copy the current key file to a name that the service does not use.

   ```powershell
   Copy-Item "<destination>\irl-keys-<key id>.age" "<destination>\irl-keys-<key id>-before-<date>.age"
   ```

2. Change `backup.recipients`, and run `install-release` again with the installed release, as in Part 2.
3. Press `b` on the System screen. Each new holder decrypts both new files once.
4. Keep the copy from item 1 until the backups made for the earlier recipients have rotated out, which takes 10 weeks. Then delete it.

A person who leaves keeps the ability to read every backup made for their key. Those backups cannot be changed, only deleted.
