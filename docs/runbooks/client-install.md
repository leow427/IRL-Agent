# Install, update and remove the IRL Agent client

This guide is for staff. It covers macOS, Linux and Windows. `https://<host>` stands for the address of the lab's service, which the admins give out.

**One rule:** the line under "Install" is for the first install only. After that, the client updates itself, or with `irl-update`. Never run the line again. The first install trusts the service that sends it. An update trusts only the release keys that are already on the laptop, so it also protects the laptop when the workstation itself has been tampered with (PA-318).

## Before the install

- Get the address and the fingerprints of the release keys from an admin, in person or in a message that does not come from the workstation. Each fingerprint starts with `SHA256:`.
- The laptop needs OpenSSH 8.1 or later. Windows 11, current macOS and current Linux systems include it. If it is older, the installer says so and stops.

## Install

On macOS or Linux, in a terminal:

```
curl -fsSL https://<host>/install/install.sh | sh
```

On Windows, in PowerShell, not as administrator:

```
irm https://<host>/install/install.ps1 | iex
```

1. The first line of the output is `Release keys:` with the fingerprints. **Compare them with those from the admin.** **If they differ, stop using the laptop and tell an admin.** The installer does not wait for the comparison, so a program that the lab did not sign may already have run. Do not start `irl`, and do not use the laptop for anything until an admin has checked it. Removing IRL Agent is not enough.
2. The installer checks the signature of the release and downloads the client and OpenCode.
3. On macOS and Linux it offers to add `irl` to the `PATH`, so that a terminal finds it, and shows the file and the line first. It also asks whether to install Claude Code, when that is missing, and whether to install the VS Code extension. Enter `y` for yes. Any other answer means no. Each question comes once. When the installer runs without a terminal, nobody can answer, and the next `irl-update` in a terminal asks instead. The client updates itself in the meantime.
4. If the last line of the output is `Add ... to your PATH, then run irl.`, do that by hand. Otherwise go on with item 5. On Windows the installer always adds it.

   Run the line for the shell in use. macOS uses zsh, and most Linux systems use bash. `echo $SHELL` shows which one it is.

   For zsh:

   ```
   echo 'export PATH="$HOME/.irl-agent/bin:$PATH"' >> ~/.zshrc
   ```

   For bash on Linux:

   ```
   echo 'export PATH="$HOME/.irl-agent/bin:$PATH"' >> ~/.bashrc
   ```

   For bash on macOS, use the command below. Bash there reads only the first of `~/.bash_profile`, `~/.bash_login` and `~/.profile` that exists. If `~/.bash_profile` does not exist but one of the other two does, put the name of that file in the command.

   ```
   echo 'export PATH="$HOME/.irl-agent/bin:$PATH"' >> ~/.bash_profile
   ```
5. Close the terminal and open a new one.
6. Run `irl` and sign in.

The client lies in `~/.irl-agent`, or in `%LOCALAPPDATA%\irl-agent` on Windows.

## Update

`irl` updates itself. Each time it starts, it looks for a newer release of the lab, installs it and opens the new version. It asks nothing. The sign-in, the conversations and the personal settings stay.

**A laptop on release 0.6.2 or older needs one last update by hand.** Close `irl` and run `irl-update` once, as described below. Later releases update by themselves.

- During an update, `irl` shows `Updating IRL Agent to <version>. Press Ctrl+C to skip it this time.` The download can take a minute or longer. After Ctrl+C the installed version opens, and the next start tries again. On Windows, the command prompt asks `Terminate batch job (Y/N)?` first. `N` opens the installed version, and `Y` returns to the prompt.
- While another `irl` is open on the laptop, nothing is installed. Close every `irl`, also those in VS Code, and start it again.
- Commands such as `irl run` and `irl mini` never update.
- If the service does not answer, or the network is too slow for the check, the installed version opens after 4 seconds at most, without a message.
- If an update fails, one line says why, and the installed version opens. When the download or the installation failed, `irl` does not try that release again by itself for a day. `irl-update` tries it at once.
- A download that receives nothing for 30 seconds ends, and counts as failed.

To update by hand, for example when starting `irl` again did not help:

