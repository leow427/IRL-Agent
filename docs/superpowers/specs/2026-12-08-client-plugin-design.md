# Design: the client as a plugin on stock OpenCode

- **Date:** 2026-12-08
- **Status:** Approved by the owner on 2026-12-10
- **Current source:** [ARCHITECTURE.md](../../../ARCHITECTURE.md). This design is kept as approved, and the built client differs from it in some details.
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
- The plugin is not built now. It is built in phase 3. What follows the owner's approval now is the update to `ARCHITECTURE.md` and the README (section 7).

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
| Shipped configuration | OpenCode's configuration files for the IRL provider, permissions, policies, theme and plugin list. |
| Launcher | The command staff run. It starts the pinned OpenCode with the client's own folders and settings (section 5.3). Its name follows Q-06. Until then it is `irl`. |
| VS Code extension | A copy of OpenCode's VS Code extension that runs the launcher instead of `opencode` (section 5.4). |

### 5.2 How each need is met

The mechanisms below are as found in v2.4.6.

| Need | Mechanism | Test |
|---|---|---|
| Student ID sign-in and the device key | A sign-in method on the `irl` provider's integration, or a TUI prompt followed by `ctx.integration.connect.key`. The key is kept in OpenCode's credential store in its database. | V-12 |
| Headers on IRL requests only | `ctx.session.hook("model.request", ..., { providerID: "irl" })` adds the device key, the declared project and `X-IRL-Client-Version`. The same hook removes the `x-opencode-session-id`, `x-opencode-project` and `x-opencode-client` headers that OpenCode adds to every request, because the gateway has no use for them and they could identify the person's project. | V-15, V-17 |
| `machine_busy` and `turn_ended` | An `http.response` hook holds the reply, waits for the turn through the status connection, sends the request again, and passes on the new reply. OpenCode's own retry retries 429, 408, 409 and 5xx up to 10 times, honours `Retry-After` up to 15 minutes, and does not retry other 4xx replies. V-05 picks the gateway's status code so that OpenCode's retry does not run alongside the hold. `settings.headerTimeout` on the provider is raised so a long hold does not time out. | V-05 |
| Telling an instruction from an automatic request (S-25, S-27) | The `prompt` hook fires for prompts and commands a person sends, and also for automations, which carry `metadata.automation` and count as automatic (D-33, S-27). Each request carries a `kind` (`primary`, `compaction`, `title` or `generate`). The agent's own follow-up steps carry no label and are inferred, for example a `primary` request whose last message is a tool result. | V-19 |
| The profile file at the start of a session | The `context` hook, limited to the `irl` provider, adds the profile to the agent's system instructions. Other models do not receive it, so the profile never leaves the laptop except to the lab's workstation. Memory notes follow the same rule (`2026-12-11-memory-design.md`). The acceptance of a changed profile (architecture section 9.7) is a TUI dialog. | V-20 |
| Model limits | `ctx.model.transform` in the plugin's setup applies the limits the service publishes, and `ctx.model.reload()` applies a change. | V-06 |
| Status line, cards and screens | TUI slots such as `prompt.footer.status` and `home.footer.status`, `ui.dialog` for cards, `ui.toast` for warnings, slash commands through `keymap.layer`, and full screens through `ui.router.register`. OpenCode builds its own stats screen and sidebar this way. | V-06, V-21 |
| Live status | The server part's setup keeps the connection to the service open and passes updates to the TUI part through `ctx.rpc`. The configuration sets `experimental.location_idle_timeout` to `false`, because by default the server part unloads after 60 idle minutes. | V-06 |
| Signed requests later (D-48) | An `http.request` hook can sign each outgoing IRL request. Where the private key is kept is still V-25's question. | V-25 |
| Ask before shell commands and files outside the project (D-25) | Configuration rules: `shell` and `external_directory` set to `ask`. | None |
| Other providers and personal subscriptions (D-44, D-45) | Stock, as the owner confirmed on 2026-12-10. OpenCode's "Claude Agent" provider runs Claude Code under the person's own `claude` login and never sees the token. "Sign in with ChatGPT" talks to OpenAI directly and needs no extra tool. Q-21 becomes an installer question only: whether the installer includes the `claude` command-line tool or fetches it from its official source. | V-22 |

