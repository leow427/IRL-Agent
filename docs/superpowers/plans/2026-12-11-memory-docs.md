# Memory: Documentation Update Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Status (2026-12-24):** Carried out on 2026-12-11 (commits `315209a`, `8b9ef8c` and `066c325`). The step boxes were never ticked. The texts, counts and sizes below are those of that day. `ARCHITECTURE.md` and `README.md` have changed since and hold the present state.

**Goal:** Bring `ARCHITECTURE.md`, `README.md` and the client plugin design in line with the approved memory design.

**Architecture:** Documentation only. Task 1 edits `ARCHITECTURE.md`. Task 2 edits the README and the client plugin design. Task 3 has a fresh agent check every document for inconsistencies, then fixes what it finds.

**Tech Stack:** Markdown. Checks use `grep`, `awk` and `wc`.

**Spec:** `docs/superpowers/specs/2026-12-11-memory-design.md` (approved 2026-12-11). Its section 7 lists the changes. This plan pins where and how they land.

## Global Constraints

- **Length.** `ARCHITECTURE.md` ends at no more than 135,800 bytes (132,329 now). Section 9 ends at no more than 10,700 bytes (9,532 now). `README.md` ends at no more than 10,000 bytes (9,756 now).
- **No copied detail.** The note format, the mechanisms (spec 5.7), the sketches and the tool's rules stay in the spec. `ARCHITECTURE.md` states each point in a sentence or two and points to "the memory design".
- **IDs.** New: D-53, D-54 and V-26. V-20 and V-23 are rewritten in place. Q-23 moves to 18.2 and keeps its ID. No other ID changes.
- **Labels.** D-53 is Confirmed. D-54 and V-26 are Proposed. Every new statement carries a label that matches the register.
- **Style.** Short, plain sentences in the document's existing voice. No personal names.
- **Commits.** One commit per task, with no attribution lines (`WORKFLOW.md`). Push to `claude/loving-heisenberg-ezukkj` only.

## Review Focus

1. Any line that puts memory on the workstation or lets admins see it: sections 3.4, 5.1, 8.4, 10.2, 11.2, the notice in 11.4, `/records`, and the admin-misuse row in 12.3.
2. Q-23 still treated as open: "until Q-23 is answered" in 9.2, Q-23 left in 18.1, or an open-question count other than fourteen in 18.1 and the README.
3. A status that differs between the body and the register: D-53 Confirmed, D-54 Proposed.
4. A test missing from its group in section 16 or from 12.6: V-26 belongs with the client tests after phase 3, and the red team row names memory notes.
5. Spec detail copied into `ARCHITECTURE.md`, which shows as section 9 or the file going over budget.

Task 1 Step 3 checks 2, 3 and 5 by command. Task 3's reviewer checks all five.

---

### Task 1: `ARCHITECTURE.md`

**Files:**
- Modify: `ARCHITECTURE.md`

**Interfaces:**
- Produces: D-53, D-54, V-26, the rewritten V-20 and V-23, and Q-23 in 18.2, which Task 2 and Task 3 refer to.

- [ ] **Step 1: Edit the register, questions and tests (sections 16 to 18)**

Section 17, after D-52:

| ID | Text | Status | Section |
|---|---|---|---|
| D-53 | The agent remembers each person's coding style, conversation style and current projects. It saves short notes as it works, inside the person's own turn, shows each save as it happens, and keeps the notes in a file on the person's laptop that admins cannot see. `/memory` shows and edits them. | Confirmed | 9.2, 11.1 |
| D-54 | Memory details, in the memory design, section 6: the IRL model only, kept apart from the profile file, a budget for style notes and one for each project, no saves by subagents or automations, on by default with an off switch, and a check on the real model (V-26). | Proposed | 9.2, 9.7 |

Section 18: delete Q-23 from 18.1. Add it to 18.2, in ID order, with the question unchanged, the resolution "Coding style, conversation style and current projects, saved by the agent as short notes and kept in a file on the person's laptop. Admins cannot see them, and they do not follow the person to another laptop.", recorded in "D-53, D-54 and section 9.2".

Section 16:
- V-20 test: "The plugin is checked for a way to add the profile file and the memory notes to the agent's instructions at the start of a session, and to give the memory tool to the IRL model only." Expected: "The profile and the notes reach the model on the first request of a session, the tool is withheld from other models, subagents and automations, and each save appears in the conversation. Otherwise the gap is documented and goes back to the owner (D-08)."
- V-23: "in the profile file" becomes "in the profile file, and in attempts to plant a memory note".
- New V-26 after V-25. Test: "After phase 3, ten scripted sessions on the IRL model each contain one clear preference or project fact." Expected: "The agent saves at least seven of the ten and no more than two notes that are trivia. Below that, the memory tool's wording is tuned and the check runs again. A result still below the bar goes back to the owner."
- The "Tests for the client" group adds: "V-26 runs on the workstation after phase 3."

- [ ] **Step 2: Edit the body**

