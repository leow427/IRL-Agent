# Phase 4: Admin Screens and Managers' Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, built test-first, reviewed by a fresh reviewer, and committed once at its end.

- **Status:** All 18 tasks are built, reviewed and merged into main. The acceptance run on the workstation passed on 2026-12-21 (`docs/results/phase-4-acceptance.md`). On 2026-12-19 the plan was checked against the merged Phase 3 code and the managers' dashboard was added (Tasks 12 to 17, PA-227 to PA-242, all Proposed). The owner approved the dashboard design on 2026-12-19. This update was reviewed in one round by a fresh reviewer, whose three Should fix findings were fixed before the build. The rest was written on 2026-12-12 during the owner's absence, under the owner's delegation. Every value this plan chose is a Proposed plan assumption (PA-201 to PA-226), decided during the owner's absence on 2026-12-12, for the owner to review. The plan was reviewed in two rounds by fresh reviewers on 2026-12-12. Each round's Blocker and Should fix findings were fixed, those of round 2 without a third review, so the build's reviewers check the shared list screen of Task 4, the RPC error details and the settings catalog with particular care.
- **Changed since (2026-12-24):** This plan is a record. `ARCHITECTURE.md`, section 10 above all, holds the present design, and `docs/superpowers/specs/2026-12-19-managers-dashboard-design.md` that of the dashboard. A reader should know these later changes: The dashboard has a new look since release 0.6.0. The System screen also shows the state of the backups, the alerts and the watchdog since release 0.5.0. The service and the client share one version since release 0.5.0 (PA-313). An admin can correct a student ID (PA-437). There is no `plugin/src/tui/notice.tsx`: the text of the notice is in `plugin/src/view/greeting.ts`, and `plugin/src/tui/index.tsx` opens its dialog.
- **Last updated:** 2026-12-24, for the status and the remarks on later changes only. Before that on 2026-12-20, based on main at commit `292dded` (Phases 0 to 3 built and merged). The plan was first written against `0adbf5a`. Gaps item 14 records what differed. The facts about Basalt's status endpoint were checked on the workstation on 2026-12-12.

**Goal:** Build section 19's phase 4: the admin screens of section 10.2 that Phase 3 does not build (People, Devices, Bookings, Usage, Hardware, Settings, Audit log and System), the usage and hardware views of section 10.3, and the service changes they need, so that the service is run from the admin screens. Build the read-only web dashboard for the lab's managers (D-58), with its personal links, its Viewers screen in `/admin` and the staff notice that names the managers.

**Architecture:** The service gains a telemetry module that reads Basalt's `GET /v1/status` every 15 seconds and keeps small numeric rows with retention, a usage statistics module over the turns, bookings and daily totals it already keeps, a hardware statistics module over the readings and its own request records, and a system summary. Admin routes are added for the statistics, the current turn and the viewers, and two are extended. The plugin gains one screen per section 10.2 row, each a thin TUI file over a pure view function in `plugin/src/view/`, reached from the `/admin` menu that Phase 3 built. Every action goes to the service, which checks the role and every rule. The screens only show what the service reports and ask before far-reaching actions. The dashboard is HTML that the service renders from the same statistics modules, behind a browser session of its own that opens no other route.

**Tech Stack:** TypeScript (strict), Bun 1.4.5, `bun test`, Hono 4.13.23 (its `html`, `cookie` and `csrf` helpers for the dashboard), Zod 4.6.7 (its `z.toJSONSchema` for the settings catalog), bun:sqlite, the shared schemas in `shared/`, and the Phase 3 plugin on OpenCode v2.5.1's plugin API (Solid and OpenTUI as OpenCode provides them).

**Spec:** `ARCHITECTURE.md` (sections 4.5, 5.1, 5.4, 5.7, 8.1, 8.2, 8.4, 10.2 to 10.4, 11.2, 12, 13.3 to 13.5, 17 to 19, decisions D-07, D-10, D-20, D-28, D-30, D-46 and D-58), the dashboard design `docs/superpowers/specs/2026-12-19-managers-dashboard-design.md`, `WORKFLOW.md`, the Phase 3 plan `docs/plans/phase-3-client.md` (its Design, File Structure, Tasks 7, 11 and 12, and Plan Assumptions, PA-70, PA-71, PA-85 and PA-97 in particular), and the Phase 2 plan `docs/plans/phase-2-sharing-rules.md` (the admin routes and maintenance rules, OQ-2, PA-41 and PA-42). Names and paths are those of the code at `292dded`. That commit already changed sections 11.2 and 11.4 of `ARCHITECTURE.md` to name the managers, so no task edits them.

## Global Constraints

- **Dependencies.** No new runtime or development dependency. Service runtime dependencies stay exactly `hono` and `zod`. The plugin keeps the dependencies the Phase 3 plan gives it. Hardware readings come from Basalt's own status endpoint, so no tool such as `nvidia-smi` is run.
- **Tests stay offline and deterministic (WORKFLOW.md).** No test reaches Basalt, OpenCode or the network. Service tests use the harness's fake engine status (Task 1) and `FakeClock`. Plugin tests use Phase 3's `startTestService()`, `createFakeHost`, and `pluginService` and `pluginWindow` in `plugin/test/support/plugin.ts`. Disk space is read through an injected function in tests.
- **Privacy (D-07, section 11).** Hardware rows hold numbers only. The service never reads Basalt's `/metrics`, and never reads or stores any text from `/v1/status` except the engine version and the GPU name, which it keeps in memory. No screen shows a conversation, a prompt or a profile it was not asked to open (section 10.3). The student ID crosses the plugin's RPC once, in the add-person dialog, and is never stored, logged or put in the client state. A one-time code and a viewer's link each cross it once, back to the dialog that shows them. The dashboard shows no student ID, device, profile, security event, prompt, reply, code, file name or repository name.
- **TUI imports (Phase 3 PA-87).** Files in `plugin/src/tui` and `plugin/src/view` import `@irl/shared` as types only (`import type`), because Phase 3's imports test allows only host modules and relative files at runtime there. A list of values a screen needs at runtime, such as the window cycles or the audit groups, is written in the view file. Server-part files and tests import `@irl/shared` normally.
- **The screen enforces no rule (section 10.4).** The service checks the admin role on every call and every rule behind every action. The plugin's server part also refuses a non-admin account before it sends anything (`forAdmin`, PA-242), which saves a request and replaces no check. A screen sends the request and shows the service's answer, its refusal message included.
- **Screens (section 10.4).** Every screen works with the keyboard alone, writes every state in words, fits 80 columns, and behaves the same inside VS Code. Pure view functions in `plugin/src/view/` produce every line. A screen at 80 columns holds 75 columns of text (`SCREEN_TEXT_WIDTH`), so the view tests check that no line is wider than 75 columns with 80-character display names, device names and project names. A selected row is marked with `>`, never by color alone. List rows are laid out at 73 columns (`ROW_TEXT_WIDTH`), because the list screen puts a two-column marker before each row, so each view test's width check applies 73 columns to rows and 75 to other lines. Dialog text wraps at `DIALOG_TEXT_WIDTH`.
- **Account scope (PA-117, PA-120).** Every operation that changes something carries `user_id`, the signed-in account whose screen sent it, beside the inputs each task names, and a target person is named `id`. The handlers use `forAdmin`, which refuses the operation when the account changed meanwhile.
- **Times (S-23).** Screens show times in the lab's time zone, from the response's `time_zone` or `status.time_zone`, never the laptop's. Requests carry times in UTC ending in `Z` (PA-51). Where a screen needs the current time, for an age or a list of start times, it uses the service's, because the laptop's clock may differ from the workstation's: the response's own time where it has one, since `status.now` is only as new as the last change and can be days old on an idle lab.
- **Test sketches.** A test whose body below is `/* ... */` is specified by its name and its task's Interfaces block: the worker writes the arrange, act and assert steps that prove the name, and the reviewer checks that they do.
- **Repository text** contains no personal names, emails, home directory paths, real hostnames or internal addresses. Example student IDs are `0000000` and `0000001`. Test people are "Person A", "Person B" and "Person C".
- **No attribution lines** in commits, files or pull requests.
- **Numbering.** Plan assumptions start at PA-201, because the Phase 3 build adds its own from PA-101. Phase 3's last migration is `0005`. Phase 4 adds `0006` (Task 1), `0007` (Task 12) and `0008` (Task 14).

## Review Focus

1. **Basalt's status endpoint hangs, fails or answers an unexpected shape.** The sampler must never run two reads at once or block the service, must write no row for a failed read, and must log the failure once, not every 15 seconds. The screens must say there is no reading, not show zeros. Tests added to Task 1.
2. **Gaps from restarts and outages.** A service restart, a crash in the middle of an hour, or a long downtime must leave blank points in the reading and rate charts, never zeros or invented values, and the hourly rollup must run once per hour across restarts. Tests added to Tasks 1 and 3.
3. **An admin acts on data that changed since the screen loaded.** Ending a turn that changed hands, cancelling a booking that already ended, or saving a profile that the person changed meanwhile: the service refuses, and the screen shows the service's message and reloads, except the profile text area, which keeps the admin's text. Tests added to Tasks 6 and 7.
4. **A daylight saving change inside a window.** The lab's time zone observed one on 2026-11-01. The busiest hours, the usage window's first day and the chart labels must follow lab local time across it. Tests added to Tasks 2 and 10.
5. **An admin locks themselves or the lab out.** Removing the device in use, demoting oneself, or disabling or demoting one of the last two admins. The service refuses what section 5.1 forbids, and the screen explains. Removing the device in use warns first and then signs the client out cleanly, and raising the minimum client version above the admin's own warns that this client loses the model, while its admin screens keep working so the admin can lower it again. Tests added to Tasks 4, 6 and 8.
6. **A manager's link meets a mail scanner, a double press, or a second click weeks later.** A fetch does not use the link up, two presses sign in once, and a used link opened in a browser that is signed in leads to the dashboard, not to an error. Tests added to Task 14.
7. **The dashboard with little or odd data.** An empty service, the first month, a period longer than the records, a person whose name was removed, a name that contains markup, and a turn across midnight must each read correctly, with no false zero and no broken page. Tests added to Tasks 13 and 17.

## Owner Decisions Recorded

- 2026-12-19: the dashboard design is approved. Its choices marked Proposed may be built, and the owner may change them later. Confirmed in it: the page shows who, when and for what, and each manager gets a personal link with no password.
- The owner is asked to review PA-201 to PA-242, and the items under "Open for the owner" in Gaps and Contradictions.

## Prerequisites

| Item | Expected |
|---|---|
| Phase 3 | Built, accepted and merged into main (`81f5cae`). The full suite passes and `bun run typecheck` is clean. |
| Phase 3 names | Each row of the next table exists in the merged code. Checked on 2026-12-19 at `292dded`. |
| Basalt | 0.7.2 on the workstation, with `GET /v1/status` behind the engine key, as checked on 2026-12-12. |

This plan relies on the names below, as they are in the merged code (PA-226). No mechanism is missing.

| Phase 3 name | Phase 3 source | Used by tasks |
|---|---|---|
| `ClientState` in `plugin/src/core/store.ts`, with `account.userId`, `account.role` and `status.time_zone` | Design, Task 5 | 4 to 11, 15, 16 |
| `IRL_RPC_CONTRACT` in `plugin/src/rpc.ts`, with the methods `snapshot` and `call` and the events `state`, `toast` and `ask`, and the TUI part's `createIrlClient` in `plugin/src/tui/client.ts`. The error output of `call` is `{ ok: false, code, message }` with no other property allowed, and Task 4 adds `details` | Design (PA-88) | 4 to 11, 15, 16 |
| `IrlApiError` keeps the service's `code`, `message`, `status` and `details`. `callOp` in `plugin/src/server/ops.ts` drops `details`, and Task 4 passes them on | Task 4 | 4 to 11 |
| `RpcOps` and `CallResult` in `plugin/src/rpc-ops.ts`, and the operation handlers in `plugin/src/server/setup.ts` (`ops.name = { input, run }`), with the wrappers `scoped` and `forAdmin` | Task 5 | 4 to 11, 15, 16 |
| `IrlApi`, `createIrlApi` and `IrlApiError` in `plugin/src/core/api.ts`, with `me`, `adminProjects`, `adminCreateProject` and `adminUpdateProject` | Task 4 | 4 to 11 |
| `registerScreen(ctx, name, render, keys, escape?)` in `plugin/src/tui/screen.tsx`, called from the top level of setup. It returns `{ open, unregister }`, its keys are `Plugin.KeymapCommand[]`, a `run` that returns false passes the key on, and Escape returns (PA-71) | Task 7 | 4 to 11, 15 |
| `createReadScreen` and `modal` in `plugin/src/tui/read-screen.tsx`, and `createScope` in `plugin/src/tui/booking-scope.ts`, which ties a screen and its dialogs to one account (PA-117) | Tasks 11 and 12 | 4 to 11, 15 |
| `createServerSetup` in `plugin/src/server/setup.ts`, run on the fake host, so tests can read `snapshot()`, emitted events and storage | Task 5 | 4 to 18 |
| The TUI imports rule and its test `plugin/test/tui/imports.test.ts` (PA-87) | Task 7 | 4 to 11 |
| The client's own version, the `client_version` option (PA-94), and what the server part still sends while `service` is `client_too_old` | Task 5, Task 8, Task 13 | 8 |
| Custom dialogs with their own key layers (PA-70), select and prompt dialogs, and toasts | Task 7, Task 11 | 4 to 11 |
| `fitLine(text, width)`, `cutName(name, max = 20)`, `widthOf` and `wrapText(text, width)` in `plugin/src/view/width.ts`. `wrapText` keeps a line's own indent and breaks a word longer than the width | Task 7 | 4 to 11, 15 |
| `formatLocalTime`, `formatDay`, `formatCountdown`, `formatHours` (`1:30`), `formatLabTime`, `labDay`, `addDays` and `labInstant` in `plugin/src/view/time.ts`, `formatStamp` in `view/devices.ts`, `hourLabel` in `view/calendar.ts` | Tasks 7, 11 and 12 | 4 to 11, 15 |
| `SCREEN_TEXT_WIDTH = 75` and `DIALOG_TEXT_WIDTH = 74` in `plugin/src/view/profile.ts` | Tasks 9 and 12 | 4 to 11, 15 |
| `adminMenu(role)` and `projectsView` in `plugin/src/view/admin.ts`, and `createAdminScreens(ctx, irl, scope, state)` in `plugin/src/tui/admin.tsx`, which holds both `/admin` (route `admin`) and the Projects screen (route `admin_projects`) with its keys `a`, `r` and `x` | Task 12 (PA-85) | 4 |
| The full-screen text area of `/profile` in `plugin/src/tui/profile.tsx`: Ctrl+S saves, Escape asks before discarding (PA-97). It is inside that file, so Task 6 moves it | Task 9 | 6, 8 |
| The sign-out path taken when the device key stops working: `refuse(code)` in `setup.ts`, over `account.refused(code)` in `plugin/src/core/sign-in.ts` | Task 8 | 4 |
| `startTestService()` in `plugin/test/support/service.ts` and `createFakeHost` in `plugin/test/support/fake-host.ts`, and `pluginService` and `pluginWindow` in `plugin/test/support/plugin.ts` | Task 4 | 4 to 18 |
| The Phase 3 end-to-end test `plugin/test/e2e/phase3.test.ts` | Task 15 | 18 |
| The notice dialog after a first sign-in (`createNoticeDialog` in `plugin/src/tui/notice.tsx`) and the question queue `createQuestions` in `plugin/src/tui/questions.ts` | Tasks 8 and 9 | 16 |
| `GET` and `PUT /api/admin/users/:id/profile`, `ProfileResponse.digest`, `PutProfileRequest.base_digest`, and the refusal `invalid_state` with reason `profile_changed` | Task 2 | 6 |
| `ProjectInfo`, `BookingInfo.project`, `bookings.project_id`, `requests.project_id` and `daily_project_totals` (migration `0005`) | Task 3 | 2, 7, 9, 12, 13 |
| The settings `client.recommended_version`, `notice.recorded_text` and `notice.usage_rules_text` | Task 1 | 8, 11, 16 |
| The audit actions `profile.changed`, `project.created` and `project.updated` | Tasks 2 and 3 | 5, 14 |
| Migrations `0003` to `0005` | Tasks 1 to 3 | 1, 12, 14 |

## Scope

In scope: the telemetry module and the hardware tables (Task 1), usage statistics (Task 2), hardware statistics (Task 3), the Devices screen with the shared admin list (Task 4), the Audit log screen with its service filters (Task 5), the People screen with admin profile editing (Task 6), the Bookings screen with the current-turn route (Task 7), the Settings screen with the settings catalog (Task 8), the Usage screen (Task 9), the Hardware screen (Task 10), the System screen with the system summary (Task 11), the projects of each turn (Task 12), the dashboard's figures with the two price settings (Task 13), viewers with their links and browser sessions (Task 14), the Viewers screen (Task 15), the staff notice (Task 16), the dashboard page with its print version (Task 17), and an end-to-end test with the acceptance runbook (Task 18).

Out of scope: certificate expiry and the last backup, which Phase 5 sets up (the System screen shows them as not set up, PA-212), alerts that reach admins away from the screens (Q-10, open), a Grafana setup (D-10, deferred), an export of usage data beyond the printed dashboard (PA-225), the network path by which managers reach the dashboard (Phase 5 and the owner's Q-01 and Q-05), live hardware graphs or admin actions on the dashboard (the design's non-goals), re-enabling a disabled account (section 5.7, PA-220), and the client's version number for the Phase 4 release (Gaps item 12).

### Coverage of sections 10.2 to 10.4

Each item maps to the task and the named test that proves it. Service tests live under `service/test/` and plugin tests under `plugin/test/`.

| Item | Task | Test file | Test name |
|---|---|---|---|
| 10.2 People: add with name, student ID and role | 6 | `server/admin-ops.test.ts` | "PA-219: adding a person sends the student ID once, and it appears in no state, event, storage or console output" |
| 10.2 People: disable | 6 | `view/people.test.ts` | "disabling states every consequence of section 5.7 and that it cannot be undone" |
| 10.2 People: change roles | 6 | `view/people.test.ts`, `server/admin-ops.test.ts` | "promotion to admin states that the devices and unused codes are removed (5.4)", "Review Focus 5: demoting oneself or one of the last two admins shows the service's refusal" |
| 10.2 People: issue one-time codes | 6 | `server/admin-ops.test.ts` | "a code is returned once, with its expiry, and kept nowhere" |
| 10.2 People: view and edit any profile | 6 | `server/admin-ops.test.ts` | "Review Focus 3: an admin's save over a newer profile is refused with profile_changed" |
| 10.2 Devices: every device with account and last use | 4 | `view/admin-devices.test.ts` | "every device shows its person, platform, last use and enrollment in lab time" |
| 10.2 Devices: remove any device | 4 | `server/admin-ops.test.ts` | "admin_devices names the current device, and admin_remove_device removes any device" |
| 10.2 Bookings: cancel any booking | 7 | `server/admin-ops.test.ts` | "Review Focus 3: cancelling a booking that already ended shows the service's refusal" |
| 10.2 Bookings: end a turn | 7 | `service/test/http/admin-sharing.test.ts`, `server/admin-ops.test.ts` | "GET /api/admin/turn returns the current turn with its holder's name, or null", "Review Focus 3: ending a turn that changed hands shows the service's refusal" |
| 10.2 Bookings: block out maintenance time | 7 | `view/admin-bookings.test.ts` | "the block preview lists the bookings a block would cancel" |
| 10.2 Bookings: maintenance mode (S-20) | 7 | `view/admin-bookings.test.ts` | "maintenance mode and blocks are written in words" |
| 10.2 Projects | Phase 3, 4 | `view/admin.test.ts` | "PA-217: the Projects key line renames with n and refreshes with r" |
| 10.2 Usage | 2, 9 | see 10.3 Use rows | |
| 10.2 Hardware | 1, 3, 10 | see 10.3 Machine rows | |
| 10.2 Settings: timers, caps, retention, notice texts | 8 | `service/test/http/admin-settings.test.ts`, `view/settings.test.ts` | "the catalog lists every setting once, in group order, with label, unit, value, default and JSON Schema", "values are written with their units, and a default is marked" |
| 10.2 Audit log: admin actions and enrollments | 5 | `view/audit.test.ts` | "10.2: device enrollments appear with admin actions in one list" |
| 10.2 System: versions, health, disk, certificate, backup, security events | 11 | `view/system.test.ts` | "13.5: versions, health, disk space, certificate expiry, the last backup and recent security events are all shown in words" |
| 10.3 Use: hours held per person and per project | 2, 9 | `service/test/stats/usage.test.ts`, `view/admin-usage.test.ts` | "held hours per person are the overlap of each turn with the window, and an open turn counts to now", "per project: machine time and tokens from the daily project totals, booked hours from bookings, and the rest as No project" |
| 10.3 Use: booked hours against hours used | 2 | `service/test/stats/usage.test.ts` | "booked hours count bookings that started in the window, cancelled ones excluded, and used hours run from started_at to ended_at" |
| 10.3 Use: no-shows | 2 | `service/test/stats/usage.test.ts` | "a no-show counts once and uses nothing" |
| 10.3 Use: quiet releases | 2 | `service/test/stats/usage.test.ts` | "quiet releases count walk_up_quiet, booked_quiet and booked_quiet_final" |
| 10.3 Use: queue waits | 2 | `service/test/stats/usage.test.ts` | "queue waits run from queued_at to the turn's start, with the median and the longest" |
| 10.3 Use: busiest hours | 2, 9 | `service/test/stats/usage.test.ts`, `view/admin-usage.test.ts` | "busiest hours add held time to lab-local hours", "the busiest hour is named in words" |
| 10.3 Machine: GPU load, video memory, temperature, power | 1, 3, 10 | `service/test/stats/hardware.test.ts`, `view/hardware.test.ts` | "1h and 24h use fine samples, and 7d to 365d use hourly rows weighted by sample count", "10.3: GPU load, video memory, temperature, power, tokens per second, time to first token, uptime and errors are each shown" |
| 10.3 Machine: tokens per second, time to first token | 1, 3 | `service/test/stats/hardware.test.ts` | "tokens per second is completion tokens over decode time, from ok requests with a first token" |
| 10.3 Machine: uptime and errors | 3 | `service/test/stats/hardware.test.ts` | "outages that overlap the window are listed, an open one with no end", "requests and errors are counted per bucket, and errors are listed by code" |
| 10.3 A text chart shows a trend and a current value | 9, 10 | `view/chart.test.ts`, `view/hardware.test.ts` | "a sparkline has one column per value and a blank for no reading", "a text chart's caption gives the latest value, the average and the highest in words" |
| 10.3 No screen shows a conversation | 1 | `service/test/privacy/no-content.test.ts` | "the hardware tables hold numbers only" |
| 10.4 Keyboard alone, words, 80 columns | 4 to 11, 15 | `view/*.test.ts` | "no ... line is wider than 75 columns" in each view test file |
| 10.4 The same inside VS Code (V-21) | 18 | `docs/runbooks/phase-4-acceptance.md` | step "Each screen in a plain terminal and in VS Code" |
| Privacy: no student ID or code left on the laptop | 18 | `docs/runbooks/phase-4-acceptance.md` | step 8, the search for the test student ID and code |
| 10.4 The screen enforces no rule | 18 | `e2e/admin.test.ts` | "the service refuses every admin route for a staff key, and a staff window sends none" |
| 8.2 The service checks the admin role | 2, 3, 7, 11 | `service/test/http/admin.test.ts` (existing loop) | "every /api/admin route refuses a staff device with forbidden" |
| 11.2 Hardware readings: fine for 2 days, coarser for a year | 1 | `service/test/records/retention.test.ts` | "11.2: fine hardware samples go after 2 days and hourly rows after 365, after the rollup" |
| 13.3 Disk warning at 80 percent | 11 | `service/test/stats/system.test.ts` | "disk space comes from statfs of the data folder and warns at 80 percent" |
| 19 Phase 4 exit: the service is run from the admin screens | 18 | `e2e/admin.test.ts` | "an admin runs the lab from the admin screens" |

