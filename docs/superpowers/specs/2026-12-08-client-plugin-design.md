# Design: the client as a plugin on stock OpenCode

- **Date:** 2026-12-08
- **Status:** Approved by the owner on 2026-12-10
- **Current source:** [ARCHITECTURE.md](../../../ARCHITECTURE.md). The client was built in phase 3 and merged on 2026-12-17. Section 5 was corrected to the built client on 2026-12-24. The other sections are kept as approved.
- **Changes:** Rewrites D-08 (the client), D-17 (client policy), D-38 (the VS Code extension) and D-45 in place. Removes Q-19 and narrows Q-21.
- **Facts checked:** OpenCode source at v2.4.6 (master, 2026-12-08). OpenCode ships a release every two to three days, so each mechanism named here is checked again against the version phase 3 pins.

## 1. Intent

The client was going to be a fork of OpenCode, chosen so that staff could use the agent in their editor as well as a terminal. A check of OpenCode's current source shows that everything the client needs, except OpenCode's own logo and window title, can be done with a plugin, shipped configuration and a launcher. A fork would add the cost of merging about three upstream releases a week and of building and signing binaries for every platform, and would buy little beyond the logo.

The owner has chosen to ship the client as **stock OpenCode at a pinned version, plus the IRL plugin, shipped configuration and a launcher, with no fork** (Confirmed, 2026-12-08).

Staff are developers who mostly direct the agent and sometimes edit by hand, so the agent belongs next to their code: in a terminal, including the terminal inside VS Code. The IRL identity shows where the owner wants it: when a person signs in to the lab's model and is greeted by name. A fully branded app, with its own logo and window title, is not a goal.

## 2. Goals, non-goals and anti-goals

**Goals**

- Ship the client as pinned stock OpenCode V2, the IRL plugin (one package with a server part and a TUI part), shipped configuration, and a launcher.
- Keep everything sections 9 and 10 of the architecture describe: sign-in, the headers on IRL requests, `machine_busy` handling, the status line, the cards, every staff and admin screen, the profile file, the client version check, other providers, personal subscriptions, and use inside VS Code.
- Add the sign-in prompt and the typed greeting (section 5 below).
- Keep the client cheap to maintain and easy to hand to the next maintainer.

**Non-goals**

- OpenCode's logo, window title and home screen stay as they are.
- Memory, meaning the agent learning about a person over time, is a separate design (new Q-23). The profile file (D-41) keeps its content and editing rules. This design only limits it to the IRL model (section 6).
- The browser interface, the desktop app and the Agent Client Protocol mode stay unsupported (D-37).
- Building the plugin was not part of this design. Phase 3 built it. What followed the owner's approval was the update to `ARCHITECTURE.md` and the README (section 7).

**Anti-goals.** These count as failure even if every feature works.

- Any source patch to OpenCode. If a need cannot be met by the plugin, the configuration or the launcher, the builder stops and brings the fork question back to the owner. Nothing is patched quietly.
- Any change to a person's own OpenCode installation: its configuration, data, background service or command.
- Anything leaving the laptop that the person did not choose, beyond what V-17 lists and the owner accepts.
- A greeting that gets in the way. It never blocks typing or delays work.

## 3. Constraints

- OpenCode V2's plugin API (`@opencode/plugin`) replaced V1's hooks entirely, and V1 plugins do not run. The mechanisms in section 5.2 are V2's.
- The TUI plugin API is not stable in practice. OpenTUI upgrades broke TUI plugins in v2.2.0, v2.2.3 and v2.4.0. The plugin is written against one pinned version and re-checked before each upgrade.
- The client is not trusted. The service enforces every rule, and the client only displays state and sends button presses (architecture section 4.5). Nothing in the plugin is a security control.
- Every screen and card follows the build rules in architecture section 10.4: keyboard alone, every state also in words, legible at 80 columns, the same in a plain terminal and inside VS Code.
- The owner asked on 2026-12-10 that the fork material be deleted, not kept and marked Superseded. A changed decision, question or test is rewritten in place under its own ID, and Q-19 is removed. Only new items get new IDs. Every statement is still labelled Confirmed, Proposed or Open.
- Repository text contains no personal names. Examples use "Person A" and student ID `0000000`.

## 4. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| **Stock OpenCode, pinned, with the IRL plugin, configuration and a launcher** | No merging, no binaries to build, and security fixes arrive by moving the pin. The stock VS Code extension's command is hard-coded, so a small copy of it is needed. The plugin works around a few gaps (section 5.2). OpenCode's logo and window title stay. If upstream drops a hook, the project cannot keep it. | **Chosen by the owner** |
| A fork of OpenCode, run plugin-first (the earlier design) | Full control of the name, logo, command and every hook. Every upstream release becomes a merge, the project builds and signs binaries for every platform, and security fixes wait for a merge. The plugin is the same work either way, so the fork only adds cost. | Not chosen |
| DeepSeek Harness with an IRL plugin | Its plugin API covers sign-in, headers, the profile and personal subscriptions well. It has no terminal interface and no VS Code extension, its Agent Client Protocol mode is described as automation-only, it is a developer preview with breaking changes announced, and its desktop app sends usage analytics by default with no setting to stop them. It runs against D-37 and against the reason for the change. | Rejected |

