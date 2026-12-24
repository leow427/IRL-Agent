# IRL Agent for VS Code

This extension opens IRL Agent in a terminal beside the editor. It runs the `irl` launcher, so the status line, the cards and the screens appear as they do in a plain terminal.

The extension is a copy of OpenCode's VS Code extension (`sdks/vscode` at v2.5.1), changed only to run `irl` in a terminal named "IRL Agent" and to use the `irl.` command ids. It is not built by the OpenCode team or affiliated with it. OpenCode's MIT licence notice is kept in `LICENSE`.

## Commands

| Command | macOS | Windows and Linux |
|---|---|---|
| Open IRL Agent | Cmd+Escape | Ctrl+Escape |
| Open IRL Agent in a new tab | Cmd+Shift+Escape | Ctrl+Shift+Escape |
| Add file path to IRL Agent | Cmd+Alt+K | Ctrl+Alt+K |

The last command adds the open file's path, and the selected lines, to the IRL Agent terminal.

## Installing

The client's installer asks whether to install the extension. After a yes, it packs the extension as a VSIX file in `$IRL_HOME/vscode/` and installs it with `code --install-extension`. When the `code` command is not on the `PATH`, or the install fails, the installer prints the file's path, and the file can be installed from VS Code with "Extensions: Install from VSIX...". A later `irl-update` installs the extension of the new release without asking again.

The development setup builds the extension from this folder and then does the same:

```sh
bun client/src/setup.ts --service <url> --vscode
```