### Coverage of the dashboard design

| Item | Task | Test file | Test name |
|---|---|---|---|
| Use: held hours and people for each week, and the comparison | 13 | `service/test/stats/dashboard.test.ts` | "weeks run Monday to Sunday in lab time, clipped to the period, with held time and people", "the period before has the same length, and is left out when the records do not cover it" |
| Who, when and for what: every turn, one week at a time | 13, 17 | `service/test/stats/dashboard.test.ts`, `service/test/http/dashboard-page.test.ts` | "the turn list holds the turns that started in the chosen week, with their projects", "the week links page through the period without a script" |
| The projects of each turn, kept as long as the turn | 12 | `service/test/records/requests.test.ts`, `service/test/records/retention.test.ts` | "a turn keeps the machine time of each project, and of requests without one", "a turn's projects outlive its requests and go with the turn" |
| `No project given` and `Not used` | 13 | `service/test/stats/dashboard.test.ts` | "a turn reads as its projects, no project given, not used, or under way" |
| Enough: waits, busiest hours, no-shows | 13 | `service/test/stats/dashboard.test.ts` | "90 and 365 days give the same figures as the Usage screen" |
| Worth: the two prices, estimates, left out when unset | 13, 17 | `service/test/stats/dashboard.test.ts`, `service/test/http/dashboard-page.test.ts` | "a cost is null without its price, and zero with a price of zero", "an estimate says so, and a figure without a price is left out" |
| Reliability: failed share and time offline | 13, 17 | `service/test/stats/dashboard.test.ts`, `service/test/http/dashboard-page.test.ts` | "the failed share covers the request retention only, and says from when", "a longer period says which days the failed share covers" |
| Access: works once, 7 days, a fetch uses nothing up | 14 | `service/test/http/dashboard.test.ts` | "Review Focus 6: fetching a link any number of times does not use it up", "Review Focus 6: two presses at once sign in one browser" |
| Access: 180 days, removal signs out every browser | 14 | `service/test/http/dashboard.test.ts` | "a session ends 180 days after its last visit", "removing a viewer signs out every browser and cancels the link at once" |
| Access: no other route of the service | 14 | `service/test/http/dashboard.test.ts` | "a viewer's cookie opens no other route, and a device key does not open the dashboard" |
| Security review: other sites, leaked links, markup | 14, 17 | `service/test/http/dashboard.test.ts`, `service/test/http/dashboard-page.test.ts` | "every dashboard answer carries the security headers", "a press from another site is refused and uses nothing up", "names and projects with markup, quotes or direction marks stay text" |
| Anti-goals: nothing the page must not show | 17 | `service/test/http/dashboard-page.test.ts` | "the page holds no student ID, device, profile, security event or request detail" |
| The notice names the managers, and people are told of a change | 16 | `service/test/settings.test.ts`, `plugin/test/server/notice.test.ts` | "the default notice names admins and the lab's managers", "a changed notice is due once on each laptop, until the person presses OK" |
| A version that prints cleanly, a phone, the keyboard | 17, 18 | `docs/runbooks/phase-4-acceptance.md` | the dashboard steps |

## Design

### Telemetry (PA-201 to PA-205)

`service/src/telemetry/` holds the module that section 8.1 names. Its reader sends `GET {engine.base_url}/v1/status` with `Authorization: Bearer <engine key>`, `redirect: "error"` and a 3-second limit on the injected clock, like the model probe in `service/src/scheduler/model-monitor.ts`. It refuses a body over 64 KiB and parses only these fields, each read as null when absent or of another type. A reading in which every stored field is null is a failed read with reason `body`, so a renamed or moved field after a Basalt update shows as no reading, not as a row of nulls.

| Field of `/v1/status` | Reading | Stored per sample |
|---|---|---|
| `machine.gpu.name` (string, at most 128 characters) | `gpuName` | No, current reading only |
| `machine.gpu.util_pct` | `gpuUtilPct` | Yes |
| `machine.gpu.used_mib`, `machine.gpu.total_mib` | `vramUsedMib`, `vramTotalMib` | Yes |
| `machine.gpu.temp_c` | `gpuTempC` | Yes |
| `machine.gpu.power_w` | `gpuPowerW` | Yes |
| `machine.ram.used_gib`, `machine.ram.total_gib` | `ramUsedGib`, `ramTotalGib` | No, current reading only |
| `uptime_s` | Not taken: it does not start again when Basalt restarts (F-2 of the acceptance run) | No |
| `engine` (string, at most 64 characters) | `engineVersion` | No, current reading only |

`last_timings`, `concurrency`, `activity` and every other field are ignored. `/metrics` is never read, because its request list was not checked for content (D-07).

`start()` reads at once, and then a read starts every 15 seconds, counted from the previous read's start. A tick that finds a read in flight is skipped, so reads never overlap. A successful read inserts one row into `hardware_samples` and becomes the current reading, kept in memory. A failed read writes no row. The first failure of a stretch is logged at level `warn` as `telemetry.read_failed` with a reason (`timeout`, `status`, `body` or `network`), and the first success after it at level `info` as `telemetry.read_recovered` with the length of the stretch in seconds. Neither is an error, because the Phase 2 end-to-end test fails on any error line and a test service has no engine to read. When a sample falls in a later UTC hour than the previous one, every complete hour not yet rolled up is written to `hardware_hourly` with its sample count and the average and highest of each metric. The retention job rolls up every complete hour before it deletes fine samples, so a restart after a long downtime loses no hour.

Tokens per second and time to first token come from the service's own request records, not from Basalt. The gateway already measures `busyMs` (dispatch to end) and `ttftMs` (dispatch to first token). Migration `0006` stores `busy_ms` per request, so decode time is `busy_ms - ttft_ms`.

`installTelemetry(ctx, { read, background })` sets `ctx.telemetry` the way `installSharing` sets `ctx.sharing`. `startService` installs it with the real reader and starts it after `sharing.start()`. `startService` keeps its `db` test option. A test that injects a model probe without a status reader gets a reader that always fails, so it never reaches the real engine. The test harness installs it with a fake reader that tests control.

### Usage definitions (PA-206, PA-207, PA-210)

`GET /api/admin/usage?days=7|30|90|365` (default 30) computes these figures from the tables the service already keeps. Every source is kept for at least 365 days by default, so the longest window is complete.

| Figure | Definition |
|---|---|
| Window | The last `days` lab-local days, today included: from the lab-local midnight `days - 1` days before today, to now. |
| Held hours | For each turn, the part of `[started_at, ended_at]` (to now while open) inside the window, less the recorded outages in it. |
| Turns | Turns that started in the window, counted by kind. |
| Booked hours | For each booking whose `start_at` is in the window and whose state is `active`, `completed`, `released` or `no_show`: `end_at - start_at`. Scheduled bookings are not counted. Cancelled bookings, whoever cancelled them and whenever, are counted in neither booked nor used hours, and the screen says so. The turn of a booking cancelled under way still counts in held hours. |
| Used hours | For the same bookings: from `started_at` to the earlier of `end_at` and `ended_at` (to now while active). A no-show uses nothing. |
| No-shows | Bookings in state `no_show` whose `start_at` is in the window. |
| Quiet releases | Turns that ended in the window with reason `walk_up_quiet`, `booked_quiet` or `booked_quiet_final`. |
| Queue waits | For turns that started in the window with `queued_at` set: `started_at - queued_at`. The count, the median (the mean of the two middle values for an even count, rounded to whole milliseconds) and the longest. A person who left the queue before their turn is not counted. |
| Busiest hours | Held time added to the lab-local hour of day in which it fell: 24 values in milliseconds. |
| Requests, machine time, tokens | From `daily_totals` for the lab-local days of the window: `request_count`, `busy_ms`, `prompt_tokens`, `completion_tokens`. |
| Per project | From `daily_project_totals` for the same days: requests, machine time and tokens, plus the booked hours of bookings with that project. A "No project" row holds what the daily totals count beyond the project totals. |

A turn can serve several projects, so held hours are per person only, and the project table reports machine time and booked hours (PA-210). Task 12 keeps the projects of each turn for the dashboard's turn list, and it does not divide held hours among them.

The figures come from one function over any span `[from, to)`, `usageBetween`, which the route calls with its window and the dashboard with its periods (PA-230), so the two never disagree. People are listed with every figure for every person with a non-zero one in the window, disabled people included under the name the service now holds, sorted by held hours, highest first.

Busiest hours walk each held interval in pieces that end at UTC quarter-hour boundaries, and add each piece to the lab-local hour of its start. Every real time-zone offset is a whole number of quarter hours, so no piece crosses a local hour. The local hour comes from one `Intl.DateTimeFormat` built per call, because `localMinuteOfDay` builds one per call and a year of turns has tens of thousands of pieces.

### Hardware series (PA-205, PA-208)

`GET /api/admin/hardware?window=1h|24h|7d|30d|365d` (default `24h`) answers 72 points per series, from `to - span` to `to = now`, each covering `bucket_ms = span / 72`. The counts come from `requestCounts` and the outages from the pause ledger, which the dashboard reads too (PA-230). Every source is read over the half-open span `[from, to)`, and a row at time `t` falls in point `floor((t - from) / bucket_ms)`, so a row at exactly `to` is left out. `hardware_hourly.hour` is the epoch milliseconds of its UTC hour's start. The GPU series of the 1h and 24h windows read fine samples, which `retention.hardware_fine_days` always keeps for at least a day. The longer windows read hourly rows, by their hour's start, with the fine samples after the newest hourly row, so the hour under way and a fresh install are not missing.

| Series | Source rows | Point value |
|---|---|---|
| `gpu_util_pct`, `vram_used_mib`, `gpu_temp_c`, `gpu_power_w` | Fine samples, or hourly rows and the fine samples after them | `avg` and `max` arrays. From hourly rows the average is weighted by `samples`. |
| `tokens_per_s` | Requests with outcome `ok`, `ttft_ms` set, `busy_ms > ttft_ms` and `completion_tokens > 0` | `sum(completion_tokens) * 1000 / sum(busy_ms - ttft_ms)` |
| `ttft_ms` | Requests with `ttft_ms` set | Average |
| `requests` | Requests with an outcome other than `refused` | Count, or null before the request retention |
| `errors` | Requests with outcome `error` | Count, or null before the request retention |

A point with no row is null for the GPU and rate series and 0 for the counts. Requests are bucketed by `started_at`. Request rows are kept for `retention.requests_days` (90 by default), so a point that starts before `now` minus that period is null in every request series, counts included, and the response says how many days that is.

### Admin screens (PA-216 to PA-223, PA-237)

`/admin` lists the nine screens of section 10.2 in its order, then the Viewers screen, with fixed keys: 1 People, 2 Devices, 3 Bookings, 4 Projects, 5 Usage, 6 Hardware, 7 Settings, 8 Audit log, 9 System, 0 Viewers. Up, Down and Enter open a screen, and a digit opens its screen directly. The menu lists only the screens whose route is registered, so it is correct at every step of the build.

The list screens share these keys (PA-217). A screen has only the keys that apply to it:

| Key | Action |
|---|---|
| Up, Down, Page Up, Page Down | Move the selection, or scroll a screen without rows |
| Enter | On People, Devices, Bookings and Viewers, open the selected row's action menu: a select dialog listing its actions with their keys. On Settings, edit the setting. Projects and Audit log have no action menu |
| `r` | Refresh |
| `n` | Rename, where renaming exists |
| `x` | The selected row's destructive action, always after a confirmation |
| Escape | Back to the previous view (PA-71) |

| Screen | Other keys | Routes |
|---|---|---|
| People | `a` add, `n` rename, `o` change role, `c` issue a code, `p` profile, `x` disable | `GET`, `POST /api/admin/users`, `PATCH /api/admin/users/:id`, `POST .../disable`, `POST .../codes`, `GET`, `PUT .../profile`, `GET /api/admin/devices` |
| Devices | `f` filter by person, `x` remove | `GET /api/admin/devices`, `DELETE /api/admin/devices/:id`, `GET /api/client/me` |
| Bookings | `[` and `]` an earlier or later week, `e` end the turn, `m` maintenance mode, `b` block out time, `x` cancel a booking or remove a block | `GET /api/admin/bookings`, `POST .../cancel`, `GET /api/admin/turn`, `POST /api/admin/turn/end`, `GET /api/admin/maintenance`, `PUT .../mode`, `POST`, `DELETE .../blocks`, `GET /api/admin/users` |
| Projects (Phase 3) | `a` add, `n` rename, `x` archive or restore | Phase 3's |
| Usage | `w` the next window | `GET /api/admin/usage` |
| Hardware | `w` the next window | `GET /api/admin/hardware` |
| Settings | Enter edits, `d` restores the default | `GET /api/admin/settings`, `PUT /api/admin/settings/:key` |
| Audit log | `[` and `]` newer or older entries, `f` filter by kind, `u` filter by person, `c` clear the filters | `GET /api/admin/audit`, `GET /api/admin/audit/verify`, `GET /api/admin/users`, and `GET /api/admin/settings` for labels (from Task 8) |
| System | none beyond `r` | `GET /api/admin/system`, `GET /api/admin/security-events`, `GET /api/admin/users` |
| Viewers | `a` add, `c` a new link, `x` remove | `GET`, `POST /api/admin/viewers`, `POST /api/admin/viewers/:id/link`, `DELETE /api/admin/viewers/:id` |

Screens load on open, after each action and on `r`. The Hardware screen also refreshes every 15 seconds while it is open (PA-223). A load that fails keeps the last data on screen and shows the service's message, or `Could not reach the lab service. Press r to try again.` A refused action shows the service's message as an error toast and reloads.

### Text charts (PA-209)

A chart is one line of 72 block characters, `▁▂▃▄▅▆▇█`, one per point, with a blank for a point with no reading. Below it, an axis line gives the window's start at the left and its end at the right, in lab time (`formatLocalTime` for `1h` and `24h`, `formatMonthDay` for `7d` and `30d`, `formatMonthYear` for `365d`). Above it, a caption gives the values in words, for example `GPU load: now 87 percent, average 42, highest 100.` GPU load scales from 0 to 100 and video memory from 0 to the total. Every other series scales from 0 to the window's highest point. Each screen with charts says once: `Blank columns mean no reading.`

### The managers' dashboard (PA-227 to PA-242)

**The projects of a turn (PA-227).** `turn_projects` holds one row per turn and project, with the request count and the machine time. `recordRequest` adds to it in its own transaction, for every request that names a turn and was not refused. `project_id` 0 stands for requests without a project, because a primary key with NULL would not merge rows. A turn reads as follows:

| Rows of the turn | Text |
|---|---|
| One or more projects, with or without a 0 row | The projects' names, most machine time first |
| Only the 0 row | `No project given` |
| None, and the turn has ended | `Not used` |
| None, and the turn is open | No text, because its first request may still be running |

A request is recorded when its reply ends. Migration `0007` fills the table from the request records that exist. Those before migration `0006` have no machine time, so their whole duration stands in for it. A turn whose requests were already deleted would read `Not used`, but none is expected: the service has held only test data until now, for less than the 90-day retention.

**Periods (PA-229).** Every period starts at a lab-local midnight.

| `period` | From | To |
|---|---|---|
| `this-month` (default) | The first of this month | Now |
| `last-month` | The first of last month | The first of this month |
| `90d` | As the Usage window of 90 days | Now |
| `365d` | As the Usage window of 365 days | Now |

The period before ends where the period starts and lasts exactly as long. Its held time is in the sentence at the top, as `in the {n} days before`, with `n` the length rounded to whole days. The comparison is left out when the period is shorter than one day, or when the period before starts earlier than the records. The records start at the later of the first account's creation and `now` minus the shortest of the retention settings for turns, bookings and daily totals. With the default retention of one year, the last year therefore has no comparison. When the period itself starts earlier than the records, the page says `Records begin on {day}.`

Weeks run Monday to Sunday in lab time and are clipped to the period. The turn list shows the turns that started in one week, so each turn is listed once, under the lab-local day it started. An end on another day names that day.

**Figures (PA-230 to PA-232).** Use, totals by person and by project, waits, busiest hours, no-shows and tokens come from `usageBetween`. Requests and errors come from `requestCounts`, and time offline from the pause ledger's `overlap`, which counts a moment inside two outages once.

- The failed share is errors over requests that were not refused, from the later of the period's start and `now` minus `retention.requests_days`.
- Electricity is the average power of each hourly row times its samples times 15 seconds, plus the fine samples of the hours not yet rolled up. Gaps add nothing. The page says what share of the period the readings cover when it is under 95 percent. Limit: an hourly row holds one sample count for all metrics, so an hour that mixes samples with and without a power value counts its average power for all its samples.
- The cost of the same work on a paid service is prompt and completion tokens together, per million, times the admin's price. The electricity cost is kilowatt-hours times the admin's price. A price that is not set leaves its figure out. A price of zero is a price, and shows `$0.00`.

**Links and sessions (PA-233, PA-234).**

| | Link | Browser session |
|---|---|---|
| Token | 16 random bytes, base64url, 22 characters | 32 random bytes, base64url |
| Stored | SHA-256 only (`hashToken`) | SHA-256 only |
| Life | 7 days, one use | 180 days after the last visit, checked by the service |
| Ends early | A newer link of the same viewer, or the viewer's removal | The viewer's removal, or another sign-in from the same browser |

The cookie is `irl_dashboard`, with `HttpOnly; SameSite=Lax; Path=/dashboard; Max-Age=15552000` and no `Domain`, set again at each visit. It also has `Secure`, except when the request's `Host` is `localhost`, `127.0.0.1` or `[::1]`. The service is plain HTTP on loopback until phase 5, and some browsers do not keep a `Secure` cookie from such an address. Under the lab's hostname, which phase 5 serves over TLS only, the attribute is always there with no setting to forget.

**Routes of the dashboard.** None needs a device key, and none is under a guarded prefix.

| Method and path | Answer |
|---|---|
| `GET /dashboard/open/:token` | Changes nothing. A working link: a page with one button, `Open the dashboard`. Otherwise, 303 to `/dashboard` when the browser is signed in, because people open an old message again, and the plain page with status 404 when it is not |
| `POST /dashboard/open/:token` | Uses the link up, sets the cookie and answers 303 to `/dashboard`. A link that does not work: as for `GET` |
| `GET /dashboard?period=&week=` | The page, or the plain page with status 401 without a session. An unknown `period` or `week` reads as the default |
| `GET /dashboard/style.css`, `GET /dashboard/page.js` | The style sheet, and a script that shows the Print button and disables the sign-in button after the first press. No data |

The plain page has one text for every reason, so it tells a stranger nothing: `This browser is not signed in, or the link has already been used or has expired. Ask the person who sent you the link for a new one.`

The link is used up by one `DELETE ... RETURNING` on the hash and the expiry, in the transaction that inserts the session, so of two presses at once one signs in. Nothing limits guesses, and nothing needs to: the tokens have 128 and 256 random bits. The existing limits cover enrollment only. A wrong token writes no security event.

**Headers (PA-235).** Every answer under `/dashboard`, refusals included, carries:

```
Content-Security-Policy: default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: same-origin
Cache-Control: no-store
```

Under `/dashboard/open/` the referrer policy is `strict-origin` instead. The address of a link's page holds the token, and `same-origin` would repeat it in the `Referer` of the style sheet, the script and the press. `no-referrer` would also blank the `Origin` that `csrf()` reads.

The policy forbids inline styles and scripts, so charts use SVG attributes and classes, never `style=`. There are no CORS headers. The `POST` passes Hono's `csrf()`, which accepts a request whose `Sec-Fetch-Site` is `same-origin`, or whose `Origin` equals the origin of the address the service sees. Behind a TLS proxy only the first can hold: the service sees `http://`, and the browser sends an `https://` origin. Measured on Hono 4.13.23: an `https` `Origin` alone gets 403, and the same request with `Sec-Fetch-Site: same-origin` gets 200. This also stops another site from signing a manager in with a link of its choosing. `csrf()` refuses by throwing Hono's `HTTPException`, which `installErrorHandling` answers today with 500, so Task 14 has it return the exception's own response. The address after sign-in is `/dashboard`, so no token stays in the address bar. The request log writes the route pattern, never the path, so a token never reaches it.

**The page (PA-239, PA-240).** The service renders it with `html` from `hono/html`, which escapes every value. `raw()` is not used on any value from the database. Names and project names appear only as text inside `<bdi>`, never in an attribute or an SVG, through the one helper `nameText` in `dashboard/layout.ts`. It drops the bidirectional control characters (U+202A to U+202E and U+2066 to U+2069), because a name can otherwise end the isolate of `<bdi>` and reverse the text after it. The period control is four links, the current one with `aria-current="page"`, and the turn list has links to the week before and after, so all of it works without a script. The browser's own print works without the script too. The print version hides the controls, uses black on white, and prints the totals of the period and the week shown.

**Where it is reached.** Until phase 5, the owner opens it on the workstation or through the port forward of the Phase 3 runbook. The service returns only the path of a link, and the plugin's server part puts it behind its own `service_url`, the address this admin's client already uses. Links go to managers after phase 5, when that address is the lab's hostname.

**The notice (PA-238).** The new default of `notice.recorded_text` is:

> IRL Agent records when you use the lab's model, for how long, and for which project. Admins and the lab's managers can see this. Admins can also see your other usage records. The service also stores your profile file, which admins can read and edit. The IRL service never stores your prompts, replies or code. Work you send to another model goes to that provider and is handled under its terms. Type /records to see everything the service holds about you.

A text that an admin wrote stays as it is, so the Viewers screen warns when the setting differs from the default. Phase 3 shows the notice once, at a person's first sign-in, and keeps no record of it, so people who saw the old text would never see the new one. From this phase the client keeps a digest of the last notice a person closed with OK, per account on each laptop, and shows the notice whenever the current text differs.

### File Structure

```
shared/src/
  api/admin.ts                    AUDIT_ACTIONS, SECURITY_EVENT_TYPES, audit query and response, AdminCurrentTurnResponse,
                                  SettingInfo and SettingsResponse.catalog (Tasks 5, 7, 8)
  api/admin-stats.ts              usage, hardware and system schemas (Tasks 2, 3, 11)
  api/admin-viewers.ts            viewers and links (Task 14)
  api/client.ts                   UsageResponse.turns gains projects (Task 12)
  index.ts                        exports admin-stats and admin-viewers (Tasks 2, 14)
service/src/
  db/migrations.ts                + 0006 (Task 1), 0007 (Task 12), 0008 (Task 14)
  settings.ts                     + retention.hardware_fine_days, retention.hardware_hourly_days (Task 1),
                                  the two dashboard prices (Task 13), NOTICE_DEFAULT (Task 16)
  settings-info.ts                SETTING_INFO: group, label and unit of every setting (Task 8)
  context.ts                      ServiceContext.telemetry, telemetryOf (Task 1)
  main.ts                         installs and stops telemetry (Task 1)
  telemetry/engine-status.ts      the /v1/status reader and parser (Task 1)
  telemetry/samples.ts            sample rows and the hourly rollup (Task 1)
  telemetry/index.ts              the sampler, installTelemetry (Task 1)
  records/requests.ts             stores busy_ms (Task 1), turn_projects (Task 12)
  records/retention.ts            rollup, then hardware deletes (Task 1), turn_projects (Task 12), links and sessions (Task 14)
  records/audit.ts                listAudit order, cursors and filters, AuditAction from shared (Task 5)
  records/security-events.ts      SecurityEventType from shared (Task 5)
  stats/usage.ts                  usageBetween, heldTime, usageStats (Task 2)
  stats/hardware.ts               hardwareStats, requestCounts (Task 3), gpuEnergy (Task 13)
  stats/dashboard.ts              dashboardData (Task 13)
  stats/system.ts                 systemSummary (Task 11)
  http/routes/admin-stats.ts      GET /api/admin/usage, /hardware, /system (Tasks 2, 3, 11)
  http/routes/admin.ts            audit query, settings catalog (Tasks 5, 8)
  http/routes/admin-sharing.ts    GET /api/admin/turn (Task 7)
  http/routes/admin-viewers.ts    /api/admin/viewers (Task 14)
  http/routes/dashboard.ts        /dashboard, its headers and its session (Tasks 14, 17)
  identity/viewers.ts             viewers, links and browser sessions (Task 14)
  dashboard/layout.ts             the HTML shell, the button page and the plain page (Task 14)
  dashboard/page.ts               dashboardPage (Task 17)
  dashboard/charts.ts             the SVG charts (Task 17)
  dashboard/assets.ts             the style sheet and the script as text (Tasks 14, 17)
  http/app.ts                     registers admin-stats (Task 2), admin-viewers and the dashboard (Task 14)
service/test/support/harness.ts   fake engine status (Task 1)
plugin/src/
  core/api.ts                     admin methods (Tasks 4 to 11, 15)
  rpc.ts, server/ops.ts           details on a refused call (Task 4)
  rpc-ops.ts, server/setup.ts     admin_* operations (Tasks 4 to 11, 15), notice_seen (Task 16)
  core/notice.ts                  which notice text was last closed with OK (Task 16)
  view/width.ts                   wrapText gains a hanging indent (Task 4)
  view/table.ts                   column layout at a fixed width (Task 4)
  view/chart.ts                   sparkline, hourChart, axis (Tasks 9, 10)
  view/admin.ts                   ADMIN_SCREENS, adminMenu (Task 4)
  view/admin-devices.ts, audit.ts, people.ts, admin-bookings.ts, settings.ts, admin-usage.ts, hardware.ts, system.ts, viewers.ts
  tui/admin-list.tsx              the shared list screen (Task 4)
  tui/text-editor.tsx             the full-screen text area, moved from profile.tsx (Task 6)
  tui/admin-devices.tsx, admin-audit.tsx, admin-people.tsx, admin-profile.tsx, admin-bookings.tsx,
  tui/admin-settings.tsx, admin-usage.tsx, admin-hardware.tsx, admin-system.tsx, admin-viewers.tsx
docs/runbooks/phase-4-acceptance.md   (Task 18)
```

### Data model

Migration `0006` (Task 1), appended after Phase 3's last migration:

```sql
ALTER TABLE requests ADD COLUMN busy_ms INTEGER;
CREATE INDEX requests_started_at ON requests (started_at);
CREATE TABLE hardware_samples (
  at INTEGER PRIMARY KEY,
  gpu_util_pct REAL, vram_used_mib REAL, vram_total_mib REAL, gpu_temp_c REAL, gpu_power_w REAL
);
CREATE TABLE hardware_hourly (
  hour INTEGER PRIMARY KEY,
  samples INTEGER NOT NULL,
  gpu_util_avg REAL, gpu_util_max REAL, vram_used_avg REAL, vram_used_max REAL, vram_total_mib REAL,
  gpu_temp_avg REAL, gpu_temp_max REAL, gpu_power_avg REAL, gpu_power_max REAL
);
```

Migration `0007` (Task 12):

```sql
CREATE TABLE turn_projects (
  turn_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL, -- 0: requests without a project
  request_count INTEGER NOT NULL,
  busy_ms INTEGER NOT NULL,
  PRIMARY KEY (turn_id, project_id)
);
INSERT INTO turn_projects (turn_id, project_id, request_count, busy_ms)
  SELECT turn_id, COALESCE(project_id, 0), COUNT(*), SUM(COALESCE(busy_ms, duration_ms))
  FROM requests WHERE outcome <> 'refused' AND turn_id IN (SELECT id FROM turns)
  GROUP BY turn_id, COALESCE(project_id, 0);
```

Migration `0008` (Task 14):

```sql
CREATE TABLE viewers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- an id is never reused, so the audit log stays unambiguous
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_visit_at INTEGER
);
CREATE TABLE viewer_links (
  viewer_id INTEGER PRIMARY KEY REFERENCES viewers(id) ON DELETE CASCADE, -- at most one unused link
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE viewer_sessions (
  token_hash TEXT PRIMARY KEY,
  viewer_id INTEGER NOT NULL REFERENCES viewers(id) ON DELETE CASCADE,
  last_visit_at INTEGER NOT NULL
);
```

### Settings added (D-30)

| Key | Default | Schema |
|---|---|---|
| `retention.hardware_fine_days` | `2` | integer, 1 to 30 |
| `retention.hardware_hourly_days` | `365` | integer, 1 to 3650 |
| `dashboard.price_per_million_tokens` | null, not set | number from 0 to 1,000, or null. Dollars |
| `dashboard.price_per_kwh` | null, not set | number from 0 to 10, or null. Dollars |

### Routes added or changed

| Method and path | Credential | Task |
|---|---|---|
| `GET /api/admin/usage?days=` | Admin | 2 |
| `GET /api/admin/hardware?window=` | Admin | 3 |
| `GET /api/admin/audit` gains `order`, `before_id`, `action` and `user_id` | Admin | 5 |
| `GET /api/admin/turn` | Admin | 7 |
| `GET /api/admin/devices` gains `now` | Admin | 7 |
| `GET` and `PUT /api/admin/settings` gain `catalog` | Admin | 8 |
| `GET /api/admin/system` | Admin | 11 |
| `GET` and `POST /api/admin/viewers` | Admin | 14 |
| `POST /api/admin/viewers/:id/link`, `DELETE /api/admin/viewers/:id` | Admin | 14 |
| `GET /api/client/usage`: `turns` gain `projects` | Device key | 12 |
| `GET` and `POST /dashboard/open/:token` | The link | 14 |
| `GET /dashboard` | The browser session | 14, 17 |
| `GET /dashboard/style.css`, `GET /dashboard/page.js` | None, they hold no data | 14 |

Every new admin route sits under `/api/admin/*`, so the existing body limit, `requireDevice` and `requireAdmin` guard it, and the existing tests that loop over `app.routes` cover it. A test in Task 14 checks that every registered route belongs to a known group, so a route added later cannot escape both loops.

---

### Task 1: Hardware readings on the service

**Files:**
- Create: `service/src/telemetry/engine-status.ts`, `service/src/telemetry/samples.ts`, `service/src/telemetry/index.ts`
- Modify: `service/src/db/migrations.ts`, `service/src/settings.ts`, `service/src/context.ts`, `service/src/main.ts`, `service/src/records/requests.ts`, `service/src/records/retention.ts`, `service/test/support/harness.ts`, `service/test/support/sharing-harness.ts`, `service/test/scheduler/no-real-clock.test.ts`, `service/test/privacy/no-content.test.ts`, `service/test/settings.test.ts`
- Test: `service/test/telemetry/engine-status.test.ts`, `service/test/telemetry/sampler.test.ts`, `service/test/db/migration-0006.test.ts`, `service/test/records/requests.test.ts`, `service/test/records/retention.test.ts`, `service/test/main.test.ts`
- Existing tests that change: `service/test/db/sqlite.test.ts`: the exact table list gains a `phase4` list beside `phase2` and `phase3`, checked the same way, with `hardware_hourly` and `hardware_samples`, and the column list of `requests` gains `busy_ms`. `service/test/records/retention.test.ts`: the full report `empty` gains the two new counts.

**Interfaces:**
- Consumes: `Clock`, `Logger`, `ServiceContext`, `config.engine.base_url`, the engine key, `RequestRecord.busyMs`, `runRetention`.
- Produces:
  - `EngineReading = { gpuName: string | null, gpuUtilPct: number | null, vramUsedMib: number | null, vramTotalMib: number | null, gpuTempC: number | null, gpuPowerW: number | null, ramUsedGib: number | null, ramTotalGib: number | null, engineVersion: string | null }`.
  - `EngineStatusReader = (signal: AbortSignal) => Promise<EngineReading>`, which throws when there is no reading.
  - `createEngineStatusReader(o: { baseUrl: string, apiKey: string, fetchImpl?: typeof fetch }): EngineStatusReader` and `parseEngineStatus(body: unknown): EngineReading`, which throws when `body` is not an object or when every stored field (load, video memory used and total, temperature, power) is null.
  - `insertSample(db: Db, at: number, r: EngineReading): void` (`INSERT OR IGNORE`) and `rollUpHours(db: Db, beforeMs: number): number`, which writes every complete hour after the newest hourly row and before `beforeMs`, with `INSERT OR IGNORE`, and returns how many it wrote.
  - `HARDWARE_SAMPLE_INTERVAL_MS = 15_000`, `HARDWARE_READ_TIMEOUT_MS = 3_000`.
  - `Telemetry = { start(): void, stop(): void, sampleOnce(): Promise<void>, latest(): { at: number, reading: EngineReading } | null, failingSince(): number | null, startedAt: number }`. `startedAt` is the clock's time at install, used as the service's start.
  - `installTelemetry(ctx: ServiceContext, o: { read: EngineStatusReader, background: boolean }): Telemetry`, `telemetryOf(ctx): Telemetry`, and `ServiceContext.telemetry?: Telemetry`.
  - `startService(configPath, opts?: { clock?, probe?, db?, readStatus?: EngineStatusReader })`, where `db` is the test option that exists.
  - Harness: `createTestContext` returns `engineStatus: { read: EngineStatusReader, set(r: EngineReading | "fail" | "hang"): void, reads(): number }`, where `"hang"` settles only when the read's signal aborts, set by default to `TEST_ENGINE_READING`, and passes `background` to the sampler. `createSharingTestContext` passes `engineStatus` through. The harness's `cleanup()` and the sharing harness's `restart()` call `telemetry.stop()` before the database closes, so no sampler of an old context writes to a closed database.

- [x] **Step 1: Check the prerequisites.** Done on 2026-12-19 against `292dded`. Every mechanism exists. The names that differ are corrected in the tables and tasks of this plan and listed in Gaps item 14. Phase 3's last migration is `0005`.

- [x] **Step 2: Write the failing tests.**

```ts
// service/test/telemetry/engine-status.test.ts
test("the reader asks /v1/status with the engine key and never follows a redirect", async () => { /* fake fetch records the request */ });
test("a reading takes only the listed fields: last_timings, activity and any request list are dropped", () => {
  /* body with last_timings, activity, a requests array holding the text "MARKER" -> JSON of the reading has no "MARKER" */
});
test("a missing or non-numeric field reads as null, and a body that is not an object throws", () => { /* ... */ });
test("Review Focus 1: a reply with none of the stored fields is a failed read, not a row of nulls", () => {
  /* { machine: { graphics: {} } } -> parseEngineStatus throws, and the sampler writes no row and logs read_failed with reason body */
});
test("a name over 128 characters or a version over 64 reads as null", () => { /* ... */ });
test("an answer that is not 2xx, or a body over 64 KiB, throws", async () => { /* ... */ });

// service/test/telemetry/sampler.test.ts
test("a sample is written every 15 seconds on the injected clock", async () => { /* background on, advance 60 s -> 5 rows */ });
test("Review Focus 1: a read that hangs is aborted after 3 seconds, writes no row, and never overlaps the next", async () => {
  /* engineStatus.set("hang"); advance 3 s -> aborted, 0 rows; advance 12 s -> one new read started, reads() counts 2 */
});
test("Review Focus 1: a failing stretch is logged once when it starts and once when it ends", async () => {
  /* fail for 10 reads -> exactly one telemetry.read_failed and, after a success, one telemetry.read_recovered */
});
test("latest() keeps the last good reading, and failingSince() marks a failing stretch", async () => { /* ... */ });
test("Review Focus 2: each complete hour is rolled up once with its average and highest, and a restart repeats nothing", async () => {
  /* samples across 3 hours, a restart in the middle of the second -> 2 hourly rows after the third hour starts, values exact */
});

// service/test/db/migration-0006.test.ts
test("migration 0006 adds busy_ms, the request time index and the hardware tables", () => { /* PRAGMA table_info and index_list */ });

// service/test/records/requests.test.ts (extended)
test("a request record stores busy_ms", () => { /* ... */ });

// service/test/records/retention.test.ts (extended)
test("11.2: fine hardware samples go after 2 days and hourly rows after 365, after the rollup", () => {
  /* samples from 3 days ago with no hourly row -> runRetention rolls them up, then deletes the fine rows */
});

// service/test/privacy/no-content.test.ts (extended)
test("the hardware tables hold numbers only", () => { /* every column of both tables is INTEGER or REAL */ });

// service/test/main.test.ts (extended)
test("startService with an injected probe and no status reader never reads the real engine status", async () => { /* ... */ });
```

Also update `service/test/settings.test.ts` (the list of keys and the range table, which every numeric key needs), `service/test/privacy/no-content.test.ts`'s list of request columns with `busy_ms`, and add `service/src/telemetry` to the folders that `service/test/scheduler/no-real-clock.test.ts` scans.

- [x] **Step 3: Run the tests to verify they fail.** Run: `bun test service/test/telemetry service/test/db/migration-0006.test.ts service/test/records service/test/privacy service/test/settings.test.ts service/test/main.test.ts service/test/scheduler/no-real-clock.test.ts`. Expected: FAIL.

- [x] **Step 4: Implement.** Append migration `0006` as in the Data model. Add the two retention settings. `recordRequest` writes `busy_ms`. `runRetention` calls `rollUpHours(db, start of the current UTC hour)` first, then deletes `hardware_samples` older than `retention.hardware_fine_days` and `hardware_hourly` rows older than `retention.hardware_hourly_days`, inside its transaction, and reports both counts. The sampler schedules itself with `clock.setTimeout`. Wire `installTelemetry` into `startService` and the harness as the Interfaces block says, and stop it before the database closes.

- [x] **Step 5: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add hardware readings from the engine status`.

### Task 2: Usage statistics on the service

**Files:**
- Create: `shared/src/api/admin-stats.ts`, `service/src/stats/usage.ts`, `service/src/http/routes/admin-stats.ts`
- Modify: `shared/src/index.ts`, `service/src/http/app.ts`, `service/test/scheduler/no-real-clock.test.ts` (adds `service/src/stats` to the scanned folders)
- Test: `service/test/stats/usage.test.ts`, `service/test/http/admin-stats.test.ts`

**Interfaces:**
- Consumes: the turns, bookings, `daily_totals`, `daily_project_totals` and projects tables, `users.display_name`, `localDayOf`, `localMidnight`, `config.lab_time_zone`.
- Produces:
  - `USAGE_DAYS = [7, 30, 90, 365] as const`, `UsageDays`, and `AdminUsageQuery = z.object({ days: z.enum(["7", "30", "90", "365"]).default("30") })`.
  - `PersonUsage = z.object({ user_id: z.number(), display_name: z.string(), held_ms, turns, walk_up_turns, booked_turns, booked_ms, used_ms, no_shows, quiet_releases, requests, busy_ms, prompt_tokens, completion_tokens })`, every field after `display_name` a `z.number()`.
  - `ProjectUsage = z.object({ project_id: z.number().nullable(), name: z.string().nullable(), booked_ms, requests, busy_ms, prompt_tokens, completion_tokens })`. The row with `project_id: null` is "No project".
  - `AdminUsageResponse = z.object({ days: z.number(), from: iso, to: iso, time_zone: z.string(), totals: PersonUsage.omit({ user_id: true, display_name: true }), queue: z.object({ waits: z.number(), median_ms: z.number().nullable(), longest_ms: z.number().nullable() }), hours: z.array(z.number()).length(24), people: z.array(PersonUsage), projects: z.array(ProjectUsage) })`, where `iso` is `z.iso.datetime()`.
  - In `service/src/stats/usage.ts`, with every span half open and `to` at most now:
    - `heldTime(ctx: ServiceContext, from: number, to: number): Map<number, number>`: held milliseconds by user id, for people with any.
    - `usageBetween(ctx: ServiceContext, from: number, to: number): Omit<AdminUsageResponse, "days" | "from" | "to" | "time_zone">`: every figure of the Design table for the span. An open turn or booking counts to `to`. The daily totals are those of the lab-local days from that of `from` to that of `to - 1`.
    - `usageWindow(ctx: ServiceContext, days: number): { from: number, to: number }`: the last `days` lab-local days, ending now.
    - `usageStats(ctx: ServiceContext, days: UsageDays): AdminUsageResponse`, which is `usageBetween` over `usageWindow`.
  - `registerAdminStatsRoutes(app, ctx)` in `service/src/http/routes/admin-stats.ts` with `GET /api/admin/usage`.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/stats/usage.test.ts (createSharingTestContext, lab time zone America/Chicago)
test("the window is the last N lab-local days ending now", () => { /* days 7 at 2026-12-01T15:00Z -> from 2026-11-25T06:00Z */ });
test("Review Focus 4: a window across the 2026-11-01 change starts at that day's local midnight", () => {
  /* start 2026-11-03T15:00Z, days 7 -> from 2026-10-28T05:00Z (CDT) */
});
test("held hours per person are the overlap of each turn with the window, and an open turn counts to now", () => { /* ... */ });
test("booked hours count bookings that started in the window, cancelled ones excluded, and used hours run from started_at to ended_at", () => {
  /* a no-show and a completed booking with start_at in the window count, and a booking cancelled under way counts in neither */
});
test("a no-show counts once and uses nothing", () => { /* ... */ });
test("quiet releases count walk_up_quiet, booked_quiet and booked_quiet_final", () => { /* and not released or admin_ended */ });
test("queue waits run from queued_at to the turn's start, with the median and the longest", () => {
  /* waits 2, 4, 9 and 30 minutes -> median 6.5 minutes in ms, longest 30 minutes */
});
test("busiest hours add held time to lab-local hours", () => { /* a turn 20:30Z to 22:15Z on 2026-11-30 -> 14:30 to 16:15 local */ });
test("Review Focus 4: a turn across the 2026-11-01 daylight saving change lands in the right local hours", () => {
  /* days 90 at the harness start: a turn 06:30Z to 08:30Z on 2026-11-01, 1:30 to 2:00 AM CDT then 1:00 to 2:30 AM CST
     -> hour 1 gets 90 minutes, hour 2 gets 30 */
});
test("per project: machine time and tokens from the daily project totals, booked hours from bookings, and the rest as No project", () => { /* ... */ });
test("a disabled person still counts, under the name the service now holds", () => { /* ... */ });
test("a span that ends in the past counts only what fell inside it", () => {
  /* usageBetween over one past week: a turn that runs out of it counts to its end, and later days add nothing */
});

// service/test/http/admin-stats.test.ts
test("GET /api/admin/usage answers each window and refuses another value", async () => { /* days=14 -> 400 invalid_request */ });
test("GET /api/admin/usage validates against AdminUsageResponse", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats/usage.test.ts service/test/http/admin-stats.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the functions with the definitions of the Design section, in TypeScript over a few `SELECT`s bounded by the window, and the route.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add usage statistics for admins`.

### Task 3: Hardware statistics on the service

**Files:**
- Create: `service/src/stats/hardware.ts`
- Modify: `shared/src/api/admin-stats.ts`, `service/src/http/routes/admin-stats.ts`
- Test: `service/test/stats/hardware.test.ts`, `service/test/http/admin-stats.test.ts`

**Interfaces:**
- Consumes: `hardware_samples`, `hardware_hourly`, `requests`, the pause ledger's `outages(from, to)` (`sharingOf(ctx).ledger`), `telemetryOf(ctx)`, the retention settings.
- Produces:
  - `HARDWARE_WINDOWS = ["1h", "24h", "7d", "30d", "365d"] as const`, `HardwareWindow`, `HARDWARE_POINTS = 72`, `AdminHardwareQuery = z.object({ window: z.enum(HARDWARE_WINDOWS).default("24h") })`.
  - `AdminHardwareResponse = z.object({ window, from: iso, to: iso, bucket_ms: z.number(), time_zone: z.string(), requests_kept_days: z.number(), service_started_at: iso, current: CurrentReading.nullable(), failing_since: iso.nullable(), series: z.object({ gpu_util_pct: MinMax, vram_used_mib: MinMax, gpu_temp_c: MinMax, gpu_power_w: MinMax, tokens_per_s: Points, ttft_ms: Points, requests: Points, errors: Points }), vram_total_mib: z.number().nullable(), errors_by_code: z.array(z.object({ code: z.string(), count: z.number() })), outages: z.array(z.object({ kind: z.enum(["service", "model"]), started_at: iso, ended_at: iso.nullable() })) })`, where `Points = z.array(z.number().nullable()).length(72)`, `MinMax = z.object({ avg: Points, max: Points })`, and `CurrentReading` is the `EngineReading` fields in snake case plus `at: iso`. `vram_total_mib` is the newest known total in the window.
  - `requestCounts(db: Db, from: number, to: number, points: number): Array<{ requests: number, errors: number }>`: one entry per equal part of `[from, to)`, with refused requests left out. `hardwareStats` calls it with 72 points, and Task 13 with one.
  - `hardwareStats(ctx: ServiceContext, window: HardwareWindow): AdminHardwareResponse` and `GET /api/admin/hardware`.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/stats/hardware.test.ts
