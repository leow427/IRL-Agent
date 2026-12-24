# Client as a Plugin: Documentation Update Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status (2026-12-24):** Carried out on 2026-12-10 (commits `340182f`, `7cd87d9` and `4d98ad6`). The step boxes were never ticked. The texts, counts and sizes below are those of that day. `ARCHITECTURE.md` and `README.md` have changed since and hold the present state.

**Goal:** Bring `ARCHITECTURE.md` and `README.md` in line with the approved decision that the client is stock OpenCode plus the IRL plugin, with no fork.

**Architecture:** Documentation only. Task 1 edits `ARCHITECTURE.md` section by section and adds the new decision, question and test rows. Task 2 edits the README. Task 3 has a fresh agent check all three documents for inconsistencies, then fixes what it finds.

**Tech Stack:** Markdown. Checks use `grep`, `awk` and `wc`.

**Spec:** `docs/superpowers/specs/2026-12-08-client-plugin-design.md` (approved 2026-12-10). Section 7 of the spec lists the changes. This plan pins where and how they land.

## Global Constraints

- **Length.** `ARCHITECTURE.md` ends at no more than 132,400 bytes (it is 130,411 now). Section 9 ends at no more than 9,569 bytes (its size now). `README.md` ends at no more than 10,000 bytes (it is 9,563 now). Removing the fork policy pays for the additions.
- **No copied detail.** The spec's mechanism table (spec 5.2), launcher details (5.3) and greeting rules (5.6) stay in the spec. `ARCHITECTURE.md` states each decision in a sentence or two and points to the spec.
- **IDs.** The owner asked on 2026-12-10 that the old fork material be deleted, not marked Superseded. D-08, D-17, D-38, D-45 and the changed questions and tests are rewritten in place under their own IDs. Q-19 is deleted. Only D-51, D-52 and Q-23 are new. Other rows are left as they are.
- **Labels.** Every new statement is Confirmed, Proposed or Open, matching the register.
- **Style.** Short, plain sentences in the document's existing voice. No personal names. Examples use "Person A" and student ID `0000000`.
- **Commits.** One commit per task, with no attribution lines (`WORKFLOW.md`). Push to `claude/loving-heisenberg-ezukkj` only.

## Review Focus

1. A remaining "fork" or `PATCHES.md` reference that contradicts D-08. Expect "fork" only in the alternatives in sections 14 and 15.6, and in "no fork" phrasing.
2. A section or ID reference that no longer says what the sentence claims, for example "section 9.5" for the extension, or "D-38" where D-38 now applies.
3. A status that differs between the body and the register. D-08 and D-51 are Confirmed. D-17, D-38 and D-52 are Proposed.
4. The README's count of open questions differing from table 18.1. The count stays at fifteen: Q-19 is deleted and Q-23 arrives.
5. The profile going to the IRL model only (spec 5.2) contradicted by sections 5.1, 9.2, 9.7 or 11.

Task 1 Step 3 checks 1, 3 and 4 by command. Task 3's reviewer checks all five.

---

### Task 1: `ARCHITECTURE.md`

**Files:**
- Modify: `ARCHITECTURE.md`

**Interfaces:**
- Produces: decisions D-08, D-17 and D-38 (rewritten), D-51 and D-52 (new), question Q-23, and the reworded tests V-06, V-11, V-17, V-19, V-20 and V-21, which Task 2 and Task 3 refer to.

- [ ] **Step 1: Edit the register, questions and tests (sections 16 to 18)**

In section 17, rewrite D-08, D-17 and D-38 in place, and add D-51 and D-52 after D-50, using the spec's section 7 text. Where that text names a section of the spec, write it as "the client plugin design, section 5.6" (with the right section number), so it is not read as a section of `ARCHITECTURE.md`.

| ID | Status | Section |
|---|---|---|
| D-08 | Confirmed | 9.1 |
| D-17 | Proposed | 9.1 |
| D-38 | Proposed | 9.5 |
| D-51 | Confirmed | 5.2, 9.2 |
| D-52 | Proposed | 9.2 |

Change these existing rows:
- D-08, D-17 and D-38: their old text is deleted and replaced, with the statuses above.
- D-25 and D-44: "The fork" becomes "The client".
- D-45: "Staff can connect their own Claude Code and ChatGPT (Codex) subscriptions through OpenCode's built-in sign-ins. The installer provides the `claude` command-line tool." It stays Confirmed.

