# Phase 4: Admin Screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, built test-first, reviewed by a fresh reviewer, and committed once at its end.

- **Status:** Written on 2026-12-12 during the owner's absence, under the owner's delegation. Every value this plan chose is a Proposed plan assumption (PA-201 to PA-226), decided during the owner's absence on 2026-12-12, for the owner to review. The build may start before that review, because every assumption is cheap to change at this stage. The plan was reviewed in two rounds by fresh reviewers on 2026-12-12. Each round's Blocker and Should fix findings were fixed, those of round 2 without a third review, so the build's reviewers check the shared list screen of Task 4, the RPC error details and the settings catalog with particular care.
- **Last updated:** 2026-12-12. Based on main at commit `0adbf5a` (Phases 0 to 2 built and accepted, the Phase 3 plan merged, the Phase 3 build in progress on another branch). The facts about Basalt's status endpoint were checked on the workstation on 2026-12-12.

**Goal:** Build section 19's phase 4: the admin screens of section 10.2 that Phase 3 does not build (People, Devices, Bookings, Usage, Hardware, Settings, Audit log and System), the usage and hardware views of section 10.3, and the service changes they need, so that the service is run from the admin screens.

**Architecture:** The service gains a telemetry module that reads Basalt's `GET /v1/status` every 15 seconds and keeps small numeric rows with retention, a usage statistics module over the turns, bookings and daily totals it already keeps, a hardware statistics module over the readings and its own request records, and a system summary. Four admin routes are added and two are extended. The plugin gains one screen per section 10.2 row, each a thin TUI file over a pure view function in `plugin/src/view/`, reached from the `/admin` menu that Phase 3 built. Every action goes to the service, which checks the role and every rule. The screens only show what the service reports and ask before far-reaching actions.

**Tech Stack:** TypeScript (strict), Bun 1.4.5, `bun test`, Hono 4.13.23, Zod 4.6.7 (its `z.toJSONSchema` for the settings catalog), bun:sqlite, the shared schemas in `shared/`, and the Phase 3 plugin on OpenCode v2.5.1's plugin API (Solid and OpenTUI as OpenCode provides them).

**Spec:** `ARCHITECTURE.md` (sections 4.5, 5.1, 5.4, 5.7, 8.1, 8.2, 8.4, 10.2 to 10.4, 11.2, 12, 13.3 to 13.5, 17 to 19, decisions D-07, D-10, D-20, D-28, D-30 and D-46), `WORKFLOW.md`, the Phase 3 plan `docs/plans/phase-3-client.md` (its Design, File Structure, Tasks 7, 11 and 12, and Plan Assumptions, PA-70, PA-71, PA-85 and PA-97 in particular), and the Phase 2 plan `docs/plans/phase-2-sharing-rules.md` (the admin routes and maintenance rules, OQ-2, PA-41 and PA-42). Names and paths of the service are those of the code at `0adbf5a` plus the Phase 3 plan's additions.

## Global Constraints