test("each window has 72 points over its span, and a point with no sample is null, not zero", () => { /* ... */ });
test("1h and 24h use fine samples, and 7d to 365d use hourly rows weighted by sample count", () => {
  /* two hourly rows: avg 10 over 240 samples and avg 40 over 60 samples in one point -> 16 */
});
test("tokens per second is completion tokens over decode time, from ok requests with a first token", () => {
  /* 200 tokens, busy 5000 ms, ttft 1000 ms -> 50; an error request and one without ttft are left out */
});
test("time to first token is the point's average", () => { /* ... */ });
test("requests and errors are counted per bucket, and errors are listed by code", () => { /* refused requests are not counted */ });
test("outages that overlap the window are listed, an open one with no end", () => { /* ... */ });
test("current is the latest reading with its time, and failing_since is set while reads fail", () => { /* ... */ });
test("Review Focus 2: a service restart inside the window shows as null points and a service outage", () => { /* ... */ });
test("requests_kept_days is the request retention setting, and request points before it are null, not zero", () => { /* 365d window */ });
test("a row at exactly the window's end is left out, and the last point holds rows just before it", () => { /* ... */ });

// service/test/http/admin-stats.test.ts (extended)
test("GET /api/admin/hardware answers each window and refuses another value", async () => { /* window=2h -> 400 */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats/hardware.test.ts service/test/http/admin-stats.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** `hardwareStats` with the series of the Design section: one grouped `SELECT` per source with `(t - from) / bucket_ms` as the point, the averages and counts filled into arrays of 72.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add hardware statistics for admins`.

### Task 4: The Devices screen and the admin list

**Files:**
- Create: `plugin/src/view/table.ts`, `plugin/src/view/admin-devices.ts`, `plugin/src/tui/admin-list.tsx`, `plugin/src/tui/admin-devices.tsx`
- Modify: `plugin/src/rpc.ts`, `plugin/src/view/width.ts`, `plugin/src/view/admin.ts`, `plugin/src/tui/admin.tsx` (the menu and the Projects screen), `plugin/src/tui/index.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts` (`callOp` passes `details` on), `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/table.test.ts`, `plugin/test/view/admin-devices.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`
- Existing tests that change: `plugin/test/view/admin.test.ts`: `adminMenu` gets its new argument everywhere, also in the width test, and the key line of `projectsView` changes. `plugin/test/tui/setup.test.ts`: in "/admin for an admin opens Projects, where a adds, r renames..." the menu holds `  4  Projects` instead of `> Projects`, because Devices is now the selected first entry. The five tests that open Projects from `/admin` with Enter press `4` instead, which stays right when later tasks add screens. `irl.admin_projects.rename` is pressed with `n`, also in "PA-146: s, a and r open no prompt over another dialog...", and both names change with the key.

**Interfaces:**
- Consumes: `fitLine`, `cutName`, `wrapText`, `formatLocalTime`, `formatDay`, `registerScreen`, `createScope`, `modal`, the dialogs, `forAdmin`, `IrlApi.me`, `refuse` in `setup.ts`, `AdminDevice`, `AdminUser`.
- Produces:
  - The error output of the RPC method `call` gains `details?: Record<string, unknown>`, filled from `IrlApiError.details`, so a screen can read `details.constraint` and `details.reason`. The contract's schema, `CallResult` and `callOp` all change, because the schema allows no other property today.
  - `wrapText(text: string, width: number, indent?: number): string[]` in `plugin/src/view/width.ts`: the function that exists, with a third parameter that indents the lines after the first by `indent` columns. Without it, the result is as today.
  - `ROW_TEXT_WIDTH = 73` in `plugin/src/view/table.ts`.
  - `table(cols: Column[], rows: string[][], width = SCREEN_TEXT_WIDTH): string[]` with `Column = { title: string, width: number | "rest", align?: "left" | "right" }`: a header line, then one line per row, two spaces between columns, cells cut with `…`.
  - `AdminScreenId = "people" | "devices" | "bookings" | "projects" | "usage" | "hardware" | "settings" | "audit" | "system" | "viewers"`, `ADMIN_SCREENS: Array<{ id: AdminScreenId, title: string }>` in the order of the Design section, and `adminMenu(role, registered: ReadonlySet<AdminScreenId>, selected = 0): string[]`, which gives each screen the digit of its place in `ADMIN_SCREENS`, the tenth being `0`, lists the registered ones and marks the selected one with `>`. `createAdminScreens` in `plugin/src/tui/admin.tsx` creates the screens. Tasks 5 to 11 and 15 each add theirs there, so that file is among the files of each. The texts for a staff account and for no account stay as they are. The line `People, devices, bookings, usage, hardware, settings, the audit log and the system screen arrive in a later version.` is removed.
  - Each screen registers as the route `admin_{id}`, as `admin_projects` does, and its key commands are `irl.admin_{id}.{action}`.
  - `AdminListRow<K> = { lines: string[], key: K | null }` in `plugin/src/view/table.ts`: one row of one or more lines, each at most `ROW_TEXT_WIDTH` columns. A row whose `key` is null is a heading that the selection skips.
  - `plugin/src/tui/admin-list.tsx`: `adminListScreen<T, K>(ctx, scope, spec: { name: string, title: string, load(): Promise<{ ok: true, value: T } | { ok: false, message: string }>, view(data: T, selected: K | null): { header: string[], rows: AdminListRow<K>[], detail?: string[] }, actions: ListAction<T, K>[], enter?: { label: string, run(c: ListCtx<T, K>): void | false } }): { open(), account(), refresh(), unregister() }`, with `ListAction<T, K> = { id: string, key: string, label: string, row?: true, run(c: ListCtx<T, K>): void | false }` and `ListCtx<T, K> = { data: T, at: number, selected: K | null, reload(o?: { top?: boolean }): Promise<void>, say(message: string): void }`, where `at` is the account the data was read for. `id` names the command `irl.{name}.{id}`, and `row` marks the actions on the selected row, which Enter's menu lists. `reload({ top: true })` selects the first row of the next read that succeeds, for a key that shows another page. `say` shows a refusal as an error toast. `refresh()` is for a timer: it reads only while the screen is open and no read is unanswered, so a failure is still shown. The file also exports `read(irl, op, input)`, which a screen's `load` uses: it returns what `load` returns and names a service that cannot be reached as the Design section says.
  - The list registers itself with `registerScreen` and follows `createReadScreen`: it drops a reply that arrives after the account changed, and `account()` drops the data and reads again. It differs in three ways, which is why it is not the same function: it keeps the last data when a load fails (PA-223), it selects by key, compared by value, and it drops an older reply that arrives after a newer one. The data, the selected key and the message of a failed load live in signals that the render and the key layer share. The selection stays on the same row after a reload, and at the same place when that row is gone. The header, the detail lines, the message and the key line built from `actions` stay on screen while the rows scroll between them, with `> ` before the selected row's first line and two spaces before every other line. The selected row is scrolled into view whenever another row is selected, its place or its lines change or the area's size changes, with the headings directly above it when they fit. A view without rows scrolls whole. The key layer handles the keys of the Design section's first table, and Page Up and Page Down move the selection by 10 rows. Enter runs `enter` when given, and opens the action menu otherwise. Every Phase 4 screen uses it. An action that does not apply returns false, so its key passes on, and dialogs open through `scope.dialog` and only when `modal(ctx)` is false.
  - `devicesAdminView(list: AdminDevice[], o: { currentDeviceId: number | null, filterUserId: number | null, now: number, tz: string | null }): { header: string[], rows: AdminListRow<number>[] }`, keyed by device id, with `now` from `AdminDeviceListResponse.now`, the service's time of that read. `currentDeviceId` is null when the client is too old for the service to name it, which the header says. `tz` is null without a status, and the header then says `Times are in UTC.`
  - `removeDeviceConfirm(d: AdminDevice, isCurrent: boolean | null): string`: for another device, `Remove {device} of {person}? It stops working at once, and {person} must enroll it again to use it.` For the current one, `This is the device you are using. Removing it signs you out here, and you must enroll it again.` With null, for an own device of the admin when the current one is unknown, the first text ends with `It may be the device you are using.`
  - `IrlApi`: `adminUsers()`, `adminDevices()`, `adminRemoveDevice(id: number)`.
  - RPC operations: `admin_users`, `admin_devices` (output `{ devices: AdminDevice[], current_device_id: number | null }`, null when `GET /api/client/me` refuses the client as too old), `admin_remove_device` (output `{ signed_out: boolean }`: when the removed device is the current one, the server part awaits `account.refused("account_disabled")`, whose check of the stored key signs the client out, and has the hold check too, as `refuse` does, so `ClientState.service` becomes `signed_out`).
  - The Projects screen stays on `createReadScreen`, renames with `n` and refreshes with `r` (PA-217), and its key line says so.
  - `forAdmin` stays as it is and wraps every `admin_*` operation (PA-242).

The Devices screen lists every device with its person, platform, last use and enrollment, `this device` on the current one, and `limited until {time}` under first-day limits (section 5.6). `f` opens a select dialog of people, with `Everyone` first.

- [x] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/table.test.ts
test("a table never exceeds its width and cuts cells with an ellipsis", () => { /* ... */ });
test("right-aligned columns line up", () => { /* ... */ });
test("wrapText with an indent indents the following lines, and without one is unchanged", () => { /* ... */ });

// plugin/test/view/admin-devices.test.ts
test("every device shows its person, platform, last use and enrollment in lab time", () => { /* ... */ });
test("this device and first-day limits are written in words", () => { /* ... */ });
test("the person filter shows only that person's devices and says whose they are", () => { /* ... */ });
test("no devices line is wider than 75 columns with an 80-character device name and person name", () => { /* ... */ });
test("removing the device in use says that it signs you out", () => { /* removeDeviceConfirm(d, true) */ });

// plugin/test/view/admin.test.ts (changed)
test("the admin menu lists the registered screens in section 10.2's order with their numbers", () => {
  /* registered {devices, projects} -> "> 2  Devices" and "  4  Projects", and no "later version" line */
});
test("PA-217: the Projects key line renames with n and refreshes with r", () => { /* ... */ });
test("the tenth screen opens with 0, and System keeps 9", () => { /* ... */ });

// plugin/test/tui/setup.test.ts (extended)
test("an admin list keeps its data and selection when a refresh fails, and drops both when the account changes", async () => { /* ... */ });
// Phase 3's "/admin for a staff account explains and calls no admin route" stays as it is, and gains each new operation.

// plugin/test/server/admin-ops.test.ts (pluginService and pluginWindow, with an admin whose device seedDevice enrolls with a code)
test("admin_devices names the current device, and admin_remove_device removes any device", async () => { /* ... */ });
test("a refused operation carries the service's code, message and details", async () => {
  /* an operation whose IrlApi call throws IrlApiError with details { reason: "x" } -> { ok: false, code, message, details: { reason: "x" } } */
});
test("Review Focus 5: removing the device in use signs this client out", async () => {
  /* admin_remove_device(current) -> { signed_out: true }, snapshot().service === "signed_out", no stored key */
});
```

Replace Phase 3's test "the admin menu lists only the screens that exist" with the first `admin.test.ts` test above.

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/table.test.ts plugin/test/view/admin-devices.test.ts plugin/test/view/admin.test.ts plugin/test/server/admin-ops.test.ts plugin/test/tui/setup.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the view functions, the operations, then `adminListScreen` and the Devices screen as thin layers over them. Register the screen as `admin_devices` and its menu entry.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun test plugin` and `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Devices screen and the shared admin list`.

### Task 5: The Audit log screen

**Files:**
- Create: `plugin/src/view/audit.ts`, `plugin/src/tui/admin-audit.tsx`, `service/test/http/admin-audit.test.ts`, `plugin/test/view/audit.test.ts`
- Modify: `shared/src/api/admin.ts`, `service/src/records/audit.ts`, `service/src/records/security-events.ts`, `service/src/http/routes/admin.ts`, `plugin/src/view/admin.ts`, `plugin/src/tui/admin.tsx`, `plugin/src/tui/admin-devices.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/records/audit.test.ts`, `service/test/http/admin-audit.test.ts`, `plugin/test/view/audit.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`

**Interfaces:**
- Consumes: `AuditEntry`, `AuditVerifyResponse`, `AdminUser`, `adminListScreen`, `AdminListRow`, `wrapText`.
- Produces:
  - In `shared/src/api/admin.ts`: `AUDIT_ACTIONS` (every action of the service's `AuditAction`, Phase 3's three included) `as const` and `AuditAction = (typeof AUDIT_ACTIONS)[number]`, and `SECURITY_EVENT_TYPES = ["enroll_no_match", "enroll_bad_code", "enroll_code_missing", "enroll_rate_limited"] as const` and `SecurityEventType`. The service imports both types from `@irl/shared` and keeps exporting them under the same names, so the typecheck ties every `appendAudit` call to the shared list.
  - `AuditListQuery` gains `before_id: z.coerce.number().int().min(1).optional()`, `order: z.enum(["asc", "desc"]).default("asc")`, `action: z.string().regex(/^[a-z_]+\.([a-z_]+)?$/).optional()` and `user_id: z.coerce.number().int().min(1).optional()`. `after_id` with `desc`, or `before_id` with `asc`, is `invalid_request`.
  - `AuditListResponse` gains `next_before_id: z.number().nullable()`. With `asc`, `next_after_id` is as today and `next_before_id` is null. With `desc`, the reverse.
  - `listAudit(db, opts: { afterId?: number, beforeId?: number, order?: "asc" | "desc", action?: string, userId?: number, limit: number }): AuditRow[]`. An `action` ending in `.` matches that group's prefix, and any other matches exactly. `userId` matches `actor_user_id`, a `user` target with that id, and `user_id`, `owner_user_id` or `holder_user_id` in the details, read with `CASE WHEN json_valid(details) THEN json_extract(details, '$.user_id') END`, so a planted row that is not JSON matches nothing and crashes nothing.
  - `AUDIT_GROUPS: Array<{ label: string, prefix: string }>`: `People and roles` (`user.`), `Devices` (`device.`), `One-time codes` (`code.`), `Code requirement` (`require_code.`), `Profiles` (`profile.`), `Projects` (`project.`), `Bookings` (`booking.`), `Turns` (`turn.`), `Maintenance` (`maintenance.`), `Settings` (`setting.`), `Setup` (`setup.`), `Audit log` (`audit.`).
  - `auditSentence(e: AuditEntry, names: ReadonlyMap<number, string>, labels: ReadonlyMap<string, string>, tz: string): string`, from `AUDIT_SENTENCES: Record<AuditAction, ...>`. Names are resolved at view time. A `setting.changed` entry names the setting by its label from `labels`, built from the settings catalog, or by its key when the label is unknown. An account with no known name reads `account {id}`. The setup tool reads `The setup tool`, and the service itself `The service`. An action this client does not know reads `{action}` followed by its details as `key value` pairs.
  - `auditView(o: { entries: AuditEntry[], names, labels, tz: string | null, chain: AuditVerifyResponse | null, group: string | null, person: string | null, more: boolean }): { header: string[], rows: AdminListRow<number>[] }`, keyed by entry id. Each row's lines are `{date} {time}  {sentence}`, wrapped at `ROW_TEXT_WIDTH` by `wrapText` with an indent under the sentence.
  - The chain line: `Audit log: intact, {n} entries checked.` or `Audit log: broken at entry {id}. Entries were changed or removed outside the service.`
  - `IrlApi`: `adminAudit(q)`, `adminVerifyAudit()`. RPC operations `admin_audit` (the person filtered by is the input `id`, because `user_id` names the signed-in account; output the `AuditListResponse` plus `labels: Record<string, string>`, empty until Task 8 fills it from the settings catalog) and `admin_verify_audit`.
  - `accountNames(people: Iterable<readonly [number, string]>, max?: number): Map<number, string>` in `plugin/src/view/admin.ts`, for this screen and the Devices filter: a name that several accounts share, and `Removed account` always, carries the account id, as in `Person B (account 12)`.
  - A planted row cannot hide the log: details with a nested value read as broken, and an unusable time reads as 1970.

The screen shows 50 entries per page, newest first. `]` loads the next older page with `before_id`, and `[` goes back, both with `reload({ top: true })`. `f` opens a select of `Everything` and `AUDIT_GROUPS`, `u` a select of people, `c` clears both. The verify call runs when the screen opens and on `r`, and again for a page asked for before it answered. The newest result is shown even when the page cannot be read. The screen also reads the people list for names.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/records/audit.test.ts (extended)
test("listAudit pages newest first with beforeId", () => { /* ... */ });
test("an action filter matches an exact action or a group ending in a dot", () => { /* "user." matches user.created and user.disabled, not require_code.changed */ });
test("a person filter finds the person as actor, as target, and in user_id, owner_user_id and holder_user_id details", () => { /* ... */ });
test("a person filter skips a planted row whose details are not JSON", () => { /* insert with the update trigger untouched -> no throw */ });

// service/test/http/admin-audit.test.ts
test("order=desc pages newest first with before_id and next_before_id", async () => { /* ... */ });
test("after_id with desc, or before_id with asc, is invalid_request", async () => { /* ... */ });
test("the default order and next_after_id are unchanged", async () => { /* the Phase 1 test's query gives the same answer */ });

// plugin/test/view/audit.test.ts
test("every audit action has a sentence in words, with names resolved at view time", () => {
  /* one entry per AUDIT_ACTIONS member, setting.changed on booking.daily_cap_minutes with its label given -> no sentence
     contains an underscore or a raw action name */
});
test("an action this client does not know still shows, by its name and details", () => { /* ... */ });
test("an entry for an account with no known name reads as account and its id", () => { /* ... */ });
test("the chain status is written in words, intact or broken at an entry", () => { /* ... */ });
test("10.2: device enrollments appear with admin actions in one list", () => { /* ... */ });
test("no audit line is wider than 75 columns, and a long sentence wraps with an indent", () => { /* 80-character names */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_audit passes the order, cursor and filters through", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/records/audit.test.ts service/test/http/admin-audit.test.ts plugin/test/view/audit.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement.** Move the two type lists to `shared`, extend `listAudit` and the route, then the view, the operations and the screen, registered as `admin_audit`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun test service/test/http service/test/records` and `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin Audit log screen with newest-first paging and filters`.

### Task 6: The People screen

**Files:**
- Create: `plugin/src/view/people.ts`, `plugin/src/tui/admin-people.tsx`, `plugin/src/tui/admin-profile.tsx`, `plugin/src/tui/text-editor.tsx` (the text area that is inside `plugin/src/tui/profile.tsx`)
- Modify: `plugin/src/tui/profile.tsx` (only to use the moved text area), `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/people.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `AdminUser`, `AdminDevice`, `CodeResponse`, `ProfileResponse`, `adminListScreen`, the full-screen text area of PA-97.
- Produces:
  - `peopleView(users: AdminUser[], devices: AdminDevice[], o: { selfUserId: number | null, tz: string | null }): { header: string[], rows: AdminListRow<number>[], detail(id: number): string[] }`, keyed by user id. Columns: name, role, status, devices, last used (the newest `last_used_at` of the person's devices, or `never`), and whether a one-time code is needed to enroll (`yes` or `no`). Active people come first by name, then disabled people by the day they were disabled, newest first (PA-220). The admin's own row ends with `(you)`. The detail lines give the day the person was added and, for a disabled person, the day they were disabled.
  - Copy, each a function returning the dialog text:
    - `disableConfirm(name)`: `Disable {name}? This cannot be undone. Their devices, their profile and their stored student ID are deleted, and their future bookings are cancelled. Their records stay for the retention periods. To give them access again, add them as a new person.` The dialog's buttons are `Keep {name}` (selected first) and `Disable {name}`.
    - `roleConfirm(name, to: "admin" | "staff")`: to admin, `Make {name} an admin? Their devices are removed and their unused codes are cancelled. They enroll again with a one-time code.` To staff, `Make {name} staff? They keep their devices and lose the admin screens.`
    - `codeShown(name, code, expiresAt, tz)`: `One-time code for {name}: {code}. It works once, until {time}. Give it to them in person.`
    - `afterAddPrompt(user: AdminUser): string | null`: for an admin, `Issue a one-time code for {name} now? An admin's devices must be enrolled with one.` For staff, null (PA-219).
    - `adminProfileNote(name)`: `{name} is asked to accept your change before their agent uses it.`
  - `IrlApi`: `adminCreateUser(body)`, `adminUpdateUser(id, body)`, `adminDisableUser(id)`, `adminIssueCode(id)`, `adminProfile(id)`, `adminPutProfile(id, body, baseDigest)`.
  - RPC operations: `admin_create_user` (input `{ display_name, student_id, role }`), `admin_update_user`, `admin_disable_user`, `admin_issue_code`, `admin_profile`, `admin_put_profile` (input `{ user_id, id, body, base_digest }`, where `user_id` is the admin and `id` the person).
  - `createTextEditor(ctx, ask)` in `plugin/src/tui/text-editor.tsx`, a factory, because the draft outlives the route and Ctrl+S and Escape belong to the screen's key layer. `ask` shows the question before discarding. It returns `editing`, `open(edit)`, `changed`, `drop`, `save`, `escape` and `render`. An edit is `{ title: string, note?: string, body: string, onSave(body: string): Promise<string | null>, onClose(): void }`, where `onSave` returns an error message, or null, which closes the editor, and `onClose` runs when the editor is left without a save. `adminListScreen` takes it as the optional `editor`, drawn in place of the list. `/profile` keeps its behaviour and its Phase 3 tests pass unchanged: the focus one millisecond after the screen draws, Enter as a new line, the draft kept through `onContentChange`, the blur when a dialog opens, Ctrl+S, and the question before discarding.

Keys of the People screen are in the Design section. `a` asks for the display name, the student ID and the role in three dialogs, then sends one request, then shows `afterAddPrompt`. `p` calls `open(person)` of the screen in `plugin/src/tui/admin-profile.tsx`, with the person's id and name, which opens `admin_profile`, reads the profile, shows the profile read-only until `e`, which opens the text area with `adminProfileNote` and saves with the shown digest as `base_digest`. A refused save shows the service's message, and the text area keeps the admin's text until the admin leaves it. `n` renames with a prompt prefilled with the current name.

- [x] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/people.test.ts
test("people show role, status, devices, last use and the code requirement in words", () => { /* ... */ });
test("disabled people come last, newest first, and say disabled", () => { /* ... */ });
test("the admin's own row says you", () => { /* ... */ });
test("disabling states every consequence of section 5.7 and that it cannot be undone", () => { /* ... */ });
test("promotion to admin states that the devices and unused codes are removed (5.4)", () => { /* ... */ });
test("adding an admin is followed by the offer of a one-time code, and adding staff is not", () => { /* ... */ });
test("no people line is wider than 75 columns with an 80-character name", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("PA-219: adding a person sends the student ID once, and it appears in no state, event, storage or console output", async () => {
  /* admin_create_user with student_id "0000001" -> JSON of snapshot(), every emitted event, the storage and a spy on console lack it */
});
test("a code is returned once, with its expiry, and kept nowhere", async () => { /* not in snapshot() or storage */ });
test("admin_update_user renames a person and changes a role", async () => { /* ... */ });
test("Review Focus 5: demoting oneself or one of the last two admins shows the service's refusal", async () => {
  /* { ok: false, code: "admin_minimum", message: the service's message } */
});
test("Review Focus 3: an admin's save over a newer profile is refused with profile_changed", async () => {
  /* read A's profile, A saves from their device, admin_put_profile with the old digest -> invalid_state, profile unchanged */
});
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/people.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the view, the copy and the operations, then move the text area, then the People and profile screens, registered as `admin_people` and `admin_profile`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun test plugin` and `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin People screen with profile editing`.

### Task 7: The Bookings screen

**Files:**
- Create: `plugin/src/view/admin-bookings.ts`, `plugin/src/tui/admin-bookings.tsx`, `plugin/src/tui/admin-actions.ts` (what the actions of an admin list share, moved from `admin-people.tsx`)
- Modify: `shared/src/api/admin.ts`, `service/src/http/routes/admin-sharing.ts`, `plugin/src/tui/admin.tsx`, `plugin/src/tui/admin-people.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/http/admin-sharing.test.ts`, `plugin/test/view/admin-bookings.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`

**Interfaces:**
- Consumes: `ctx.turns.current()`, `AdminBooking` (with Phase 3's `project`), `MaintenanceResponse`, `CreateBlockResponse`, `ClientState.status`, `adminListScreen`.
- Produces:
  - `AdminCurrentTurnResponse = z.object({ turn: z.object({ id: z.number().int(), holder_user_id: z.number().int(), holder_display_name: z.string(), kind: z.enum(["walk_up", "booked"]), started_at: iso }).nullable(), now: iso, time_zone: z.string() })` and `GET /api/admin/turn`, which applies the transitions already due first. The screen takes its days, its time zone and the choices of a block from `now` and `time_zone`, because a status can be days old on an idle lab, and a client below the minimum version can have none.
  - `adminBookingsView(o: { bookings: AdminBooking[], maintenance: MaintenanceResponse, status: StatusResponse | null, turn?: AdminCurrentTurnResponse["turn"], from: number, to: number, tz: string, now: number }): { header: string[], rows: AdminListRow<{ kind: "booking" | "block", id: number }>[] }`, with `now` the later of the turn response's and `status.now`. The names are those of `accountNames`, so two people with one name are told apart. The now line takes its name from `turn`, or from the booking, when that is the one the status means. The header has a now line (`Now: free.`, `Now: in use by {name}, {walk-up or booked} turn since {time}.`, `Now: reserved for {name} until {time}.`, `Now: offered to {name}, who is next in line.`, `Now: changing hands.`, `Now: in maintenance.` or `Now: in maintenance until {time}.`, from `status.machine`, or `Now: not known.` without a status), a maintenance line (`Maintenance mode: off.` or `Maintenance mode: on. No turns start, and bookings are cancelled as they start.`), and the window (`Bookings from {day} to {day}`, with days as `2026-12-13`). A time that the lab's clock shows twice in a night names its zone (`1:30 AM CDT`), here, in the choices and in the questions. Each booking takes two lines, the state and the project on the second. The rows are the bookings in the window by start, with day, start and end, owner, project, and state in words, from `state` and `end_reason`: `scheduled`, `under way`, `completed`, `released early` (`early_end`), `released for quiet` (`booked_quiet`, `booked_quiet_final`), `ended by an admin` (`admin_ended`), `no-show`, `cancelled by the owner`, `cancelled by an admin`, `cancelled for maintenance`, `cancelled when the account was disabled` (`account_disabled`), and the state alone for any other reason, then a `Maintenance blocks` heading row (key null) and the blocks not yet over, with `removed` for a removed one.
  - `CreateBlockRequest.start_at` also accepts `"now"`, which the service reads as its own current minute, so neither a confirmation that crosses a minute nor a laptop clock behind the workstation's makes the block start in the past.
  - `blockChoices(now: number, tz: string): { days: Array<{ label: string, day: string }>, starts(day: string): Array<{ label: string, at: number | "now" }>, ends(startAt: number | "now"): Array<{ label: string, at: number }> }`: days are today and the next 13 lab-local days. Starts are, for today, `Now` and then every later quarter hour of the day, and for another day every quarter hour of it. Ends are every quarter hour after the start, up to 24 hours after it, with `Now` read as the current minute. `now` is the turn response's, read when `b` is pressed.
  - `overlapping(bookings: AdminBooking[], startAt: number, endAt: number): AdminBooking[]`: the scheduled or active bookings that overlap, for the preview only. The service decides what is cancelled.
  - Copy: `cancelConfirm(b, tz)` (`Cancel {owner}'s booking on {day}, {start} to {end}? They are told in the client, and the unused time is credited back.` and, for one under way, `Their turn ends after the handover grace.`), `endTurnConfirm(t, tz, now)` (`End {name}'s {walk-up or booked} turn, held since {time}? They are told in the client, and the machine passes on after the handover grace.` and, for a booked turn, `The rest of their booking is freed.`), `maintenanceConfirm(on)` (on: `Turn maintenance mode on? The current turn ends after the handover grace. A booking under way, or one that starts while the mode is on, is cancelled and its unused time is credited back. Turning it off later restores nothing.` Off: `Turn maintenance mode off? Turns and bookings start again as usual.`), `blockConfirm(startAt, endAt, overlaps, tz)` (`Block out {day} {start} to {end}?`, then `No bookings overlap it.` or `{n} bookings overlap it and will be cancelled:` with the first five bookings and `and {n} more.`, then, if there are any, `Removing the block later does not restore them.`, and last `A turn under way when it starts ends after the handover grace.` or, when one of the bookings is under way, `The booking under way is cancelled as soon as the block is added, and its turn ends after the handover grace.` It returns the lines. With `startAt` as `"now"` the first one is `Block out now to {day}, {end}?`), `removeBlockConfirm(block, tz)`, and `blockCreatedToast(n)` (`Maintenance block added. {n} bookings were cancelled.`).
  - `IrlApi`: `adminBookings(from, to)`, `adminCancelBooking(id)`, `adminCurrentTurn()`, `adminEndTurn(turnId)`, `adminMaintenance()`, `adminSetMaintenanceMode(on)`, `adminAddBlock(startAt, endAt)`, `adminRemoveBlock(id)`. RPC operations with the same names in snake case and the prefix `admin_`. `admin_add_block` takes `start_at` as an ISO time or `"now"`, and passes it on unchanged.

The window starts at yesterday's lab-local midnight and spans 9 days. `[` and `]` move it by 7 days, with `reload({ top: true })`. `e` first reads `admin_current_turn`. With no turn it says `No one holds the machine.` Otherwise it confirms with the holder that read returned, and ends that turn id, so a turn that changed hands meanwhile is refused by the service, whose message the screen shows. `b` asks for the day, the start and the end, with select dialogs from `blockChoices`, then confirms with the preview. `x` cancels the selected booking or removes the selected block. Before it asks about a booking it reads that booking again, because one that started or was extended since the list was read is not refused. One that is over, or a block already removed, is said so and sends nothing.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/http/admin-sharing.test.ts (extended)
test("GET /api/admin/turn returns the current turn with its holder's name, or null", async () => { /* ... */ });
test("a block with start_at now starts at the service's current minute", async () => { /* ... */ });

// plugin/test/view/admin-bookings.test.ts
test("bookings show day, time, owner, project and state in words, in lab time", () => { /* ... */ });
test("the now line names the holder and the kind of turn, or says the machine is free", () => { /* ... */ });
test("maintenance mode and blocks are written in words", () => { /* ... */ });
test("block choices start with Now today and step by a quarter hour in lab time", () => { /* ... */ });
test("the block preview lists the bookings a block would cancel", () => { /* ... */ });
test("every confirmation states its consequence", () => { /* cancel, end turn, maintenance on and off, block, remove block */ });
test("times follow the lab time zone, not the laptop's", () => { /* process.env.TZ = "Asia/Tokyo" for the test */ });
test("no bookings line is wider than 75 columns with an 80-character name and project", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("Review Focus 3: ending a turn that changed hands shows the service's refusal", async () => {
  /* read the turn, the holder releases, another person starts, admin_end_turn(old id) -> invalid_state turn_not_current */
});
test("Review Focus 3: cancelling a booking that already ended shows the service's refusal", async () => { /* ... */ });
test("a block reports how many bookings it cancelled", async () => { /* ... */ });
test("a block starting Now uses the service's current minute", async () => { /* clock advanced a minute after the choice -> accepted, starts at the new minute */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/http/admin-sharing.test.ts plugin/test/view/admin-bookings.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the route, then the view, the copy and the operations, then the screen, registered as `admin_bookings`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin Bookings screen and the current turn route`.

### Task 8: The Settings screen

**Files:**
- Create: `service/src/settings-info.ts`, `plugin/src/view/settings.ts`, `plugin/src/tui/admin-settings.tsx`
- Modify: `shared/src/api/admin.ts`, `service/src/settings.ts`, `service/src/http/routes/admin.ts`, `plugin/src/tui/admin.tsx`, `plugin/src/tui/admin-list.tsx` (which also returns `isOpen`), `plugin/src/tui/text-editor.tsx` (the profile's length limit moves to its two callers), `plugin/src/tui/profile.tsx`, `plugin/src/tui/admin-profile.tsx`, `plugin/src/view/profile.ts`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts` (also `admin_audit`'s labels), `plugin/src/rpc-ops.ts`
- Test: `service/test/http/admin-settings.test.ts`, `plugin/test/view/settings.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`

**Interfaces:**
- Consumes: `SETTINGS`, `SettingKey`, `z.toJSONSchema`, the constraint ids of `service/src/scheduler/setting-constraints.ts`, the text area.
- Produces:
  - `SETTING_GROUPS = ["Booking", "Walk-up and queue", "Enrollment", "Requests", "Client", "Notice", "Retention", "Machine"] as const` (Task 13 adds "Dashboard") and `SETTING_INFO: Record<SettingKey, { group: SettingGroup, label: string, unit: "minutes" | "seconds" | "days" | "bytes" | "attempts" | "version" | "text" | null }>` in `service/src/settings-info.ts`. Groups by key prefix: `booking.` Booking, `walk_up.`, `queue.` and `turn.` Walk-up and queue, `enroll.` Enrollment, `gateway.` Requests, `client.` Client, `notice.` Notice, `retention.` Retention, `machine.` Machine. A label is a sentence-case phrase of at most 40 characters that says what the value controls, for example `Daily booking cap`, `Time to start a booking`, `Request records kept`. The `Record` type makes a setting without an entry a type error.
  - `SettingInfo = z.object({ key: z.string(), group: z.string(), label: z.string(), unit: z.string().nullable(), value: z.unknown(), default: z.unknown(), schema: z.record(z.string(), z.unknown()) })`. `SettingsResponse` gains `catalog: z.array(SettingInfo)`, in group order and then registry order. `schema` is `z.toJSONSchema` of the key's schema. `settings` stays as it is. `GET /api/admin/settings` and `PUT /api/admin/settings/:key` both answer the whole `SettingsResponse` from one helper, checked with `satisfies SettingsResponse`, because the plugin validates every reply.
  - `formatSettingValue(s: SettingInfo): string`: `300 minutes`, `5 and 1 minutes`, `none` for null, `16,777,216 bytes (16 MiB)`, a text's length and its first line (`1,240 characters: IRL Agent records...`), in that order so that a cut keeps the length, and `1 (fixed)` for a constant.
  - `allowedRange(s: SettingInfo): string | null` from the schema: `From 15 to 1,440 minutes.`, `Up to 3 values, each from 1 to 60 minutes. Write the largest first.` (the second sentence is the schema's `description`, because JSON Schema cannot hold the order), `Fixed at 1.`, `A version such as 0.3.0, or empty for none.`, `Up to 4,000 characters.`
  - `parseSettingInput(s: SettingInfo, text: string): { ok: true, value: unknown } | { ok: false, message: string }`: format only (digits with optional commas, a comma-separated list, a version or empty). A text must not be blank. Ranges and constraints are the service's. `settingInput(s): string` is the value as it is prefilled, which `parseSettingInput` reads back unchanged.
  - `confirmFor(s: SettingInfo, value: unknown, ownVersion: string): string | null`: lowering a `retention.` value gives, with the label in lower case and without its `kept`, `Keep {label} for {new} days instead of {old}? Older records are deleted at the next daily clean-up and cannot be recovered.` Raising `client.min_version` gives `Require client version {v} or newer? Older clients stop working until they are updated.`, followed by `This client is version {own}. It loses the model and its status, but the admin screens keep working, so you can lower the minimum again here.` when the new minimum is above `ownVersion`. Replacing a written text with its default gives `Replace this text with the default? The service keeps no copy of the text it has now.` Otherwise null.
  - `CONSTRAINT_TEXT: Record<string, string>`: `still_there_lead_before_quiet_release` `The still-there card must come before the quiet release. Make its lead time shorter than the quiet release time.`, `quiet_release_within_hold` `The quiet release time cannot be longer than the quiet hold time. Change the other value first.`, `handover_grace_within_no_show` `The handover grace must be shorter than the no-show time.`, `step_divides_day` `The booking step must divide a day evenly, for example 5, 10, 15, 30 or 60 minutes.`, `step_divides_cap` `The daily cap must be a whole number of booking steps.` An unknown id shows the service's message. `refusalText(s, refusal)` picks the sentence, and adds the allowed range when the service refused the value itself.
  - `settingsView(catalog: SettingInfo[], selectedKey: string | null): { header: string[], rows: AdminListRow<string>[], detail: string[] }`, keyed by setting key: a group heading row (key null), then one row per setting with its label, its value and `(default)` when it equals the default. The detail lines of the selected row give the key, the allowed range and the default.
  - `IrlApi`: `adminSettings()`, `adminSetSetting(key, value)`. RPC operations `admin_settings` (output the `SettingsResponse` plus `client_version`, the server part's own version from its `client_version` option) and `admin_set_setting`.

On this screen the list's `enter`, with the label `edit`, edits the selected setting instead of opening an action menu: a prompt prefilled with the current value, or the text area for a `text` setting. `d` sends the default after the same confirmation rules. Each change first reads the settings again, so the question is about the value as it is now, and a value that is already set sends nothing. A refused value or a wrong format is an error toast, and the prompt opens again with what was typed and the reason, unless the admin has left the screen or another dialog is open. A value left as it was sends nothing. The text area keeps a refused text. A text that another admin changed since it was opened is refused once with `Another admin changed this text since you opened it. Save again to replace it with yours, or press Escape to leave yours and see it.`, and the next save replaces it. The text area's discard question reads `Your changes are not saved.` for a setting and a profile alike (changes PA-114). `machine.capacity` is edited like any number, and the service refuses another value.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/http/admin-settings.test.ts
test("the catalog lists every setting once, in group order, with label, unit, value, default and JSON Schema", async () => {
  /* catalog keys equal Object.keys(SETTINGS) as a set; booking.daily_cap_minutes schema has minimum 15 and maximum 1440 */
});
test("every label is at most 40 characters and names no key", async () => { /* ... */ });
test("the settings map is unchanged for older clients", async () => { /* ... */ });
test("PUT /api/admin/settings/:key answers the whole SettingsResponse, catalog included", async () => { /* ... */ });

// plugin/test/view/settings.test.ts
test("values are written with their units, and a default is marked", () => { /* ... */ });
test("the allowed range comes from the schema", () => { /* "From 15 to 1,440 minutes." */ });
test("each constraint id has a sentence, and an unknown one falls back to the service's message", () => { /* ... */ });
test("lowering a retention period asks first and says older records are deleted at the next clean-up", () => { /* ... */ });
test("raising the minimum client version asks first, and lowering it does not", () => { /* ... */ });
test("Review Focus 5: a minimum above this client's own version says the admin screens keep working", () => { /* ... */ });
test("input is checked for format only, and a value out of range goes to the service", () => { /* "99999" parses for a 1 to 1,440 setting */ });
test("no settings line is wider than 75 columns", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_set_setting returns the service's constraint refusal with its id", async () => { /* ... */ });
test("a successful admin_set_setting returns the updated catalog", async () => { /* validates against SettingsResponse */ });
test("Review Focus 5: an admin whose client fell below the minimum can lower it again", async () => {
  /* admin_set_setting client.min_version above the client's version -> service client_too_old for /api/client,
     then admin_set_setting client.min_version null -> ok */
});
test("admin_audit returns setting labels from the catalog", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/http/admin-settings.test.ts plugin/test/view/settings.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** `SETTING_INFO` and the catalog, then the view and the operations, then the screen, registered as `admin_settings`. `admin_audit` fills `labels` from the catalog, and leaves them empty when the catalog cannot be read. After a change is accepted while this client is `client_too_old`, `admin_set_setting` checks the key again, so a lowered minimum gives this client the lab back without a restart. Admin operations already work while `service` is `client_too_old`: the service does not check the client version on `/api/admin/*`, and `forAdmin` reads the account, which that state keeps.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin Settings screen and the settings catalog`.

### Task 9: The Usage screen

**Files:**
- Create: `plugin/src/view/chart.ts`, `plugin/src/view/admin-usage.ts`, `plugin/src/tui/admin-usage.tsx`
- Modify: `plugin/src/view/time.ts`, `plugin/src/view/usage.ts` (uses the shared `formatCount` and `plural`), `plugin/src/tui/admin.tsx`, `plugin/src/tui/admin-list.tsx` (`reload({ top: true })` also scrolls a view without rows to its first line), `plugin/src/core/api.ts`, `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/chart.test.ts`, `plugin/test/view/time.test.ts`, `plugin/test/view/admin-usage.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`, `plugin/test/tui/admin-list-frames.test.ts`

**Interfaces:**
- Consumes: `AdminUsageResponse`, `adminListScreen`, `table`, `accountNames`, `labDay`, `formatHours`, `hourLabel`.
- Produces:
  - `sparkline(values: Array<number | null>, max?: number): string`: one character per value from `▁▂▃▄▅▆▇█`, a blank for null. It scales from 0 to `max`, or to the highest value without one. A series of zeros is all `▁`.
  - `hourChart(heldMs: number[]): string[]`: a 48-column sparkline, two columns per hour, and an axis line `12 AM`, `6 AM`, `12 PM`, `6 PM` under hours 0, 6, 12 and 18.
  - `formatMonthDay(ms, tz): string` (`Dec 14`) and `formatMonthYear(ms, tz): string` (`Dec 2025`) in `plugin/src/view/time.ts`.
  - `formatCount(n): string` (`8,412`), `formatTokens(n): string` (`950`, `12.4 K`, `2.1 M`), `formatDuration(ms): string` (`3 minutes`, `1 hour 5 minutes`, `less than a minute`), `plural(n, word): string` (`1 turn`) in the same file. Hours use the `formatHours` that exists (`12:30`), and hours of the day use `hourLabel`.
  - `adminUsageView(u: AdminUsageResponse): string[]`, beside Phase 3's `usageView` of `/records`, in this order, with `{h}` as hours:minutes:
    - `Last {n} days ({month day} to {month day}, lab time)`, with `formatMonthDay`, under the title `Usage` that the list screen draws. When the two dates fall in different years, as in a 365-day window, each has its year: `Dec 21, 2025 to Dec 20, 2026`.
    - `Times are hours:minutes.`
    - `Machine held {h}. Turns started: {n} ({w} walk-up, {b} booked).`, since held time also counts a turn that was open when the window began
    - `Booked {h}, used {h} ({p} percent). {n} no-shows. Cancelled bookings are not counted.`, or `No bookings started in these days, not counting cancelled ones.` when nothing was booked
    - `Quiet releases: {n}. Queue waits: {n}, median {d}, longest {d}.`, or `No turn came from the queue.` after the quiet releases, since a person who left the queue is not recorded
    - `Requests {n}, machine time {h}, tokens {t} in and {t} out.`
    - `Busiest hours (time held)`, the hour chart, then `Busiest: {h1} to {h2}, {h} held.` Left out when no time was held.
    - `People`: a table of name, held, turns, booked, used, no-shows, quiet releases and machine time. Here and in the next table, a name wider than its column stands on its own line above its figures.
    - `Projects (machine time, because a turn can serve several)`: a table of project, booked, requests, machine time and tokens, with `No project` last, or `No bookings or requests in these {n} days, not counting cancelled bookings.`
    - With nothing in the window: `No turns, bookings or requests in these {n} days, not counting cancelled bookings.`
  - `IrlApi.adminUsage(days)`, RPC operation `admin_usage`.

`w` moves to the window after the one last asked for (7, 30, 90, 365 days, then 7), with `reload({ top: true })`. The screen opens on 30 days.

- [x] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/chart.test.ts
test("a sparkline has one column per value and a blank for no reading", () => { /* ... */ });
test("values scale to the given range, and a flat series of zeros stays low", () => { /* ... */ });
test("the hour chart labels lab hours and fits 75 columns", () => { /* ... */ });

// plugin/test/view/admin-usage.test.ts
test("10.3: hours held per person and per project, booked against used, no-shows, quiet releases, queue waits and the busiest hours are all shown", () => { /* ... */ });
test("the busiest hour is named in words", () => { /* hours peak at 13 -> "Busiest: 1 PM to 2 PM" */ });
test("projects show machine time, with No project last", () => { /* ... */ });
test("a window with no use says so in words", () => { /* ... */ });
test("the window's dates are written in lab time", () => { /* ... */ });
test("no usage line is wider than 75 columns with 80-character names", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_usage passes the window and validates the answer", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/chart.test.ts plugin/test/view/admin-usage.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the chart helpers, the view and the operation, then the screen, registered as `admin_usage`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Usage screen and the text charts`.

### Task 10: The Hardware screen

**Files:**
- Create: `plugin/src/view/hardware.ts`, `plugin/src/tui/admin-hardware.tsx`
- Modify: `plugin/src/view/chart.ts`, `plugin/src/view/time.ts` (`formatDuration` writes a day or more in days and hours), `plugin/src/tui/admin.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/hardware.test.ts`, `plugin/test/view/chart.test.ts`, `plugin/test/view/time.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`, `plugin/test/tui/admin-list-frames.test.ts`

**Interfaces:**
- Consumes: `AdminHardwareResponse`, `adminListScreen`, `sparkline`, `formatLocalTime`, `formatMonthDay`, `formatMonthYear`, `formatStamp`, `formatDuration`.
- Produces:
  - `timeAxis(from: number, to: number, window: HardwareWindow, tz: string): string` in `chart.ts`, 72 columns wide: the start label at the left and the end label at the right, as in the Design section.
  - `hardwareView(h: AdminHardwareResponse): string[]`, in this order, with every age counted from `h.to`, the service's time, and every time since when written with `formatStamp` (`2026-12-14 9:00 AM`):
    - `Last {window}, to {time} lab time`, so an answer kept after a failed refresh shows how old it is.
    - The current reading: `Now ({age} ago): {gpu}, load {n} percent, video memory {u} of {t} GiB, {c} degrees C, {w} W. System memory {u} of {t} GiB.` With no reading: `No reading from the engine yet.` While reads fail: `No reading from the engine since {time}. It may be down or loading the model.`, then the last reading, if any, as `Last reading ({age} ago): ...`. A figure missing from the reading is left out.
    - `Each column covers {duration}. Blank columns mean no reading. Averages are the mean of the columns.`
    - For each of GPU load, video memory, GPU temperature and GPU power: the caption, the 72-column sparkline of the averages and the time axis. Captions: `GPU load: now {n} percent, average {a}, highest {m}.`, `Video memory: now {u} of {t} GiB, highest {m}.`, `GPU temperature: now {n} degrees C, highest {m}.`, `GPU power: now {n} W, average {a}, highest {m}.` While reads fail, `last` replaces `now`. A window with no reading has the caption `{metric}: no reading in this window.` and no chart.
    - Tokens per second and time to first token, with `latest` in place of `now`, and `by column`, since the service gives one value per column: `Tokens per second, by column: latest {n}, average {a}.`, `Time to first token, by column: latest {s} s, average {a} s, highest {m} s.` Before them, for a window longer than `requests_kept_days`: `Requests and their timings are kept for {n} days. Older columns are blank.`
    - `Requests: {n} in this window, {e} errors. Refused requests are not counted.`, with `in the columns below that are not blank` for a window longer than `requests_kept_days`, the request sparkline, and `Errors: {n} {code in words}, ...` with each code's underscores read as spaces.
    - `Service up since {time}.` (an `Engine up {duration}.` line was dropped after F-2 of the acceptance run, because Basalt's `uptime_s` is not its uptime), and for each outage kind `Model down {n} times in this window, {duration} in total.`, `The model has been down since {time}.` for an open one, or `No outages recorded in this window.`
  - `IrlApi.adminHardware(window)`, RPC operation `admin_hardware`.

`w` moves to the next window (1 hour, 24 hours, 7 days, 30 days, 365 days, then 1 hour). The screen opens on 24 hours, and a timer calls the list's `refresh()` every 15 seconds, which reads only while the screen is open.

- [x] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/hardware.test.ts
test("10.3: GPU load, video memory, temperature, power, tokens per second, time to first token, uptime and errors are each shown", () => { /* ... */ });
test("a text chart's caption gives the latest value, the average and the highest in words", () => { /* ... */ });
test("blank columns are explained once, and a window with no reading says so", () => { /* ... */ });
test("an old reading shows its age, and failing reads say the engine may be down or loading", () => { /* ... */ });
test("a 365-day window says how long request timings are kept", () => { /* ... */ });
test("no hardware line is wider than 75 columns", () => { /* ... */ });

// plugin/test/view/chart.test.ts (extended)
test("Review Focus 4: the time axis follows lab time across the 2026-11-01 change", () => {
  /* 24h window ending 2026-11-01T18:00Z -> "1:00 PM" at the left (CDT) and "12:00 PM" at the right (CST) */
});
test("each window's axis uses times, month and day, or month and year", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_hardware passes the window and validates the answer", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/hardware.test.ts plugin/test/view/chart.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the axis, the view and the operation, then the screen, registered as `admin_hardware`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Hardware screen`.

### Task 11: The System screen

**Files:**
- Create: `service/src/stats/system.ts`, `plugin/src/view/system.ts`, `plugin/src/tui/admin-system.tsx`
- Modify: `shared/src/api/admin-stats.ts`, `service/src/http/routes/admin-stats.ts`, `plugin/src/view/hardware.ts` (the failing line is shared), `plugin/src/view/audit.ts` (the date column is shared), `plugin/src/tui/admin.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/stats/system.test.ts`, `plugin/test/view/system.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`

**Interfaces:**
- Consumes: `telemetryOf(ctx)`, `sharingOf(ctx).model.available()`, the maintenance switch, the open model outage, `countSecurityEvents`, the version in `service/package.json`, `PRAGMA user_version`, `PRAGMA page_count` and `PRAGMA page_size`, `Bun.version`, `node:fs` `statfsSync`, `SECURITY_EVENT_TYPES`.
- Produces:
  - `DISK_WARN_USED_PCT = 80`.
  - `AdminSystemResponse = z.object({ now: iso, time_zone: z.string(), versions: z.object({ service: z.string(), schema: z.number(), bun: z.string(), engine: z.string().nullable(), engine_from_last_reading: z.boolean().default(false), model: z.string(), upstream_model: z.string(), client_min: z.string().nullable(), client_recommended: z.string().nullable() }), health: z.object({ service_started_at: iso, model_available: z.boolean(), model_down_since: iso.nullable(), maintenance: z.boolean(), engine_read_at: iso.nullable(), engine_failing_since: iso.nullable() }), disk: z.object({ free_bytes: z.number(), total_bytes: z.number(), used_pct: z.number(), warn: z.boolean() }).nullable(), database_bytes: z.number(), certificate: z.object({ state: z.literal("not_set_up") }), backup: z.object({ state: z.literal("not_set_up") }), security_events: z.object({ last_24h: z.number(), last_30d: z.number() }) })`.
  - `systemSummary(ctx: ServiceContext, o?: { statfs?: (path: string) => { bavail: number, bsize: number, blocks: number } }): AdminSystemResponse` and `GET /api/admin/system`. `disk` is null when `statfs` of `config.data_dir` throws or reports no size. `used_pct` is cut to a whole number, not rounded, so the number shown and the warning agree. `warn` is `used_pct >= DISK_WARN_USED_PCT`. `database_bytes` is page count times page size.
  - `SECURITY_EVENT_TEXT: Record<SecurityEventType, (name: string, details) => string>` with the meanings in `service/src/identity/enrollment.ts`: `Sign-in refused: the student ID matched no account.`, `Sign-in refused for {name}: wrong or expired one-time code.`, `Sign-in refused for {name}: this account needs a one-time code.`, `Sign-ins paused after too many attempts, for everyone.` or `..., for one student ID.` by `details.scope`. An account without a name reads `account {id}`, and an event type that the client does not know reads `Unknown event: {type}.`, without its details.
  - `systemView(s: AdminSystemResponse, events: SecurityEventListResponse["events"] | string, names: ReadonlyMap<number, string> | null): string[]`. It starts with `As of {time} lab time`, so an answer kept after a failed refresh shows how old it is. A string in place of the events is the reason they could not be read, and null names mean the people could not be read. Both are said, and the rest is still shown. When the summary cannot be read, the screen keeps the last data and says why. The sections are `Versions`, `Health`, `Disk`, `Certificate and backup` and `Security events`:
    - `Service {v}, database schema {n}, Bun {v}.`, `Engine {v or "unknown"}, model {name} (engine name {upstream}).`, with `at its last reading` after the version while reads fail or while newer readings name no version (`engine_from_last_reading`, O-8 of the acceptance run), `Client: minimum {v or "none"}, recommended {v or "none"}.`
    - `Service up since {day} {time}.`, `Model: available.` or `Model: down since {time}. Timers are paused.`, `Maintenance mode: off.` or `on.`, `Engine reading: {age} ago.`, counted from `s.now`, or the Hardware screen's line for failing reads or for no reading yet.
    - `{f} GiB free of {t} GiB, {p} percent used. Database {d} GiB.`, with sizes under 1 GiB in MiB, then, when `warn`, `Warning: the disk is {p} percent full. Clear old logs and check the backups.` With `disk` null: `Disk space: unknown. The service could not read it.`
    - `Certificate expiry: not set up yet.` and `Last backup: not set up yet.`
    - `{a} in the last 24 hours, {b} in the last 30 days.`, then the 10 newest events, `{day} {time}  {sentence}`, wrapped.
  - `IrlApi.adminSystem()`, `adminSecurityEvents(limit)`. RPC operations `admin_system` and `admin_security_events`.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/stats/system.test.ts
test("versions name the service, the schema, Bun, the engine, the model and the client versions", () => { /* ... */ });
test("health reports model availability, maintenance and the age of the engine reading", () => { /* ... */ });
test("disk space comes from statfs of the data folder and warns at 80 percent", () => { /* injected statfs: 79 -> no warn, 80 -> warn */ });
test("a statfs that throws reads as unknown, not as an error", () => { /* disk null, route answers 200 */ });
test("the database size is page count times page size", () => { /* ... */ });
test("certificate and backup read not set up until Phase 5", () => { /* ... */ });
test("security event counts cover 24 hours and 30 days", () => { /* ... */ });

// plugin/test/view/system.test.ts
test("13.5: versions, health, disk space, certificate expiry, the last backup and recent security events are all shown in words", () => { /* ... */ });
test("the disk warning is written in words at 80 percent", () => { /* ... */ });
test("unknown disk space is written as unknown", () => { /* ... */ });
test("security events are sentences with names resolved", () => { /* ... */ });
test("no system line is wider than 75 columns", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_system and admin_security_events validate their answers", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats/system.test.ts plugin/test/view/system.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the summary and the route, then the view and the operations, then the screen, registered as `admin_system`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin System screen and the system summary`.

### Task 12: The projects of each turn

**Files:**
- Modify: `service/src/db/migrations.ts`, `service/src/records/requests.ts`, `service/src/records/retention.ts`, `service/src/records/projects.ts`, `service/src/http/routes/client.ts`, `shared/src/api/client.ts`, `plugin/test/support/usage-fixture.ts`
- Test: `service/test/db/migration-0007.test.ts`, `service/test/records/requests.test.ts`, `service/test/records/retention.test.ts`, `service/test/http/usage.test.ts`
- Existing tests that change: `service/test/http/usage.test.ts`: the exact `turns` entry gains `projects`, and the exact `requests` entry `busy_ms`. `plugin/test/view/usage.test.ts`: its request fixture gains `busy_ms`. `service/test/db/sqlite.test.ts`: the `phase4` list gains `turn_projects`. `service/test/records/retention.test.ts`: `empty` gains `turnProjects`.

**Interfaces:**
- Consumes: `recordRequest`, `runRetention`, `usageForUser`, `projectsForUser`, `requests.busy_ms` (Task 1).
- Produces:
  - Migration `0007` and the table `turn_projects`, as in the Data model.
  - `recordRequest` adds one request and its `busyMs` to the turn's row for its project, or for 0 without one, in its transaction, when `turnId` is set and the outcome is not `refused`.
  - `projectsOfTurns(db: Db, turnIds: number[]): Map<number, Array<{ project_id: number | null, request_count: number, busy_ms: number }>>` in `service/src/records/requests.ts`: most machine time first, then by id, with 0 read as null. A turn with no row is absent.
  - Each entry of `UsageResponse.turns` gains `projects: z.array(z.object({ project_id: z.number().int().nullable(), request_count: z.number(), busy_ms: z.number() }))`, because `/records` is everything the service holds about the person. The saved file carries it. The screen itself does not change.
  - Each entry of `UsageResponse.requests` gains `busy_ms: z.number().nullable()`, the column Task 1 added, for the same reason. It is null for a request from before migration `0006`.
  - `projectsForUser` also returns the projects that only `turn_projects` names.
  - `RetentionReport.turnProjects`: the rows deleted because their turn is gone.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/db/migration-0007.test.ts
test("migration 0007 fills each turn's projects from the request records that exist", () => {
  /* a database at version 6 with one turn: two requests for project 1 (busy_ms 1000 and null with duration_ms 3000),
     one without a project, one refused -> rows (1, 1, 2 requests, 4000 ms) and (1, 0, 1 request) */
});

// service/test/records/requests.test.ts (extended)
test("a turn keeps the machine time of each project, and of requests without one", () => { /* ... */ });
test("a refused request, or one without a turn, adds nothing to a turn's projects", () => { /* ... */ });

// service/test/records/retention.test.ts (extended)
test("a turn's projects outlive its requests and go with the turn", () => {
  /* 91 days: requests gone, turn_projects kept; 366 days: both gone */
});

// the GET /api/client/usage test (extended)
test("each turn in a person's records names its projects, archived ones included, after its requests are gone", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/db/migration-0007.test.ts service/test/records service/test/http`. Expected: FAIL.

- [x] **Step 3: Implement** the migration, the write, the read and the deletion. `runRetention` deletes rows whose `turn_id` is no longer in `turns`, after it deletes turns.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun test plugin` and `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): keep the projects of each turn`.

### Task 13: The dashboard's figures and the two prices

**Files:**
- Create: `service/src/stats/dashboard.ts`
- Modify: `service/src/settings.ts`, `service/src/settings-info.ts`, `service/src/stats/hardware.ts`, `plugin/src/view/settings.ts`
- Test: `service/test/stats/dashboard.test.ts`, `service/test/stats/hardware.test.ts`, `service/test/settings.test.ts`, `plugin/test/view/settings.test.ts`

**Interfaces:**
- Consumes: `usageBetween`, `heldTime`, `usageWindow` (Task 2), `requestCounts` (Task 3), `projectsOfTurns` (Task 12), `sharingOf(ctx).ledger.overlap`, `ctx.turns.current()`, `localMidnight`, `localDayOf`.
- Produces:
  - The settings `dashboard.price_per_million_tokens` and `dashboard.price_per_kwh`, as in the Settings table. `SETTING_GROUPS` gains `"Dashboard"` at the end and `SETTING_INFO` the unit `"dollars"`. Labels: `Paid service, price per 1M tokens` (36 characters at most, so that the widest value of the Settings screen still fits beside it) and `Electricity, price per kilowatt-hour`.
  - In `plugin/src/view/settings.ts`: a dollar value reads `$0.50`, and null reads `not set`. For the unit `dollars`, `parseSettingInput` accepts decimals such as `0.145` and an empty input as null. It refuses commas, because `0,145` may mean a decimal, and more than nine digits before the point. `settingInput` writes a number without an exponent, so every value reads back. `allowedRange` reads `From $0 to $1,000, or empty for not set.`
  - `gpuEnergy(db: Db, from: number, to: number): { wh: number, coveredMs: number }` in `service/src/stats/hardware.ts`, as in the Design section. An hourly row belongs to the span that holds its hour's start.
  - `DASHBOARD_PERIODS = ["this-month", "last-month", "90d", "365d"] as const` and `DashboardPeriod`.
  - `dashboardData(ctx: ServiceContext, q: { period: DashboardPeriod, week: string | null }): DashboardData`. `week` is any lab-local day, `YYYY-MM-DD`, and selects the week that holds it. Null, a malformed day, or one outside the period selects the period's latest week.

```ts
interface DashboardData {
  now: number; timeZone: string;
  period: { id: DashboardPeriod; from: number; to: number };
  recordsFrom: number | null; // set when the records start later than the period
  use: { people: number; heldMs: number; before: { heldMs: number; days: number } | null;
         weeks: Array<{ from: number; to: number; heldMs: number; people: number }> };
  current: { name: string; since: number; projects: string[] } | null;
  next: { name: string; startAt: number; project: string | null } | null;
  week: { from: number; to: number; previous: string | null; next: string | null;
          turns: Array<{ name: string; startedAt: number; endedAt: number | null; projects: string[];
                         purpose: "projects" | "none_given" | "not_used" | "under_way" }> };
  byPerson: Array<{ name: string; heldMs: number }>;
  byProject: Array<{ name: string | null; busyMs: number }>; // null: no project
  enough: { waits: number; medianMs: number | null; longestMs: number | null; hours: number[]; noShows: number };
  worth: { tokens: number; serviceCost: number | null; kwh: number; coveredPct: number; electricityCost: number | null };
  reliability: { requests: number; errors: number; countedFrom: number | null; offlineMs: number };
}
```

  `next` is the earliest booking in state `scheduled` that starts after now. `current` and `next` do not depend on the period. `countedFrom` is set when the request retention starts later than the period, and `requests` is 0 when nothing of the period is left.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/stats/dashboard.test.ts (createSharingTestContext, lab time zone America/Chicago)
test("each period starts at a lab-local midnight", () => {
  /* at 2026-12-19T18:00Z: this-month from 2026-12-01T06:00Z, last-month 2026-11-01T05:00Z (CDT) to 2026-12-01T06:00Z */
});
test("90 and 365 days give the same figures as the Usage screen", () => {
  /* held time, people, projects, waits, hours, no-shows and tokens equal usageStats(ctx, 90) and usageStats(ctx, 365) */
});
test("the period before has the same length, and is left out when the records do not cover it", () => {
  /* this-month on the 19th -> before.days 19 rounded from 18.5; first account created 10 days ago -> null;
     on the first of the month at 9 AM -> null; 365d -> null at the default retention */
});
test("weeks run Monday to Sunday in lab time, clipped to the period, with held time and people", () => {
  /* November 2026 starts on a Sunday -> a first week of one day, and the week of the daylight saving change is right */
});
test("the turn list holds the turns that started in the chosen week, with their projects", () => {
  /* a turn from Sunday 11:30 PM to Monday 1 AM is in the first week only */
});
test("an unknown week shows the latest one", () => { /* null, "2026-13-40", a day outside the period */ });
test("a turn reads as its projects, no project given, not used, or under way", () => { /* ... */ });
test("archived projects keep their names, and disabled people appear under the name the service holds", () => { /* also "Removed account" */ });
test("a cost is null without its price, and zero with a price of zero", () => { /* 2,000,000 tokens at 0.50 -> 1.00 */ });
test("the failed share covers the request retention only, and says from when", () => { /* 365d -> countedFrom now - 90 days; this-month -> null */ });
test("time offline counts overlapping service and model outages once, and an open one to now", () => { /* ... */ });
test("Review Focus 7: an empty service gives zeros, nulls and empty lists, and throws nothing", () => { /* every period */ });
test("Review Focus 7: a period that starts before the records says from when they exist", () => { /* ... */ });

// service/test/stats/hardware.test.ts (extended)
test("energy adds hourly rows and the fine samples after them, and a gap adds nothing", () => {
  /* one hour at 300 W with 240 samples, then 120 fine samples at 200 W -> 400 Wh, covered 5,400,000 ms */
});

// service/test/settings.test.ts (extended): both keys in the registry list and the range table
// plugin/test/view/settings.test.ts (extended)
test("a price is written in dollars, accepts decimals, and empty means not set", () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats service/test/settings.test.ts plugin/test/view/settings.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the settings, `gpuEnergy`, then `dashboardData` over the functions it consumes. No figure is computed a second time here.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun test service/test/http/admin-settings.test.ts` and `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add the dashboard figures and the two price settings`.

### Task 14: Viewers, personal links and the browser session

**Files:**
- Create: `shared/src/api/admin-viewers.ts`, `service/src/identity/viewers.ts`, `service/src/http/routes/admin-viewers.ts`, `service/src/http/routes/dashboard.ts`, `service/src/dashboard/layout.ts`, `service/src/dashboard/assets.ts`
- Modify: `shared/src/index.ts`, `shared/src/api/admin.ts` (`AUDIT_ACTIONS`), `service/src/db/migrations.ts`, `service/src/http/app.ts`, `service/src/http/errors.ts`, `service/src/records/retention.ts`, `plugin/src/view/audit.ts`
- Test: `service/test/db/migration-0008.test.ts`, `service/test/identity/viewers.test.ts`, `service/test/http/admin-viewers.test.ts`, `service/test/http/dashboard.test.ts`, `service/test/records/retention.test.ts`, `plugin/test/view/audit.test.ts`
- Existing tests that change: `service/test/db/sqlite.test.ts`: the `phase4` list gains `viewer_links`, `viewer_sessions` and `viewers`. `service/test/records/retention.test.ts`: `empty` gains the counts of links and sessions.

**Interfaces:**
- Consumes: `hashToken`, `appendAudit`, `bodyLimit`, `html` from `hono/html`, `getCookie` and `setCookie` from `hono/cookie`, `csrf` from `hono/csrf`, `NOTICE_DEFAULT`.
- Produces:
  - In `shared`: `AdminViewer = z.object({ id: z.number().int(), name: z.string(), created_at: iso, last_visit_at: iso.nullable(), browsers: z.number().int(), link_expires_at: iso.nullable() })`, `AdminViewersResponse = z.object({ viewers: z.array(AdminViewer), notice_is_default: z.boolean() })`, `CreateViewerRequest = z.object({ name })` with the rule of a person's display name, and `ViewerLinkResponse = z.object({ viewer: AdminViewer, path: z.string(), expires_at: iso })`. `browsers` counts sessions that have not expired, and `link_expires_at` is null without an unused, unexpired link.
  - Routes: `GET /api/admin/viewers` by name, `POST /api/admin/viewers` (creates the viewer and the first link, answers `ViewerLinkResponse`), `POST /api/admin/viewers/:id/link` (the same answer, `not_found` for an unknown id), and `DELETE /api/admin/viewers/:id` (204).
  - In `service/src/identity/viewers.ts`: `VIEWER_LINK_TTL_MS` (7 days), `VIEWER_SESSION_TTL_MS` (180 days), `createViewer(ctx, name, actor)`, `issueViewerLink(ctx, viewerId, actor)`, `removeViewer(ctx, viewerId, actor)`, `listViewers(ctx)`, `linkWorks(ctx, token): boolean`, `openLink(ctx, token, oldSession: string | null): string | null` (uses the link up, deletes the session the browser already had, and returns the new session token), and `visit(ctx, session): { viewerId: number, name: string } | null` (null past 180 days, otherwise records the visit).
  - The `/dashboard` routes, cookie, headers and plain page of the Design section. `GET /dashboard` answers a page with `Signed in as {name}.` until Task 17 replaces its content. The button page says `This link opens the dashboard in this browser. It works once.`
  - Audit actions: `viewer.created`, `viewer.link_issued`, `viewer.link_used` (actor `system`) and `viewer.removed`, each with target kind `viewer` and the viewer's id. No entry holds the name, the link or a hash. Adding a viewer writes the first two.
  - `AUDIT_GROUPS` gains `Dashboard viewers` (`viewer.`), and `AUDIT_SENTENCES` one sentence for each action. The viewer's name comes from `labels` under the key `viewer:{id}`, and reads `viewer {id}` without one.
  - `runRetention` deletes expired links and sessions and reports both counts.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/identity/viewers.test.ts
test("only hashes of links and sessions are stored, and the audit log holds neither the link nor the name", () => { /* scan every column of the database */ });
test("a new link ends the viewer's earlier unused one", () => { /* ... */ });
test("a link works for 7 days, and not at the moment it expires", () => { /* ... */ });

// service/test/http/dashboard.test.ts
test("Review Focus 6: fetching a link any number of times does not use it up", async () => { /* GET and HEAD three times, then POST -> 303 */ });
test("Review Focus 6: two presses at once sign in one browser", async () => { /* Promise.all of two POSTs -> one 303 with a cookie, one 404, one session row */ });
test("Review Focus 6: a used link opened in a signed-in browser leads to the dashboard", async () => { /* GET and POST -> 303 to /dashboard, no new session */ });
test("after sign-in the address holds no token", async () => { /* Location is exactly /dashboard */ });
test("the cookie's attributes are exact, and Secure is left out on loopback only", async () => {
  /* Host 127.0.0.1:8787 -> no Secure; Host lab.example -> Secure; HttpOnly, SameSite=Lax, Path=/dashboard, Max-Age=15552000, no Domain */
});
test("a session ends 180 days after its last visit", async () => { /* a visit at day 179 renews it; 180 days without one -> 401, even with the cookie */ });
test("removing a viewer signs out every browser and cancels the link at once", async () => { /* two browsers and one unused link */ });
test("unknown, used, expired and cancelled links give the same page and status", async () => { /* byte-identical bodies, 404 */ });
test("every dashboard answer carries the security headers", async () => { /* 200, 303, 401, 403 and 404, the style sheet and the script; no Access-Control header */ });
test("a press from another site is refused and uses nothing up", async () => {
  /* Sec-Fetch-Site: cross-site with a foreign Origin -> 403; neither header -> 403; then same-origin -> 303 */
});
test("behind a TLS proxy the press works with Sec-Fetch-Site, and not with Origin alone", async () => {
  /* a request the service sees as http with Origin https://lab.example -> 403 and the link still works; with Sec-Fetch-Site: same-origin too -> 303 */
});
test("a viewer's cookie opens no other route, and a device key does not open the dashboard", async () => {
  /* loop over app.routes outside /dashboard, /healthz and enrollment with the cookie only -> 401; an admin's key on /dashboard -> 401 */
});
test("every registered route belongs to a known group", () => { /* /v1/, /api/client/, /api/admin/, /api/device/, /dashboard, /healthz */ });
test("the request log never holds a link or a cookie", async () => { /* logLines after GET, POST and a visit */ });

// service/test/http/admin-viewers.test.ts
test("adding a viewer answers a link once, and the list never holds one", async () => { /* ... */ });
test("the list shows the last visit, the browsers and the unused link's expiry", async () => { /* ... */ });
test("notice_is_default is false once an admin changed the notice", async () => { /* ... */ });
test("adding, issuing, use and removal are in the audit log, and the chain verifies", async () => { /* ... */ });

// service/test/records/retention.test.ts (extended)
test("expired links and browser sessions are deleted", () => { /* ... */ });
// plugin/test/view/audit.test.ts: the existing "every audit action has a sentence" test covers the new actions
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/db/migration-0008.test.ts service/test/identity/viewers.test.ts service/test/http service/test/records plugin/test/view/audit.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the migration and `viewers.ts`, the admin routes, then the dashboard routes. One middleware on `/dashboard/*`, registered before the others, sets the headers after the handler has run, so refusals carry them too. `installErrorHandling` returns an `HTTPException`'s own response.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review, with a security review.** Follow WORKFLOW.md worker steps 3 and 4. The reviewer also checks, as an attacker would: a leaked link, a stolen cookie, a page on another site that embeds or calls the dashboard, a viewer's access to any other route, and any place where a token is written down.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add dashboard viewers with personal links and browser sessions`.

### Task 15: The Viewers screen

**Files:**
- Create: `plugin/src/view/viewers.ts`, `plugin/src/tui/admin-viewers.tsx`
- Modify: `plugin/src/view/admin.ts`, `plugin/src/tui/admin.tsx`, `plugin/src/core/api.ts`, `plugin/src/server/setup.ts` (also `admin_audit`'s labels), `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/viewers.test.ts`, `plugin/test/server/admin-ops.test.ts`, `plugin/test/tui/setup.test.ts`

**Interfaces:**
- Consumes: `AdminViewersResponse`, `ViewerLinkResponse`, `adminListScreen`, `table`, `options.serviceUrl`.
- Produces:
  - `viewersView(r: AdminViewersResponse, o: { tz: string }): { header: string[], rows: AdminListRow<number>[] }`, keyed by viewer id. Columns: name, last visit (or `never`), browsers signed in, and the unused link (`works until {day}` or `none`). The header says `The managers' web dashboard shows who uses the machine, when and for which project.` With no viewer: `No viewers yet. Press a to add one.`
  - When `notice_is_default` is false, the header also says: `The staff notice is not the default text. Check that it says that the lab's managers can see these records, before you send a link. /notice shows it.`
  - Copy: `linkShown(name, link, expiresAt, tz)`: `Link for {name}. It works once, until {day} {time}. Send it only to them.`, then the link, then `It is not shown again.` When the link's host is `127.0.0.1`, `localhost` or `[::1]`, as it is until phase 5, it adds: `This address works only on this computer. Someone on another computer cannot open it.` It returns `{ before: string[], link: string, after: string[] }`. Only `before` and `after` go through `wrapText`. The link is never passed to `wrapText`, which would split the token on a host of more than 28 characters. The dialog draws it as one text run on a line of its own and leaves the wrapping to the renderer. `newLinkConfirm(name, { unusedLink, browsers })`, when the viewer has an unused link, signed-in browsers or both: `Make a new link for {name}?`, then with an unused link `The earlier unused link stops working.`, then with signed-in browsers `Browsers that are signed in stay signed in. If {name} says the last link did not work, someone else may have used it. Then remove them and add them again.` With neither, `c` asks nothing. `removeViewerConfirm(name)`: `Remove {name}? Every browser of theirs is signed out at once, and any unused link stops working.`, with `Keep {name}` selected.
  - `IrlApi`: `adminViewers()`, `adminCreateViewer(body)`, `adminIssueViewerLink(id)`, `adminRemoveViewer(id)`. RPC operations `admin_viewers`, `admin_create_viewer`, `admin_issue_viewer_link` and `admin_remove_viewer`. The two that make a link answer `{ viewer, link, expires_at }`, where the server part builds `link` from `path` and its own `service_url`.
  - `admin_audit` adds `viewer:{id}` with the viewer's name to `labels`, so the Audit log names a viewer until the removal.

The screen is the route `admin_viewers`, the tenth of `ADMIN_SCREENS`, opened with `0`. `a` asks for the name, sends one request and shows the link. `c` makes a new link for the selected viewer. It reads the viewers again before it asks, because a link used since the list was read may have been used by someone else.

- [x] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/viewers.test.ts
test("viewers show the last visit, the browsers and the unused link in words, in lab time", () => { /* ... */ });
test("a notice that is not the default warns before a link is sent", () => { /* ... */ });
test("the link is one whole string, however long the host is", () => {
  /* the loopback address, and an example.edu host of at least 40 characters: linkShown(...).link equals the link, and no other line holds a part of it */
});
test("removing a viewer says that every browser is signed out", () => { /* ... */ });
test("no viewers line is wider than 75 columns with an 80-character name", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("a viewer's link is returned once, on this client's service address, and kept nowhere", async () => {
  /* the link opens the button page of the test service; no token in snapshot(), events, storage or console */
});
test("admin_audit names a viewer, and shows the id once the viewer is removed", async () => { /* ... */ });

// plugin/test/tui/setup.test.ts (extended)
test("0 opens the Viewers screen from /admin", async () => { /* ... */ });
test("the dialog draws a link with a host of at least 40 characters as one text run", async () => { /* one text element holds the whole link */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/viewers.test.ts plugin/test/server/admin-ops.test.ts plugin/test/tui/setup.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the view, the operations, then the screen. First check in the OpenTUI source how a selection copies a text run that the renderer wrapped. The copied link must hold no line break and no space. If it does, stop and report it, because the link would then need another way out of the dialog. Checked by running OpenTUI 0.9.13: the copy is the whole link, and `admin-list-frames.test.ts` keeps checking it.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Viewers screen`.

### Task 16: The staff notice names the managers

**Files:**
- Create: `plugin/src/core/notice.ts`
- Modify: `service/src/settings.ts` (`NOTICE_DEFAULT`), `plugin/src/core/store.ts`, `plugin/src/core/sign-in.ts` (a new key and a sign-out reset `noticeDue`), `plugin/src/server/setup.ts`, `plugin/src/rpc-ops.ts`, `plugin/src/tui/index.tsx`, `plugin/src/tui/notice.tsx`, `plugin/src/view/greeting.ts`
- Test: `service/test/settings.test.ts`, `plugin/test/server/notice.test.ts`, `plugin/test/tui/setup.test.ts`, `plugin/test/view/greeting.test.ts`
- Existing tests that change:
  - `service/test/http/notice.test.ts`: its own copy of the default notice takes the new text. It stays a copy, so that the test does not read the text back from the code.
  - `plugin/test/support/status-fixtures.ts`: `state()` builds a full `ClientState` and gains `noticeDue: false`.
  - `plugin/test/tui/setup.test.ts`: "D-16: a first sign-in is followed by the notice dialog..." and "a question waits while the notice dialog is on screen" depend on the removed timer, and send a state with `noticeDue: true` instead. Their other checks stay. "a sign-in that is not the account's first shows no notice" contradicts PA-238 and becomes "a sign-in that is not the account's first shows the notice under its own title", with a second case that shows nothing while `noticeDue` is false.
  - `plugin/test/server/sign-in.test.ts`: "the notice and the usage rules follow the first greeting on the first device only" becomes "only an account's first device is greeted as new, and the notice and the usage rules can be read". Its checks stay.
  - `plugin/test/server/admin-ops.test.ts`: the helper `adminWindow` waits for the read of the device notices, the last request of an opening. The opening sends one more request now, and a stand-in reply meant for a test's own request reached that one instead. No check changes.

**Interfaces:**
- Consumes: `IrlApi.notice`, the plugin storage, `createQuestions`, `calm`, `createNoticeDialog`.
- Produces:
  - `NOTICE_DEFAULT` with the text of the Design section.
  - `ClientState.noticeDue: boolean`, false until the service has answered. At each opening of the live status, after the account is read and before the device notices are asked for, the server part reads the notice and compares the SHA-256 of its `notice` text with the value stored under `notice:{userId}`. A different or missing value makes it true. A failed read changes nothing, and a sign-out makes it false. The device notices stay the last request of an opening, because tests wait for them as its end: "client_too_old shows the update dialog and stops sending" and PA-79 in `plugin/test/server/sign-in.test.ts`, and `adminWindow`. No test fails when the two reads change places, but a late read of the notice could then fall among a test's own requests. The state is used, not the `ask` event, because an event that the TUI part misses at start is lost.
  - RPC operation `notice_seen`, input `{ user_id, notice: string }`, sent when the person presses OK: it stores the digest of that text and sets `noticeDue` to false. Escape closes the dialog and stores nothing, so the notice comes back at the next start. Neither blocks any work (D-16).
  - One way to show the notice: the TUI part puts it in the question queue when `noticeDue` becomes true, once per account in a run, ready when `calm()` holds and the greeting has been typed out. This replaces the timer after a first sign-in. The title is `Welcome to IRL Agent` after an account's first sign-in ever, and `What IRL Agent records` otherwise.

  - Added while building: the dialog reads the notice with `notice` and the input `{ asking: true }`, and the answer then has `due` too. A second window that still waits to show the notice skips it when the first window has confirmed it. `/notice` sends no `asking` and gets the same answer as before.

Limits, accepted: when two windows already show the notice, OK in one closes the other's only at its next reconnect. When they show different texts and the older one is confirmed last, the notice shows once more. A dialog whose read fails, and a text that changes after the notice was shown in a run, wait for the next start.

A consequence: a person who signs in on a second laptop sees the notice once there.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/settings.test.ts (extended)
test("the default notice names admins and the lab's managers", () => { /* the exact text of the Design section */ });

// plugin/test/server/notice.test.ts
test("a changed notice is due once on each laptop, until the person presses OK", async () => {
  /* sign in -> due; notice_seen -> not due, also after a restart; the admin changes the text -> due again */
});
test("the notice is kept per account", async () => { /* Person B on the same laptop -> due */ });
test("notice_seen stores the text the person saw, not a newer one", async () => { /* the text changes while the dialog is open -> due at the next opening */ });
test("a service that does not answer makes nothing due", async () => { /* ... */ });

// plugin/test/tui/setup.test.ts (extended; Phase 3's test of the notice after a first sign-in is adapted)
test("the notice shows once after a first sign-in, with the welcome title", async () => { /* one dialog, not two */ });
test("a person who saw the old text sees the new one under its own title, and not over a request or a typed prompt", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/settings.test.ts plugin/test/server/notice.test.ts plugin/test/tui plugin/test/view/greeting.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the text, the digest, the operation and the question.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun test plugin` and `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: name the managers in the notice and show a changed notice once`.

### Task 17: The dashboard page and its print version

The worker loads the `frontend-design` and `dataviz` skills before it designs anything. The page stays plain, and readable in a minute. No dependency, font, image or script from elsewhere is added.

**Files:**
- Create: `service/src/dashboard/page.ts`, `service/src/dashboard/charts.ts`
- Modify: `service/src/dashboard/layout.ts`, `service/src/dashboard/assets.ts`, `service/src/http/routes/dashboard.ts`
- Test: `service/test/dashboard/charts.test.ts`, `service/test/http/dashboard-page.test.ts`

**Interfaces:**
- Consumes: `dashboardData`, `DashboardData`, `DASHBOARD_PERIODS`, the session and headers of Task 14, and `nameText` from `dashboard/layout.ts`, which every person and project name goes through.
- Produces:
  - `dashboardPage(d: DashboardData): HtmlEscapedString | Promise<HtmlEscapedString>` (Hono's type) and `GET /dashboard?period=&week=`, with the sections and headings of the design's sketch in its order.
  - The sentence at the top: `{n} people used the machine for {h} hours this month, up from {m} in the {d} days before.`, with `down from` and `the same as` where they fit, the period in words (`last month`, `in the last 90 days`, `in the last year`), and correct singulars. Without a comparison it ends after the period. A comparison with no use reads `up from none`. With no use: `Nobody used the machine this month.` When the whole period is before the records, or no account exists yet: `There are no records of this month.`, and the sections say the same instead of zeros. Hours are whole numbers from 10 up and have one decimal below. Below the sentence stand the period's dates, so that a printed `this month` stays clear, and `Times are in the lab's time zone.`
  - The controls: `This month`, `Last month`, `Last 90 days`, `Last year`, and `Print`, which is `hidden` until the script shows it.
  - `Now:` and `Next:` lines. With no turn or booking: `Now: nobody is using the machine.` and `Next: nothing is booked.`
  - The week's turns under day headings, as `10:05 AM - 12:40 PM`, with `now` for an open turn and the day added to an end on another day. `No one used the machine in this week.` for an empty week, because `this week` would read as the current one. A week that only holds the end of an earlier turn says `No one started in this week. Someone who started earlier still had the machine.`, and a week before the records says `There are no records of this week.`
  - `weekChart(weeks, tz)` and `hourChart(hours)` in `charts.ts`, each an SVG with `role="img"` and a label in words that names no person. Beside the week chart, its numbers are in a table, so nothing depends on color or on seeing the chart. The table is folded when there are more than 14 weeks, and a folded table is not printed. Every table gives hours with one decimal in each row, so that the rows add up. Weeks before the records are left out of the chart and the table, and week labels have no year. The busiest time names every hour that ties. The week chart's label says how many weeks share the highest value as shown, and names the first.
  - The headings of the totals name the period, `Hours by person this month` and `Machine time by project this month`, because the list above them covers one week. A note says what machine time is.
  - Worth: `The same work on a paid service: about $X` and `Electricity of the graphics card: about $Y`, each followed by how it is estimated. The second says that it counts all day, whether the machine is used or not, and `Power was recorded for {p} percent of this period. The rest of the period is not in this amount.` under 95 percent. Amounts are whole dollars from $10 up. Without both prices the section says `No prices are set. An admin can set them on the Settings screen.`
  - A small value never reads as zero: `under 0.1` hours, `less than $0.01`, `Less than 0.1 percent`.
  - Reliability: `{p} percent of {n} requests failed.`, `The only request failed.` or `The only request did not fail.` for one, `No requests in this period.`, or, with `countedFrom`, `Requests are kept for a limited time. This counts those since {day}.` and `The machine was offline for {duration}.`
  - What Task 13's figures mean, for the texts above:
    - `week.previous` and `week.next` are the first day of that week inside the period, not always a Monday. The links use them as they are.
    - With `coveredPct` 0, `kwh` and `electricityCost` are unknown. The page says `No power readings in this period`, never `$0.00` and never `No prices are set`.
    - `countedFrom` and `recordsFrom` can be later than the period's end. Nothing of the period is then left or recorded.
    - `byPerson` and `byProject` leave out rows of zero, such as a person with only a no-show.
    - `enough.hours` is in milliseconds.
    - A turn that has ended while its first reply still runs reads `not_used` until that reply is recorded.
  - The style sheet: readable at 320 pixels without sideways scrolling, visible focus, text contrast of at least 4.5 to 1, and the print rules of the Design section.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/http/dashboard-page.test.ts (a signed-in browser, seeded data)
test("each period shows its sections in order, with the current one marked", async () => { /* aria-current */ });
test("the top sentence reads correctly for one person, no one, more, less and the same use", () => { /* ... */ });
test("the week links page through the period without a script", async () => { /* follow the href of the week before until there is none */ });
test("names and projects with markup, quotes or direction marks stay text", async () => {
  /* <script>alert(1)</script>, " onload="x, &amp;, U+202E as person, project, booking owner and viewer name
     -> escaped, inside <bdi> without the bidirectional controls (nameText), and in no attribute and no SVG */
});
test("the page holds no student ID, device, profile, security event or request detail", async () => { /* seed markers in each, search the HTML */ });
test("an estimate says so, and a figure without a price is left out", async () => { /* ... */ });
test("a longer period says which days the failed share covers", async () => { /* ... */ });
test("Review Focus 7: an empty service and a first day read as full sentences", async () => { /* no NaN, null, undefined or Infinity in the HTML */ });
test("the page uses no inline style or script and loads nothing from elsewhere", async () => { /* no style=, no on...=, no <script> without src, no http */ });
test("times follow the lab time zone across the 2026-11-01 change", async () => { /* ... */ });

// service/test/dashboard/charts.test.ts
test("a chart of zeros or of one week draws no broken shape", () => { /* no NaN */ });
test("each chart's label gives its highest value in words", () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/dashboard service/test/http/dashboard-page.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement** the charts and the page, then the style sheet and its print rules.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Look at it.** With invented data only, open the page from a local test service at 1280 and 375 pixels, with the keyboard alone, in grayscale, and in the browser's print preview. The console shows no policy violation. Fix what reads badly. Stop the service that was started.

- [x] **Step 6: Review, with a security review.** Follow WORKFLOW.md worker steps 3 and 4. The reviewer also checks the escaping of every value, the policy against the page as built, and the list of what the page must never show.

- [x] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add the managers' dashboard page with its print version`.

### Task 18: End-to-end test and the Phase 4 acceptance runbook

**Files:**
- Create: `plugin/test/e2e/admin.test.ts` (beside `phase3.test.ts`), `docs/runbooks/phase-4-acceptance.md`
- Modify: any wiring gap the test finds, inside `plugin/src/server/setup.ts`, `plugin/src/tui/admin.tsx`, `service/src/http/app.ts` or `service/src/main.ts`

**Interfaces:**
- Consumes: everything above, `startTestService()`, `createFakeHost`, the harness's `engineStatus`.

- [x] **Step 1: Write the failing tests.**

```ts
// plugin/test/e2e/admin.test.ts
test("an admin runs the lab from the admin screens", async () => {
  /* through the RPC operations only: add Person B (staff) and Person C (admin) and a code for C; B enrolls a device;
     the admin lists and removes it; B enrolls again and books; the admin cancels the booking, adds a block that
     cancels another, turns maintenance mode on and off, ends a turn, changes booking.daily_cap_minutes, edits B's
     profile; usage, hardware (after fake readings over an hour) and system answer; the audit log, newest first,
     holds every action in reverse order, and the chain verifies */
});
test("a manager reads the dashboard from the link the admin made", async () => {
  /* the admin adds a viewer through admin_create_viewer; the link's button page is fetched twice, then pressed; the page
     shows the turns of the first test's people with their projects, its totals equal admin_usage for 90 days, and an
     80-character name; the link works no second time; admin_remove_viewer signs the browser out; the audit log holds
     all four viewer actions; no link, cookie, student ID or code is in the log, the database or the plugin's folder */
});
test("the service refuses every admin route for a staff key, and a staff window sends none", async () => {
  /* each admin method of IrlApi called with a staff key -> forbidden from the service; each admin_* operation in a staff
     window -> forbidden, with no /api/admin request sent */
});
test("every admin screen's lines fit an 80-column screen with the answers of this run", async () => {
  /* feed each view function the responses above */
});
test("the menu lists all ten screens, 1 to 9 and 0", () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail, then fix the wiring.** Run: `bun test plugin/test/e2e/admin.test.ts`. Expected: FAIL on any gap, then PASS.

- [x] **Step 3: Write `docs/runbooks/phase-4-acceptance.md`.** Steps for the owner on the workstation and an admin laptop, each with its expected result:
  1. Start the service after the upgrade. The migrations apply, and `GET /api/admin/system` shows schema 8.
  2. Within 30 seconds the Hardware screen shows a current reading whose GPU name, video memory total and engine version match Basalt's own `/v1/status` and its version.
  3. After one hour, `hardware_samples` holds about 240 rows and `hardware_hourly` one row per complete hour. Check from an elevated window with `bun -e` and `bun:sqlite` opening the database read-only, because the data folder is readable only by administrators and `sqlite3` is not installed: the tables hold numbers only.
  4. The System screen shows the disk space of the data folder on Windows, not `unknown` (the `statfs` check), and the database size.
  5. Stop Basalt's engine only. The System screen says the model is down, and readings continue, because Basalt's server keeps answering (section 13.1). Then stop Basalt's scheduled task. The Hardware and System screens say there is no reading, the service log has one `telemetry.read_failed`, and after Basalt is back, one `telemetry.read_recovered`.
  6. Each screen in a plain terminal and in VS Code (V-21), at 80 columns: open it from `/admin` by its number, move with the keys, open the action menu with Enter, go back with Escape. Every state reads in words. Nothing wraps.
  7. Each action once, with a test account: add, rename, change role, issue a code, edit a profile, disable, remove a device, cancel a booking, end a turn, block out time, maintenance mode on and off, change a setting and restore its default. Each appears in the Audit log screen, newest first, and the chain is intact.
  8. After step 13, search the client's folders, OpenCode's `prompt-history.jsonl` and the service log for the test student ID, the one-time code issued in step 7 and the viewer's link of step 10, as the Phase 3 runbook does for its own secrets. None appears.
  9. A staff account's `/admin` explains and opens nothing.
  10. **Open the dashboard.** With the port forward of the Phase 3 runbook running, or on the workstation itself, open `/admin`, press `0` and add a viewer named `Person C`. Make the terminal 50 columns wide, so that the link wraps, then copy the link out of the dialog with the mouse, in a plain terminal and in VS Code. Expected: the copy is the whole link, on one line. Limit: the terminal's own selection, often Shift and drag, copies the rows on screen, so it may put a line break into a wrapped link. Open it in a browser on the same computer. Expected: one button, `Open the dashboard`. Reload the page twice, then press the button. Expected: the dashboard, with the address ending in `/dashboard`. Repeat in Safari, Chrome and Firefox with a new link each, and record any browser that does not stay signed in (Gaps item 18).
  11. **Read the page.** Compare it with the Usage screen for 90 days: held hours, people, waits and no-shows are equal. The turns of step 7 show their person, times and project. Set the two prices on the Settings screen. Expected: two figures marked as estimates. Follow the week links. Use the keyboard alone. Open the page in a window 375 pixels wide. The browser's console shows no content security policy error and no script error. A 404 or one content security policy message for `/favicon.ico`, which some browsers request by themselves, is not a failure.
  12. **Print it.** Press `Print`. Expected: no controls, black on white, nothing cut off. Save it as a PDF and record how many pages it has. Print it once from Safari too, because its engine breaks pages in its own way. Expected: no line of text is cut at the end of a page.
  13. **Sign out a viewer.** Open the used link in a private window. Expected: the plain page. Make a second link, sign in there, then remove the viewer. Expected: both browsers show the plain page on reload. The Audit log shows the adding, each link, each use and the removal, and no link. Restore both prices.
  14. **The notice.** Start a client that saw the Phase 3 notice. Expected: `What IRL Agent records`, once, with the text that names the lab's managers. After OK, a restart does not show it again.

  The runbook also says what comes after: no link goes to a manager before phase 5 has built the network path, and before every staff laptop runs a client of this phase, so that everyone has seen the new notice (raise `client.min_version` for that).

- [x] **Step 4: Run the whole suite.** Run: `bun test`, then `bun run typecheck`. Expected: PASS.

- [x] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Read the whole diff, check `git status`. Commit: `test: add the Phase 4 end-to-end test and the acceptance runbook`.

## Plan Assumptions

Every assumption below is Proposed. PA-201 to PA-226 were decided during the owner's absence on 2026-12-12, and PA-208, PA-210, PA-216, PA-221, PA-225 and PA-226 were amended on 2026-12-19. PA-227 to PA-242 were added on 2026-12-19.

| ID | Assumption |
|---|---|
| PA-201 | Hardware readings come from Basalt's `GET /v1/status`, read every 15 seconds with the engine key and a 3-second limit. `/metrics` is never read, and no tool such as `nvidia-smi` is run, so nothing new is installed. |
| PA-202 | A sample stores GPU load, video memory used and total, temperature and power, as numbers only. The GPU name, system memory, the engine version and its uptime are kept in memory for the current reading and never stored. `last_timings` is not read. The uptime is no longer read since 2026-12-21 (`docs/results/phase-4-acceptance.md`, F-2). |
| PA-203 | A failed or malformed read writes no row, and a reply with none of the stored fields counts as malformed. Charts show the gap as blank columns, and the screens say there is no reading. A failing stretch is logged once when it starts and once when it ends. |
| PA-204 | Section 11.2's coarser detail is one row per UTC hour with the sample count and the average and highest of each metric, written once as each hour completes, and before fine rows are deleted. New settings `retention.hardware_fine_days` (default 2) and `retention.hardware_hourly_days` (default 365). Amended by PA-469. |
| PA-205 | Tokens per second and time to first token come from the service's own request records. `requests` gains `busy_ms`. Tokens per second is completion tokens over `busy_ms - ttft_ms`. Request rows are kept for the request retention (90 days by default), so a 365-day chart has rates for that part only, and says so. |
| PA-206 | The usage figures are defined as in the Design section's table: held hours from turns, booked and used hours from bookings (cancelled bookings in neither), no-shows, quiet releases by turn end reason, queue waits from `queued_at`, busiest hours by lab-local hour, and requests, machine time and tokens from the daily totals. |
| PA-207 | Usage windows are the last 7, 30, 90 or 365 lab-local days, today included, with 30 by default. |
| PA-208 | Hardware windows are 1 hour, 24 hours, 7, 30 and 365 days, with 72 points each over the half-open span ending now, and 24 hours by default. The 1-hour and 24-hour windows use fine samples, and longer ones use hourly rows and the fine samples not yet rolled up. Request series are null before the request retention. |
| PA-209 | A text chart is one line of 72 block characters with a time axis in lab time and a caption in words giving the current or latest value, the average and the highest. Blank means no reading. Load scales to 100 percent, video memory to the total, and other series to the window's highest. |
| PA-210 | A turn can serve several projects, so held hours are per person only. Task 12 keeps each turn's projects with their machine time, which the dashboard's turn list shows, and held hours are not divided among them. Per project, the Usage screen shows booked hours, requests, machine time and tokens, with a "No project" row for requests without one. |
| PA-211 | The System screen shows the versions of the service, the database schema, Bun, the engine, the model and the client minimum and recommendation, the service's start, model availability, maintenance mode, the age of the engine reading, the disk space of the data folder (from `statfs`, unknown when it fails), the database size, and security event counts with the 10 newest. The service decides the disk warning, at 80 percent used. |
| PA-212 | Certificate expiry and the last backup read "not set up yet" until Phase 5 sets them up. Their schema is a literal state that Phase 5 widens. Phase 5 widened the state of the backup. Certificate expiry still reads "not set up yet". |
| PA-213 | `GET /api/admin/turn` returns the current turn and its holder. Ending a turn confirms with the holder from a fresh read and ends that turn id, so the service refuses a turn that changed hands. |
| PA-214 | The audit list gains newest-first paging with `before_id`, a filter by action or group, and a filter by person that also matches the person named in an entry's details. The audit actions and security event types move to `shared` as constant lists, so the screens' sentence tables are complete by type. |
| PA-215 | Setting labels, groups and units live in the service's `SETTING_INFO`, typed by the setting keys. `GET /api/admin/settings` gains a catalog with each value, default and JSON Schema, so the screen shows the allowed range without its own copy of the rules. Constraint refusals are explained in sentences kept in the plugin. The audit log names a changed setting by its label. |
| PA-216 | `/admin` lists the nine screens of section 10.2 in its order with fixed numbers 1 to 9, and the Viewers screen last with `0`, opened by Enter or by the digit. It lists the screens whose route is registered. The Phase 3 line announcing later screens is removed. |
| PA-217 | The admin list screens share their keys: Enter opens the selected row's action menu on People, Devices, Bookings and Viewers, and edits on Settings (Projects and Audit log have no action menu), `r` refreshes, `n` renames, `x` is the destructive action, Escape goes back. The Projects screen's rename key moves from `r` to `n`. |
| PA-218 | Every destructive or far-reaching action is confirmed with its consequences in words: disabling, a role change, removing a device (with the sign-out warning for the device in use), cancelling a booking, ending a turn, maintenance mode, a block (with the bookings it would cancel), removing a block, lowering a retention period, and raising the minimum client version (with a warning when it is above the admin's own client). Disabling uses buttons whose first is "Keep". |
| PA-219 | Adding an admin is followed by the offer of a one-time code, because an admin's devices must be enrolled with one (OQ-7). The student ID crosses the RPC once and is never stored or logged. |
| PA-220 | Disabled people are listed last on the People screen. Disabling cannot be undone (section 5.7), so the screen offers no re-enable and says to add the person again. |
| PA-221 | Admins edit a profile in Phase 3's full-screen text area, moved to its own file. The save carries `base_digest`. The screen says the person accepts the change before their agent uses it. A refused save keeps the admin's text in the text area. Amended by PA-426. |
| PA-222 | The Bookings screen opens on yesterday to a week ahead and moves by 7 days. Blocks are entered with select dialogs: a day, then `Now` or a quarter hour for the start, then a quarter hour up to 24 hours later for the end, with a preview of the bookings the block would cancel. `Now` is the service's current minute when it receives the request. Booking states are written from the state and the end reason. |
| PA-223 | Screens load on open, after each action and on `r`. The Hardware screen also refreshes every 15 seconds while it is open. A failed load keeps the last data and says why. Amended by PA-454. |
| PA-224 | A person's last use on the People screen is the newest last use of their devices. |
| PA-225 | There is no export of usage data as a file. It would copy everyone's records out of the service, and section 10.3 asks for views only. The dashboard's print version is the one way out, as the design asks: it holds what the page shows, names included. |
| PA-226 | Task 1 Step 1 checks the Phase 3 names this plan relies on. A name that changed with the same mechanism is mapped in this plan and recorded in Gaps and Contradictions. A missing mechanism goes back to the owner. Done on 2026-12-19, with none missing. |
| PA-227 | The service keeps the request count and machine time of each project of each turn in `turn_projects`, as long as the turn. Refused requests are left out. Existing turns are filled from their request records. A turn with only undeclared requests reads `No project given`, and an ended one with no request `Not used`. |
| PA-228 | `GET /api/client/usage`, and so the saved `/records` file, gains the projects of each turn and the machine time of each request, because it is everything the service holds about the person. The screen does not change. |
| PA-229 | Dashboard periods start at lab-local midnights: this month to now, last month, and the Usage screen's 90 and 365 days. The comparison is with the same length of time before, in words, and is left out for a period under one day or when the records do not reach back. Weeks run Monday to Sunday. |
| PA-230 | The dashboard computes no figure of its own that a screen also shows. Both use `usageBetween`, `requestCounts` and the pause ledger. |
| PA-231 | Electricity is the recorded average power over the recorded time. Gaps add nothing, and the page says how much was recorded when it is under 95 percent. It covers the graphics card only, used or not. |
| PA-232 | The two prices are in dollars, not set by default, with zero allowed. One price covers prompt and completion tokens together. |
| PA-233 | A link holds 16 random bytes, works once for 7 days, and ends when a newer one is issued. Only its hash is stored. A fetch changes nothing, and only the button's `POST` uses it up, atomically. |
| PA-234 | A browser session is a 32-byte random cookie for `/dashboard` only, hidden from scripts, `SameSite=Lax`, and `Secure` except on a loopback address. The service ends it 180 days after the last visit. The existing rate limits do not cover these routes, and the length of the tokens makes one unnecessary. |
| PA-235 | Every answer under `/dashboard` has a policy that allows the service's own style sheet and script only, no embedding, no sniffing, no caching, and no page address sent to another site. Under `/dashboard/open/` only the origin is ever sent, even to the service itself, because the address holds the token. The sign-in `POST` is refused from another site with Hono's `csrf()`. |
| PA-236 | A link that does not work, and a visit without a session, show one plain page that gives no reason. A signed-in browser that opens an old link goes to the dashboard. |
| PA-237 | The Viewers screen is the tenth of `/admin`, opened with `0`, so System stays number 9. The link it shows starts with the address this admin's own client uses. |
| PA-238 | The default notice names the lab's managers. The client shows the notice whenever its text differs from the one the person last closed with OK on that laptop, which also covers the first sign-in and a second laptop. A text an admin wrote is never replaced, and the Viewers screen warns about it. |
| PA-239 | The page is rendered by the service with one escaping path, works without a script, and prints the period's totals with the week shown, not every week. |
| PA-240 | The turn list shows each turn once, in the week and on the day it started, in lab time. |
| PA-241 | The audit log records the adding of a viewer, each link, each use of a link and the removal, by the viewer's id. The screen resolves the name, and shows the id after the removal. Visits are not logged, and the Viewers screen shows the last one. |
| PA-242 | Phase 3's check in the plugin (`forAdmin`) stays: a staff account's window sends no admin request. The service's own check is tested by calling it with a staff key. |

## Gaps and Contradictions in the Architecture

1. **Section 10.3's hours held per project.** A turn can serve several projects. The Usage screen shows machine time and booked hours per project (PA-210).
2. **Section 10.3's machine timings against section 11.2's retention.** Hardware readings are kept a year, request records 90 days. Rates for older periods are missing, and the screen says so (PA-205).
3. **Section 11.2's "coarser detail".** Undefined. The plan uses hourly averages and highest values (PA-204).
4. **Section 8.1's "Basalt's metrics".** The plan reads `/v1/status` only, because the content of `/metrics` was not checked (D-07, PA-201). If the owner wants a figure that only `/metrics` has, its content is checked first.
5. **Section 10.2's People row and section 5.7.** "Disabling accounts" has no undo, because disabling deletes the devices, the profile and the student ID hash. The screen says to add the person again (PA-220).
6. **Section 13.5's certificate expiry and last backup.** Both arrive in Phase 5 (PA-212). The backup state did. The certificate waits for Q-04.
7. **Section 13.3's other program on the GPU.** The readings show the load, and the request chart beside them shows whether the service was busy. Nothing detects the other program.
8. **Field shapes of `/v1/status`.** The names were checked on 2026-12-12. That `engine` is a version string is assumed. Runbook step 2 checks it, and a different shape is a one-line change to the parser.
9. **`statfs` on Windows.** It works in Bun 1.4.5 on macOS, and under Bun on Windows in CI. A throw reads as unknown, and runbook step 4 checks it on the workstation.
10. **Section 8.4's tables.** `hardware_samples` holds GPU readings only, not system readings, and a second table, `hardware_hourly`, holds the coarser detail (PA-202, PA-204).
11. **The service's version.** `service/package.json` says `0.0.0`, and the System screen shows what it says. Versioned releases are section 13.4's, for Phase 5. Since release 0.5.0 it is the version of the release.

14. **Phase 3 names.** Checked against `292dded` on 2026-12-19. No mechanism is missing. These differ from the plan as it was first written:

| Written as | In the merged code | Corrected in |
|---|---|---|
| `IrlRpc` | `IRL_RPC_CONTRACT`. Its error output allows no extra property, so `details` is added in three places | Prerequisites, Task 4 |
| Operation handlers in `plugin/src/server/ops.ts` | `plugin/src/server/setup.ts`. `ops.ts` holds `callOp` only | Tasks 4 to 11 |
| `registerScreen(name, render, keys)` in `tui/index.tsx` | `registerScreen(ctx, name, render, keys, escape?)` in `tui/screen.tsx` | Task 4 |
| No list screen | `createReadScreen` and the account scope of `createScope`. `adminListScreen` follows them, and differs where PA-223 asks for it | Task 4 |
| Routes `admin.{id}` | `admin_projects` sets the pattern `admin_{id}` | Tasks 4 to 11 |
| A file for the Projects screen | Inside `tui/admin.tsx` | Task 4 |
| `wrapText` to be created | It exists, without a hanging indent, and breaks a long word instead of cutting it | Task 4 |
| `formatHours` giving `12.5 h`, and `usageView` | Both names exist for `/records`. The first is reused (`12:30`), and the new view is `adminUsageView` | Task 9 |
| 80 columns of text on a screen | 75, because of the padding and the scroll bar | Global Constraints, every view |
| `user_id` naming the target person | `user_id` is always the signed-in account (PA-117, PA-120) | Global Constraints, Task 6 |
| The service refuses a staff client's operations | The plugin refuses first, and a Phase 3 test requires it (PA-242) | Task 18 |
| The text area possibly in its own file | Inside `tui/profile.tsx` | Task 6 |
| The test name "every /api/admin route refuses a staff device" | It ends with "with forbidden" | Coverage table |

15. **The notice had no memory.** Phase 3 shows it once at a first sign-in and records nothing, so a changed text would reach nobody who is already signed in. Task 16 adds the record (PA-238).
16. **The architecture does not yet describe the dashboard's details.** Commit `292dded` changed sections 11.2 and 11.4 and added D-58. Still to change, as a proposal to the owner: N-07 ("every request requires a device key", with the dashboard's session as the exception), section 8.2 (a `/dashboard` group), section 8.4 (four new tables), section 10.2 (the Viewers screen), section 11.3 (it says that the reverse proxy logs request lines, and the line of a link holds its token, so the proxy must log neither paths nor `Referer` headers under `/dashboard/open/`), D-16 (a changed notice is shown again) and section 12.3 (the threats of the dashboard). Done on 2026-12-22 (commit `3471297`).
17. **The same work on a paid service.** Paid services charge less for prompt tokens than for completion tokens, and less again for repeated ones. One price for both is simple and rough, so the admin enters a blended one, and the page says that it is an estimate.
18. **`Secure` cookies on loopback.** That some browsers drop them on plain HTTP is recalled, not checked. Leaving the attribute out there is safe either way. Runbook step 10 checks that three browsers stay signed in.
19. **Phase 5 and the dashboard.** The TLS proxy must pass the `Host` header on unchanged, because it decides `Secure`, and must not write request paths or `Referer` headers under `/dashboard/open/` to a log, because the path holds the link. The Phase 5 plan states this in its owner prerequisites. Phase 5's migrations become `0009` and `0010`.
20. **Limits that are accepted, and not fixed.** A person who has a link before its owner uses it can sign in with it, and the owner then finds that it does not work. Removal and a new link repair that. A stolen cookie works until the viewer is removed. A site under the same parent domain can plant a junk `irl_dashboard` cookie, which denies access until the cookies are cleared. This matters if the host ends up under a university domain (Q-04). Without JavaScript, a double press on a slow connection loses the sign-in. A mail scanner that runs the page and presses its button uses the link up. Managers have no sign-out, so on a shared computer the access lasts until an admin removes the viewer. Many simultaneous reloads by a signed-in viewer hold up other requests, replies included, because the service has one thread, and removing the viewer stops it. A page that is already open, printed or saved keeps its figures after the viewer's removal. A browser may log one content security policy message for its own `/favicon.ico` request, which is not a failure. Disabling an admin does not end a dashboard session that they opened for themselves. Until phase 5, cookies on loopback are shared by every port of that computer. A browser that drops the answer of the first press needs a new link. Behind TLS, a browser that sends no `Sec-Fetch-Site` cannot sign in, because its `Origin` never matches what the service sees. Turns from before the new notice are shown too, and only the installations of the acceptance tests have any. The failed share covers 90 days although the daily totals count errors for a year, as the design decides. A client below the minimum version cannot learn which device is its own, so the Devices screen warns that an own device may be the one in use. If it is removed, the client stays `client_too_old` with its account and key until it is updated, and only then signs out. At 10 terminal rows or fewer, the header and key lines of an admin list can leave no room for its rows.

### Open for the owner

12. **The client's version for Phase 4.** This plan does not move the client version that Phase 3 set (PA-94). The owner decides whether the Phase 4 release raises it. It has to rise before the first manager gets a link, so that `client.min_version` can require a client that shows the new notice. Answered by PA-313 and PA-340: releases since 0.5.0 carry one version for the service and the client.
13. **Q-10.** How admins learn of failures away from the screens stays open. The System screen counts security events, and the Hardware and System screens show a down model, but nothing reaches an admin who is not looking. Phase 5 added alerts in the status line, the log and the Windows Event Log. A further channel is still open.
21. **The status line of `ARCHITECTURE.md`.** It still says that phase 4 is not built. This plan does not change that document, so the owner decides when to update the line. Done on 2026-12-22.

## Self-Review

1. **Spec coverage.** Every row of section 10.2 that Phase 3 does not build, every item of section 10.3, and every rule of section 10.4 maps to a task and a named test in the coverage table. Section 8.2's role check is the existing route loop. Section 11.2's hardware retention is Task 1. Section 13.5's System items are Task 11, with the certificate and backup as not set up. Section 19's exit criterion is Task 18's first test. Every section, access rule and anti-goal of the dashboard design maps to a task and a named test in the second coverage table.
2. **Step scan.** Each test step names its tests and their key values. Each code step names its signatures, its files and the values the spec or this plan pins. The copy that a person reads is given where a screen's meaning depends on it, and left to the worker where only wording is at stake (setting labels, audit sentences), with rules and examples.
3. **Type consistency.** `EngineReading`, `EngineStatusReader`, `Telemetry`, `telemetryOf`, `AdminUsageResponse`, `usageBetween`, `heldTime`, `usageWindow`, `requestCounts`, `gpuEnergy`, `projectsOfTurns`, `DashboardData`, `dashboardData`, `AdminViewer`, `ViewerLinkResponse`, `AdminHardwareResponse`, `AdminSystemResponse`, `AdminCurrentTurnResponse`, `SettingInfo`, `SETTING_INFO`, `AUDIT_ACTIONS`, `SECURITY_EVENT_TYPES`, `ADMIN_SCREENS`, `AdminScreenId`, `AdminListRow`, `adminListScreen`, `table`, `sparkline` and `TextEditor` are each defined once and used by those names. RPC operation names are the `IrlApi` method names in snake case with the prefix `admin_`.
4. **Review Focus.** Each of the seven lines has a named test in the task that owns the code: Tasks 1 and 3 (Review Focus 1 and 2), Tasks 6 and 7 (3), Tasks 2 and 10 (4), Tasks 4, 6 and 8 (5), Task 14 (6), Tasks 13 and 17 (7).
5. **Proportion.** The plan gives interfaces, definitions, copy and test names, and no function bodies. Its length is close to the Phase 3 plan's for a comparable number of tasks.