In 18.1:
- Q-06 impact: "It sets the launcher's command name (section 9.4). OpenCode's logo and window title stay as they are (D-08)."
- Q-21: "How does the installer provide the `claude` command-line tool that the Claude Code sign-in needs?", with impact "It adds size and upkeep to the installer.", resolved by "The owner, with test V-22", needed "Before phase 3".
- New row Q-23: "What does the agent remember about a person over time, and where is it kept?", with impact "Memory kept in the profile file would be readable by admins (section 11). Memory kept on the laptop would not follow the person to another device.", resolved by "The owner", needed "Later".
- Delete Q-19. Nothing moves to 18.2.

In section 16's table:
- V-06: add the greeting's typing effect to what the throwaway plugin shows.
- V-11: the launcher installs the pinned OpenCode release on each platform without security warnings, and keeps its own configuration folder, data folders and background service port apart from a personal OpenCode installation.
- V-17: add OpenCode's syntax-highlighting downloads from GitHub, the files it always reads (`/etc/opencode`, macOS managed preferences, `~/.agents`), and whether the browser interface can be turned off.
- V-19 and V-20: the fallback becomes "or the gap is documented and goes back to the owner (D-08)".
- V-21: "The project's copy of the VS Code extension".

The paragraph above the table: "once the fork's build of the VS Code extension exists" becomes "once the extension copy exists".

- [ ] **Step 2: Edit the body**

| Where | Change |
|---|---|
| Header | Last updated 2026-12-10. To the facts line, add that OpenCode's plugin API was checked against its source at v2.4.6 on 2026-12-08. |
| 1, failure conditions | "The fork diverges so far from upstream that it cannot accept security fixes." becomes "The client falls so far behind upstream OpenCode that it cannot take security fixes." |
| 3.1 diagram | Client label: `Client: OpenCode, pinned<br/>TUI, also inside VS Code`. |
| 3.2 | The client's Source cell: "OpenCode, pinned (D-08)". |
| 5.2 | Step 2: the first time the IRL model is selected on a laptop, the client asks "Enter student ID for IRL Agent", with an optional one-time code line under it (D-51). Step 4 adds that the client then greets the person by name (section 9.2). |
| 9.1 | Rename it "Client policy". Rewrite it as D-08 and D-17: stock OpenCode V2 at a pinned version, the plugin, shipped configuration and a launcher; no source patches; a need they cannot meet goes back to the owner; the pin moves monthly or sooner for a security fix, with the compatibility checklist before release (add the greeting to the checklist); the README and notice state that OpenCode's team does not build it. Point to the spec for mechanisms. The `PATCHES.md` rules go. |
| 9.2 | Replace the paragraph on OpenCode's documented hooks with one sentence pointing to spec section 5.2. Add a short "Sign-in and greeting (D-51, D-52)" paragraph pointing to spec 5.6. The profile paragraph says the profile goes to the IRL model only until Q-23 is answered. "Anything the plugin cannot do becomes a source patch" becomes "goes back to the owner (D-08)". |
| 9.3 | The hosted services row becomes "Available as other providers (D-44)". "Built-in updater: Off" gives its reason as "The launcher turns it off. Staff run the version the project pinned." Replace remaining "fork" wording with "client". |
| 9.4 | The installer runs the launcher's setup: the pinned OpenCode release from its official source with a recorded checksum, the plugin, the configuration and the extension copy. The project's own parts are signed. The client's version is the IRL release version, which the plugin sends in `X-IRL-Client-Version`. |
| 9.5 | The stock extension hard-codes `opencode`, so the project releases a copy that runs the launcher (D-38). Remove the `PATCHES.md` sentence. The browser interface "remains present in the client". |
| 9.6 | OpenCode keeps saved credentials in its database, under the launcher's data folder. |
| 9.8 | "The fork keeps..." becomes "The client keeps upstream OpenCode's providers". Personal subscriptions use the built-in Claude Code and ChatGPT sign-ins, and the installer provides `claude` (D-45, Q-21). Drop the sentence about the owner's earlier project. |
| 10 intro and 10.4 | "becomes a source patch recorded in `PATCHES.md`" becomes "goes back to the owner (D-08)". |
| 12.4 | "The VS Code extension build" becomes "The VS Code extension copy". |
| 13.4 | The client row: staff run the installer again, which moves the pinned OpenCode version and the plugin together. |
| 14 | Client base: "OpenCode V2, pinned, no fork", Confirmed, with the alternative "A fork run plugin-first". Screens: the alternative becomes "None. A screen the plugin cannot draw goes back to the owner (D-08)". Editor integration: "A copy of OpenCode's VS Code extension that runs the launcher". Bun rationale: "OpenCode already uses it". Plugin rationale: screens stay out of OpenCode's source and survive each move of the pin. |
| 15.6 | Chosen: a distribution with no fork (D-08). Rewrite each existing row's trade-off from the spec's section 4, and add a DeepSeek Harness row. |
| 15.8 | "The fork's browser interface" becomes "OpenCode's browser interface". |
| 19, phase 3 | "The plugin and the launcher: sign-in and the greeting, the status line, the cards, the calendar and booking screens, the profile, the notice, and the VS Code extension copy. Q-06 and Q-21 are settled before it starts." |
| 20 | Browser interface: "It remains present in the client". Client: "Stock OpenCode at a pinned version, with the IRL plugin, configuration and launcher. Its interface is the TUI." Add "Launcher": "The command staff run. It starts the pinned OpenCode with the client's own folders and settings (section 9.4)." |