| Where | Change |
|---|---|
| Header | Last updated 2026-12-11. |
| 9.2, server part row | Add: "Adds the person's memory notes and gives the IRL model the memory tool." |
| 9.2, profile paragraph | "Only the IRL model receives it, until Q-23 is answered." becomes "Only the IRL model receives it, as with memory notes." |
| 9.2, new paragraph after it | **Memory (D-53, Confirmed; D-54, Proposed).** The agent saves short notes about the person's coding style, conversation style and current projects as it works, inside the person's own turn, so memory takes no GPU time of its own. Each save shows in the conversation as it happens. The notes are kept in a file on the person's laptop, never on the workstation, and admins cannot see them. At the start of a session the plugin adds them to the IRL model's instructions after the profile. Other models do not receive them. `/memory` shows, edits and turns off the notes. The details are in the memory design. |
| 9.3 table, new row after "OpenCode's hosted services" | OpenCode's own memory · Off · "The IRL plugin keeps its own notes, for the IRL model only (section 9.2)." |
| 9.7, new paragraph at the end | "Memory notes are also text the agent reads. Text in a repository or a web page could try to make the agent save a harmful note. Each save is shown as it happens, notes are framed as preferences and not instructions, and `/memory` removes a note at once. V-23 tests this." |
| 10.1 table, after `/profile` | `/memory` · "Shows the agent's notes about the person, kept on this laptop. Edits or deletes them, or turns memory off (section 9.2)." |
| 10.1, items with no command | Add: "The memory tool's entry appears in the conversation whenever the agent saves, changes or removes a note (section 9.2)." |
| 11.1 | After "The notice says who can read it (section 11.4).", add: "The agent's memory notes stay on the person's laptop, and the workstation never holds them (section 9.2)." |
| 11.3 | Add after "Repository names.": "- Memory notes. They stay on the person's laptop." |
| 12.5, other accepted risks | Add after "A person can approve a harmful command on their own laptop.": "- A note planted in memory by text the agent read can steer later sessions. Each save is shown, and the person can remove it (section 9.7)." |
| 12.6, agent red team row | "including through the profile file" becomes "including through the profile file and memory notes". |
| 19, phase 3 row | "the profile, the notice" becomes "the profile, memory, the notice". The last column adds "V-26 checks memory on the real model." |
| 20 | New row before "Notice": "Memory notes · Short notes the agent saves about how a person works, kept in a file on their laptop (section 9.2)." |

- [ ] **Step 3: Run the checks**

```bash
grep -n "Q-23" ARCHITECTURE.md
for p in D Q V; do grep -o "^| $p-[0-9]*" ARCHITECTURE.md | sort | uniq -d; done
grep -n "^| D-53 \|^| D-54 \|^| V-26 " ARCHITECTURE.md | cut -c1-60
awk '/^### 18.1/{f=1} /^### 18.2/{f=0} f && /^\| Q-/' ARCHITECTURE.md | wc -l
grep -n -i "memory note\|/memory\|D-53\|D-54" ARCHITECTURE.md | cut -c1-90
wc -c ARCHITECTURE.md
sed -n '/^## 9\. The client/,/^## 10\. TUI/p' ARCHITECTURE.md | wc -c
```

Expected:
- Q-23 appears only in 18.2 and in nothing that says it is open.
- No duplicate IDs are printed.
- D-53, D-54 and V-26 each appear once as a row, with D-53 Confirmed and D-54 Proposed.
- 14 open questions.
- Memory mentions only in 9.2, 9.3, 9.7, 10.1, 11.1, 11.3, 12.5, 12.6, 16 to 20.
- At most 135,800 bytes for the file and 10,700 for section 9.

- [ ] **Step 4: Commit and push**

```bash
git add ARCHITECTURE.md
git commit -m "docs: record the agent's memory of each person"
git push origin claude/loving-heisenberg-ezukkj
```

### Task 2: `README.md` and the client plugin design

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-12-08-client-plugin-design.md`

**Interfaces:**
- Consumes: D-53 and the count of fourteen open questions from Task 1.

- [ ] **Step 1: Edit**

| Where | Change |
|---|---|
| README, "What is recorded" | After "You can view and edit it with `/profile`.", add: "The agent also keeps notes on how you work. They stay on your laptop, admins can't see them, and you can edit them with `/memory`." |
| README, Confirmed list | After "The client is stock OpenCode...", add: "- The agent remembers how each person works, in private notes on their laptop." |
| README, Open | "Fifteen questions" becomes "Fourteen questions". |
| README, roadmap phase 3 | "profile, notice" becomes "profile, memory, notice". |
| Client plugin design, 5.2 profile row | "This is revisited with memory (Q-23)." becomes "Memory notes follow the same rule (the memory design)." |
| Client plugin design, section 6 | "until memory (Q-23) is designed" becomes "as memory notes do (the memory design)". |

- [ ] **Step 2: Run the checks**

```bash
grep -n -i "memory" README.md
grep -n "questions are still open" README.md
grep -n "Q-23" docs/superpowers/specs/2026-12-08-client-plugin-design.md
wc -c README.md
```

Expected: memory appears in the three README places above, the count reads "Fourteen", the client plugin design mentions Q-23 only in its non-goals and its list of changes, and the README is at most 10,000 bytes.

- [ ] **Step 3: Commit and push**

```bash
git add README.md docs/superpowers/specs/2026-12-08-client-plugin-design.md
git commit -m "docs: add memory to the README and the client plugin design"
git push origin claude/loving-heisenberg-ezukkj
```

### Task 3: Consistency review

**Files:**
- Modify: whichever documents the findings name.

- [ ] **Step 1: Run a fresh reviewer**

Start a new agent that has not seen this conversation. Give it `ARCHITECTURE.md`, `README.md`, both specs, this plan's Global Constraints and Review Focus, and the base commit, which is the commit that added this plan. It edits nothing. It reports only Blocker and Should-fix findings, each with file:line, what contradicts what, and a fix. It checks the five Review Focus items, statements that contradict each other across the documents, section and ID references that no longer match their targets, and the length budgets.

- [ ] **Step 2: Fix every finding, then run Task 1 Step 3 and Task 2 Step 2 again**

Expected: the same results as in those steps. A finding that seems wrong goes to the owner instead of being skipped.

- [ ] **Step 3: Commit and push**

```bash
git add ARCHITECTURE.md README.md docs/superpowers/specs/
git commit -m "docs: fix inconsistencies found in the memory review"
git push origin claude/loving-heisenberg-ezukkj
```

- [ ] **Step 4: Ask the owner whether to merge to main**