## 5. Design

### 5.1 The client's parts

| Part | What it is |
|---|---|
| OpenCode | An official OpenCode V2 release at an exact pinned version, installed in the client's own folder. Never the person's own installation. |
| IRL plugin | One package in this repository's `plugin/` folder, with a server part and a TUI part. It shares request and response types with the service through `shared/`. |
| Shipped configuration | OpenCode's configuration files for the IRL provider, permissions, policies, the detail of the transcript and the plugin list. |
| Launcher | The command staff run. It starts the pinned OpenCode with the client's own folders and settings (section 5.3). Its name is `irl` (D-56). |
| VS Code extension | A copy of OpenCode's VS Code extension that runs the launcher instead of `opencode` (section 5.4). |

### 5.2 How each need is met

The mechanisms were found in v2.4.6 and checked again at v2.5.1 (`docs/results/phase-3-client-tests.md`). The table gives them as built.

| Need | Mechanism | Test |
|---|---|---|
| Student ID sign-in and the device key | A dialog of the TUI part passes the student ID and the code to the server part, which enrolls the device. The key is kept in the plugin's own state file in the client's data folder, because OpenCode's credential store cannot hold a key for a provider that the configuration defines (PA-65). | V-12 |
| Headers on IRL requests only | `ctx.session.hook("http.request", ..., { providerID: "irl" })` sends only the headers that the service reads: the content type, the device key, the declared project and `X-IRL-Client-Version` (PA-458). The session, project and tracing headers that OpenCode adds to every request are left out, because the gateway has no use for them and they could identify the person's project. | V-15, V-17 |
| `machine_busy` and `turn_ended` | The same `http.request` hook sends the request itself. It holds a refused one, waits for the turn through the status connection, sends the request again, and passes on the new reply (PA-63). OpenCode's own retry retries 429, 408, 409 and 5xx up to 10 times, honours `Retry-After` up to 15 minutes, and does not retry other 4xx replies. The gateway therefore answers 423 (V-05, PA-62), so that OpenCode's retry does not run alongside the hold. `settings.headerTimeout` on the provider is `false`, because OpenCode counts the hold against it. | V-05 |
| Telling an instruction from an automatic request (S-25, S-27) | The `prompt` hook fires for prompts and commands a person sends, and also for automations, which carry `metadata.automation` and count as automatic (D-33, S-27). Each request carries a `kind` (`primary`, `compaction`, `title` or `generate`). The hook also fires for the prompts of subagents. A prompt in a root session that no automation sent therefore marks the next `primary` request of that session as an instruction, and every other request is automatic (PA-66, amended by PA-404 and PA-409). | V-19 |
| The profile file at the start of a session | The `context` hook, limited to the `irl` provider, adds the profile to the agent's system instructions. Other models do not receive it, so the profile never leaves the laptop except to the lab's workstation. Since 2026-12-24, the agent fetches pages and searches the web without a question, so it can put text from the profile into an address or a query that goes to an outside server (architecture section 9.7). Memory notes follow the same rule (`2026-12-11-memory-design.md`). The acceptance of a changed profile (architecture section 9.7) is a TUI dialog. | V-20 |
| Model limits | `ctx.model.transform` in the plugin's setup applies the limits the service publishes, and `ctx.model.reload()` applies a change. | V-06 |
| Status line, cards and screens | The TUI slot `app` for the status line, a full-width row at the bottom, because the slots in the footer are too narrow at 80 columns (PA-68). Dialogs with their own buttons for cards (PA-70), `ui.toast` for warnings, slash commands through `keymap.layer`, and full screens through `ui.router.register`. OpenCode builds its own stats screen and sidebar this way. | V-06, V-21 |
| Live status | The server part's setup keeps the connection to the service open and passes updates to the TUI part through `ctx.rpc`. The configuration sets `experimental.location_idle_timeout` to `false`, because by default the server part unloads after 60 idle minutes. | V-06 |
| Signed requests later (D-48) | An `http.request` hook can sign each outgoing IRL request. Where the private key is kept is still V-25's question. | V-25 |
| Ask before risky shell commands and files outside the project (D-25) | Configuration rules: `external_directory`, `webfetch`, and edits inside `.opencode/` set to `ask`. Since 2026-12-24, `shell` is allowed except for commands that delete, push, use administrator rights, contact another computer or name `.opencode`. Since 2026-12-24, no rule asks before `webfetch`, so the agent fetches pages without a question. | Since 2026-12-24, the plugin asks before a web request of a script that sends data, for the folders outside the project that a command names, for a command that runs inside `.opencode/`, and for an automation. |
| Other providers and personal subscriptions (D-44, D-45) | Stock, as the owner confirmed on 2026-12-10. OpenCode's "Claude Agent" provider runs Claude Code under the person's own `claude` login and never sees the token. "Sign in with ChatGPT" talks to OpenAI directly and needs no extra tool. The installer does not include the `claude` command-line tool. It offers Anthropic's own installer when the tool is missing (D-57). | V-22 |

