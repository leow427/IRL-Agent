# Phase 3 client tests

- **Date run:** 2026-12-11, during the owner's absence, under the owner's delegation.
- **Procedure:** ARCHITECTURE.md section 16, the tests for the client: V-05, V-06, V-12, V-16, V-17, V-19 and V-20 against a pinned OpenCode V2 release, and the reading part of V-22. V-11 (the installer on each platform) and V-21 (the VS Code extension copy) are not part of this run. V-11 belongs to staff rollout, and V-21 needs the extension copy that Phase 3 builds.
- **Machine:** the owner's Mac (macOS, Apple silicon), not the workstation. Nothing reached the workstation or the real service.
- **Versions:** OpenCode v2.5.1, the newest stable V2 release on 2026-12-11 (GitHub release `v2.5.1` of `anomalyco/opencode`, marked Latest, published 2026-12-09). Source tag `v2.5.1` at commit `d98c6c183c72d0f9aa66108721b2a27c04936df2`. The plugin SDK `@opencode/plugin` 2.5.1 is published on npm. Repository commit `8222a49`. Bun 1.4.5 ran the fake service.
- **Result:** Every test that could run here passed, with the findings and deviations below. The mechanisms of the client plugin design (`docs/superpowers/specs/2026-12-08-client-plugin-design.md`, section 5.2), checked there at v2.4.6, still exist at v2.5.1. Five of them need a different detail than the design states (findings F-1 to F-5). Nothing needs a patch to OpenCode (D-08). Two things go back to the owner: the OpenAI half of V-22, and the decisions listed under "Decisions made during the owner's absence".
- **Later state (2026-12-24):** The client is built, and `machine_busy` and `turn_ended` use 423. Where this file calls 409 today's status, it means 2026-12-11. V-21 passed in the Phase 5 run. V-26, V-11 on Linux and Windows, and the second-device half of V-16 are still to do.

## The pin

| Asset of release `v2.5.1` | SHA-256 |
|---|---|
| `opencode-darwin-arm64.zip` (downloaded and checked) | `f24bb17c7176a9064827b5098d953583aed4df89b01432ae99abfe3e6068e5ca` |
| `opencode-darwin-x64.zip` | `efc0f085c91830c1de26c9022b1e0f4e620695a66f0ff4dc6070afa0236d14a2` |
| `opencode-linux-x64.tar.gz` | `44fb9fb3de611c98ea42a1f5b5fc016952044f69afafd392b86f867b64291def` |
| `opencode-linux-arm64.tar.gz` | `6afc1b953127381518082622e338aec53d4f11f4840d99c3123e3b8845f23372` |
| `opencode-windows-x64.zip` | `0072544b2a8bc9c8abbd866c7989bf41e70e8ff003b077acec8edbe63e7fe430` |
| `opencode-windows-arm64.zip` | `a541edc0d6fd12d8ce5c3c768edbbeb92810dc0bb7b56e44b7909a2f3b8f759c` |
| `SHA256SUMS` | `4a4b426ddb85581dd5e6ff4cc876e3855d132b925e2a96f91d67d129ba0cbf85` |

The macOS Apple silicon archive was downloaded from the release, and its SHA-256 matched both the release's `SHA256SUMS` file and the digest GitHub lists for the asset. The other rows are copied from `SHA256SUMS` and GitHub's asset digests, and are checked again when each platform is installed (V-11). The archive holds one file, `opencode`, a Mach-O arm64 executable that reports `opencode v2.5.1`.

## Method

**Isolation.** The archive was unpacked into a scratch folder outside the repository. Every run set `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CACHE_HOME` to scratch folders, and also `HOME`, so that nothing could reach the owner's own OpenCode folders. `PATH` held only the system folders, so the owner's own `opencode` (Homebrew, v2.2.5) and `claude` were never run. Every run used `--standalone`, which gives the process a private server, so the shared background service on its fixed port was never started. Before the runs, nothing listened on that port. `OPENCODE_DISABLE_AUTOUPDATE=1` and `OPENCODE_DISABLE_MODELS_FETCH=1` were set throughout.

