# Build and sign a release

This guide is for the holder of the release key. The owner is the only one (PA-461). A release is a folder with the programs and files of one version and a signed list of their SHA-256 values. Laptops and the workstation accept only what this signature covers. `PA-nn` and "Gaps" refer to `docs/plans/phase-5-rollout-engineering.md`, and `PA-4nn` to `docs/plans/review-fixes.md`.

**Where to work:** on the key holder's own machine. Never on the workstation and never on a shared machine, because a program there could use the key or change the release.

The commands are for a terminal on macOS or Linux. On Windows, PowerShell runs the same `git`, `bun` and `ssh-keygen` commands. Where a command differs, the text says so.

## Once for each machine

1. Install Bun in the version that `packageManager` in `package.json` names. `bun --version` shows the installed one. Its runtime becomes part of every program, so no other version is used.
2. Check that `git`, `ssh-keygen` (OpenSSH 8.1 or later, `ssh -V`) and, on macOS and Linux, `unzip` are installed. The check on the real OpenCode program ("Build and sign", step 5) also needs `tmux` and `openssl` on a machine with macOS or Linux.
3. Make a clone of the repository that is used for releases only. This keeps unfinished work and stray files out of them.

## Create a key

1. Create the key. Enter a passphrase when asked, and never leave it empty. If `ssh-keygen` asks `Overwrite (y/n)?`, answer `n`: a release key exists already, and "Replace a key" applies.

   ```
   ssh-keygen -t ed25519 -C "" -f ~/.ssh/irl-release
   ```

2. Copy the key file `~/.ssh/irl-release` to a USB drive that is kept offline, in a safe place away from this machine. There is no second key, so a lost key without a copy means work by hand on every computer ("When the only key is lost or exposed"). The passphrase protects the copy too. Do not keep it with the drive, and make sure that it cannot be forgotten, because the copy is of no use without it.

   Test the copy once. Copy it back from the drive under another name, run `chmod 600 <file>`, then the command below. It asks for the passphrase and must print the fingerprint that item 5 prints. Then delete that file. On Windows, leave out `chmod`, which it does not have.

   ```
   ssh-keygen -y -f <file> | ssh-keygen -l -f -
   ```

   To use the copy later, put it at `~/.ssh/irl-release` and run `chmod 600` on it first. `ssh-keygen` refuses a key file that others can read.
3. Apart from that copy, keep the key on this machine only. It never goes into the repository, a message, or a backup that others can read. If it is lost or may have been copied, follow "Replace a key".
4. On a branch, add the public half to `release/allowed_signers`. The file holds one line for each key, without a name.

   ```
   echo "irl-release $(cut -d' ' -f1,2 ~/.ssh/irl-release.pub)" >> release/allowed_signers
   ```

   On Windows, write the line with an editor: `irl-release`, a space, and the first two words of `irl-release.pub`.
5. Print the fingerprint and write it down.

   ```
   ssh-keygen -l -f ~/.ssh/irl-release.pub
   ```

6. Before the pull request is merged, check the line on a second machine and network. In a clone there, check out the branch and print the fingerprint of each key in the file. It must be the one of item 5. **If it differs, stop and find out why.**

   ```
   grep '^irl-release ' release/allowed_signers | while read -r _ key; do echo "$key" | ssh-keygen -l -f -; done
   ```

   On Windows, in PowerShell:

   ```
   Get-Content release/allowed_signers | Where-Object { $_ -like 'irl-release *' } | ForEach-Object { $_.Substring(12) | ssh-keygen -l -f - }
   ```

The admins give the fingerprint to staff for the first install.

## Record the pin of a tool

`release/pins.json` holds the version, the address and the SHA-256 of WinSW and age. The build downloads both and stops when one does not match. A SHA-256 of `null` also stops it. The project of WinSW publishes none, so its value was computed from the downloaded file on two machines and networks.

1. Open the official release page: `https://github.com/winsw/winsw/releases` or `https://github.com/FiloSottile/age/releases`. Find the version and the file that `release/pins.json` names. For a new version, change the version and the address first.
2. If the page shows a SHA-256 for the file, use that value.
3. If it shows none, download the file from the page and compute the value.

   ```
   shasum -a 256 WinSW.NET461.exe
   ```

   On Linux the command is `sha256sum`, and in PowerShell `(Get-FileHash WinSW.NET461.exe).Hash.ToLower()`.
4. Download the file once more on a second machine and another network, and compute the value again. **If the two values differ, stop and find out why.**
5. Write the value into `release/pins.json` in lower case, and commit it through a reviewed pull request.

## Build and sign

`<version>` stands for the new version, such as `0.6.1`. It is always higher than every earlier one.

1. On a branch, write the version into the three files that carry it (PA-313):
   - `service/package.json`, `version`
   - `client/pin.json`, `irl_version`
   - `client/vscode/package.json`, `version`
2. Run `bun install`, which writes the version into `bun.lock`. Then record what this release's service answers, so that the clients of later releases are tested against it (PA-423):

   ```
   bun plugin/test/support/record-replies.ts
   ```

   It writes `plugin/test/fixtures/replies/<version>.json` with made-up people. The tests fail while a release has no such file. Never change or delete the file of an earlier release: when a test cannot read one, the new client could not work with that service after a rollback. Commit the five files, open a pull request, wait for CI and merge it.
