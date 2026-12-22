# Build and sign a release

This guide is for the two people who hold a release key. A release is a folder with the programs and files of one version and a signed list of their SHA-256 values. Laptops and the workstation accept only what this signature covers. `PA-nn` and "Gaps" refer to `docs/plans/phase-5-rollout-engineering.md`.

**Where to work:** on the key holder's own machine. Never on the workstation and never on a shared machine, because a program there could use the key or change the release.

The commands are for a terminal on macOS or Linux. On Windows, PowerShell runs the same `git`, `bun` and `ssh-keygen` commands. Where a command differs, the text says so.

## Once for each machine

1. Install Bun in the version that `packageManager` in `package.json` names. `bun --version` shows the installed one. Its runtime becomes part of every program, so no other version is used.
2. Check that `git`, `ssh-keygen` (OpenSSH 8.1 or later, `ssh -V`) and, on macOS and Linux, `unzip` are installed. The check on the real OpenCode program ("Build and sign", step 5) also needs `tmux` and `openssl` on a machine with macOS or Linux.
3. Make a clone of the repository that is used for releases only. This keeps unfinished work and stray files out of them.

## Create a key

1. Create the key. Enter a passphrase when asked, and never leave it empty.

   ```
   ssh-keygen -t ed25519 -C "" -f ~/.ssh/irl-release
   ```

2. Keep `~/.ssh/irl-release` on this machine only. It never goes into the repository, a message, or a backup that others can read. If it is lost or may have been copied, follow "Replace a key".
3. On a branch, add the public half to `release/allowed_signers`. The file holds one line for each key holder, without a name.

   ```
   echo "irl-release $(cut -d' ' -f1,2 ~/.ssh/irl-release.pub)" >> release/allowed_signers
   ```

   On Windows, write the line with an editor: `irl-release`, a space, and the first two words of `irl-release.pub`.
4. Print the fingerprint. Send it to the other key holder by a way other than the pull request, and have them compare it before they approve the change. Admins also give the fingerprints to staff for the first install.

   ```
   ssh-keygen -l -f ~/.ssh/irl-release.pub
   ```

## Record the pin of a tool

`release/pins.json` holds the version, the address and the SHA-256 of WinSW and age. The build downloads both and stops when one does not match. A SHA-256 of `null` also stops it. This is the state of WinSW before the first release, because its project publishes no SHA-256.

1. Open the official release page: `https://github.com/winsw/winsw/releases` or `https://github.com/FiloSottile/age/releases`. Find the version and the file that `release/pins.json` names. For a new version, change the version and the address first.
2. If the page shows a SHA-256 for the file, use that value.
3. If it shows none, download the file from the page and compute the value.

   ```
   shasum -a 256 WinSW.NET461.exe
   ```

   On Linux the command is `sha256sum`, and in PowerShell `(Get-FileHash WinSW.NET461.exe).Hash.ToLower()`.
4. The other key holder downloads the file on another machine and network and computes the value again. **If the two values differ, stop and find out why.**
5. Write the value into `release/pins.json` in lower case, and commit it through a reviewed pull request.

## Build and sign

`0.5.0` stands for the new version, which is always higher than every earlier one.

1. On a branch, write the version into the three files that carry it (PA-313):
   - `service/package.json`, `version`
   - `client/pin.json`, `irl_version`
   - `client/vscode/package.json`, `version`
2. Run `bun install`, which writes the version into `bun.lock`. Then record what this release's service answers, so that the clients of later releases are tested against it (PA-423):

   ```
   bun plugin/test/support/record-replies.ts
   ```

   It writes `plugin/test/fixtures/replies/0.5.0.json` with made-up people. The tests fail while a release has no such file. Never change or delete the file of an earlier release: when a test cannot read one, the new client could not work with that service after a rollback. Commit the five files, open a pull request, wait for CI and merge it.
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

   The check runs on macOS and Linux only. A key holder who works on Windows has it run on another machine, from the same commit. The client on Windows is covered by the acceptance run, `docs/runbooks/phase-3-acceptance.md`.