**The fake IRL service.** A small fake service on loopback stood in for the control service. It answered `GET /v1/models` with one model, `irl`, and limits of 131,072 context tokens and 16,384 output tokens, which differ from OpenCode's defaults so that their arrival could be seen. It answered `POST /v1/chat/completions` with scripted streamed replies: plain text, a call to the memory tool when the prompt asked to remember something, a call to the `subagent` tool when the prompt asked to delegate, and code blocks when the prompt asked for code. A mode file switched it to the `machine_busy` reply at a chosen status. It logged, for each request, the header names, the values of the `X-IRL-` headers, the length of the `Authorization` value, the message roles, the tool names, and whether the system text held two marker strings. It never logged a body. A second path on the same fake stood in for "another provider".

**The probe plugin.** A throwaway plugin, one package with a server part, a TUI part and an RPC contract, exercised each mechanism and wrote a log of hook events. It was loaded from the `plugins` list of the isolated `opencode.jsonc`, together with the IRL provider (`@opencode/ai/providers/openai-compatible`), the other provider, `websearch: false`, `shell` and `external_directory` set to `ask`, a policy denying `experimental.server.pair`, and `experimental.location_idle_timeout: false`.

**The TUI.** The TUI ran in tmux at 80 columns and 24 or 30 rows. Each screen was read with `tmux capture-pane`, and the text is quoted below.

## Results

| Test | Completion criterion | Result |
|---|---|---|
| V-05 | The status code that gives the cleanest result is chosen, and the plugin can intercept it. | Passed. 423 is chosen (PA-62). The plugin intercepts and holds the refused request (F-1, F-2). |
| V-06 | A status item, a dialog, a command and a custom screen, including a week calendar legible at 80 columns. The model's limits set at startup, and the greeting typed out. | Passed, with three findings on layout and keys (F-6, F-8, F-10). |
| V-12 | The file that holds the device key and who can read it are documented. | Passed. OpenCode's credential store cannot hold it (F-4). The plugin's own storage lands in the client's `opencode.db`, readable by the owner only. The plan keeps the key in the client's own state file instead, also owner-only, so that two TUI windows always agree (PA-65). |
| V-16 | The local server is refused from another device and from a web page. | The web page half passed. The second device half was not run (no second device). |
| V-17 | Each contact is the IRL service, a provider the person chose, or documented and accepted. | Passed. The only outside contact was GitHub, for syntax-highlighting parsers, which is documented and proposed for acceptance (PA-73). |
| V-19 | The plugin API exposes the distinction between an instruction and an automatic request, or the gap goes back to the owner. | Passed, by a rule that combines three signals (F-5, PA-66). |
| V-20 | The profile and the notes reach the first request of a session, the tool is withheld from other models, subagents and automations, and each save appears in the conversation. | Passed, with one configuration setting needed for the save to appear (F-7, PA-69). |
| V-22 (reading) | Both providers' terms permit the use, or the installer fetches `claude` from its official source, or the feature is withdrawn for that provider. | Anthropic: met, through D-57. OpenAI: not established, and the decision goes back to the owner. |

### V-05: the `machine_busy` status code

Three runs sent one prompt while the fake answered `machine_busy`.