- [ ] **Step 3: Run the checks**

```bash
grep -n -i "fork" ARCHITECTURE.md
grep -c "PATCHES.md" ARCHITECTURE.md
for p in D Q V; do grep -o "^| $p-[0-9]*" ARCHITECTURE.md | sort | uniq -d; done
grep -n "^| D-5[1-5] \|^| Q-23 " ARCHITECTURE.md
awk '/^### 18.1/{f=1} /^### 18.2/{f=0} f && /^\| Q-/' ARCHITECTURE.md | wc -l
wc -c ARCHITECTURE.md
sed -n '/^## 9\. The client/,/^## 10\. TUI/p' ARCHITECTURE.md | wc -c
```

Expected:
- Every "fork" hit is in section 14, section 15.6, or "no fork" phrasing.
- `PATCHES.md` is counted 0 times.
- No duplicate IDs are printed.
- D-51, D-52 and Q-23 each appear once, Q-19 and every "Superseded by D-5" are gone, and D-08 describes stock OpenCode.
- 15 open questions.
- At most 132,400 bytes for the file and 9,569 for section 9.

- [ ] **Step 4: Commit and push**

```bash
git add ARCHITECTURE.md
git commit -m "docs: record the client as stock OpenCode plus the IRL plugin"
git push origin claude/loving-heisenberg-ezukkj
```

### Task 2: `README.md`

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: D-08, D-38 and Q-23 from Task 1.

- [ ] **Step 1: Edit**

| Where | Change |
|---|---|
| "How it works", last paragraph | "The client is [OpenCode](https://github.com/anomalyco/opencode) at a pinned version, with an IRL plugin. It is not built by the OpenCode team." |
| Components table | Client, built on: "OpenCode, pinned, plus the IRL plugin and a launcher". |
| Confirmed list | "The client is a fork of OpenCode." becomes "The client is stock OpenCode with the IRL plugin, with no fork." |
| Roadmap, phase 3 | "the plugin and launcher (sign-in and greeting, status line, cards, calendar and booking screens, profile, notice), with the VS Code extension copy, then the agent red team and signed requests". |
| Repository layout | Under `docs/`, add `superpowers/` with the description "Design specs and plans for changes to the architecture". Replace the line saying the fork is kept in its own repository with planned folders: `installer/` (the launcher and install scripts) and `editor/vscode/` (the copy of OpenCode's VS Code extension). |

- [ ] **Step 2: Run the checks**

```bash
grep -n -i "fork" README.md
grep -n -i "open" README.md | grep -i "question"
wc -c README.md
```

Expected: the only "fork" hit is the "with no fork" line, the open-question count still reads fifteen, and the file is at most 10,000 bytes.

- [ ] **Step 3: Commit and push**

```bash
git add README.md
git commit -m "docs: update the README for the client as a plugin"
git push origin claude/loving-heisenberg-ezukkj
```

### Task 3: Consistency review

**Files:**
- Modify: whichever of `ARCHITECTURE.md`, `README.md` and the spec the findings name.

- [ ] **Step 1: Run a fresh reviewer**

Start a new agent that has not seen this conversation. Give it `ARCHITECTURE.md`, `README.md`, the spec, this plan's Global Constraints and Review Focus, and the base commit, which is the commit that added this plan. It does not edit anything. It reports only Blocker and Should-fix findings, each with file:line, what contradicts what, and a fix. It checks:
- statements that contradict each other across the three documents
- stale fork or `PATCHES.md` wording
- section and ID references that no longer match their targets
- statuses that differ between the body and the register
- the open-question count
- the length budgets
- any detail the spec holds that was copied into `ARCHITECTURE.md`

- [ ] **Step 2: Fix every finding, then run Task 1 Step 3 and Task 2 Step 2 again**

Expected: the same results as in those steps. If a finding seems wrong, take it to the owner instead of skipping it.

- [ ] **Step 3: Commit and push**

```bash
git add ARCHITECTURE.md README.md docs/superpowers/specs/2026-12-08-client-plugin-design.md
git commit -m "docs: fix inconsistencies found in review"
git push origin claude/loving-heisenberg-ezukkj
```

- [ ] **Step 4: Ask the owner whether to merge to main or open a pull request**