```
irl-update
```

It installs the lab's current release when that is newer. The download is about 90 to 115 MB and can take a minute or longer. An `irl-update` of release 0.6.2 or earlier shows nothing during it, and later ones say `Downloading IRL Agent <version>.` The sign-in, the conversations and the personal settings stay. Close `irl` first. Otherwise a request that waits or runs there is stopped, so `irl-update` asks before it changes anything, and any answer but `y` leaves everything as it is. With `irl` closed it asks nothing.

If an installation or an update was interrupted, run `irl-update`. It finishes what is missing, such as the VS Code extension, and downloads the release again for that. If the command does not exist yet, the first install stopped early: run the line under "Install" again. This is the only exception to the rule at the top.

A person who removed the extension from VS Code and keeps the client does not get it back. The next update asks VS Code whether the extension is still there. If VS Code cannot be asked, because the `code` command is missing or fails, the earlier answer stands. An extension that could not be installed is tried again by the next update, and by `irl-update` once the `code` command works.

To go back to the version before the last update, which needs no network:

```
irl-update --previous
```

The laptop then stays on that version, also when `irl` starts, until the lab publishes a newer release than the one it left. `irl-update` returns to the newest release at once. After going back to release 0.6.2 or older, `irl` no longer updates itself, and only `irl-update` does.

When the lab's service has moved to a new address, run this once with the address from an admin (PA-341):

```
irl-update --service https://<new host>
```

## When the release keys were replaced

Do this only when an admin asks for it, in person or in a message that does not come from the workstation. It is needed when `irl-update` refuses a release because this laptop does not know the new release keys. The sign-in, the conversations and the personal settings stay.

1. Get the new key from the admin, in the same way. It is one line that starts with `irl-release ssh-ed25519`. Never take it from the lab's service, because only the admin can vouch for it.
2. Close `irl`, and replace the old key on the laptop with the new one. Put the line from the admin between the quotes. If the admin gives two lines, put each between its own quotes, with a space between them on macOS and Linux and a comma on Windows. Do not delete the client's folder.

   On macOS or Linux:

   ```
   printf '%s\n' '<line>' > ~/.irl-agent/trust/allowed_signers
   ```

   On Windows, in PowerShell:

   ```
   Set-Content -Encoding ascii "$env:LOCALAPPDATA\irl-agent\trust\allowed_signers" -Value '<line>'
   ```

3. Run `irl-update`.

## When something fails

An automatic update shows the same messages after `IRL Agent was not updated.`, and the installed version then opens. Do what the table says for the message.

| Message | What to do |
|---|---|
| `The release signature did not verify.` | **Stop and tell an admin.** Do not try another way to install. The admin knows whether the release keys were replaced. |
| `The installer did not match the signed release.`, or a file that `does not match the signed release` | **Stop and tell an admin.** |
| `This computer's OpenSSH is older than 8.1, which the release signature needs.` | Update OpenSSH through the system's own updates, then run the line again. |
| `IRL Agent has no build for ...` | This kind of computer is not supported. Tell an admin. |
| `ssh-keygen did not finish the signature check in time.` | Run `irl-update` in a terminal on the laptop itself, not over SSH. If it comes back, tell an admin. |
| `The downloaded OpenCode archive does not match the checksum in pin.json.` | **Stop and tell an admin.** |
| `The lab's release ... is older than this installation` | Tell an admin. The installed client stays as it is. |
| `IRL Agent was opened in another window, so it was not updated.` | Nothing. The next start tries again when no other `irl` is open. |
| `Another window is updating IRL Agent. This one waits for it. Press Ctrl+C to stop waiting.` | Wait, and `irl` opens when the other update has ended. `irl-update` waits in the same way and then goes on. After `irl`, Ctrl+C opens the installed version now, and the other window may then not update. If no other window is updating, press Ctrl+C and tell an admin. |
| `Another window has changed IRL Agent meanwhile. Run irl-update again.` | Do that. |
| `The folder of IRL Agent cannot lock files, so it does not update by itself.` | Close `irl` and run `irl-update`, for this and every later release. This can happen when the home folder is on a network drive. |
| `... is not an IRL Agent folder: it holds other files.` | Move the files that do not belong to IRL Agent out of its folder. |
| `The download stopped.` | Check the network, then run `irl-update`. |
| The service cannot be reached, or an answer of `404`, which Windows shows as `Not found.` | Check the address and the network. If both are right, tell an admin. |