### 5.3 The launcher and separation from a personal OpenCode

- The launcher runs the pinned OpenCode binary by its full path in the client's own folder. It never puts that binary on the person's `PATH`, so a personal `opencode` command keeps working.
- It sets `OPENCODE_CONFIG_DIR`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` to the client's own folders. OpenCode honours these on every platform. The device key, which lives in OpenCode's database under the data folder, then stays separate from a personal installation.
- OpenCode's background service listens on one fixed default port, and a second installation of a different version that shares it replaces the first's service. The launcher gives the client's service its own port, or runs OpenCode standalone. The builder chooses.
- It turns off the outside contacts the person did not choose: the updater (`OPENCODE_DISABLE_AUTOUPDATE`), the model catalog fetch (`OPENCODE_DISABLE_MODELS_FETCH`), web search (`websearch: false`), and remote pairing (a policy denying `experimental.server.pair`). The builder confirms that none of these switches turns off a feature staff are meant to have, such as the Claude Agent provider.
- OpenCode's own hosted models (its Zen and Go subscriptions and its free models) stay available as other providers, as D-44 keeps other providers. No policy denies the `opencode` or `opencode-go` providers. V-17 lists any contact they make before a person chooses one, and a helper call such as a title never goes to them unless the person chose them (architecture section 9.3). Session sharing no longer exists in V2.
- Two things have no switch, and V-17 lists them: OpenCode downloads syntax-highlighting parsers from GitHub, and it always reads `/etc/opencode`, macOS managed preferences and `~/.agents`. The builder checks whether shipping the parsers with the client avoids the download.
- Whether the browser interface can be turned off is not yet known. V-17 records the answer. The local server stays private to the laptop either way (V-16).

### 5.4 VS Code

The stock extension runs the command `opencode`, which is hard-coded. The project keeps a copy of the extension (about 100 lines, MIT licensed) that runs the launcher instead, and releases it with the client. It is kept in this repository with OpenCode's licence notice. The extension opens the TUI in a split terminal, so the status line, cards and screens need no second implementation (V-21).

### 5.5 Releases and upgrades

- The pinned OpenCode release is downloaded from its official source, and its checksum is recorded in this repository (architecture section 12.4).
- The plugin, the configuration, the launcher and the extension copy are built from tagged commits and signed (D-26, minisign).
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

1. The plugin watches the selected model. The first time the IRL model is selected on a laptop with no device key, it shows "Enter student ID for IRL Agent". The IRL model is the default (D-25), so for most people this happens on the first run. Someone who uses only other models is never asked.
2. The optional code line follows the student ID line every time. A person whose account requires a code (architecture sections 5.3 and 5.4) enters it there, and everyone else presses Enter. A refusal from the service is shown in the service's own words, and the person can try again.
3. When enrollment succeeds, the plugin stores the key and shows the greeting.
4. The greeting is "Hello, " and the display name on the person's first device ever, and "Hello again, " and the display name otherwise. The display name is the one an admin entered, taken from the enrollment reply or from `/api/me`.
5. After the first greeting on the person's first device, the short notice and the usage rules follow (architecture section 5.2, step 5).
6. Afterwards the greeting plays once each time the client starts with the IRL model selected, or the first time the person switches to the IRL model after starting. It does not play on each new chat.

**Rules for the typing effect**

- It never blocks. The prompt stays usable while it plays, and any key finishes the line at once.
- It is short. The whole line is written in about a second.
- The finished line stays on screen as plain words.
- It works at 80 columns and in VS Code's terminal (architecture section 10.4).
- A setting turns the effect off, and the line then appears at once.
- It cannot replace the OpenCode logo, because the TUI offers no slot there. It appears in a dialog, a footer slot or a brief full screen. The builder chooses, and V-06 confirms it.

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

- The exact hook names and signatures at the version phase 3 pins.
- Where the greeting appears, and its timing.
- A separate port for OpenCode's background service, or standalone mode.
- How the plugin knows a device is the person's first: the plugin can ask `/api/devices`, or the service can add a flag to the enrollment reply.
- Whether the greeting uses a stored name when the service cannot be reached at startup, or is skipped.
- How the installer provides the `claude` command-line tool (Q-21, V-22).