- **Dependencies.** No new runtime or development dependency. Service runtime dependencies stay exactly `hono` and `zod`. The plugin keeps the dependencies the Phase 3 plan gives it. Hardware readings come from Basalt's own status endpoint, so no tool such as `nvidia-smi` is run.
- **Tests stay offline and deterministic (WORKFLOW.md).** No test reaches Basalt, OpenCode or the network. Service tests use the harness's fake engine status (Task 1) and `FakeClock`. Plugin tests use Phase 3's `startTestService()` and `createFakeHost`. Disk space is read through an injected function in tests.
- **Privacy (D-07, section 11).** Hardware rows hold numbers only. The service never reads Basalt's `/metrics`, and never reads or stores any text from `/v1/status` except the engine version and the GPU name, which it keeps in memory. No screen shows a conversation, a prompt or a profile it was not asked to open (section 10.3). The student ID crosses the plugin's RPC once, in the add-person dialog, and is never stored, logged or put in the client state. A one-time code crosses it once, back to the dialog that shows it.
- **TUI imports (Phase 3 PA-87).** Files in `plugin/src/tui` and `plugin/src/view` import `@irl/shared` as types only (`import type`), because Phase 3's imports test allows only host modules and relative files at runtime there. A list of values a screen needs at runtime, such as the window cycles or the audit groups, is written in the view file. Server-part files and tests import `@irl/shared` normally.
- **The screen enforces no rule (section 10.4).** The service checks the admin role on every call and every rule behind every action. A screen sends the request and shows the service's answer, its refusal message included.
- **Screens (section 10.4).** Every screen works with the keyboard alone, writes every state in words, fits 80 columns, and behaves the same inside VS Code. Pure view functions in `plugin/src/view/` produce every line, and their tests check that no line is wider than 80 columns with 80-character display names, device names and project names. A selected row is marked with `>`, never by color alone. List rows are laid out at 78 columns, because the list screen puts a two-column marker before each row, so each view test's width check applies 78 columns to rows and 80 to other lines.
- **Times (S-23).** Screens show times in the lab's time zone, from the response's `time_zone` or `status.time_zone`, never the laptop's. Requests carry times in UTC ending in `Z` (PA-51). Where a screen needs the current time, for an age or a list of start times, it uses the service's (`status.now`, or the response's own time), because the laptop's clock may differ from the workstation's.
- **Test sketches.** A test whose body below is `/* ... */` is specified by its name and its task's Interfaces block: the worker writes the arrange, act and assert steps that prove the name, and the reviewer checks that they do.
- **Repository text** contains no personal names, emails, home directory paths, real hostnames or internal addresses. Example student IDs are `0000000` and `0000001`. Test people are "Person A", "Person B" and "Person C".
- **No attribution lines** in commits, files or pull requests.
- **Numbering.** Plan assumptions start at PA-201, because the Phase 3 build adds its own from PA-101. Phase 4 adds one migration, the next free number after Phase 3's, expected to be `0006`.

## Review Focus

1. **Basalt's status endpoint hangs, fails or answers an unexpected shape.** The sampler must never run two reads at once or block the service, must write no row for a failed read, and must log the failure once, not every 15 seconds. The screens must say there is no reading, not show zeros. Tests added to Task 1.
2. **Gaps from restarts and outages.** A service restart, a crash in the middle of an hour, or a long downtime must leave blank points in the reading and rate charts, never zeros or invented values, and the hourly rollup must run once per hour across restarts. Tests added to Tasks 1 and 3.
3. **An admin acts on data that changed since the screen loaded.** Ending a turn that changed hands, cancelling a booking that already ended, or saving a profile that the person changed meanwhile: the service refuses, and the screen shows the service's message and reloads, except the profile text area, which keeps the admin's text. Tests added to Tasks 6 and 7.
4. **A daylight saving change inside a window.** The lab's time zone observed one on 2026-11-01. The busiest hours, the usage window's first day and the chart labels must follow lab local time across it. Tests added to Tasks 2 and 10.
5. **An admin locks themselves or the lab out.** Removing the device in use, demoting oneself, or disabling or demoting one of the last two admins. The service refuses what section 5.1 forbids, and the screen explains. Removing the device in use warns first and then signs the client out cleanly, and raising the minimum client version above the admin's own warns that this client loses the model, while its admin screens keep working so the admin can lower it again. Tests added to Tasks 4, 6 and 8.

## Owner Decisions Recorded

- None yet. The owner is asked to review PA-201 to PA-226, and the items under "Open for the owner" in Gaps and Contradictions.

## Prerequisites

| Item | Expected |
|---|---|
| Phase 3 | Built, accepted and merged into main. The full suite passes and `bun run typecheck` is clean. |
| Phase 3 names | Each row of the next table exists with the shape the Phase 3 plan gives it. |
| Basalt | 0.7.2 on the workstation, with `GET /v1/status` behind the engine key, as checked on 2026-12-12. |

The Phase 3 plan may change during its build. This plan relies on the names below. Task 1 Step 1 checks each row against the merged code before any Phase 4 code is written (PA-226).

| Phase 3 name | Phase 3 source | Used by tasks |
|---|---|---|
| `ClientState`, with `account.userId`, `account.role` and `status.time_zone` | Design, Task 5 | 4 to 11 |
| `IrlRpc` with the methods `snapshot` and `call` and the events `state`, `toast` and `ask`. The error output of `call` is `{ ok: false, code, message }`, and Task 4 adds `details` | Design (PA-88) | 4 to 11 |
| `IrlApiError` keeps the service's error code and `details`, or Task 4 adds them | Task 4 | 4 to 11 |
| `RpcOps` in `plugin/src/rpc-ops.ts`, and the operation handlers in `plugin/src/server/ops.ts` | Task 5 | 4 to 11 |
| `IrlApi`, `createIrlApi` and `IrlApiError` in `plugin/src/core/api.ts`, with `me`, `adminProjects`, `adminCreateProject` and `adminUpdateProject` | Task 4 | 4 to 11 |
| `registerScreen(name, render, keys)` in `plugin/src/tui/index.tsx`, a route with a key layer whose Escape returns (PA-71), and whose key handlers can read and change state that the screen's render also reads | Task 7 | 4 to 11 |
| `createServerSetup` in `plugin/src/server/setup.ts`, run on the fake host, so tests can read `snapshot()`, emitted events and storage | Task 5 | 4 to 12 |
| The TUI imports rule and its test `plugin/test/tui/imports.test.ts` (PA-87) | Task 7 | 4 to 11 |
| The client's own version, the `client_version` option (PA-94), and what the server part still sends while `service` is `client_too_old` | Task 5, Task 8, Task 13 | 8 |
| Custom dialogs with their own key layers (PA-70), select and prompt dialogs, and toasts | Task 7, Task 11 | 4 to 11 |
| `fitLine(text, width)` and `cutName(name, max = 20)` in `plugin/src/view/width.ts` | Task 7 | 4 to 11 |
| `formatLocalTime`, `formatDay` and `formatCountdown` in `plugin/src/view/time.ts` | Task 7 | 4 to 11 |
| `adminMenu(role)` in `plugin/src/view/admin.ts`, `/admin` in `plugin/src/tui/admin.tsx`, and the Projects screen with its keys `a`, `r` and `x` | Task 12 (PA-85) | 4 |
| The full-screen text area of `/profile` in `plugin/src/tui/profile.tsx`: Ctrl+S saves, Escape asks before discarding (PA-97) | Task 9 | 6, 8 |
| The sign-out path taken when the device key stops working | Task 8 | 4 |
| `startTestService()` in `plugin/test/support/service.ts` and `createFakeHost` in `plugin/test/support/fake-host.ts` | Task 4 | 4 to 12 |
| The Phase 3 end-to-end test and its folder | Task 15 | 12 |
| `GET` and `PUT /api/admin/users/:id/profile`, `ProfileResponse.digest`, `PutProfileRequest.base_digest`, and the refusal `invalid_state` with reason `profile_changed` | Task 2 | 6 |
| `ProjectInfo`, `BookingInfo.project`, `bookings.project_id`, `requests.project_id` and `daily_project_totals` (migration `0005`) | Task 3 | 2, 7, 9 |
| The settings `client.recommended_version`, `notice.recorded_text` and `notice.usage_rules_text` | Task 1 | 8, 11 |
| The audit actions `profile.changed`, `project.created` and `project.updated` | Tasks 2 and 3 | 5 |
| Migrations `0003` to `0005` | Tasks 1 to 3 | 1 |

## Scope

In scope: the telemetry module and the hardware tables (Task 1), usage statistics (Task 2), hardware statistics (Task 3), the Devices screen with the shared admin list (Task 4), the Audit log screen with its service filters (Task 5), the People screen with admin profile editing (Task 6), the Bookings screen with the current-turn route (Task 7), the Settings screen with the settings catalog (Task 8), the Usage screen (Task 9), the Hardware screen (Task 10), the System screen with the system summary (Task 11), and an end-to-end test with the acceptance runbook (Task 12).

Out of scope: certificate expiry and the last backup, which Phase 5 sets up (the System screen shows them as not set up, PA-212), alerts that reach admins away from the screens (Q-10, open), a Grafana setup (D-10, deferred), an admin export of usage data (PA-225), re-enabling a disabled account (section 5.7, PA-220), and the client's version number for the Phase 4 release (Gaps item 12).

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
| 10.4 Keyboard alone, words, 80 columns | 4 to 11 | `view/*.test.ts` | "no ... line is wider than 80 columns" in each view test file |
| 10.4 The same inside VS Code (V-21) | 12 | `docs/runbooks/phase-4-acceptance.md` | step "Each screen in a plain terminal and in VS Code" |
| Privacy: no student ID or code left on the laptop | 12 | `docs/runbooks/phase-4-acceptance.md` | step 8, the search for the test student ID and code |
| 10.4 The screen enforces no rule | 12 | `e2e/admin.test.ts` | "every admin operation from a staff client is refused by the service, not by the plugin" |
| 8.2 The service checks the admin role | 2, 3, 7, 11 | `service/test/http/admin.test.ts` (existing loop) | "every /api/admin route refuses a staff device" |
| 11.2 Hardware readings: fine for 2 days, coarser for a year | 1 | `service/test/records/retention.test.ts` | "11.2: fine hardware samples go after 2 days and hourly rows after 365, after the rollup" |
| 13.3 Disk warning at 80 percent | 11 | `service/test/stats/system.test.ts` | "disk space comes from statfs of the data folder and warns at 80 percent" |
| 19 Phase 4 exit: the service is run from the admin screens | 12 | `e2e/admin.test.ts` | "an admin runs the lab from the admin screens" |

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
| `uptime_s` | `engineUptimeS` | No, current reading only |
| `engine` (string, at most 64 characters) | `engineVersion` | No, current reading only |

`last_timings`, `concurrency`, `activity` and every other field are ignored. `/metrics` is never read, because its request list was not checked for content (D-07).

`start()` reads at once, and then a read starts every 15 seconds, counted from the previous read's start. A tick that finds a read in flight is skipped, so reads never overlap. A successful read inserts one row into `hardware_samples` and becomes the current reading, kept in memory. A failed read writes no row. The first failure of a stretch is logged at level `warn` as `telemetry.read_failed` with a reason (`timeout`, `status`, `body` or `network`), and the first success after it at level `info` as `telemetry.read_recovered` with the length of the stretch in seconds. Neither is an error, because the Phase 2 end-to-end test fails on any error line and a test service has no engine to read. When a sample falls in a later UTC hour than the previous one, every complete hour not yet rolled up is written to `hardware_hourly` with its sample count and the average and highest of each metric. The retention job rolls up every complete hour before it deletes fine samples, so a restart after a long downtime loses no hour.

Tokens per second and time to first token come from the service's own request records, not from Basalt. The gateway already measures `busyMs` (dispatch to end) and `ttftMs` (dispatch to first token). Migration `0006` stores `busy_ms` per request, so decode time is `busy_ms - ttft_ms`.

`installTelemetry(ctx, { read, background })` sets `ctx.telemetry` the way `installSharing` sets `ctx.sharing`. `startService` installs it with the real reader and starts it after `sharing.start()`. A test that injects a model probe without a status reader gets a reader that always fails, so it never reaches the real engine. The test harness installs it with a fake reader that tests control.

### Usage definitions (PA-206, PA-207, PA-210)

`GET /api/admin/usage?days=7|30|90|365` (default 30) computes these figures from the tables the service already keeps. Every source is kept for at least 365 days by default, so the longest window is complete.

| Figure | Definition |
|---|---|
| Window | The last `days` lab-local days, today included: from the lab-local midnight `days - 1` days before today, to now. |
| Held hours | For each turn, the part of `[started_at, ended_at]` (to now while open) inside the window. |
| Turns | Turns that started in the window, counted by kind. |
| Booked hours | For each booking whose `start_at` is in the window and whose state is `active`, `completed`, `released` or `no_show`: `end_at - start_at`. Scheduled bookings are not counted. Cancelled bookings, whoever cancelled them and whenever, are counted in neither booked nor used hours, and the screen says so. The turn of a booking cancelled under way still counts in held hours. |
| Used hours | For the same bookings: from `started_at` to the earlier of `end_at` and `ended_at` (to now while active). A no-show uses nothing. |
| No-shows | Bookings in state `no_show` whose `start_at` is in the window. |
| Quiet releases | Turns that ended in the window with reason `walk_up_quiet`, `booked_quiet` or `booked_quiet_final`. |
| Queue waits | For turns that started in the window with `queued_at` set: `started_at - queued_at`. The count, the median (the mean of the two middle values for an even count, rounded to whole milliseconds) and the longest. A person who left the queue before their turn is not counted. |
| Busiest hours | Held time added to the lab-local hour of day in which it fell: 24 values in milliseconds. |
| Requests, machine time, tokens | From `daily_totals` for the lab-local days of the window: `request_count`, `busy_ms`, `prompt_tokens`, `completion_tokens`. |
| Per project | From `daily_project_totals` for the same days: requests, machine time and tokens, plus the booked hours of bookings with that project. A "No project" row holds what the daily totals count beyond the project totals. |

A turn has no project, so held hours are per person only, and the project table reports machine time and booked hours (PA-210). People are listed with every figure for every person with a non-zero one in the window, disabled people included under the name the service now holds, sorted by held hours, highest first.

Busiest hours walk each held interval in pieces that end at UTC quarter-hour boundaries, and add each piece to the lab-local hour of its start. Every real time-zone offset is a whole number of quarter hours, so no piece crosses a local hour. The local hour comes from one `Intl.DateTimeFormat` built per call, because `localMinuteOfDay` builds one per call and a year of turns has tens of thousands of pieces.

### Hardware series (PA-205, PA-208)

`GET /api/admin/hardware?window=1h|24h|7d|30d|365d` (default `24h`) answers 72 points per series, from `to - span` to `to = now`, each covering `bucket_ms = span / 72`. Every source is read over the half-open span `[from, to)`, and a row at time `t` falls in point `floor((t - from) / bucket_ms)`, so a row at exactly `to` is left out. `hardware_hourly.hour` is the epoch milliseconds of its UTC hour's start. The GPU series read fine samples when `from` is within `retention.hardware_fine_days`, and hourly rows, by their hour's start, otherwise.

| Series | Source rows | Point value |
|---|---|---|
| `gpu_util_pct`, `vram_used_mib`, `gpu_temp_c`, `gpu_power_w` | Fine samples, or hourly rows | `avg` and `max` arrays. From hourly rows the average is weighted by `samples`. |
| `tokens_per_s` | Requests with outcome `ok`, `ttft_ms` set, `busy_ms > ttft_ms` and `completion_tokens > 0` | `sum(completion_tokens) * 1000 / sum(busy_ms - ttft_ms)` |
| `ttft_ms` | Requests with `ttft_ms` set | Average |
| `requests` | Requests with an outcome other than `refused` | Count, or null before the request retention |
| `errors` | Requests with outcome `error` | Count, or null before the request retention |

A point with no row is null for the GPU and rate series and 0 for the counts. Requests are bucketed by `started_at`. Request rows are kept for `retention.requests_days` (90 by default), so a point that starts before `now` minus that period is null in every request series, counts included, and the response says how many days that is.

### Admin screens (PA-216 to PA-223)

`/admin` lists the nine screens of section 10.2 in its order, with fixed numbers: 1 People, 2 Devices, 3 Bookings, 4 Projects, 5 Usage, 6 Hardware, 7 Settings, 8 Audit log, 9 System. Up, Down and Enter open a screen, and a digit opens its screen directly. The menu lists only the screens whose route is registered, so it is correct at every step of the build.

Every list screen uses the same keys (PA-217):

| Key | Action |
|---|---|
| Up, Down, Page Up, Page Down | Move the selection, or scroll a screen without rows |
| Enter | Open the selected row's action menu: a select dialog listing its actions with their keys |
| `r` | Refresh |
| `n` | Rename, where renaming exists |
| `x` | The selected row's destructive action, always after a confirmation |
| Escape | Back to the previous view (PA-71) |

| Screen | Other keys | Routes |
|---|---|---|
| People | `a` add, `n` rename, `o` change role, `c` issue a code, `p` profile, `x` disable | `GET`, `POST /api/admin/users`, `PATCH /api/admin/users/:id`, `POST .../disable`, `POST .../codes`, `GET`, `PUT .../profile`, `GET /api/admin/devices` |
| Devices | `f` filter by person, `x` remove | `GET /api/admin/devices`, `DELETE /api/admin/devices/:id`, `GET /api/client/me` |
| Bookings | `[` and `]` an earlier or later week, `e` end the turn, `m` maintenance mode, `b` block out time, `x` cancel a booking or remove a block | `GET /api/admin/bookings`, `POST .../cancel`, `GET /api/admin/turn`, `POST /api/admin/turn/end`, `GET /api/admin/maintenance`, `PUT .../mode`, `POST`, `DELETE .../blocks` |
| Projects (Phase 3) | `a` add, `n` rename, `x` archive or restore | Phase 3's |
| Usage | `w` the next window | `GET /api/admin/usage` |
| Hardware | `w` the next window | `GET /api/admin/hardware` |
| Settings | Enter edits, `d` restores the default | `GET /api/admin/settings`, `PUT /api/admin/settings/:key` |
| Audit log | `[` and `]` newer or older entries, `f` filter by kind, `u` filter by person, `c` clear the filters | `GET /api/admin/audit`, `GET /api/admin/audit/verify`, `GET /api/admin/users`, and `GET /api/admin/settings` for labels (from Task 8) |
| System | none beyond `r` | `GET /api/admin/system`, `GET /api/admin/security-events`, `GET /api/admin/users` |

Screens load on open, after each action and on `r`. The Hardware screen also refreshes every 15 seconds while it is open (PA-223). A load that fails keeps the last data on screen and shows the service's message, or `Could not reach the lab service. Press r to try again.` A refused action shows the service's message as an error toast and reloads.

### Text charts (PA-209)

A chart is one line of 72 block characters, `▁▂▃▄▅▆▇█`, one per point, with a blank for a point with no reading. Below it, an axis line gives the window's start at the left and its end at the right, in lab time (`formatLocalTime` for `1h` and `24h`, `formatMonthDay` for `7d` and `30d`, `formatMonthYear` for `365d`). Above it, a caption gives the values in words, for example `GPU load: now 87 percent, average 42, highest 100.` GPU load scales from 0 to 100 and video memory from 0 to the total. Every other series scales from 0 to the window's highest point. Each screen with charts says once: `Blank columns mean no reading.`

### File Structure

```
shared/src/
  api/admin.ts                    AUDIT_ACTIONS, SECURITY_EVENT_TYPES, audit query and response, AdminCurrentTurnResponse,
                                  SettingInfo and SettingsResponse.catalog (Tasks 5, 7, 8)
  api/admin-stats.ts              usage, hardware and system schemas (Tasks 2, 3, 11)
  index.ts                        exports admin-stats (Task 2)
service/src/
  db/migrations.ts                + 0006 (Task 1)
  settings.ts                     + retention.hardware_fine_days, retention.hardware_hourly_days (Task 1)
  settings-info.ts                SETTING_INFO: group, label and unit of every setting (Task 8)
  context.ts                      ServiceContext.telemetry, telemetryOf (Task 1)
  main.ts                         installs and stops telemetry (Task 1)
  telemetry/engine-status.ts      the /v1/status reader and parser (Task 1)
  telemetry/samples.ts            sample rows and the hourly rollup (Task 1)
  telemetry/index.ts              the sampler, installTelemetry (Task 1)
  records/requests.ts             stores busy_ms (Task 1)
  records/retention.ts            rollup, then hardware deletes (Task 1)
  records/audit.ts                listAudit order, cursors and filters, AuditAction from shared (Task 5)
  records/security-events.ts      SecurityEventType from shared (Task 5)
  stats/usage.ts                  usageStats (Task 2)
  stats/hardware.ts               hardwareStats (Task 3)
  stats/system.ts                 systemSummary (Task 11)
  http/routes/admin-stats.ts      GET /api/admin/usage, /hardware, /system (Tasks 2, 3, 11)
  http/routes/admin.ts            audit query, settings catalog (Tasks 5, 8)
  http/routes/admin-sharing.ts    GET /api/admin/turn (Task 7)
  http/app.ts                     registers admin-stats routes (Task 2)
service/test/support/harness.ts   fake engine status (Task 1)
plugin/src/
  core/api.ts                     admin methods (Tasks 4 to 11)
  rpc-ops.ts, server/ops.ts       admin_* operations (Tasks 4 to 11)
  view/width.ts                   + wrapText (Task 4)
  view/table.ts                   column layout at a fixed width (Task 4)
  view/chart.ts                   sparkline, hourChart, axis (Tasks 9, 10)
  view/admin.ts                   ADMIN_SCREENS, adminMenu (Task 4)
  view/admin-devices.ts, audit.ts, people.ts, admin-bookings.ts, settings.ts, admin-usage.ts, hardware.ts, system.ts
  tui/admin-list.tsx              the shared list screen (Task 4)
  tui/text-editor.tsx             the full-screen text area, moved from profile.tsx if needed (Task 6)
  tui/admin-devices.tsx, admin-audit.tsx, admin-people.tsx, admin-profile.tsx, admin-bookings.tsx,
  tui/admin-settings.tsx, admin-usage.tsx, admin-hardware.tsx, admin-system.tsx
docs/runbooks/phase-4-acceptance.md   (Task 12)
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

### Settings added (D-30)

| Key | Default | Schema |
|---|---|---|
| `retention.hardware_fine_days` | `2` | integer, 1 to 30 |
| `retention.hardware_hourly_days` | `365` | integer, 1 to 3650 |

### Routes added or changed

| Method and path | Credential | Task |
|---|---|---|
| `GET /api/admin/usage?days=` | Admin | 2 |
| `GET /api/admin/hardware?window=` | Admin | 3 |
| `GET /api/admin/audit` gains `order`, `before_id`, `action` and `user_id` | Admin | 5 |
| `GET /api/admin/turn` | Admin | 7 |
| `GET` and `PUT /api/admin/settings` gain `catalog` | Admin | 8 |
| `GET /api/admin/system` | Admin | 11 |

Every new route sits under `/api/admin/*`, so the existing body limit, `requireDevice` and `requireAdmin` guard it, and the existing test that loops over `app.routes` covers it.

---

### Task 1: Hardware readings on the service

**Files:**
- Create: `service/src/telemetry/engine-status.ts`, `service/src/telemetry/samples.ts`, `service/src/telemetry/index.ts`
- Modify: `service/src/db/migrations.ts`, `service/src/settings.ts`, `service/src/context.ts`, `service/src/main.ts`, `service/src/records/requests.ts`, `service/src/records/retention.ts`, `service/test/support/harness.ts`, `service/test/support/sharing-harness.ts`, `service/test/scheduler/no-real-clock.test.ts`, `service/test/privacy/no-content.test.ts`
- Test: `service/test/telemetry/engine-status.test.ts`, `service/test/telemetry/sampler.test.ts`, `service/test/db/migration-0006.test.ts`, `service/test/records/requests.test.ts`, `service/test/records/retention.test.ts`, `service/test/main.test.ts`

**Interfaces:**
- Consumes: `Clock`, `Logger`, `ServiceContext`, `config.engine.base_url`, the engine key, `RequestRecord.busyMs`, `runRetention`.
- Produces:
  - `EngineReading = { gpuName: string | null, gpuUtilPct: number | null, vramUsedMib: number | null, vramTotalMib: number | null, gpuTempC: number | null, gpuPowerW: number | null, ramUsedGib: number | null, ramTotalGib: number | null, engineUptimeS: number | null, engineVersion: string | null }`.
  - `EngineStatusReader = (signal: AbortSignal) => Promise<EngineReading>`, which throws when there is no reading.
  - `createEngineStatusReader(o: { baseUrl: string, apiKey: string, fetchImpl?: typeof fetch }): EngineStatusReader` and `parseEngineStatus(body: unknown): EngineReading`, which throws when `body` is not an object or when every stored field (load, video memory used and total, temperature, power) is null.
  - `insertSample(db: Db, at: number, r: EngineReading): void` (`INSERT OR IGNORE`) and `rollUpHours(db: Db, beforeMs: number): number`, which writes every complete hour after the newest hourly row and before `beforeMs`, with `INSERT OR IGNORE`, and returns how many it wrote.
  - `HARDWARE_SAMPLE_INTERVAL_MS = 15_000`, `HARDWARE_READ_TIMEOUT_MS = 3_000`.
  - `Telemetry = { start(): void, stop(): void, sampleOnce(): Promise<void>, latest(): { at: number, reading: EngineReading } | null, failingSince(): number | null, startedAt: number }`. `startedAt` is the clock's time at install, used as the service's start.
  - `installTelemetry(ctx: ServiceContext, o: { read: EngineStatusReader, background: boolean }): Telemetry`, `telemetryOf(ctx): Telemetry`, and `ServiceContext.telemetry?: Telemetry`.
  - `startService(configPath, opts?: { clock?, probe?, readStatus?: EngineStatusReader })`.
  - Harness: `createTestContext` returns `engineStatus: { read: EngineStatusReader, set(r: EngineReading | "fail" | "hang"): void, reads(): number }`, where `"hang"` settles only when the read's signal aborts, set by default to `TEST_ENGINE_READING`, and passes `background` to the sampler. `createSharingTestContext` passes `engineStatus` through. The harness's `cleanup()` and the sharing harness's `restart()` call `telemetry.stop()` before the database closes, so no sampler of an old context writes to a closed database.

- [ ] **Step 1: Check the prerequisites.** Check every row of the Prerequisites tables against main. A row whose name changed but whose mechanism is the same is mapped to its new name in this plan by the orchestrator before Task 1 continues, and recorded in Gaps and Contradictions. A missing mechanism stops the build and goes back to the owner (PA-226). Note the number of Phase 3's last migration.

- [ ] **Step 2: Write the failing tests.**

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

Also update `service/test/privacy/no-content.test.ts`'s list of request columns with `busy_ms`, and add `service/src/telemetry` to the folders that `service/test/scheduler/no-real-clock.test.ts` scans.

- [ ] **Step 3: Run the tests to verify they fail.** Run: `bun test service/test/telemetry service/test/db/migration-0006.test.ts service/test/records service/test/privacy service/test/main.test.ts service/test/scheduler/no-real-clock.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement.** Append migration `0006` as in the Data model. Add the two retention settings. `recordRequest` writes `busy_ms`. `runRetention` calls `rollUpHours(db, start of the current UTC hour)` first, then deletes `hardware_samples` older than `retention.hardware_fine_days` and `hardware_hourly` rows older than `retention.hardware_hourly_days`, inside its transaction, and reports both counts. The sampler schedules itself with `clock.setTimeout`. Wire `installTelemetry` into `startService` and the harness as the Interfaces block says, and stop it before the database closes.

- [ ] **Step 5: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add hardware readings from the engine status`.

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
  - `usageStats(ctx: ServiceContext, days: UsageDays): AdminUsageResponse` in `service/src/stats/usage.ts`, and `registerAdminStatsRoutes(app, ctx)` in `service/src/http/routes/admin-stats.ts` with `GET /api/admin/usage`.

- [ ] **Step 1: Write the failing tests.**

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

// service/test/http/admin-stats.test.ts
test("GET /api/admin/usage answers each window and refuses another value", async () => { /* days=14 -> 400 invalid_request */ });
test("GET /api/admin/usage validates against AdminUsageResponse", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats/usage.test.ts service/test/http/admin-stats.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `usageStats` with the definitions of the Design section, in TypeScript over a few `SELECT`s bounded by the window, and the route.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add usage statistics for admins`.

### Task 3: Hardware statistics on the service

**Files:**
- Create: `service/src/stats/hardware.ts`
- Modify: `shared/src/api/admin-stats.ts`, `service/src/http/routes/admin-stats.ts`
- Test: `service/test/stats/hardware.test.ts`, `service/test/http/admin-stats.test.ts`

**Interfaces:**
- Consumes: `hardware_samples`, `hardware_hourly`, `requests`, `outages`, `telemetryOf(ctx)`, the retention settings.
- Produces:
  - `HARDWARE_WINDOWS = ["1h", "24h", "7d", "30d", "365d"] as const`, `HardwareWindow`, `HARDWARE_POINTS = 72`, `AdminHardwareQuery = z.object({ window: z.enum(HARDWARE_WINDOWS).default("24h") })`.
  - `AdminHardwareResponse = z.object({ window, from: iso, to: iso, bucket_ms: z.number(), time_zone: z.string(), requests_kept_days: z.number(), service_started_at: iso, current: CurrentReading.nullable(), failing_since: iso.nullable(), series: z.object({ gpu_util_pct: MinMax, vram_used_mib: MinMax, gpu_temp_c: MinMax, gpu_power_w: MinMax, tokens_per_s: Points, ttft_ms: Points, requests: Points, errors: Points }), vram_total_mib: z.number().nullable(), errors_by_code: z.array(z.object({ code: z.string(), count: z.number() })), outages: z.array(z.object({ kind: z.enum(["service", "model"]), started_at: iso, ended_at: iso.nullable() })) })`, where `Points = z.array(z.number().nullable()).length(72)`, `MinMax = z.object({ avg: Points, max: Points })`, and `CurrentReading` is the `EngineReading` fields in snake case plus `at: iso`. `vram_total_mib` is the newest known total in the window.
  - `hardwareStats(ctx: ServiceContext, window: HardwareWindow): AdminHardwareResponse` and `GET /api/admin/hardware`.

- [ ] **Step 1: Write the failing tests.**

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

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats/hardware.test.ts service/test/http/admin-stats.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `hardwareStats` with the series of the Design section: one grouped `SELECT` per source with `(t - from) / bucket_ms` as the point, the averages and counts filled into arrays of 72.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(service): add hardware statistics for admins`.

### Task 4: The Devices screen and the admin list

**Files:**
- Create: `plugin/src/view/table.ts`, `plugin/src/view/admin-devices.ts`, `plugin/src/tui/admin-list.tsx`, `plugin/src/tui/admin-devices.tsx`
- Modify: `plugin/src/rpc.ts`, `plugin/src/view/width.ts`, `plugin/src/view/admin.ts`, `plugin/src/tui/admin.tsx`, the Projects screen's TUI file of Phase 3 Task 12, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/table.test.ts`, `plugin/test/view/admin-devices.test.ts`, `plugin/test/view/admin.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `fitLine`, `cutName`, `formatLocalTime`, `formatDay`, `registerScreen`, the dialogs, `IrlApi.me`, the sign-out path of Phase 3 Task 8, `AdminDevice`, `AdminUser`.
- Produces:
  - The error output of the RPC method `call` gains `details?: Record<string, unknown>`, filled from the service's error envelope, so a screen can read `details.constraint` and `details.reason`. `IrlApiError` keeps the service's `code` and `details`.
  - `wrapText(text: string, width: number, indent = 0): string[]` in `plugin/src/view/width.ts`: words wrapped at `width`, lines after the first indented by `indent`, a word longer than the width cut with `…`.
  - `table(cols: Column[], rows: string[][], width = 80): string[]` with `Column = { title: string, width: number | "rest", align?: "left" | "right" }`: a header line, then one line per row, two spaces between columns, cells cut with `…`.
  - `AdminScreenId = "people" | "devices" | "bookings" | "projects" | "usage" | "hardware" | "settings" | "audit" | "system"`, `ADMIN_SCREENS: Array<{ id: AdminScreenId, title: string }>` in the order of the Design section, and `adminMenu(role, registered: ReadonlySet<AdminScreenId>): string[]`, which numbers each screen by its place in `ADMIN_SCREENS` and lists the registered ones. The line `People, devices, bookings, usage, hardware, settings, the audit log and the system screen arrive in a later version.` is removed.
  - Each screen registers as `admin.{id}`.
  - `AdminListRow<K> = { lines: string[], key: K | null }` in `plugin/src/view/table.ts`: one row of one or more lines, each at most 78 columns. A row whose `key` is null is a heading that the selection skips.
  - `plugin/src/tui/admin-list.tsx`: `adminListScreen<T, K>(spec: { title: string, load(): Promise<T>, view(data: T, selected: K | null): { header: string[], rows: AdminListRow<K>[], detail?: string[] }, actions: Array<{ key: string, label: string, run(ctx: ListCtx<T, K>): void }>, enter?: (ctx: ListCtx<T, K>) => void }): { render, keys }`, with `ListCtx<T, K> = { data: T, selected: K | null, reload(): Promise<void>, say(message: string): void }`. Its result is passed to `registerScreen`. The data, the selected key and the message line live in signals that the render and the key layer share, and the selection is kept by key, so it stays on the same row after a reload. The render draws the header, each row's lines with `> ` before the selected row's first line and two spaces before every other line, the detail lines, the message, and a key line built from `actions`. The key layer handles the keys of the Design section's first table. Enter runs `enter` when given, and opens the action menu otherwise. Every Phase 4 list screen uses it.
  - `devicesAdminView(list: AdminDevice[], o: { currentDeviceId: number | null, filterUserId: number | null, now: number, tz: string }): { header: string[], rows: AdminListRow<number>[] }`, keyed by device id, with `now` from `status.now`.
  - `removeDeviceConfirm(d: AdminDevice, isCurrent: boolean): string`: for another device, `Remove {device} of {person}? It stops working at once, and {person} must enroll it again to use it.` For the current one, `This is the device you are using. Removing it signs you out here, and you must enroll it again.`
  - `IrlApi`: `adminUsers()`, `adminDevices()`, `adminRemoveDevice(id: number)`.
  - RPC operations: `admin_users`, `admin_devices` (output `{ devices: AdminDevice[], current_device_id: number }`), `admin_remove_device` (output `{ signed_out: boolean }`: when the removed device is the current one, the server part takes Phase 3's sign-out path, so `ClientState.service` becomes `signed_out`).
  - The Projects screen renames with `n` and refreshes with `r` (PA-217).

The Devices screen lists every device with its person, platform, last use and enrollment, `this device` on the current one, and `limited until {time}` under first-day limits (section 5.6). `f` opens a select dialog of people, with `Everyone` first.

- [ ] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/table.test.ts
test("a table never exceeds its width and cuts cells with an ellipsis", () => { /* ... */ });
test("right-aligned columns line up", () => { /* ... */ });
test("wrapText wraps at the width and indents the following lines", () => { /* ... */ });

// plugin/test/view/admin-devices.test.ts
test("every device shows its person, platform, last use and enrollment in lab time", () => { /* ... */ });
test("this device and first-day limits are written in words", () => { /* ... */ });
test("the person filter shows only that person's devices and says whose they are", () => { /* ... */ });
test("no devices line is wider than 80 columns with an 80-character device name and person name", () => { /* ... */ });
test("removing the device in use says that it signs you out", () => { /* removeDeviceConfirm(d, true) */ });

// plugin/test/view/admin.test.ts (changed)
test("the admin menu lists the registered screens in section 10.2's order with their numbers", () => {
  /* registered {devices, projects} -> ["2  Devices", "4  Projects"], and no "later version" line */
});
test("PA-217: the Projects key line renames with n and refreshes with r", () => { /* ... */ });
// Phase 3's "/admin for a staff account explains and calls no admin route" stays as it is.

// plugin/test/server/admin-ops.test.ts (startTestService, an admin enrolled with a code)
test("admin_devices names the current device, and admin_remove_device removes any device", async () => { /* ... */ });
test("a refused operation carries the service's code, message and details", async () => {
  /* an operation whose IrlApi call throws IrlApiError with details { reason: "x" } -> { ok: false, code, message, details: { reason: "x" } } */
});
test("Review Focus 5: removing the device in use signs this client out", async () => {
  /* admin_remove_device(current) -> { signed_out: true }, snapshot().service === "signed_out", no stored key */
});
```

Replace Phase 3's test "the admin menu lists only the screens that exist" with the first `admin.test.ts` test above.

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/table.test.ts plugin/test/view/admin-devices.test.ts plugin/test/view/admin.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the view functions, the operations, then `adminListScreen` and the Devices screen as thin layers over them. Register the screen as `admin.devices` and its menu entry.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun test plugin` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Devices screen and the shared admin list`.

### Task 5: The Audit log screen

**Files:**
- Create: `plugin/src/view/audit.ts`, `plugin/src/tui/admin-audit.tsx`
- Modify: `shared/src/api/admin.ts`, `service/src/records/audit.ts`, `service/src/records/security-events.ts`, `service/src/http/routes/admin.ts`, `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/records/audit.test.ts`, `service/test/http/admin-audit.test.ts`, `plugin/test/view/audit.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `AuditEntry`, `AuditVerifyResponse`, `AdminUser`, `adminListScreen`, `AdminListRow`, `wrapText`.
- Produces:
  - In `shared/src/api/admin.ts`: `AUDIT_ACTIONS` (every action of the service's `AuditAction`, Phase 3's three included) `as const` and `AuditAction = (typeof AUDIT_ACTIONS)[number]`, and `SECURITY_EVENT_TYPES = ["enroll_no_match", "enroll_bad_code", "enroll_code_missing", "enroll_rate_limited"] as const` and `SecurityEventType`. The service imports both types from `@irl/shared` and keeps exporting them under the same names, so the typecheck ties every `appendAudit` call to the shared list.
  - `AuditListQuery` gains `before_id: z.coerce.number().int().min(1).optional()`, `order: z.enum(["asc", "desc"]).default("asc")`, `action: z.string().regex(/^[a-z_]+\.([a-z_]+)?$/).optional()` and `user_id: z.coerce.number().int().min(1).optional()`. `after_id` with `desc`, or `before_id` with `asc`, is `invalid_request`.
  - `AuditListResponse` gains `next_before_id: z.number().nullable()`. With `asc`, `next_after_id` is as today and `next_before_id` is null. With `desc`, the reverse.
  - `listAudit(db, opts: { afterId?: number, beforeId?: number, order: "asc" | "desc", action?: string, userId?: number, limit: number }): AuditRow[]`. An `action` ending in `.` matches that group's prefix, and any other matches exactly. `userId` matches `actor_user_id`, a `user` target with that id, and `user_id`, `owner_user_id` or `holder_user_id` in the details, read with `CASE WHEN json_valid(details) THEN json_extract(details, '$.user_id') END`, so a planted row that is not JSON matches nothing and crashes nothing.
  - `AUDIT_GROUPS: Array<{ label: string, prefix: string }>`: `People and roles` (`user.`), `Devices` (`device.`), `One-time codes` (`code.`), `Code requirement` (`require_code.`), `Profiles` (`profile.`), `Projects` (`project.`), `Bookings` (`booking.`), `Turns` (`turn.`), `Maintenance` (`maintenance.`), `Settings` (`setting.`), `Setup` (`setup.`), `Audit log` (`audit.`).
  - `auditSentence(e: AuditEntry, names: ReadonlyMap<number, string>, labels: ReadonlyMap<string, string>, tz: string): string`, from `AUDIT_SENTENCES: Record<AuditAction, ...>`. Names are resolved at view time. A `setting.changed` entry names the setting by its label from `labels`, built from the settings catalog, or by its key when the label is unknown. An account with no known name reads `account {id}`. The setup tool reads `The setup tool`, and the service itself `The service`. An action this client does not know reads `{action}` followed by its details as `key value` pairs.
  - `auditView(o: { entries: AuditEntry[], names, labels, tz, chain: AuditVerifyResponse | null, group: string | null, person: string | null, more: boolean }): { header: string[], rows: AdminListRow<number>[] }`, keyed by entry id. Each row's lines are `{date} {time}  {sentence}`, wrapped at 78 columns by `wrapText` with an indent under the sentence.
  - The chain line: `Audit log: intact, {n} entries checked.` or `Audit log: broken at entry {id}. Entries were changed or removed outside the service.`
  - `IrlApi`: `adminAudit(q)`, `adminVerifyAudit()`. RPC operations `admin_audit` (output the `AuditListResponse` plus `labels: Record<string, string>`, empty until Task 8 fills it from the settings catalog) and `admin_verify_audit`.

The screen shows 50 entries per page, newest first. `]` loads the next older page with `before_id`, and `[` goes back. `f` opens a select of `Everything` and `AUDIT_GROUPS`, `u` a select of people, `c` clears both. The verify call runs when the screen opens and on `r`. The screen also reads the people list for names.

- [ ] **Step 1: Write the failing tests.**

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
test("no audit line is wider than 80 columns, and a long sentence wraps with an indent", () => { /* 80-character names */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_audit passes the order, cursor and filters through", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/records/audit.test.ts service/test/http/admin-audit.test.ts plugin/test/view/audit.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** Move the two type lists to `shared`, extend `listAudit` and the route, then the view, the operations and the screen, registered as `admin.audit`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun test service/test/http service/test/records` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin Audit log screen with newest-first paging and filters`.

### Task 6: The People screen

**Files:**
- Create: `plugin/src/view/people.ts`, `plugin/src/tui/admin-people.tsx`, `plugin/src/tui/admin-profile.tsx`, and `plugin/src/tui/text-editor.tsx` if Phase 3 left the text area inside `plugin/src/tui/profile.tsx`
- Modify: `plugin/src/tui/profile.tsx` (only to use the moved text area), `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/people.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `AdminUser`, `AdminDevice`, `CodeResponse`, `ProfileResponse`, `adminListScreen`, the full-screen text area of PA-97.
- Produces:
  - `peopleView(users: AdminUser[], devices: AdminDevice[], o: { selfUserId: number, tz: string }): { header: string[], rows: AdminListRow<number>[], detail(id: number): string[] }`, keyed by user id. Columns: name, role, status, devices, last used (the newest `last_used_at` of the person's devices, or `never`), and whether a one-time code is needed to enroll (`yes` or `no`). Active people come first by name, then disabled people by the day they were disabled, newest first (PA-220). The admin's own row ends with `(you)`. The detail lines give the day the person was added and, for a disabled person, the day they were disabled.
  - Copy, each a function returning the dialog text:
    - `disableConfirm(name)`: `Disable {name}? This cannot be undone. Their devices, their profile and their stored student ID are deleted, and their future bookings are cancelled. Their records stay for the retention periods. To give them access again, add them as a new person.` The dialog's buttons are `Keep {name}` (selected first) and `Disable {name}`.
    - `roleConfirm(name, to: "admin" | "staff")`: to admin, `Make {name} an admin? Their devices are removed and their unused codes are cancelled. They enroll again with a one-time code.` To staff, `Make {name} staff? They keep their devices and lose the admin screens.`
    - `codeShown(name, code, expiresAt, tz)`: `One-time code for {name}: {code}. It works once, until {time}. Give it to them in person.`
    - `afterAddPrompt(user: AdminUser): string | null`: for an admin, `Issue a one-time code for {name} now? An admin's devices must be enrolled with one.` For staff, null (PA-219).
    - `adminProfileNote(name)`: `{name} is asked to accept your change before their agent uses it.`
  - `IrlApi`: `adminCreateUser(body)`, `adminUpdateUser(id, body)`, `adminDisableUser(id)`, `adminIssueCode(id)`, `adminProfile(id)`, `adminPutProfile(id, body, baseDigest)`.
  - RPC operations: `admin_create_user` (input `{ display_name, student_id, role }`), `admin_update_user`, `admin_disable_user`, `admin_issue_code`, `admin_profile`, `admin_put_profile` (input `{ user_id, body, base_digest }`).
  - If the text area is moved, `TextEditor` in `plugin/src/tui/text-editor.tsx` with props `{ title: string, note?: string, body: string, onSave(body: string): Promise<string | null>, onClose(): void }`, where `onSave` returns an error message or null. `/profile` keeps its behaviour and its Phase 3 tests pass unchanged.

Keys of the People screen are in the Design section. `a` asks for the display name, the student ID and the role in three dialogs, then sends one request, then shows `afterAddPrompt`. `p` sets the person in a signal exported from `plugin/src/tui/admin-profile.tsx` and opens `admin.profile`, which reads it, shows the profile read-only until `e`, which opens the text area with `adminProfileNote` and saves with the shown digest as `base_digest`. A refused save shows the service's message, and the text area keeps the admin's text until the admin leaves it. `n` renames with a prompt prefilled with the current name.

- [ ] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/people.test.ts
test("people show role, status, devices, last use and the code requirement in words", () => { /* ... */ });
test("disabled people come last, newest first, and say disabled", () => { /* ... */ });
test("the admin's own row says you", () => { /* ... */ });
test("disabling states every consequence of section 5.7 and that it cannot be undone", () => { /* ... */ });
test("promotion to admin states that the devices and unused codes are removed (5.4)", () => { /* ... */ });
test("adding an admin is followed by the offer of a one-time code, and adding staff is not", () => { /* ... */ });
test("no people line is wider than 80 columns with an 80-character name", () => { /* ... */ });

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

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/people.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the view, the copy and the operations, then move the text area if needed, then the People and profile screens, registered as `admin.people` and `admin.profile`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun test plugin` and `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin People screen with profile editing`.

### Task 7: The Bookings screen

**Files:**
- Create: `plugin/src/view/admin-bookings.ts`, `plugin/src/tui/admin-bookings.tsx`
- Modify: `shared/src/api/admin.ts`, `service/src/http/routes/admin-sharing.ts`, `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/http/admin-sharing.test.ts`, `plugin/test/view/admin-bookings.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `ctx.turns.current()`, `AdminBooking` (with Phase 3's `project`), `MaintenanceResponse`, `CreateBlockResponse`, `ClientState.status`, `adminListScreen`.
- Produces:
  - `AdminCurrentTurnResponse = z.object({ turn: z.object({ id: z.number().int(), holder_user_id: z.number().int(), holder_display_name: z.string(), kind: z.enum(["walk_up", "booked"]), started_at: iso }).nullable() })` and `GET /api/admin/turn`.
  - `adminBookingsView(o: { bookings: AdminBooking[], maintenance: MaintenanceResponse, status: StatusResponse | null, from: number, to: number, tz: string, now: number }): { header: string[], rows: AdminListRow<{ kind: "booking" | "block", id: number }>[] }`, with `now` from `status.now`. The header has a now line (`Now: free.`, `Now: in use by {name}, {walk-up or booked} turn since {time}.`, or `Now: reserved for {name} until {time}.`, from `status.machine`), a maintenance line (`Maintenance mode: off.` or `Maintenance mode: on. No turns start, and bookings are cancelled as they start.`), and the window (`Bookings from {day} to {day}`). The rows are the bookings in the window by start, with day, start and end, owner, project, and state in words, from `state` and `end_reason`: `scheduled`, `under way`, `completed`, `released early` (`early_end`), `released for quiet` (`booked_quiet`, `booked_quiet_final`), `ended by an admin` (`admin_ended`), `no-show`, `cancelled by the owner`, `cancelled by an admin`, `cancelled for maintenance`, `cancelled when the account was disabled` (`account_disabled`), and the state alone for any other reason, then a `Maintenance blocks` heading row (key null) and the blocks not yet over, with `removed` for a removed one.
  - `CreateBlockRequest.start_at` also accepts `"now"`, which the service reads as its own current minute, so neither a confirmation that crosses a minute nor a laptop clock behind the workstation's makes the block start in the past.
  - `blockChoices(now: number, tz: string): { days: Array<{ label: string, day: string }>, starts(day: string): Array<{ label: string, at: number | "now" }>, ends(startAt: number): Array<{ label: string, at: number }> }`: days are today and the next 13 lab-local days. Starts are, for today, `Now` and then every later quarter hour of the day, and for another day every quarter hour of it. Ends are every quarter hour after the start, up to 24 hours after it, with `Now` read as the current minute. `now` is `status.now`.
  - `overlapping(bookings: AdminBooking[], startAt: number, endAt: number): AdminBooking[]`: the scheduled or active bookings that overlap, for the preview only. The service decides what is cancelled.
  - Copy: `cancelConfirm(b, tz)` (`Cancel {owner}'s booking on {day}, {start} to {end}? They are told in the client, and the unused time is credited back.` and, for one under way, `Their turn ends after the handover grace.`), `endTurnConfirm(t, tz)` (`End {name}'s {walk-up or booked} turn, held since {time}? They are told in the client, and the machine passes on after the handover grace.`), `maintenanceConfirm(on)` (on: `Turn maintenance mode on? The current turn ends after the handover grace. A booking under way, or one that starts while the mode is on, is cancelled and its unused time is credited back. Turning it off later restores nothing.` Off: `Turn maintenance mode off? Turns and bookings start again as usual.`), `blockConfirm(startAt, endAt, overlaps, tz)` (`Block out {day} {start} to {end}?`, then `No bookings overlap it.` or `{n} bookings overlap it and will be cancelled:` with one line per booking, then `Removing the block later does not restore them.`), `removeBlockConfirm(block, tz)`, and `blockCreatedToast(n)` (`Maintenance block added. {n} bookings were cancelled.`).
  - `IrlApi`: `adminBookings(from, to)`, `adminCancelBooking(id)`, `adminCurrentTurn()`, `adminEndTurn(turnId)`, `adminMaintenance()`, `adminSetMaintenanceMode(on)`, `adminAddBlock(startAt, endAt)`, `adminRemoveBlock(id)`. RPC operations with the same names in snake case and the prefix `admin_`. `admin_add_block` takes `start_at` as an ISO time or `"now"`, and passes it on unchanged.

The window starts at yesterday's lab-local midnight and spans 9 days. `[` and `]` move it by 7 days. `e` first reads `admin_current_turn`. With no turn it says `No one holds the machine.` Otherwise it confirms with the holder that read returned, and ends that turn id, so a turn that changed hands meanwhile is refused by the service, whose message the screen shows. `b` asks for the day, the start and the end, with select dialogs from `blockChoices`, then confirms with the preview. `x` cancels the selected booking or removes the selected block.

- [ ] **Step 1: Write the failing tests.**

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
test("no bookings line is wider than 80 columns with an 80-character name and project", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("Review Focus 3: ending a turn that changed hands shows the service's refusal", async () => {
  /* read the turn, the holder releases, another person starts, admin_end_turn(old id) -> invalid_state turn_not_current */
});
test("Review Focus 3: cancelling a booking that already ended shows the service's refusal", async () => { /* ... */ });
test("a block reports how many bookings it cancelled", async () => { /* ... */ });
test("a block starting Now uses the service's current minute", async () => { /* clock advanced a minute after the choice -> accepted, starts at the new minute */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/http/admin-sharing.test.ts plugin/test/view/admin-bookings.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the route, then the view, the copy and the operations, then the screen, registered as `admin.bookings`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin Bookings screen and the current turn route`.

### Task 8: The Settings screen

**Files:**
- Create: `service/src/settings-info.ts`, `plugin/src/view/settings.ts`, `plugin/src/tui/admin-settings.tsx`
- Modify: `shared/src/api/admin.ts`, `service/src/http/routes/admin.ts`, `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts` (also `admin_audit`'s labels), `plugin/src/rpc-ops.ts`, and the server part's handling of `client_too_old` if it blocks admin operations
- Test: `service/test/http/admin-settings.test.ts`, `plugin/test/view/settings.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `SETTINGS`, `SettingKey`, `z.toJSONSchema`, the constraint ids of `service/src/scheduler/setting-constraints.ts`, the text area.
- Produces:
  - `SETTING_GROUPS = ["Booking", "Walk-up and queue", "Enrollment", "Requests", "Client", "Notice", "Retention", "Machine"] as const` and `SETTING_INFO: Record<SettingKey, { group: SettingGroup, label: string, unit: "minutes" | "seconds" | "days" | "bytes" | "attempts" | "version" | "text" | null }>` in `service/src/settings-info.ts`. Groups by key prefix: `booking.` Booking, `walk_up.`, `queue.` and `turn.` Walk-up and queue, `enroll.` Enrollment, `gateway.` Requests, `client.` Client, `notice.` Notice, `retention.` Retention, `machine.` Machine. A label is a sentence-case phrase of at most 40 characters that says what the value controls, for example `Daily booking cap`, `Time to start a booking`, `Request records kept`. The `Record` type makes a setting without an entry a type error.
  - `SettingInfo = z.object({ key: z.string(), group: z.string(), label: z.string(), unit: z.string().nullable(), value: z.unknown(), default: z.unknown(), schema: z.record(z.string(), z.unknown()) })`. `SettingsResponse` gains `catalog: z.array(SettingInfo)`, in group order and then registry order. `schema` is `z.toJSONSchema` of the key's schema. `settings` stays as it is. `GET /api/admin/settings` and `PUT /api/admin/settings/:key` both answer the whole `SettingsResponse` from one helper, checked with `satisfies SettingsResponse`, because the plugin validates every reply.
  - `formatSettingValue(s: SettingInfo): string`: `300 minutes`, `5 and 1 minutes`, `none` for null, `16,777,216 bytes (16 MiB)`, the first line of a text and its length (`1,240 characters`), and `1 (fixed)` for a constant.
  - `allowedRange(s: SettingInfo): string | null` from the schema: `From 15 to 1,440 minutes.`, `Up to 3 values, each from 1 to 60 minutes.`, `A version such as 0.3.0, or empty for none.`, `Up to 4,000 characters.`
  - `parseSettingInput(s: SettingInfo, text: string): { ok: true, value: unknown } | { ok: false, message: string }`: format only (digits with optional commas, a comma-separated list, a version or empty). Ranges and constraints are the service's.
  - `confirmFor(s: SettingInfo, value: unknown, ownVersion: string): string | null`: lowering a `retention.` value gives `Keep {label} for {new} days instead of {old}? Older records are deleted at the next daily clean-up and cannot be recovered.` Raising `client.min_version` gives `Require client version {v} or newer? Older clients stop working until they are updated.`, followed by `This client is version {own}. It loses the model and its status, but the admin screens keep working, so you can lower the minimum again here.` when the new minimum is above `ownVersion`. Otherwise null.
  - `CONSTRAINT_TEXT: Record<string, string>`: `still_there_lead_before_quiet_release` `The still-there card must come before the quiet release. Make its lead time shorter than the quiet release time.`, `quiet_release_within_hold` `The quiet release time cannot be longer than the quiet hold time. Change the other value first.`, `handover_grace_within_no_show` `The handover grace must be shorter than the no-show time.`, `step_divides_day` `The booking step must divide a day evenly, for example 5, 10, 15, 30 or 60 minutes.`, `step_divides_cap` `The daily cap must be a whole number of booking steps.` An unknown id shows the service's message.
  - `settingsView(catalog: SettingInfo[], selectedKey: string | null): { header: string[], rows: AdminListRow<string>[], detail: string[] }`, keyed by setting key: a group heading row (key null), then one row per setting with its label, its value and `(default)` when it equals the default. The detail lines of the selected row give the key, the allowed range and the default.
  - `IrlApi`: `adminSettings()`, `adminSetSetting(key, value)`. RPC operations `admin_settings` (output the `SettingsResponse` plus `client_version`, the server part's own version from its `client_version` option) and `admin_set_setting`.

On this screen the list's `enter` edits the selected setting instead of opening an action menu: a prompt prefilled with the current value, or the text area for a `text` setting. `d` sends the default after the same confirmation rules. `machine.capacity` is edited like any number, and the service refuses another value.

- [ ] **Step 1: Write the failing tests.**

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
test("no settings line is wider than 80 columns", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_set_setting returns the service's constraint refusal with its id", async () => { /* ... */ });
test("a successful admin_set_setting returns the updated catalog", async () => { /* validates against SettingsResponse */ });
test("Review Focus 5: an admin whose client fell below the minimum can lower it again", async () => {
  /* admin_set_setting client.min_version above the client's version -> service client_too_old for /api/client,
     then admin_set_setting client.min_version null -> ok */
});
test("admin_audit returns setting labels from the catalog", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/http/admin-settings.test.ts plugin/test/view/settings.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `SETTING_INFO` and the catalog, then the view and the operations, then the screen, registered as `admin.settings`. `admin_audit` fills `labels` from the catalog. The server part keeps sending `admin_*` operations while `service` is `client_too_old`, because the service does not check the client version on `/api/admin/*`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin Settings screen and the settings catalog`.

### Task 9: The Usage screen

**Files:**
- Create: `plugin/src/view/chart.ts`, `plugin/src/view/admin-usage.ts`, `plugin/src/tui/admin-usage.tsx`
- Modify: `plugin/src/view/time.ts`, `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/chart.test.ts`, `plugin/test/view/admin-usage.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `AdminUsageResponse`, `table`, `cutName`, `formatDay`.
- Produces:
  - `sparkline(values: Array<number | null>, o?: { min?: number, max?: number }): string`: one character per value from `▁▂▃▄▅▆▇█`, a blank for null. Without bounds it scales from 0 to the highest value. A series of zeros is all `▁`.
  - `hourChart(heldMs: number[]): string[]`: a 48-column sparkline, two columns per hour, and an axis line `12 AM`, `6 AM`, `12 PM`, `6 PM` under hours 0, 6, 12 and 18.
  - `formatMonthDay(ms, tz): string` (`Dec 14`) and `formatMonthYear(ms, tz): string` (`Dec 2025`) in `plugin/src/view/time.ts`.
  - `formatHours(ms): string` (`12.5 h`), `formatCount(n): string` (`8,412`), `formatTokens(n): string` (`950`, `12.4 K`, `2.1 M`), `formatDuration(ms): string` (`3 minutes`, `1 hour 5 minutes`).
  - `usageView(u: AdminUsageResponse): string[]`, in this order:
    - `Usage, last {n} days ({month day} to {month day}, lab time)`, with `formatMonthDay`
    - `Machine held {h} in {n} turns: {w} walk-up, {b} booked.`
    - `Booked {h}, used {h} ({p} percent). {n} no-shows. Cancelled bookings are not counted.`, or `No bookings started in these days.` when nothing was booked
    - `Quiet releases: {n}. Queue waits: {n}, median {d}, longest {d}.`, or `No one waited in the queue.`
    - `Requests {n}, machine time {h}, tokens {t} in and {t} out.`
    - `Busiest hours (time held)`, the hour chart, then `Busiest: {h1} to {h2}, {h} held.`
    - `People`: a table of name, held, turns, booked, used, no-shows, quiet releases and machine time.
    - `Projects (machine time, because a turn has no project)`: a table of project, booked, requests, machine time and tokens, with `No project` last.
    - With nothing in the window: `No turns, bookings or requests in these {n} days.`
  - `IrlApi.adminUsage(days)`, RPC operation `admin_usage`.

`w` moves to the next window (7, 30, 90, 365 days, then 7). The screen opens on 30 days.

- [ ] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/chart.test.ts
test("a sparkline has one column per value and a blank for no reading", () => { /* ... */ });
test("values scale to the given range, and a flat series of zeros stays low", () => { /* ... */ });
test("the hour chart labels lab hours and fits 80 columns", () => { /* ... */ });

// plugin/test/view/admin-usage.test.ts
test("10.3: hours held per person and per project, booked against used, no-shows, quiet releases, queue waits and the busiest hours are all shown", () => { /* ... */ });
test("the busiest hour is named in words", () => { /* hours peak at 13 -> "Busiest: 1 PM to 2 PM" */ });
test("projects show machine time, with No project last", () => { /* ... */ });
test("a window with no use says so in words", () => { /* ... */ });
test("the window's dates are written in lab time", () => { /* ... */ });
test("no usage line is wider than 80 columns with 80-character names", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_usage passes the window and validates the answer", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/chart.test.ts plugin/test/view/admin-usage.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the chart helpers, the view and the operation, then the screen, registered as `admin.usage`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Usage screen and the text charts`.

### Task 10: The Hardware screen

**Files:**
- Create: `plugin/src/view/hardware.ts`, `plugin/src/tui/admin-hardware.tsx`
- Modify: `plugin/src/view/chart.ts`, `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `plugin/test/view/hardware.test.ts`, `plugin/test/view/chart.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `AdminHardwareResponse`, `sparkline`, `formatLocalTime`, `formatMonthDay`, `formatMonthYear`.
- Produces:
  - `timeAxis(from: number, to: number, window: HardwareWindow, tz: string, width = 72): string` in `chart.ts`: the start label at the left and the end label at the right, as in the Design section.
  - `hardwareView(h: AdminHardwareResponse): string[]`, in this order, with every age counted from `h.to`, the service's time:
    - The current reading: `Now ({age} ago): {gpu}, load {n} percent, video memory {u} of {t} GiB, {c} degrees C, {w} W. System memory {u} of {t} GiB.` With no reading: `No reading from the engine yet.` While reads fail: `No reading from the engine since {time}. It may be down or loading the model.`
    - `Blank columns mean no reading.`
    - For each of GPU load, video memory, GPU temperature and GPU power: the caption, the 72-column sparkline of the averages and the time axis. Captions: `GPU load: now {n} percent, average {a}, highest {m}.`, `Video memory: now {u} of {t} GiB, highest {m}.`, `GPU temperature: now {n} degrees C, highest {m}.`, `GPU power: now {n} W, average {a}, highest {m}.` A window with no reading has the caption `{metric}: no reading in this window.` and no chart.
    - Tokens per second and time to first token, with `latest` in place of `now`: `Tokens per second: latest {n}, average {a}.`, `Time to first token: latest {s} s, average {a} s, highest {m} s.` For a window longer than `requests_kept_days`: `Request timings are kept for {n} days.`
    - `Requests: {n} in this window, {e} errors.`, the request sparkline, and `Errors: {n} {code in words}, ...` with each code's underscores read as spaces.
    - `Engine up {duration}.` from the current reading, `Service up since {day} {time}.`, and for each outage kind `Model down {n} times in this window, {duration} in total.`, `The model has been down since {time}.` for an open one, or `No outages in this window.`
  - `IrlApi.adminHardware(window)`, RPC operation `admin_hardware`.

`w` moves to the next window (1 hour, 24 hours, 7 days, 30 days, 365 days, then 1 hour). The screen opens on 24 hours and refreshes every 15 seconds while it is open.

- [ ] **Step 1: Write the failing tests.**

```ts
// plugin/test/view/hardware.test.ts
test("10.3: GPU load, video memory, temperature, power, tokens per second, time to first token, uptime and errors are each shown", () => { /* ... */ });
test("a text chart's caption gives the latest value, the average and the highest in words", () => { /* ... */ });
test("blank columns are explained once, and a window with no reading says so", () => { /* ... */ });
test("an old reading shows its age, and failing reads say the engine may be down or loading", () => { /* ... */ });
test("a 365-day window says how long request timings are kept", () => { /* ... */ });
test("no hardware line is wider than 80 columns", () => { /* ... */ });

// plugin/test/view/chart.test.ts (extended)
test("Review Focus 4: the time axis follows lab time across the 2026-11-01 change", () => {
  /* 24h window ending 2026-11-01T18:00Z -> "1:00 PM" at the left (CDT) and "12:00 PM" at the right (CST) */
});
test("each window's axis uses times, month and day, or month and year", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_hardware passes the window and validates the answer", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test plugin/test/view/hardware.test.ts plugin/test/view/chart.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the axis, the view and the operation, then the screen, registered as `admin.hardware`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat(plugin): add the admin Hardware screen`.

### Task 11: The System screen

**Files:**
- Create: `service/src/stats/system.ts`, `plugin/src/view/system.ts`, `plugin/src/tui/admin-system.tsx`
- Modify: `shared/src/api/admin-stats.ts`, `service/src/http/routes/admin-stats.ts`, `plugin/src/view/admin.ts`, `plugin/src/core/api.ts`, `plugin/src/server/ops.ts`, `plugin/src/rpc-ops.ts`
- Test: `service/test/stats/system.test.ts`, `plugin/test/view/system.test.ts`, `plugin/test/server/admin-ops.test.ts`

**Interfaces:**
- Consumes: `telemetryOf(ctx)`, `sharingOf(ctx).model.available()`, the maintenance switch, the open model outage, `countSecurityEvents`, the version in `service/package.json`, `PRAGMA user_version`, `PRAGMA page_count` and `PRAGMA page_size`, `Bun.version`, `node:fs` `statfsSync`, `SECURITY_EVENT_TYPES`.
- Produces:
  - `DISK_WARN_USED_PCT = 80`.
  - `AdminSystemResponse = z.object({ now: iso, time_zone: z.string(), versions: z.object({ service: z.string(), schema: z.number(), bun: z.string(), engine: z.string().nullable(), model: z.string(), upstream_model: z.string(), client_min: z.string().nullable(), client_recommended: z.string().nullable() }), health: z.object({ service_started_at: iso, model_available: z.boolean(), model_down_since: iso.nullable(), maintenance: z.boolean(), engine_read_at: iso.nullable(), engine_failing_since: iso.nullable() }), disk: z.object({ free_bytes: z.number(), total_bytes: z.number(), used_pct: z.number(), warn: z.boolean() }).nullable(), database_bytes: z.number(), certificate: z.object({ state: z.literal("not_set_up") }), backup: z.object({ state: z.literal("not_set_up") }), security_events: z.object({ last_24h: z.number(), last_30d: z.number() }) })`.
  - `systemSummary(ctx: ServiceContext, o?: { statfs?: (path: string) => { bavail: number, bsize: number, blocks: number } }): AdminSystemResponse` and `GET /api/admin/system`. `disk` is null when `statfs` of `config.data_dir` throws. `warn` is `used_pct >= DISK_WARN_USED_PCT`. `database_bytes` is page count times page size.
  - `SECURITY_EVENT_TEXT: Record<SecurityEventType, (name: string | null, details) => string>` with the meanings in `service/src/identity/enrollment.ts`: `Sign-in refused: the student ID matched no account.`, `Sign-in refused for {name}: wrong or expired one-time code.`, `Sign-in refused for {name}: this account needs a one-time code.`, `Sign-ins paused after too many attempts, for everyone.` or `..., for one student ID.` by `details.scope`.
  - `systemView(s: AdminSystemResponse, events: SecurityEventListResponse["events"], names: ReadonlyMap<number, string>): string[]` with the sections `Versions`, `Health`, `Disk`, `Certificate and backup` and `Security events`:
    - `Service {v}, database schema {n}, Bun {v}.`, `Engine {v or "unknown"}, model {name} (engine name {upstream}).`, `Client: minimum {v or "none"}, recommended {v or "none"}.`
    - `Service up since {day} {time}.`, `Model: available.` or `Model: down since {time}. Timers are paused.`, `Maintenance mode: off.` or `on.`, `Engine reading: {age} ago.`, counted from `s.now`, or the Hardware screen's failing line.
    - `{f} GiB free of {t} GiB, {p} percent used. Database {d} GiB.`, then, when `warn`, `Warning: the disk is {p} percent full. Clear old logs and check the backups.` With `disk` null: `Disk space: unknown. The service could not read it.`
    - `Certificate expiry: not set up yet.` and `Last backup: not set up yet.`
    - `{a} in the last 24 hours, {b} in the last 30 days.`, then the 10 newest events, `{day} {time}  {sentence}`, wrapped.
  - `IrlApi.adminSystem()`, `adminSecurityEvents(limit)`. RPC operations `admin_system` and `admin_security_events`.

- [ ] **Step 1: Write the failing tests.**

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
test("no system line is wider than 80 columns", () => { /* ... */ });

// plugin/test/server/admin-ops.test.ts (extended)
test("admin_system and admin_security_events validate their answers", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/stats/system.test.ts plugin/test/view/system.test.ts plugin/test/server/admin-ops.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the summary and the route, then the view and the operations, then the screen, registered as `admin.system`.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Run `bun test` once, read the whole diff, check `git status`. Commit: `feat: add the admin System screen and the system summary`.

### Task 12: End-to-end test and the Phase 4 acceptance runbook

**Files:**
- Create: `plugin/test/e2e/admin.test.ts` (in the folder of Phase 3's end-to-end test, if it differs), `docs/runbooks/phase-4-acceptance.md`
- Modify: any wiring gap the test finds, inside `plugin/src/server/ops.ts`, `plugin/src/tui/admin.tsx` or `service/src/main.ts`

**Interfaces:**
- Consumes: everything above, `startTestService()`, `createFakeHost`, the harness's `engineStatus`.

- [ ] **Step 1: Write the failing tests.**

```ts
// plugin/test/e2e/admin.test.ts
test("an admin runs the lab from the admin screens", async () => {
  /* through the RPC operations only: add Person B (staff) and Person C (admin) and a code for C; B enrolls a device;
     the admin lists and removes it; B enrolls again and books; the admin cancels the booking, adds a block that
     cancels another, turns maintenance mode on and off, ends a turn, changes booking.daily_cap_minutes, edits B's
     profile; usage, hardware (after fake readings over an hour) and system answer; the audit log, newest first,
     holds every action in reverse order, and the chain verifies */
});
test("every admin operation from a staff client is refused by the service, not by the plugin", async () => {
  /* each admin_* operation from a staff client reaches the service and returns { ok: false, code: "forbidden" } */
});
test("every admin screen's lines fit 80 columns with the answers of this run", async () => {
  /* feed each view function the responses above */
});
test("the menu lists all nine screens with their numbers", () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail, then fix the wiring.** Run: `bun test plugin/test/e2e/admin.test.ts`. Expected: FAIL on any gap, then PASS.

- [ ] **Step 3: Write `docs/runbooks/phase-4-acceptance.md`.** Steps for the owner on the workstation and an admin laptop, each with its expected result:
  1. Start the service after the upgrade. The migration applies, and `GET /api/admin/system` shows the new schema number.
  2. Within 30 seconds the Hardware screen shows a current reading whose GPU name, video memory total and engine version match Basalt's own `/v1/status` and its version.
  3. After one hour, `hardware_samples` holds about 240 rows and `hardware_hourly` one row per complete hour. Check from an elevated window with `bun -e` and `bun:sqlite` opening the database read-only, because the data folder is readable only by administrators and `sqlite3` is not installed: the tables hold numbers only.
  4. The System screen shows the disk space of the data folder on Windows, not `unknown` (the `statfs` check), and the database size.
  5. Stop Basalt's engine only. The System screen says the model is down, and readings continue, because Basalt's server keeps answering (section 13.1). Then stop Basalt's scheduled task. The Hardware and System screens say there is no reading, the service log has one `telemetry.read_failed`, and after Basalt is back, one `telemetry.read_recovered`.
  6. Each screen in a plain terminal and in VS Code (V-21), at 80 columns: open it from `/admin` by its number, move with the keys, open the action menu with Enter, go back with Escape. Every state reads in words. Nothing wraps.
  7. Each action once, with a test account: add, rename, change role, issue a code, edit a profile, disable, remove a device, cancel a booking, end a turn, block out time, maintenance mode on and off, change a setting and restore its default. Each appears in the Audit log screen, newest first, and the chain is intact.
  8. After step 7, search the client's folders, OpenCode's `prompt-history.jsonl` and the service log for the test student ID and the one-time code issued in step 7, as the Phase 3 runbook does for its own secrets. Neither appears.
  9. A staff account's `/admin` explains and opens nothing.

- [ ] **Step 4: Run the whole suite.** Run: `bun test`, then `bun run typecheck`. Expected: PASS.

- [ ] **Step 5: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Read the whole diff, check `git status`. Commit: `test: add the Phase 4 end-to-end test and the acceptance runbook`.

## Plan Assumptions

Every assumption below is Proposed, decided during the owner's absence on 2026-12-12.

| ID | Assumption |
|---|---|
| PA-201 | Hardware readings come from Basalt's `GET /v1/status`, read every 15 seconds with the engine key and a 3-second limit. `/metrics` is never read, and no tool such as `nvidia-smi` is run, so nothing new is installed. |
| PA-202 | A sample stores GPU load, video memory used and total, temperature and power, as numbers only. The GPU name, system memory, the engine version and its uptime are kept in memory for the current reading and never stored. `last_timings` is not read. |
| PA-203 | A failed or malformed read writes no row, and a reply with none of the stored fields counts as malformed. Charts show the gap as blank columns, and the screens say there is no reading. A failing stretch is logged once when it starts and once when it ends. |
| PA-204 | Section 11.2's coarser detail is one row per UTC hour with the sample count and the average and highest of each metric, written once as each hour completes, and before fine rows are deleted. New settings `retention.hardware_fine_days` (default 2) and `retention.hardware_hourly_days` (default 365). |
| PA-205 | Tokens per second and time to first token come from the service's own request records. `requests` gains `busy_ms`. Tokens per second is completion tokens over `busy_ms - ttft_ms`. Request rows are kept for the request retention (90 days by default), so a 365-day chart has rates for that part only, and says so. |
| PA-206 | The usage figures are defined as in the Design section's table: held hours from turns, booked and used hours from bookings (cancelled bookings in neither), no-shows, quiet releases by turn end reason, queue waits from `queued_at`, busiest hours by lab-local hour, and requests, machine time and tokens from the daily totals. |
| PA-207 | Usage windows are the last 7, 30, 90 or 365 lab-local days, today included, with 30 by default. |
| PA-208 | Hardware windows are 1 hour, 24 hours, 7, 30 and 365 days, with 72 points each over the half-open span ending now, and 24 hours by default. Windows within the fine retention use fine samples, and longer ones use hourly rows. Request series are null before the request retention. |
| PA-209 | A text chart is one line of 72 block characters with a time axis in lab time and a caption in words giving the current or latest value, the average and the highest. Blank means no reading. Load scales to 100 percent, video memory to the total, and other series to the window's highest. |
| PA-210 | A turn has no project, so held hours are per person only. Per project, the Usage screen shows booked hours, requests, machine time and tokens, with a "No project" row for requests without one. |
| PA-211 | The System screen shows the versions of the service, the database schema, Bun, the engine, the model and the client minimum and recommendation, the service's start, model availability, maintenance mode, the age of the engine reading, the disk space of the data folder (from `statfs`, unknown when it fails), the database size, and security event counts with the 10 newest. The service decides the disk warning, at 80 percent used. |
| PA-212 | Certificate expiry and the last backup read "not set up yet" until Phase 5 sets them up. Their schema is a literal state that Phase 5 widens. |
| PA-213 | `GET /api/admin/turn` returns the current turn and its holder. Ending a turn confirms with the holder from a fresh read and ends that turn id, so the service refuses a turn that changed hands. |
| PA-214 | The audit list gains newest-first paging with `before_id`, a filter by action or group, and a filter by person that also matches the person named in an entry's details. The audit actions and security event types move to `shared` as constant lists, so the screens' sentence tables are complete by type. |
| PA-215 | Setting labels, groups and units live in the service's `SETTING_INFO`, typed by the setting keys. `GET /api/admin/settings` gains a catalog with each value, default and JSON Schema, so the screen shows the allowed range without its own copy of the rules. Constraint refusals are explained in sentences kept in the plugin. The audit log names a changed setting by its label. |
| PA-216 | `/admin` lists the nine screens of section 10.2 in its order with fixed numbers 1 to 9, opened by Enter or by the digit. It lists the screens whose route is registered. The Phase 3 line announcing later screens is removed. |
| PA-217 | Every admin list screen uses the same keys: Enter opens an action menu (on the Settings screen it edits), `r` refreshes, `n` renames, `x` is the destructive action, Escape goes back. The Projects screen's rename key moves from `r` to `n`. |
| PA-218 | Every destructive or far-reaching action is confirmed with its consequences in words: disabling, a role change, removing a device (with the sign-out warning for the device in use), cancelling a booking, ending a turn, maintenance mode, a block (with the bookings it would cancel), removing a block, lowering a retention period, and raising the minimum client version (with a warning when it is above the admin's own client). Disabling uses buttons whose first is "Keep". |
| PA-219 | Adding an admin is followed by the offer of a one-time code, because an admin's devices must be enrolled with one (OQ-7). The student ID crosses the RPC once and is never stored or logged. |
| PA-220 | Disabled people are listed last on the People screen. Disabling cannot be undone (section 5.7), so the screen offers no re-enable and says to add the person again. |
| PA-221 | Admins edit a profile in Phase 3's full-screen text area, moved to its own file if Phase 3 left it inside `/profile`. The save carries `base_digest`. The screen says the person accepts the change before their agent uses it. A refused save keeps the admin's text in the text area. |
| PA-222 | The Bookings screen opens on yesterday to a week ahead and moves by 7 days. Blocks are entered with select dialogs: a day, then `Now` or a quarter hour for the start, then a quarter hour up to 24 hours later for the end, with a preview of the bookings the block would cancel. `Now` is the service's current minute when it receives the request. Booking states are written from the state and the end reason. |
| PA-223 | Screens load on open, after each action and on `r`. The Hardware screen also refreshes every 15 seconds while it is open. A failed load keeps the last data and says why. |
| PA-224 | A person's last use on the People screen is the newest last use of their devices. |
| PA-225 | There is no export of admin usage data. It would copy everyone's records out of the service, and section 10.3 asks for views only. |
| PA-226 | Task 1 Step 1 checks the Phase 3 names this plan relies on. A name that changed with the same mechanism is mapped in this plan by the orchestrator and recorded in Gaps and Contradictions. A missing mechanism goes back to the owner. |

## Gaps and Contradictions in the Architecture

1. **Section 10.3's hours held per project.** A turn has no project, only requests and bookings do. The Usage screen shows machine time and booked hours per project (PA-210).
2. **Section 10.3's machine timings against section 11.2's retention.** Hardware readings are kept a year, request records 90 days. Rates for older periods are missing, and the screen says so (PA-205).
3. **Section 11.2's "coarser detail".** Undefined. The plan uses hourly averages and highest values (PA-204).
4. **Section 8.1's "Basalt's metrics".** The plan reads `/v1/status` only, because the content of `/metrics` was not checked (D-07, PA-201). If the owner wants a figure that only `/metrics` has, its content is checked first.
5. **Section 10.2's People row and section 5.7.** "Disabling accounts" has no undo, because disabling deletes the devices, the profile and the student ID hash. The screen says to add the person again (PA-220).
6. **Section 13.5's certificate expiry and last backup.** Both arrive in Phase 5 (PA-212).
7. **Section 13.3's other program on the GPU.** The readings show the load, and the request chart beside them shows whether the service was busy. Nothing detects the other program.
8. **Field shapes of `/v1/status`.** The names were checked on 2026-12-12. That `engine` is a version string is assumed. Runbook step 2 checks it, and a different shape is a one-line change to the parser.
9. **`statfs` on Windows.** It works in Bun 1.4.5 on macOS, and is unchecked on Windows. A throw reads as unknown, and runbook step 4 checks it.
10. **Section 8.4's tables.** `hardware_samples` holds GPU readings only, not system readings, and a second table, `hardware_hourly`, holds the coarser detail (PA-202, PA-204).
11. **The service's version.** `service/package.json` says `0.0.0`, and the System screen shows what it says. Versioned releases are section 13.4's, for Phase 5.

### Open for the owner

12. **The client's version for Phase 4.** This plan does not move the client version that Phase 3 set (PA-94). The owner decides whether the Phase 4 release raises it.
13. **Q-10.** How admins learn of failures away from the screens stays open. The System screen counts security events, and the Hardware and System screens show a down model, but nothing reaches an admin who is not looking.
14. **Phase 3 names.** The table in Prerequisites lists every Phase 3 name this plan relies on. Renames found in Task 1 Step 1 are recorded here.

## Self-Review

1. **Spec coverage.** Every row of section 10.2 that Phase 3 does not build, every item of section 10.3, and every rule of section 10.4 maps to a task and a named test in the coverage table. Section 8.2's role check is the existing route loop. Section 11.2's hardware retention is Task 1. Section 13.5's System items are Task 11, with the certificate and backup as not set up. Section 19's exit criterion is Task 12's first test.
2. **Step scan.** Each test step names its tests and their key values. Each code step names its signatures, its files and the values the spec or this plan pins. The copy that a person reads is given where a screen's meaning depends on it, and left to the worker where only wording is at stake (setting labels, audit sentences), with rules and examples.
3. **Type consistency.** `EngineReading`, `EngineStatusReader`, `Telemetry`, `telemetryOf`, `AdminUsageResponse`, `AdminHardwareResponse`, `AdminSystemResponse`, `AdminCurrentTurnResponse`, `SettingInfo`, `SETTING_INFO`, `AUDIT_ACTIONS`, `SECURITY_EVENT_TYPES`, `ADMIN_SCREENS`, `AdminScreenId`, `AdminListRow`, `adminListScreen`, `table`, `wrapText`, `sparkline` and `TextEditor` are each defined once and used by those names. RPC operation names are the `IrlApi` method names in snake case with the prefix `admin_`.
4. **Review Focus.** Each of the five lines has a named test in the task that owns the code: Tasks 1 and 3 (Review Focus 1 and 2), Tasks 6 and 7 (3), Tasks 2 and 10 (4), Tasks 4 and 6 (5).
5. **Proportion.** The plan gives interfaces, definitions, copy and test names, and no function bodies. Its length is close to the Phase 3 plan's for a comparable number of tasks.