### 5.3 The launcher and separation from a personal OpenCode

- The launcher runs the pinned OpenCode binary by its full path in the client's own folder. It never puts that binary on the person's `PATH`, so a personal `opencode` command keeps working.
- It sets `OPENCODE_CONFIG_DIR`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` to the client's own folders. OpenCode honours these on every platform. The device key, which lies in the plugin's state file under the data folder, then stays separate from a personal installation.
- OpenCode's background service listens on one fixed default port, and a second installation of a different version that shares it replaces the first's service. The launcher therefore runs OpenCode with `--standalone`, which gives each window a private server of its own (PA-67).
- It turns off the outside contacts the person did not choose: the updater (`OPENCODE_DISABLE_AUTOUPDATE`), the model catalog fetch (`OPENCODE_DISABLE_MODELS_FETCH`), web search (`websearch: false`), and remote pairing (a policy denying `experimental.server.pair`). Since 2026-12-24, web search is on (`websearch.provider` is `random`) and runs without a question, by the owner's decision (architecture section 9.3). The builder confirms that none of these switches turns off a feature staff are meant to have, such as the Claude Agent provider.
- OpenCode's own hosted models (its Zen and Go subscriptions and its free models) stay available as other providers, as D-44 keeps other providers. No policy denies the `opencode` or `opencode-go` providers. V-17 lists any contact they make before a person chooses one, and a helper call such as a title never goes to them unless the person chose them (architecture section 9.3). Session sharing no longer exists in V2.
- Two things have no switch, and V-17 lists them: OpenCode downloads syntax-highlighting parsers from GitHub, and it always reads `/etc/opencode`, macOS managed preferences and `~/.agents`. The parsers are not shipped with the client, and the download is accepted (PA-321).
- No setting turns the browser interface off (V-17). In standalone mode its port and password are new at each start and are never shown. The local server stays private to the laptop either way (V-16).

### 5.4 VS Code

The stock extension runs the command `opencode`, which is hard-coded. The project keeps a copy of the extension (about 100 lines, MIT licensed) that runs the launcher instead, and releases it with the client. It is kept in this repository with OpenCode's licence notice. The extension opens the TUI in a split terminal, so the status line, cards and screens need no second implementation (V-21).

### 5.5 Releases and upgrades

- The pinned OpenCode release is downloaded from its official source, and its checksum is recorded in this repository (architecture section 12.4).
- The plugin, the configuration, the launcher and the extension copy are built from tagged commits and signed with an SSH signature (D-26, PA-312).
- The client's version is the IRL release version. The plugin sends it in `X-IRL-Client-Version`, so `client_too_old` keeps working (D-26).
- The pin moves on the project's schedule: monthly, or sooner for a security fix. Before each release a compatibility checklist runs: sign-in, the greeting, busy handling, the status line, the cards, the screens, and the VS Code extension. If the move broke the plugin, the plugin is fixed before the new pin ships.
- The README states that the client uses OpenCode and is not built by the OpenCode team or affiliated with it.

### 5.6 The sign-in prompt and the greeting

The owner asked for this experience (Confirmed): a prompt that says "Enter student ID for IRL Agent", then "Hello again, " and the person's name, typed out as if someone were typing into the terminal.

The service gives every failed enrollment the same reply, so it never reveals which student IDs exist or which accounts need a one-time code (PA-58). The prompt therefore always shows an optional code line under the student ID. The owner chose this on 2026-12-10 over asking for a code only after a failed attempt, which would show admins an error first and spend an attempt against the rate limits.

```
  Enter student ID for IRL Agent
  > 0000000
  One-time code, if your account needs one (Enter to skip)
  >

  Hello again, Person A▌