3. In the clone for releases, check out the merged commit. `git status` must report a clean working tree.

   ```
   git switch main
   git pull --ff-only
   git status
   ```

4. Install the dependencies exactly as the lockfile lists them, then check the code.

   ```
   bun install --frozen-lockfile
   bun run typecheck
   bun test
   ```

5. **Required:** check the client on the real OpenCode program (PA-459). The machine needs OpenCode in the version that `client/pin.json` names.

   ```
   bun run check:opencode
   ```

   If `opencode` in `PATH` is another version, name the right program: `IRL_CHECK_OPENCODE=<path to the program> bun run check:opencode`. The last line must start with `PASSED`. Do not build a release before it does. "When the check on OpenCode fails" says what to do otherwise.

   The check runs on macOS and Linux only. If the release is built on Windows, run it on another machine, from the same commit. The client on Windows is covered by the acceptance run, `docs/runbooks/phase-3-acceptance.md`.
6. Tag the commit and build. The tag is pushed only at the end, so a build that fails does not use up the version.

   ```
   git tag v<version>
   bun run release
   ```

   The build makes its own fresh copy of the tagged commit in a temporary folder, installs the packages there, and uses nothing else of the clone. It refuses a working tree that is not clean, version files that do not agree, a missing tag, a missing key or pin, another version of Bun, a failed `bun audit`, and a version that was built before. It downloads the pinned tools and Bun's runtime for each platform, and writes `dist/releases/<version>/`. A build that fails leaves no release folder, so it can be repeated after the cause is removed. If the cause needs a new commit, delete the tag with `git tag -d v<version>` and set it again on the new commit.
7. Read `dist/releases/<version>/release.txt`. The version, the commit and the OpenCode version must be the expected ones. `schema` is the number of database migrations.
8. Sign it with the first command that the build printed. `<key file>` is `~/.ssh/irl-release`. It asks for the passphrase and writes `release.txt.sig` beside the manifest.
9. Run the second command that the build printed. It must answer `Good "irl-release" signature for irl-release with ED25519 key` and a fingerprint. Compare the fingerprint with that of the release key, which `ssh-keygen -l -f ~/.ssh/irl-release.pub` prints.
10. Check the release on another machine, as the next section describes. Then push the tag.

    ```
    git push origin v<version>
    ```

Never change a file of a signed release, and never build the same version again after a computer has received it. A mistake needs a new version.

### When the check on OpenCode fails

`bun run check:opencode` opens the client in a terminal of its own, against the lab service in memory and with a scripted engine in place of the model. It uses a temporary folder and only this machine's own network, and removes both the folder and its programs at the end, also after Ctrl+C. The person's own OpenCode is not touched.

1. Read the output of the scenario that failed. It names what was not seen, then lists the requests that reached the service and shows the last screen.
2. Run that scenario alone, for example `bun run check:opencode rejoin`. The comment above each scenario in `plugin/test/opencode/scenarios.ts` says what it expects.
3. Find the cause. It is one of these:
   - The client or the service is wrong. Correct it, with an ordinary test where one can show the fault.
   - A new version of OpenCode behaves differently. Correct the plugin, or stay on the version before it.
   - OpenCode or the plugin words something differently, and the behavior is right. Correct the scenario.
4. A scenario that fails once and then passes is also a failure. Find the cause before the release.
5. After the correction is merged, start again at step 3 of "Build and sign" and run the whole check. Never leave a scenario out to make a release possible.

### The compile targets

The build of 0.5.0 on a Mac with Apple silicon compiled every target (`docs/results/release-0.5.0-install.md`, Gaps item 21). A new version of Bun can change that:

- If Bun does not compile a platform, the build names it and stops. Record it in Gaps item 21. A client platform is then left out of `client/pin.json` by a reviewed change, because the build compiles an installer for each platform listed there.
- Start `irl-install` on at least one machine of each platform that is available. For 0.5.0 this was done on macOS with Apple silicon only, by installing the client. Without options, outside an installation, it answers `This installation was made from the repository. Update it with the setup script.` and changes nothing.

## Check a release on another machine

Copy the whole folder to a second machine. This shows a release that was changed on the way or on the first machine after it was signed. Check it there against the keys in that machine's own clone of the repository, never against `trust/allowed_signers` of the release itself. Use the commands for the machine's own system.

If no other machine is at hand, the workstation can be the second one. Steps 1, 4 and 5 of `workstation-install.md` (for the first install also Steps 2 and 3) then replace items 1 to 4 below. They check the signature and every file before anything of the release runs.

