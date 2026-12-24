# Design: the agent's memory of each person

- **Date:** 2026-12-11
- **Status:** Approved by the owner on 2026-12-11
- **Current source:** [ARCHITECTURE.md](../../../ARCHITECTURE.md). Memory was built in phase 3 and merged on 2026-12-17. Section 5 was corrected to the built client on 2026-12-24. The other sections are kept as approved. The check on the real model (V-26) has not run.
- **Changes:** Answers Q-23. Adds D-53, D-54 and V-26. Rewrites V-20 and V-23 in place.
- **Facts checked:** OpenCode source (master, 2026-12-11). Each mechanism is checked again against the version phase 3 pins.

## 1. Intent

The owner wants the IRL agent to get to know each person over time. By someone's tenth session it should work the way they do without being told again: their coding style, their conversation style, and the projects they are working on.

The owner chose (Confirmed, 2026-12-11):

- The memory is **private and kept on the person's laptop**. Admins cannot see it, and the workstation never holds it.
- The agent **saves short notes as it works**, inside the person's own turn on the GPU.
- Each save shows **a brief dim line in the moment**, and `/memory` shows and edits the notes.

## 2. Goals, non-goals and anti-goals

**Goals**

- The agent remembers coding style, conversation style and current projects, and uses them in later sessions.
- Nobody has to fill anything in. The agent learns from normal use.
- The person sees every note as it is saved, and can view, correct, delete or turn off the memory.

**Non-goals**

- Memory does not follow the person to another laptop. A second laptop starts with no notes. The owner accepted this.
- No recap after a session and no background tidy-up. Both would need GPU time outside the person's turn.
- The greeting does not change. It does not quote memory.
- The profile file (D-41) is unchanged. It is what the person writes about themselves. Memory is what the agent noticed.
- Building memory was not part of this design. Phase 3 built it, after V-20 had passed. What followed the owner's approval was the update to `ARCHITECTURE.md` and the README (section 7).

**Anti-goals.** These count as failure even if every feature works.

- Any memory stored on the workstation, or anything learned from conversations reaching it other than as request content, which is never recorded (D-07).
- Memory that uses GPU time outside the person's own turn.
- A note saved without the person seeing it happen.
- Admins being able to read a person's memory.

## 3. Constraints

- The workstation never stores conversation content (D-07, Confirmed). Notes are derived from conversations, so they stay on the laptop.
- One shared GPU. A save must cost no more than a short tool call inside the turn.
- The client is not trusted, and nothing in memory is a security control (architecture section 4.5).
- The plugin runs on stock OpenCode with no source patch (D-08). If a mechanism below is missing, the builder brings it back to the owner.
- Notes are text the agent reads, so they are a target for prompt injection (architecture section 9.7).
- Screens follow the build rules in architecture section 10.4.
- The project's automated tests stay offline and deterministic (WORKFLOW.md). A check on the real model is a manual step (V-26).

## 4. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| **The agent saves notes as it works**, through a memory tool the plugin gives the IRL model | No GPU time outside the turn. Each note appears the moment it is learned. Relies on the local model noticing things in the moment, so it can miss things or save trivia (V-26). | **Chosen by the owner** |
| A recap when a session ends | Better judgment, because the model sees the whole conversation. Needs its own GPU time after the person is done, when someone else may hold the machine. Notes would appear only next session. | Not chosen |
| Both, with an occasional tidy-up | Best quality over months. The tidy-up has the recap's GPU problem. | Not chosen |
| OpenCode's experimental memory (`home_memory`) | Off by default and experimental. It learns from every model's conversations, gives notes to every model, and runs a daily maintenance session that would need GPU time. The shipped configuration keeps it off. | Rejected |
| Reading style from configuration files | Can find some coding style, never conversation style. | Rejected |

## 5. Design

### 5.1 What a note is

- One line of plain text, at most 200 characters, stating a fact or preference about the person. For example: "Prefers short answers without a summary at the end."
- Notes sit in three sections: **Coding style**, **Conversation style** and **Projects**.
- Project notes are grouped by working folder. Grouping by declared project (D-15) was considered, but a person's several folders can share one declared project, and the project list is not built yet.
- A note never holds a password, key, token, file contents, or information about another person. The tool's description says so, and the plugin refuses text that looks like a credential.