| Status | Requests that reached the fake | Time to the error | What OpenCode did |
|---|---|---|---|
| 409 (today's `MACHINE_BUSY_STATUS`) | 12 (the title and 11 attempts at the prompt) | 89 s | Classified it `provider.internal` and retried 10 times, printing "retrying (attempt N)" with the service's message, then failed. |
| 423 | 2 (the title and the prompt) | under 1 s | Classified it `provider.invalid-request`, did not retry, and showed the service's own message: "The machine is in use until 3:00 PM. You are 1st in line." |
| 423, with the plugin's hold | 6, then success | 6 s (the fake turned free after 6 s) | The plugin sent the request itself inside its `http.request` hook, waited while the fake answered 423, and returned the first successful reply to OpenCode. OpenCode saw one successful request and no retry. |

The source of v2.5.1 confirms the classification: 408, 409, 429 and every 5xx reply are retried, up to 10 times, with `Retry-After` honoured up to 15 minutes. Any other 4xx reply, apart from 401, 402, 403 and 413, is an invalid request and is not retried. 423 Locked also states the meaning: the resource is held by someone else. With 423 a client without the plugin, or a plugin that has failed, still shows the service's message at once instead of retrying for a minute and a half.

### V-06: the throwaway plugin in the TUI

**Status item.** The TUI part drew the status line from a value that the server part sent over the plugin's RPC every 3 seconds, so the live-status path (server part to TUI part through `ctx.rpc`) works. Where the line goes matters at 80 columns (F-6). In the `app` slot it is a full-width row at the bottom of both the home screen and a session:

```
  ┃  Build · IRL model IRL
  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
  /…/work/project:main   13 (0%)  ctrl+p commands

  IRL · free · nothing booked until 2:00 PM · update 3
```

**Greeting.** A slot before `home.footer` and one in `session.composer.top` showed "Hello again, Person A" typed out over about one second, with a cursor block while typing. Skipping it with any key was not tested.

**Commands.** A keymap layer registered slash commands (`/irlcal`, `/irlcard`, `/irlstill`, `/irlsignin`, `/irlwarn`), which appeared in the composer's slash menu and in the command palette (`ctrl+p`).

**Custom screen.** `/irlcal` opened a route registered with `ui.router.register`. The week calendar, 7 days of 10 columns plus a 6-column hour label, is legible at 80 columns:

```
 Calendar · week of Dec 14 · times in lab time
       │Mon 14   │Tue 15   │Wed 16   │Thu 17   │Fri 18   │Sat 19   │Sun 20   │
 ──────┼─────────┼─────────┼─────────┼─────────┼─────────┼─────────┼─────────┼
  9 AM │·        │·        │·        │·        │you      │·        │·        │
 10 AM │Person A │·        │·        │·        │you      │·        │·        │
 11 AM │Person A │·        │·        │·        │·        │·        │·        │
  2 PM │·        │·        │Person B │·        │·        │·        │·        │
 Keys: arrows move · b book · c cancel · Esc back. Booked cells show a name.
```

Escape did not leave the route, and a route has no composer, so slash commands cannot be typed there (F-10). The command palette works on a route.

**Dialogs and toasts.** A custom dialog (`ui.dialog.show` with JSX) drew the "Are you still there?" card as section 4.6 shows it. The stock confirm dialog title-cased its labels to "Release It Now" and "I'M Still Here" (F-8). Two prompt dialogs in turn asked "Enter student ID for IRL Agent" and "One-time code, if your account needs one (Enter to skip)". A toast showed a warning before a booking.

**Model limits.** The server part read the limits from the fake's `/v1/models` during setup and applied them with `ctx.model.transform`. The transform callback runs once before the IRL provider is available, with no model to edit, and again once it is (F-11). After that the IRL model's limit was 131,072 and 16,384 tokens in place of OpenCode's defaults of 200,000 and 32,000, and every request carried `max_tokens: 16384`.

### V-12: where the device key is kept

The design proposed OpenCode's credential store, through `ctx.integration.connect.key`. At v2.5.1 a provider defined only in configuration has no integration, with or without an `env` field, and the call fails with "Key method not found: irl" (F-4). The plugin's own durable storage works: a value set with `ctx.storage.set` was written to `opencode.db` in the client's data folder (`$XDG_DATA_HOME/opencode/opencode.db`). That file and its write-ahead files are created with mode `0600`, readable and writable by the owner only. The folder is `0755`, so other local users can see that the file exists but cannot read it. Windows has no such mode, and V-11 records the file's access list there.

Two details for the build. Bun's transpile cache in the client's cache folder holds the plugin's source, so a credential must never be a literal in the plugin's code (the probe's was, and appeared there). OpenCode also keeps the person's prompt history in the client's state folder (`prompt-history.jsonl`), as it does for any installation.

### V-16: the client's local server

In `--standalone` mode the TUI starts a child process, `opencode serve --stdio --port 0`. It listened on `127.0.0.1` only, on a random port. It did not answer on the Mac's Wi-Fi address or on `::1`.

| Probe | Result |
|---|---|
| `GET /api/info` and `GET /api/session` with `Origin` set to another site | 401, `WWW-Authenticate: Basic`, and no `Access-Control-Allow-Origin` |
| A preflight `OPTIONS` for a cross-origin `POST` | 204 with allowed methods and headers, and no `Access-Control-Allow-Origin`, so a browser refuses the request |
| A cross-origin `POST` with `Content-Type: text/plain`, which a page can send without a preflight | 401, "Authentication required" |
| A request with a foreign `Host` header, as DNS rebinding would send | 401 |
| `GET /` | 200, the web interface's sign-in shell, served before authentication. A page on another origin cannot read it. |

A web page cannot use the local server: it lacks the password, and the server grants no cross-origin access. The second-device half was not run, because no second device was available. The loopback-only listener makes it unreachable from the Wi-Fi in any case, and the next run on two machines confirms it.

### V-17: network contacts

**Method.** OpenCode documents that it honours `HTTPS_PROXY` and `HTTP_PROXY` and excludes loopback from them. A logging proxy on loopback recorded the host and port of every connection made through it, and passed the traffic on. In parallel, `lsof -i` listed the sockets of every process started from the pinned binary every 0.3 seconds. The run used fresh data, state and cache folders, so first-run downloads would show. It started the TUI, waited 12 seconds, sent one prompt whose reply contained a Python and a Rust code block, and waited 15 seconds.

| When | Contact | What it is |
|---|---|---|
| Startup | None outside loopback | The plugin read `/v1/models` from the fake, and the TUI talked to its own server. |
| Session | `github.com`, `release-assets.githubusercontent.com` and `raw.githubusercontent.com`, port 443 | The syntax-highlighting parsers and queries for Python and Rust, saved under `$XDG_DATA_HOME/opentui/tree-sitter/`. They were fetched when the code blocks were drawn. |
| Session | The fake IRL service | The model requests. |

No socket bypassed the proxy. With the models fetch and the updater turned off, no contact went to `models.dev` or to OpenCode's update server. OpenCode Zen's free models are still listed from the catalog built into the binary, and contacted only when chosen (D-44). `OPENCODE_DISABLE_FREE_MODELS=1` would hide them.

**What the method could miss.** A connection that ignores the proxy and lasts less than 0.3 seconds between samples. DNS lookups, which the system resolver makes on the process's behalf. Connections made by other programs that the agent starts, such as `claude`, `git`, shell commands, language servers and formatters. Contacts that only features not exercised here would make: the Claude Agent provider, OpenCode Zen, MCP servers, the `webfetch` tool, image generation and pairing. The proxy records the host, not the path.

**Commands the agent runs.** The launcher's `XDG_*` folders reach every shell command the agent runs, so tools that honour those variables would keep their caches in the client's folders. The server plugin documentation of v2.5.1 describes a hook, `ctx.shell.hook("create.before")`, whose event carries the command's `env`, so the plugin can give shell commands the person's own values back (PA-93). The hook was read in the documentation, not run.

**Files OpenCode always reads.** The documentation of v2.5.1 names the system configuration folders (`/Library/Application Support/opencode` on macOS, `/etc/opencode` on Linux, `%ProgramData%\opencode` on Windows) and macOS managed preferences for the `ai.opencode.managed` domain. These outrank the client's own configuration, and only an administrator of the laptop can write them. With `OPENCODE_CONFIG_DIR` set, a personal global configuration in `~/.config/opencode` or `$XDG_CONFIG_HOME/opencode` was not read: a test provider placed in each did not appear in `opencode models`. The TUI settings file `cli.json` is also read from `OPENCODE_CONFIG_DIR`.

**The browser interface.** No setting turns it off at v2.5.1. The server serves the web interface's shell before authentication, and every API call behind it needs the password. Under `--standalone` the server's port and password are new on each start and never shown, so the browser interface is out of reach in practice. It stays unsupported (D-37).

### V-19: instruction or automatic request

| Event | `prompt` hook | Request seen by `http.request` |
|---|---|---|
| A prompt the person types | Fires, with no metadata | `kind: "primary"`, agent `build` |
| The title for a new session | No | `kind: "title"`, sent in parallel with the first prompt |
| The agent's step after a tool result | No | `kind: "primary"`, last message `tool` |
| A subagent's prompt | Fires, in the child session, with no metadata | `kind: "primary"`, agent `general` |
| A subagent's result returned to the parent | No (a synthetic message) | `kind: "primary"`, last message `user`, with metadata `{ source: "subagent" }` |
| An automation (read from source, not run) | Fires, with `metadata.automation` | `kind: "primary"` |

The `prompt` hook alone is not enough (F-5). The plugin can tell an instruction by combining three signals (PA-66): a `prompt` event in a root session (one with no parent) and with no `metadata.automation` marks the session's next primary request as an instruction. That request consumes the mark. Every other request is automatic: a later step of the same turn, a subagent's request, a synthetic message, a title, a compaction and an automation.

### V-20: profile, notes and the memory tool

| Check | Result |
|---|---|
| The profile and the notes reach the first request | Yes. Text added to `event.system` in the `context` hook, scoped to the IRL provider, reached the first primary request and every later step. The title request does not run the `context` hook and did not carry it. |
| Other models | The other provider's requests carried neither the text nor the memory tool, and none of the IRL headers. |
| Subagents | The subagent's requests ran the `context` hook with agent `general`. Removing the tool for any agent but the primary agent worked. |
| Automations and Code Mode | The tool's call context carries `automation` and `codemode`, so the tool can refuse those calls (read from the schema, not run). |
| Each save appears in the conversation | Only with the TUI's transcript verbosity at `medium` (F-7). At the default, `low`, the save showed as "+ 1 tool". At `medium` it showed as `✓ irlprobe_remember [action=save, section=conversation, note=Prefers short answers.]`. |

The tool's call context names the session and the agent but not the provider. The plugin records the provider of each session from the `context` hook, as the memory design (section 5.7) expected.

### V-22: the providers' terms (reading)

The terms were read on 2026-12-11.

**Anthropic.** Claude Code's legal and compliance page (code.claude.com, no date shown) states that Anthropic does not permit third-party developers to offer Claude.ai login or to route requests through subscription credentials, and that it does not prevent an end user from signing in to "the unmodified Claude Code binary" with their own subscription. OpenCode's Claude Agent provider runs the person's own, unmodified `claude` and never handles the token. It does replace Claude Code's tools with OpenCode's and adds OpenCode's instructions. The Consumer Terms (effective 2025-10-08) say nothing about third-party clients. The carve-out is a statement on a documentation page, not a clause of the terms. The Claude Code licence grants no right to redistribute the binary ("All rights reserved"), and the same page requires the binary to be unmodified. D-57's approach, offering Anthropic's own installer and never including `claude`, is confirmed. The documented installers are `curl -fsSL https://claude.ai/install.sh | bash` on macOS and Linux, and `irm https://claude.ai/install.ps1 | iex` in Windows PowerShell. The native installation updates itself.

**OpenAI.** Neither the Terms of Use (effective 2026-01-01) nor the help article on using Codex with a ChatGPT plan addresses a third-party client that signs in with a ChatGPT account. The help article lists OpenAI's own Codex clients. The Service Terms (updated 2026-11-13) describe a "Sign in with ChatGPT" programme for developers under separate terms, which were not read. No permission was found, and none was found refused.

## Findings

**F-1. `machine_busy` at 409 starts OpenCode's own retry.** Severity: medium. With today's `MACHINE_BUSY_STATUS` of 409, OpenCode retried a refused request 10 times over 89 seconds, alongside any hold of the plugin's. Fix: the status becomes 423 for `machine_busy` and `turn_ended` (PA-62). It is one constant in `shared/src/errors.ts`, and the Phase 2 tests compare against the constant.

**F-2. OpenCode's header timeout counts the plugin's hold.** Severity: medium. With a 4-second `headerTimeout`, a 9-second hold timed out and OpenCode retried the request. The default is 5 minutes, and a wait in the queue can be longer. Fix: the shipped configuration sets `settings.headerTimeout` to `false` for the IRL provider, and the plugin bounds each attempt it sends itself (PA-63).

**F-3. OpenCode adds more identifying headers than the design lists.** Severity: low. Besides `x-opencode-client`, `x-opencode-project`, `x-opencode-session` and `x-opencode-session-id`, every request carried `x-session-id` and `x-session-affinity` (the session ID) and the tracing headers `traceparent` and `b3`. The `http.request` hook can remove all of them, and did for the four `x-opencode-` headers. The plugin removes the whole set from IRL requests (PA-64).

**F-4. A provider defined in configuration has no integration, so OpenCode's credential store is not available to it.** Severity: low. `ctx.integration.connect.key` failed with "Key method not found: irl". The plugin keeps the device key in a state file of its own in the client's data folder, readable by the owner only, and sets the `Authorization` header in the `http.request` hook (PA-65). A provider's own `apiKey` setting overrides an `Authorization` header set in the `model.request` hook, so the IRL provider sets no `apiKey`.

**F-5. The `prompt` hook also fires for subagents' prompts, and a subagent's result arrives with no `prompt` event.** Severity: low. The design's statement that the `prompt` hook fires for prompts a person sends holds, but the hook fires for more than that. PA-66 states the rule the plugin uses.

**F-6. The footer's status slot is too narrow at 80 columns.** Severity: low. Content in `prompt.footer.status` or `home.footer.status`, or placed after `prompt.footer`, shares one row with OpenCode's path, token count and key hints, and the status lines of section 4.6 wrapped onto two or three lines. The `app` slot gives a full-width row at the bottom of every screen, below OpenCode's footer, and the status line goes there (PA-68).

**F-7. The TUI hides a plugin tool's entry by default.** Severity: low. At the default transcript verbosity, `low`, every tool call folds into "+ N tool", so a memory save would not show its note, contrary to the memory design (section 5.4). The shipped `cli.json` sets `session.verbosity` to `medium` (PA-69). The person can change it back.

**F-8. The stock confirm dialog title-cases its button labels.** Severity: low. "I'm still here" became "I'M Still Here". The cards are custom dialogs with their own buttons and keys (PA-70).

**F-9. The TUI part does not receive the options given in `opencode.json`.** Severity: low. The TUI part asks the server part for what it needs over the plugin's RPC.

**F-10. A plugin route has no Escape key and no composer.** Severity: low. Each IRL screen registers its own key layer, with Escape returning to the previous view (PA-71). The screens are reached by their slash commands from a session or the home screen, and through the command palette anywhere.

**F-11. The model transform runs before the IRL provider is available.** Severity: low. The first call finds no IRL model, and a later call does. The plugin's transform must accept a missing model, and must load the limits before it registers the transform (the editor is synchronous).

**F-12. OpenCode sends a title request to the session's model in parallel with the first prompt.** Severity: low. On the IRL model this is a second request in the same instant, and it uses GPU time for a title. The plugin supplies the title itself for IRL sessions through the `title` hook's `result`, so no title request reaches the service (PA-77).

## Deviations

| Deviation | Reason |
|---|---|
| The fake service was a small purpose-built server, not the bench's fake engine (`bench/src/fake/server.ts`) or the service's test support. | The tests needed a busy mode, a second provider path, and a log of header names and system-text markers, none of which those fakes have. Phase 3's own tests use a fake built for the plugin (Task 4 of the plan). |
| The run used `opencode run` for most checks and the TUI for the screens. | `run` gives a clean log for each scenario. Both use the same server and plugin. |
| V-16's second-device half was not run. | No second device was available. |
| Automations were checked in the source, not run. | They are experimental and need the shared background service, which the run avoided. |
| Skipping the greeting with a key, and cancelling a held request, were not tested. | They belong to the build. Task 8 of the plan builds the greeting and the acceptance runbook checks its key, and Task 6 tests the cancel. |

## Decisions made during the owner's absence

Each is Proposed, decided during the owner's absence on 2026-12-11, and recorded in the Phase 3 plan under its plan assumption number.

| ID | Decision |
|---|---|
| PA-61 | The client pins OpenCode v2.5.1, with the checksums above. |
| PA-62 | `machine_busy` and `turn_ended` use HTTP 423. |
| PA-63 | The plugin holds a refused IRL request inside its `http.request` hook, and the IRL provider's header timeout is off. |
| PA-64 | The plugin removes OpenCode's session, project, client and tracing headers from IRL requests. |
| PA-65 | The device key is kept in an owner-only state file in the client's data folder. |
| PA-66 | The rule for telling an instruction from an automatic request. |
| PA-67 | The launcher always runs OpenCode with `--standalone`. |
| PA-68 | The status line is a full-width row in the `app` slot. |
| PA-69 | The shipped `cli.json` sets the transcript verbosity to `medium`. |
| PA-70 | The cards are custom dialogs. |
| PA-71 | Each IRL screen handles Escape itself. |
| PA-73 | The syntax-highlighting download from GitHub is accepted for Phase 3 and documented. |
| PA-75 | The ChatGPT sign-in stays available, as in upstream OpenCode, and is not advertised until the owner decides. |
| PA-77 | The plugin names IRL sessions itself, so no title request reaches the GPU. |
| PA-93 | Shell commands the agent runs get the person's own folder variables back, through the documented shell hook. |

## What goes back to the owner

1. **V-22 for OpenAI.** No permission and no refusal was found for using a ChatGPT sign-in through a third-party client. The criterion is not met for OpenAI. The choice is the owner's: keep the sign-in as upstream offers it (the current call, PA-75), ask OpenAI, or withdraw it with a policy. The Anthropic carve-out is also only a documentation statement, and the owner may want it confirmed in writing.
2. **The decisions above,** each Proposed.
3. **V-16's second-device half,** on two machines on the same Wi-Fi, at the Phase 3 acceptance run.
4. **V-21 and V-26,** which follow the Phase 3 build, and V-11, at rollout.