After each of these messages this command has installed or changed nothing. An admin who is told about a signature or checksum failure treats the workstation as possibly tampered with until the cause is known.

### When `irl` cannot reach the lab

| Message | What to do |
|---|---|
| `The lab service cannot be reached. Check that this laptop is on the makerspace Wi-Fi.` | Connect to the makerspace Wi-Fi. `irl` tries again by itself for about 80 seconds. If the agent has stopped by then, send the message again. If the laptop is on the makerspace Wi-Fi, tell an admin. |
| `The certificate of the lab service was not accepted (...)` | Check the date and the time on the laptop. If both are right, tell an admin, with the code in the brackets. |

`irl` keeps a list of failed contacts with the lab service in `~/.irl-agent/data/irl/failures.log`, or in `%LOCALAPPDATA%\irl-agent\data\irl\failures.log` on Windows. Each line holds the time in UTC, the operation and a code, for example `2026-12-01T15:00:00.000Z GET /api/client/status ECONNREFUSED`. It holds no messages, names, keys or student IDs, so it can be sent to an admin. The same failure is written at most once in 10 minutes per window and folder, and the file stays below 64 KB. It can be deleted at any time.

### Report a problem or ask for help

In `irl`, type `/report`, write what happened or what you need help with, and press Ctrl+S. The screen shows everything that is sent. `s` sends it to the lab's admins.

**When `irl` does not open, or closes again,** run this in a terminal:

```
irl report
```

Write or paste what happened, over as many lines as needed, and end with a line that holds only a dot (`.`). The command then checks the installation, shows the whole report and sends it after `y`. When it cannot send the report, it says why and whom to give it to. Copy the lines then. At most 20 reports are taken from a person in 24 hours.

- If the terminal does not know the command `irl`, run `~/.irl-agent/bin/irl-update --report`. In PowerShell on Windows, run `& "$env:LOCALAPPDATA\irl-agent\bin\irl-update.exe" --report`.
- If that file is missing too, tell an admin in person, with the system and what you see.
- When OpenCode crashes, it shows a screen of its own with a button that copies a link for a report. That link leads to the public issue tracker of OpenCode and not to the lab. Close the screen and run `irl report`.

A report holds no messages to the agent, no path, no name of a file and no key, unless you write one into the text. The workstation keeps it with your name for 90 days, and `/records` shows your reports. An admin can also get it by email, without your name, through the company Formspree, which keeps a copy.

## Remove

1. Remove the device's access: in `irl`, open `/devices` and remove this device, or ask an admin to do it.
2. On macOS or Linux, take the line that the installer added out of the shell's file:

   ```
   ~/.irl-agent/bin/irl-update --remove-path
   ```

   It removes only that line. If it says that the file does not hold the line as it was added, or if you added a line by hand, open the file in an editor, with `nano ~/.zshrc` for zsh, `nano ~/.bashrc` for bash on Linux, or `nano ~/.bash_profile` for bash on macOS, and delete `export PATH="$HOME/.irl-agent/bin:$PATH"`. In `nano`, Ctrl+O and Enter save, and Ctrl+X closes.
3. Close `irl` and delete the client's folder. This also deletes the conversations stored on this laptop.

   On macOS or Linux:

   ```
   rm -rf ~/.irl-agent
   ```

   On Windows, in PowerShell:

   ```
   Remove-Item -Recurse -Force "$env:LOCALAPPDATA\irl-agent"
   ```

4. On Windows, remove the `PATH` entry: open the Start menu, search for "Edit environment variables for your account", select `Path`, choose **Edit**, select the entry that ends in `irl-agent\bin`, and choose **Delete** and **OK**.
5. If the VS Code extension was installed, remove it with `code --uninstall-extension irl.irl-agent`.

Claude Code is a separate program and stays.