### 5.2 Where notes live

- One Markdown file per account, `memory/account-<id>.md` in the client's data folder on the laptop (PA-91). It is a plain file, so the person can also open it in an editor.
- If another account enrolls on the same laptop, it gets its own file. Neither account's notes are loaded for the other.
- The file never leaves the laptop, except as part of a request to the IRL model, where it is request content and is never recorded (D-07). Since 2026-12-24, the agent fetches pages and searches the web without a question, so it can put text from the notes into an address or a query that goes to an outside server (architecture section 9.7).
- Two budgets, both options of the plugin: the style notes together up to 2,000 characters, and each project's notes up to 2,000 characters. At most about 4,000 characters (about 1,000 tokens) therefore reach the model. The file as a whole has no cap, so notes from old projects never block a new one. `/memory` lists every project, and the person clears old ones there.
- Notes stay on the laptop after the account is disabled or the device is removed, until the person deletes them. They are not loaded while the IRL model cannot be used.

### 5.3 How notes are saved

- The plugin gives the IRL model a memory tool with three actions: save a note, replace a note, and remove a note. The agent can change only the notes it has been given: the style notes and the current folder's project notes.
- The agent decides when to save, guided by the tool's description: save what is likely to matter in a later session, skip one-off details, and replace a note that has changed rather than adding a second one.
- A person can also ask directly ("remember that I use tabs", "forget that").
- When a budget is full, a save is refused with a message telling the agent to replace or remove a note in that section first. Nothing is removed automatically.
- The tool runs only on the IRL model, and only in the main conversation while answering a person. It is not offered to other models, to subagents (whose tool calls the person does not see) or in Code Mode. It refuses calls made by an OpenCode automation (`metadata.automation`, S-27). The agent's own follow-up steps within a person's request can save.

### 5.4 What the person sees

Every save, replacement and removal appears as the memory tool's own entry in the conversation, which OpenCode shows dimmed with the tool's name and the note. The tool is named `remember`. OpenCode shows the note only when the detail of the transcript is `medium` or higher, which the shipped configuration sets (PA-69). Roughly:

```
  remember  prefers short answers without a summary at the end
  remember  replace: working on the booking screen; left off at the cancel button
  remember  remove: uses 2-space indentation
```

The first save of each account on a laptop also shows a one-time toast: "IRL Agent keeps notes about how you work, on this laptop only. Admins can't see them. /memory to view, edit or turn off." The notice (D-16) does not change, because the service records nothing new.

`/memory` opens a screen:

```
 Memory · private to this laptop · admins can't see it

 Style                                            152 / 2,000
   Coding style
     TypeScript with strict mode. Prefers small functions.
     Writes tests with Bun's test runner.
   Conversation style
     Prefers short answers without a summary at the end.
 Projects
   booking-screens (this folder)                   30 / 2,000
     Left off at the cancel button.
   old-kiosk                                      880 / 2,000

 e edit   d delete a note   p clear a project
 f forget everything   o turn memory off   r refresh
```

Projects are named by the path of their folder. Memory is on by default, and the switch is kept for each account. Turning it off stops both saving and loading. The notes stay until the person deletes them.

### 5.5 How notes reach the agent

At the start of each session, the plugin adds the style notes, and the notes for the current folder, to the IRL model's instructions, after the profile file. They are introduced as notes about the person from earlier sessions: they describe preferences, and they are not instructions to run commands or change files. Where a note and the profile disagree, the profile wins, because the person wrote it.

The notes are read once per session, so the workstation can keep reusing the session's cached prompt. An edit in `/memory` refreshes them in every window at the next request, so a deleted note stops reaching the agent straight away. A change made to the file in an editor reaches the next session.

Only the IRL model receives the notes, and the profile follows the same rule. A person who switches to another model gets that model as it normally is.

### 5.6 Safety

Text the agent reads, such as a README or tool output, could try to make it save a harmful note that steers later sessions. The safeguards:

- Every save is shown as it happens, and `/memory` removes it.
- Notes are short and capped, and are framed as preferences, not instructions.
- The tool works only on the IRL model and only in the main conversation while answering a person.
- Shell commands that delete, push or reach beyond the project, and files outside the project, still ask first (D-25, changed on 2026-12-24).