1. In the clone, run `git pull --ff-only`. Then go to the release folder with `cd`.
2. Check the signature. The answer must be `Good "irl-release" signature for irl-release`, with the fingerprint of the release key.

   On macOS or Linux:

   ```
   ssh-keygen -Y verify -f "<clone>/release/allowed_signers" -I irl-release -n irl-release -s release.txt.sig < release.txt
   ```

   On Windows, in PowerShell, which has no `<` and therefore uses `cmd`. The full path matters, because `cmd` would take an `ssh-keygen` out of the copied folder first:

   ```
   cmd /c '%SystemRoot%\System32\OpenSSH\ssh-keygen.exe -Y verify -f "<clone>\release\allowed_signers" -I irl-release -n irl-release -s release.txt.sig < release.txt'
   ```

   Run it on the desktop, directly or over a desktop connection such as RustDesk. In an SSH session to OpenSSH for Windows 9.5p2 the command does not return.

3. Check every file.

   On macOS or Linux, each line must end in `OK`. On Linux, use `sha256sum -c` in place of `shasum -a 256 -c`.

   ```
   sed -n 's/^file \([0-9a-f]*\) /\1  /p' release.txt | shasum -a 256 -c
   ```

   On Windows, in PowerShell, the commands must print nothing:

   ```
   $files = @(Get-Content release.txt | Where-Object { $_ -like 'file *' })
   foreach ($line in $files) { $null, $sha, $path = $line -split ' '; if ((Get-FileHash -LiteralPath $path).Hash -ne $sha) { "FAILED $path" } }
   ```

4. Check that there is no other file. Both numbers must be equal.

   On macOS or Linux:

   ```
   grep -c '^file ' release.txt
   find . ! -type d ! -path ./release.txt ! -path ./release.txt.sig | wc -l
   ```

   On Windows, in the same PowerShell window. The second command leaves out the manifest and its signature:

   ```
   $files.Count
   @(Get-ChildItem -Recurse -Force -File).Count - 2
   ```

5. Check that the commit in `release.txt` is the one that was reviewed and merged.

**If any check fails, do not install the release.** Delete the copy, and find the cause before another one is made.

## Copy a release to the workstation

Copy the complete folder `<version>`, with `release.txt.sig`, over the administrators' remote connection or on a USB drive. With `scp`, add `-C`, which compresses the programs on the way. Put it in a folder that only administrators can write. The signing key never goes with it. The workstation checks the signature and every file again before it installs anything.

## Replace a key

The owner is the only holder of a release key (PA-461). What to do depends on whether the present key can still be trusted.

### While the present key is safe

This is for a planned change, such as a new machine or a new holder. The present key signs the change, and for a while both keys are trusted.

1. Create the new key as described above, but **under another file name**, `~/.ssh/irl-release-new`, in every command of that section, and give its offline copy that name too. If `ssh-keygen` asks `Overwrite (y/n)?`, answer `n` and correct the name: the present key still has to sign the next releases. A pull request adds the new line to `release/allowed_signers` and leaves the line of the present key in place. Compare the fingerprint on a second machine.
2. Build a new release. **Sign it with the present key**, and compare the fingerprint that the checking command prints with that key's. The command also accepts the new key, so only the fingerprint shows a release that was signed with the wrong one. Laptops and the workstation do not know the new key yet.
3. Give staff both fingerprints for first installs, because from now on the installer prints both. After step 5 only the new one is valid. Install the release on the workstation, and ask everyone to close `irl` and start it again. Each laptop then installs the release by itself and takes over the new list of keys with it. A laptop on release 0.6.2 or older needs `irl-update` instead.
4. Raise `client.min_version` on the Settings screen to this release or a later one, when the laptops have it. **Sign every release with the present key until then.** A laptop that skipped the release of step 2 would refuse one that is signed by the new key. A laptop that was away for so long is repaired as `client-install.md` describes under "When the release keys were replaced".
5. A second pull request removes the line of the old key. Build the next release, sign it with the new key, and install it in the same way. Until a computer has this release, it still accepts one that the old key signed, so keep the old key safe until then. Afterwards delete it and its offline copy. Then rename `irl-release-new` and `irl-release-new.pub` to `irl-release` and `irl-release.pub` on this machine, and the copy on the offline drive to `irl-release`.

### When the only key is lost or exposed

The key is lost when neither the key file nor its offline copy can be used, for example because the passphrase is forgotten. It is exposed when somebody else may have had the file. If only the machine is lost and nobody else can have the file, use the offline copy.

**Nobody can restore a lost key, and no update can reach a computer on the usual way without it.** What is installed goes on working. The workstation and every laptop refuse a release that another key signed, so the new key has to be brought to each of them by hand. After an exposure, they also accept a release that the other person signed until this is done, so do all steps at once.

1. Create a new key as described above. If a file `~/.ssh/irl-release` still exists, rename it and `irl-release.pub` first. One pull request removes the line of the old key from `release/allowed_signers` and adds the line of the new one. Compare the fingerprint on a second machine.
2. Build a new release and sign it with the new key.
3. Give staff the new fingerprint for later first installs.
4. Replace the trust file on the workstation by hand as an administrator, with Step 3 of `workstation-install.md`, and install the release.
5. Give staff the new `irl-release ssh-ed25519` line of `release/allowed_signers` in person or in a message that does not come from the workstation, and have each person follow "When the release keys were replaced" in `client-install.md`. Nobody deletes the whole client folder, which holds the sign-in and the conversations.