6. Tag the commit and build. The tag is pushed only at the end, so a build that fails does not use up the version.

   ```
   git tag v0.5.0
   bun run release
   ```

   The build makes its own fresh copy of the tagged commit in a temporary folder, installs the packages there, and uses nothing else of the clone. It refuses a working tree that is not clean, version files that do not agree, a missing tag, a missing key or pin, another version of Bun, a failed `bun audit`, and a version that was built before. It downloads the pinned tools and Bun's runtime for each platform, and writes `dist/releases/0.5.0/`. A build that fails leaves no release folder, so it can be repeated after the cause is removed. If the cause needs a new commit, delete the tag with `git tag -d v0.5.0` and set it again on the new commit.
7. Read `dist/releases/0.5.0/release.txt`. The version, the commit and the OpenCode version must be the expected ones. `schema` is the number of database migrations.
8. Sign it with the first command that the build printed. `<key file>` is `~/.ssh/irl-release`. It asks for the passphrase and writes `release.txt.sig` beside the manifest.
9. Run the second command that the build printed. It must answer `Good "irl-release" signature for irl-release with ED25519 key` and a fingerprint. Compare the fingerprint with that of the key that was meant to sign, which `ssh-keygen -l -f ~/.ssh/irl-release.pub` prints.
10. Check the release on another machine, as the next section describes. Then push the tag.

    ```
    git push origin v0.5.0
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

### The first run

The seven compile targets could not all be checked while this guide was written, because Bun downloads the runtime of another platform (Gaps item 21). On the first run, also do this:

- If Bun does not compile a platform, the build names it and stops. Record it in Gaps item 21. A client platform is then left out of `client/pin.json` by a reviewed change, because the build compiles an installer for each platform listed there.
- Start `irl-install` on at least one machine of each platform that is available. Without options, outside an installation, it answers `This installation was made from the repository. Update it with the setup script.` and changes nothing.

## Check a release on another machine

Copy the whole folder to a second machine, preferably that of the other key holder. Check it there against the keys in that machine's own clone of the repository, never against `trust/allowed_signers` of the release itself. Use the commands for the machine's own system.

1. In the clone, run `git pull --ff-only`. Then go to the release folder with `cd`.
2. Check the signature. The answer must be `Good "irl-release" signature for irl-release`, with the fingerprint of the key that was meant to sign.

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

Copy the complete folder `0.5.0`, with `release.txt.sig`, over the administrators' remote connection or on a USB drive. With `scp`, add `-C`, which compresses the programs on the way. Put it in a folder that only administrators can write. The signing key never goes with it. The workstation checks the signature and every file again before it installs anything.

## Replace a key

A key is replaced when its holder leaves, when it is lost, or when somebody else may have had it. The other key signs the change, which is why there are two (section 9.4).

1. The new holder creates a key as described above. One pull request removes the line of the old key from `release/allowed_signers` and adds the line of the new key. The holder of the key that stays compares the fingerprint and approves it.
2. Build a new release. **Sign it with the key that stays**, and compare the fingerprint that the checking command prints with that key's. The command also accepts the new key, so only the fingerprint shows a release that was signed with the wrong one. Laptops and the workstation do not know the new key yet, and the release no longer lists the old one.
3. Install it on the workstation, and ask everyone to run `irl-update`. Each computer takes over the new list of keys with this release.
4. Raise `client.min_version` on the Settings screen to this release or a later one, when the laptops have it.
5. **Sign every later release with the key that stays until step 4 is done.** A laptop that skipped the replacing release would refuse one that is signed by the new key. A laptop that was away for so long is repaired as `client-install.md` describes under "When the release keys were replaced".
6. Give staff the new fingerprints for later first installs.

If somebody else may have had the old key, do all steps at once. Until a computer has the replacing release, it still accepts a release signed by the old key. If both keys are lost or exposed, no update can be trusted. Create two new keys, replace the trust file on the workstation by hand as an administrator, and install a release signed by one of them. Laptops keep to the keys that are already there. Give staff the two new `irl-release ssh-ed25519` lines of `release/allowed_signers` in person or in a message that does not come from the workstation, and have each person follow "When the release keys were replaced" in `client-install.md`. Nobody deletes the whole client folder, which holds the sign-in and the conversations.