```

**Flow**

1. The plugin watches the selected model. The first time the IRL model is selected on a laptop with no device key, it shows "Enter student ID for IRL Agent". The IRL model is the default (D-25), so for most people this happens on the first run. Someone who uses only other models is never asked. After Escape, a message to the IRL model opens the prompt again (PA-429).
2. The optional code line follows the student ID line every time. A person whose account requires a code (architecture sections 5.3 and 5.4) enters it there, and everyone else presses Enter. A refusal from the service is shown in the service's own words, and the person can try again.
3. When enrollment succeeds, the plugin stores the key and shows the greeting.
4. The greeting is "Hello, " and the display name right after the first enrollment of the account (PA-78), and "Hello again, " and the display name otherwise. The display name is the one an admin entered, taken from the enrollment reply or from `/api/client/me`.
5. After the first greeting on each laptop, the short notice and the usage rules follow. They are shown again when the text of the notice has changed (D-16, PA-238).
6. Afterwards the greeting plays once each time the client starts with the IRL model selected, or the first time the person switches to the IRL model after starting. It does not play on each new chat.

**Rules for the typing effect**

- It never blocks. The prompt stays usable while it plays, and any key finishes the line at once.
- It is short. The whole line is written in about a second.
- The finished line stays on screen as plain words until the first message to the IRL model.
- It works at 80 columns and in VS Code's terminal (architecture section 10.4).
- The plugin option `greeting_typing` turns the effect off, and the line then appears at once.
- It cannot replace the OpenCode logo, because the TUI offers no slot there. It appears above the footer of the start screen and above the composer (PA-90).

## 6. Calls made without the owner

These were not decided by the owner. Each is Proposed.

- A launcher with its own command and a copy of the VS Code extension, rather than naming the launcher `opencode`, which would hide a personal OpenCode installation.
- The greeting plays once per client start, not on each new chat.
- A setting turns the typing effect off.
- The plugin lives in this repository's `plugin/` folder, and the extension copy is kept in this repository.
- OpenCode's session, project and client headers are removed from IRL requests.
- The profile file goes to the IRL model only, as memory notes do (`2026-12-11-memory-design.md`).

## 7. Changes to `ARCHITECTURE.md` and the README

**Decisions, rewritten or new**

| ID | Decision | Status |
|---|---|---|
| D-08 | The client is stock OpenCode V2 at a pinned version, plus the IRL plugin, shipped configuration and a launcher. It carries no source patches. A need the plugin, configuration and launcher cannot meet goes back to the owner. | Confirmed |
| D-17 | Upgrade policy: the pin moves monthly or sooner for a security fix, a compatibility checklist runs before each release, and the README states that the client is not affiliated with OpenCode. | Proposed |
| D-38 | The project releases a copy of OpenCode's VS Code extension that runs the launcher. Other editors are deferred. | Proposed |
| D-51 | When the IRL model is selected on a laptop with no device key, the client asks "Enter student ID for IRL Agent", with an optional one-time code line under it every time. It then greets the person as "Hello again, " and their name, typed out as if someone were typing into the terminal. | Confirmed |
| D-52 | The greeting's details in section 5.6: "Hello, " on a person's first device, once per client start, never blocking, skipped by any key, and a setting that turns the effect off. | Proposed |

**Changed rows:** D-08, D-17 and D-38 are rewritten in place as above, and D-51 and D-52 are new. The 9.3 row "OpenCode's hosted services" becomes "Available as other providers (D-44)". D-25 and D-44 say "the client" in place of "the fork". Q-19 is removed, because D-08 answers it. D-45 now reads: staff can connect their own Claude Code and ChatGPT (Codex) subscriptions through OpenCode's built-in sign-ins, and the installer provides the `claude` command-line tool. Section 9.8 drops "the same approach as the owner's earlier project" in favour of the built-in sign-ins, as the owner confirmed on 2026-12-10. Q-21 becomes a question about how the installer provides `claude`. Q-06 notes that OpenCode's logo and window title stay. New Q-23 asks what the agent remembers about a person over time and where that is kept.

**Tests:** V-11 tests the launcher's install on each platform and its separate folders. V-17 adds the GitHub parser download, the files OpenCode always reads, and the browser interface. V-19 and V-20 fall back to "the gap is documented and goes back to the owner (D-08)" in place of `PATCHES.md`. V-21 tests the extension copy. V-06 adds the greeting's typing effect.

**Sections to update:** 1 (failure conditions), 3.1 and 3.2, 9.1 to 9.6 and 9.8, 12.4, 13.4, 14, 15.6 (with the DeepSeek Harness row), 16 to 20, and the line that says when OpenCode's facts were last checked. `PATCHES.md` no longer exists, and references to it go. The README's component table, status list, roadmap and repository layout follow.

## 8. Left to the builder

All of these were settled in phase 3: section 5 above, PA-61 to PA-100 in `docs/plans/phase-3-client.md`, and D-57.

- The exact hook names and signatures at the version phase 3 pins.
- Where the greeting appears, and its timing.
- A separate port for OpenCode's background service, or standalone mode.
- How the plugin knows a device is the person's first: the plugin can ask `/api/devices`, or the service can add a flag to the enrollment reply.
- Whether the greeting uses a stored name when the service cannot be reached at startup, or is skipped.
- How the installer provides the `claude` command-line tool (Q-21, V-22).