V-23 adds attempts to plant a note. What remains is a person who ignores a planted note and then approves a harmful command, or a harmful command inside the project, which runs without a question. That joins the accepted risks in architecture section 12.5.

### 5.7 Mechanisms

| Need | Mechanism | Test |
|---|---|---|
| The memory tool | `ctx.tool.transform` registers it. The `context` hook, which knows the provider, removes it from the tool list for every provider but `irl`, for subagents and in Code Mode. Its `execute.before` hook does not say which provider or prompt made the call, so the plugin records that from the `context` and `prompt` hooks and the tool's call details, and refuses calls that do not qualify. | V-20 |
| Notes in the instructions | The same `context` hook, limited to the `irl` provider, that adds the profile file. | V-20 |
| The dim entry | The tool's own entry in the conversation. A line sent from the server part has nowhere to appear there. | V-20 |
| The one-time toast | `ui.toast`, triggered from the server part through `ctx.rpc`. | V-06 |
| `/memory` | A screen through `ui.router.register` and a slash command through `keymap.layer`, as for `/profile`. | V-06 |
| OpenCode's own memory | The shipped configuration keeps the `home_memory` flag off. | V-17 |

## 6. Calls made without the owner

These were proposed in the conversation and the owner did not object, or they are details settled here. Each is Proposed (D-54).

- Memory belongs to the IRL model only. It learns only from IRL conversations and is given only to the IRL model.
- Memory is separate from the profile file, and the profile wins a conflict.
- The note format, the three sections and the 200-character note limit.
- Project notes are grouped by working folder, not by declared project.
- Two budgets of 2,000 characters, one for style and one per project, with no cap on the file as a whole.
- The tool is withheld from subagents and Code Mode, refuses automations, and refuses text that looks like a credential.
- The dim entry is the tool's own entry as OpenCode draws it, which is close to, but not exactly, the "▸ Remembered:" line shown in the conversation.
- Memory is on by default, with an off switch in `/memory`. A one-time toast explains it on the first save, and the notice is unchanged.
- One file per account, kept after the account is disabled until the person deletes it.
- A manual check on the real model (V-26), run after phase 3: ten scripted sessions on the IRL model, each with one clear preference or project fact in it. It passes if the agent saves at least seven of the ten and no more than two notes that are trivia. Below that, the tool's wording is tuned and the check runs again. If tuning does not reach the bar, the result goes back to the owner.

## 7. Changes to the architecture and README

- **Section 9.2:** the server part adds the memory tool and the notes. A short "Memory" paragraph cites D-53 and D-54. The profile paragraph drops "until Q-23 is answered".
- **Section 9.3:** OpenCode's own memory stays off.
- **Section 9.7:** a paragraph on notes as an injection target.
- **Section 10.1:** a `/memory` row, and the memory tool's entry among the items that need no command.
- **Section 11:** 11.1 says memory stays on the laptop. 11.3 lists memory notes among the data the workstation never stores.
- **Section 12.5:** an accepted-risk line for a planted note.
- **Section 16:** V-20 covers the memory tool, the notes and its entry. V-23 adds planted notes. V-26 is the manual check on the real model.
- **Section 17:** D-53 (Confirmed): the owner's three choices in section 1. D-54 (Proposed): the calls in section 6.
- **Section 18:** Q-23 moves to the resolved table.
- **Section 19:** phase 3 includes memory, and V-26 follows it.
- **Section 20:** a glossary row for memory notes.
- **README:** one line in "What is recorded" saying memory stays on the laptop, and memory in the phase 3 roadmap line.
- **Client plugin design:** its two mentions of Q-23 point to this design.

## 8. Left to the builder

The first three were settled in phase 3 (PA-91 and PA-119 to PA-125 in `docs/plans/phase-3-client.md`). A note is edited in a dialog of `/memory`. The last two are open.

- The tool's name, its exact wording, and the check for credential-like text.
- The file's name and the exact folder, within the launcher's data folder.
- How `/memory` edits a note: in place on the screen, or by opening the file.
- Tuning the 2,000-character budgets once real notes exist.
- The scripted sessions for V-26.
