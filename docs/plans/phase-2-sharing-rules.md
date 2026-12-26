# Phase 2: Sharing Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, built test-first, reviewed by a fresh reviewer, and committed once at its end.

- **Status:** Built and merged into main on 2026-12-11. The workstation acceptance run passed the same day, with one finding (`docs/results/phase-2-acceptance.md`, F-1). Approved by the owner on 2026-12-11. Tasks 1 to 3 were allowed to start before the Phase 1 acceptance run passed, because they touch no Phase 1 code that the run exercises. Task 4 onward had to wait for it. The step boxes below were never ticked, but every task is done, Task 11 Step 8 included.
- **Changed since (2026-12-24):** This plan is a record. `ARCHITECTURE.md`, section 4 above all, holds the present design. A reader should know these later changes: `MACHINE_BUSY_STATUS` is 423, not 409 (PA-62). A device may hold 32 event streams, not 3 (PA-403). The holder of a booked turn is warned before the booking ends too (PA-432). A booking lost to an outage is no longer a no-show (PA-433). Paused agents may resume by themselves (PA-431). These entries and the other later ones are in `docs/plans/phase-3-client.md` and `docs/plans/review-fixes.md`, and each assumption below that they changed says so. The model and its limits changed on 2026-12-23 and 2026-12-24 (`docs/results/release-0.6.0-install.md`).
- **Engine change (2026-12-08):** The model engine is now Basalt (ARCHITECTURE.md D-55). Basalt documents `GET /v1/models` behind its API key (PA-23), and also `/health` and `/v1/status`. What `/v1/models` answers while a model loads and after the engine stops was observed on the workstation on 2026-12-11, during the Phase 1 acceptance run (Basalt 0.7.2). The list always names the model, and its `status.value` reports `loaded`, `unloaded` or `loading`. Basalt's server restarted the killed engine while a request was in flight, and the reload took about 222 s. The Phase 2 acceptance run found that without a request it does not reload (F-1), so the service now sends one itself. PA-23 follows from this. The Phase 2 acceptance runbook's prerequisite becomes Basalt running from its scheduled task with idle unload and sleep off, since an unloaded model would read as an outage. Phase 1's Strata names were renamed on 2026-12-08: the configuration section `strata` is now `engine`, `StrataClient` is `EngineClient`, and `startFakeStrata` is now `startFakeEngine` in `service/test/support/fake-engine.ts`. This plan uses the new names, and `createStrataProbe` becomes `createEngineProbe`.
- **Last updated:** 2026-12-24, for the status and the remarks on later changes only. On 2026-12-11 it was brought into line with the Phase 1 code as built (commit `6421964`), the Phase 1 owner decisions OQ-4 to OQ-20, and the client plugin design of 2026-12-08.

**Goal:** Implement every sharing rule in ARCHITECTURE.md section 4 on the server (bookings, the queue, turn timers, outages, maintenance and the live status stream) so that section 4 works end to end with a named test for every rule.

**Architecture:** A scheduler module drives the Phase 1 turn engine. A pure transition function (`machine.ts`) reads a snapshot of turns, bookings, the queue, maintenance and outages, and returns the next due action. A runtime (`scheduler.ts`) applies actions one at a time, sets one wake timer on the injected clock, and runs before every admission through a Phase 1 hook. Pausable timers are measured in "active time": wall time minus the outages recorded in the database, which is how S-22 extends paused timers by the outage length. Clients learn about changes through one server-sent events stream.

**Tech Stack:** TypeScript (strict), Bun runtime and `bun test`, Bun workspaces, Hono (including `hono/streaming`), Zod, SQLite through the Phase 1 `Db` adapter.

**Spec:** `ARCHITECTURE.md` (sections 4, 7.2, 8.2 to 8.4, 11.2, 13.1, 13.3, 16 V-14, 19, and D-46), `WORKFLOW.md`, the Phase 1 plan `docs/plans/phase-1-control-service-core.md` and its progress record `docs/plans/phase-1-progress.md`, and the client plugin design `docs/superpowers/specs/2026-12-08-client-plugin-design.md` (section 5.2, for the Phase 3 contract). Names, paths and types are those of the Phase 1 code as built. Where the Phase 1 plan and the code differ, the code is the reference.

## Global Constraints

- Every Phase 1 global constraint applies unchanged: records only (D-07), keyed student ID hash, loopback only, no rate limit keyed on an address, Zod on every body, audit for every admin action, UTC epoch milliseconds in storage and ISO 8601 with `Z` in the API (S-23).
- Allowed runtime dependencies remain exactly `hono` and `zod`. No task adds a dependency (WORKFLOW.md). `hono/streaming` is part of `hono`.
- Time is read only through the injected `Clock` (`ctx.clock`). No file under `service/src/scheduler/` or `service/src/http/routes/events.ts` calls `Date.now()`, `new Date()` without an argument, the global `setTimeout`, `setInterval` or `performance.now()`. Task 4 adds a test that enforces this.
- Tests never read the real clock, and no test sleeps to let a timer fire. Timers advance only through `FakeClock.advance` and `FakeClock.jump` (Task 4). Promise settling uses `flush()` from `service/test/support/wait.ts` (Task 2), which yields to the event loop with `setImmediate` and reads no clock. A test that waits on real loopback I/O, such as a reply from the fake engine, uses `until(cond)` from the same file (Task 4), the polling helper the Phase 1 gateway tests already use.
- Every value in section 4.4 comes from a setting (D-30) with the spec's default. The only duration literals in scheduler code are the constants this plan names: `HEARTBEAT_INTERVAL_MS`, `MODEL_PROBE_INTERVAL_MS`, `MODEL_PROBE_TIMEOUT_MS`, `MODEL_DOWN_AFTER_FAILURES`, `STREAM_PING_MS`, `MAX_TIMER_MS`.
- Admission stays synchronous from the `beforeAdmit` hook through the database insert, with no `await`, so two requests in the same instant cannot both start a turn (S-01).
- `machine_busy` and `turn_ended` keep the status `MACHINE_BUSY_STATUS` (`shared/src/errors.ts`), which V-05 settles, and carry no `retry_after_seconds`, so no `Retry-After` header is sent (PA-59). Tests compare against the constant, never a literal `409`.
- The server never adds a person to the queue as a side effect of a refused request (section 4.5). Only `POST /api/client/queue` adds a person.
- Booking, queue and maintenance rows hold no free text. The only text a Phase 2 row stores is an enumerated state or reason.
- Repository text contains no personal names, emails, home directory paths, real hostnames or internal addresses. Example student IDs are `0000000` and `0000001` only. Test people are named "Person A", "Person B" and "Person C", and the harness derives their student IDs from a counter.
- No attribution lines in commits, files or pull requests.
- Plan assumptions use PA-22 to PA-55, and new ones continue at PA-59 after the Phase 1 plan's PA-56 to PA-58. The two owner decisions this plan asked for are recorded as OQ-1 and OQ-2. The Phase 1 plan records OQ-3, and the Phase 1 build recorded OQ-4 to OQ-20.

## Review Focus

1. **Wake timers longer than 2^31 - 1 ms.** Bun and Node.js fire a `setTimeout` with a larger delay almost at once. The next booking can be 7 days away, and the horizon is a setting. The scheduler clamps every wake to `MAX_TIMER_MS` and recomputes when it fires. Test added to Task 4.
2. **Settings combinations that make a rule meaningless.** A card lead at or beyond the quiet release, a hold shorter than the release, a handover grace as long as the no-show window, or a step that does not divide a day must be refused, and nothing stored or audited. Tests added to Task 1.
3. **Re-entrant reconciliation.** Reconciling can start a turn (S-16 continuation, PA-32), which calls `admit`, which calls `beforeAdmit`, which reconciles again. The nested call must return at once and the outer loop must finish the pass. Test added to Task 4.
4. **The clock moving backwards.** The Windows Time service can step the clock back. A heartbeat later than "now" must record no outage, and elapsed time must never be negative. Test added to Task 2.
5. **A removed device or disabled account with an open status stream.** The stream would keep showing names and keep a queue place alive. The hub closes such streams within one heartbeat. Test added to Task 9.

## Phase 1 Changes Made for Phase 2

The first draft of this plan asked for four changes to the Phase 1 plan. The Phase 1 build includes all four, with the names below. Task 1 Step 1 checks them again before any Phase 2 code is written.

| ID | Where in the code | What it provides | Why Phase 2 needs it |
|---|---|---|---|
| A-1 | `service/src/scheduler/turns.ts`, `service/src/scheduler/types.ts` | `TurnEngine.inflight(turnId: number): number` and `abortInflight(turnId: number): number` (calls and removes every abort tracked for that turn, returns how many). `TurnEvent` includes `{ type: "inflight_drained"; turnId: number; at: number }`, emitted when the tracked count for a turn drops to zero, including through an abort. `endTurn(turnId, reason, opts?: { abortInflight?: boolean })` aborts only when asked. | S-13: a handover must end when the last reply finishes, and replies must be cut 60 seconds after a turn that has already ended. PA-24 also needs the drain time. |
| A-2 | `service/src/scheduler/types.ts`, `service/src/scheduler/walk-up.ts`, `service/src/scheduler/refusal.ts` | `type RefusalReason = "held" \| "handover" \| "reserved" \| "offered" \| "maintenance"`. The refuse variant of `AdmissionDecision` and the refused `Admission` carry `reason`, and the refused `Admission` has `holderUserId: number \| null`. `singleHolderWalkUp` passes `"held"`. The gateway builds the `machine_busy` message and details through `machineBusyBody(ctx: ServiceContext, a: Extract<Admission, { ok: false }>): { message: string; details: Record<string, unknown> }`, whose Phase 1 body returns `{ free_at, queue_position }`, a message naming the holder, and "The machine is not available right now." when nobody holds it. | In the reserved, offered, handover and maintenance states the machine is refused to everyone while nobody holds it. |
| A-3 | `service/src/gateway/chat.ts` | After acquiring the upstream slot, the handler checks `ctx.turns.current()?.holderUserId === userId` and tracks and records the request under the current turn's id. Otherwise it returns `turn_ended`. | S-16 and PA-32 end one turn row and start another while the same person keeps the machine. A parallel request from that person (4.7, row 4) waiting for the slot at that instant must be served, not refused. |
| A-4 | `service/src/scheduler/turns.ts` | `createTurnEngine(deps: { db; clock; rules; beforeAdmit?: () => void })`. `admit()` calls the hook first, before reading any state and outside its transaction. A nested `admit()` made from inside the hook skips it. | Transitions that fall due at the instant a request arrives (a booking start, a quiet lapse) must apply before the admission decision. Real timers fire a few milliseconds late, and a request can arrive in that gap. Phase 2 passes the scheduler's `reconcile`. |

The gateway also holds the upstream slot, the in-flight registration and the stall timer until a streamed reply ends (`service/src/gateway/chat.ts`), as S-01 requires.

### Phase 1 behavior that constrains Phase 2

- **Turn end on disable.** `installTurns` registers `endTurnOnDisable` as the first `userDisabled` hook. Inside `disableUser`'s transaction it ends the holder's turn with `account_disabled` and aborts its replies at once. The engine's in-memory state and its events update only through `db.afterCommit`. A later hook in the same transaction therefore still sees the old turn as current, and an `endTurn` call from it returns `null`. Phase 2's hook defers its work with `db.afterCommit` (Task 7).
- **Group middleware.** `checkClientVersion` and `requireDevice` are mounted on the whole `/api/client/*` group, and `requireAdmin` on `/api/admin/*` (`service/src/http/app.ts`). New routes add neither again. The whole body is read, behind a 64 KiB limit, before the key is checked (OQ-10).
- **Admin devices.** `requireAdmin` accepts only a device enrolled with a one-time code (OQ-7). Admin tests use such a device.
- **Promotion.** Promoting an account to admin deletes its devices (OQ-8). The stream hub treats them as removed devices (Task 9).
- **Gateway timers.** The gateway always streams from the engine (OQ-18). `gateway.stall_timeout_seconds` (default 60) bounds silence once the engine has sent its first byte, and `gateway.first_byte_timeout_seconds` (default 300) bounds the wait for the first byte. Both run on `ctx.clock`. A reply the service cuts off for an active account is answered `turn_ended` and recorded as `cancelled` (OQ-17). A reply cut by the stall timer is recorded as an error instead. The default stall timeout equals the default handover grace, so an S-13 test uses a reply that has not yet sent its first byte, or one that keeps sending, and never a reply that went silent after its first byte.
- **Retention.** `runRetention` ends with `db.checkpoint()`. Phase 2's deletions run before it (Task 6).
- **Setup.** The setup command builds its own `ServiceContext` in `service/src/cli/setup.ts` (`openContext`) and never disables an account. It must not install sharing. A scheduler started from the command line would record a false service outage and change scheduler state outside the running service. `ServiceContext.sharing` is therefore optional (Task 4).
- **Detailed health check.** Only `GET /healthz` exists, which checks the process and the database. The detailed loopback check of section 8.2, the watchdog and the reload after an engine crash are deferred to Phase 5 (OQ-19). Phase 2 does not build them.

### Phase 1 surfaces Phase 2 extends

These are additions at points the Phase 1 code leaves open or that only add fields. They change no Phase 1 behavior, apart from the Phase 1 tests listed in the last item.

- `ERROR_CODES` and `ERROR_HTTP_STATUS` gain `booking_refused` (409) and `invalid_state` (409) (PA-44). `RefusalReason` moves to `shared/src/errors.ts`, because it is part of the Phase 3 contract, and `service/src/scheduler/types.ts` re-exports it (Task 1).
- `AuditAction` gains five actions, and `TurnEndReason` gains twelve reasons (Task 1). Phase 1 anticipates both.
- `SETTINGS` gains the sharing keys (Task 1).
- `ServiceContext` gains `sharing?: Sharing`, and routes read it through `sharingOf(ctx)`, which throws when it is missing (Task 4).
- `StatusResponse` gains fields. Its Phase 1 fields keep their meaning (Task 9).
- `UsageResponse` gains `bookings` (Task 6). `RetentionReport` gains `bookings`, `outages` and `maintenanceBlocks`, and `runRetention` deletes those rows (Task 6).
- `startService(configPath)` becomes `startService(configPath, opts?: { clock?: Clock; probe?: Probe })` (Task 4).
- `createTestContext(overrides?)` gains a second parameter `opts?: { testDb?: ReturnType<typeof openTestDb>; clock?: FakeClock; background?: boolean }`, so a restart test can reopen the same database file, and installs and starts sharing (`background` false by default), so every Phase 1 test runs on the production wiring (Task 4). `test-db.ts` gains `reopenTestDb`.
- `FakeClock` gains `jump(ms: number): void`, which moves time without firing timers, to stand for a timer that fires late. The next `advance` fires overdue timers at the current time. It also gains `timerDelays(): number[]`, the delay each pending timer was set with (Task 4).
- The fake engine gains `finishHeld(): void`, which ends every stream held by `{ kind: "sse", hold: true }` normally (Task 4).
- Migration `0002` adds tables and nullable columns. Migration `0001` is unchanged.
- Phase 1 tests that compare a changed shape exactly are updated: `service/test/scheduler/refusal.test.ts` and the `machineBusyBody` test in `service/test/gateway/chat.test.ts` (Task 4), and `service/test/http/status.test.ts` (Task 9). `service/test/main.test.ts` and `service/test/e2e/phase1.test.ts` pass a fake probe to `startService`, so no test reaches the real engine on the workstation (Task 4). A Phase 1 test that assumed a walk-up turn with no timer is updated to the Phase 2 rules, and the reviewer is told of each such change.

## Owner Decisions Recorded

The first draft of this plan raised two rule collisions. The owner answered both, and ARCHITECTURE.md now states the answers. No step is blocked.

- **OQ-1. A lapsed queue offer.** S-18 against section 4.3: a person who stays listed after an offer lapses would make offers cycle forever. Answer (S-18): a person who does not start within the 2-minute claim window is removed from the queue and can rejoin. Task 5 implements it.
- **OQ-2. Maintenance mode against bookings.** Answer (section 4.3, the maintenance row of 4.7): a booking that the switch interrupts, a booking that would start while the switch is on, and any booking inside a maintenance block is cancelled. Its owner is notified in the client, the unused time is credited back (S-15), and it is not counted as a no-show. A booked turn the switch interrupts is charged from its start to the switch time; a booking that would start while the switch is on is charged nothing (owner decision, 2026-12-11). Tasks 3 and 8 implement it.

## Phase 1 Prerequisites

| Item | Expected |
|---|---|
| Phase 1 | All 13 tasks committed, the full suite passes, and the owner's acceptance runbook passed. On 2026-12-11 the first two hold and the acceptance run is in progress. Tasks 1 to 3 do not wait for it (see Status). |
| Amendments | A-1 to A-4 are present in the Phase 1 code and tests, as the table above states. Checked on 2026-12-11. |
| Streaming | The upstream slot and the in-flight registration last until a streamed reply ends or is aborted. Checked on 2026-12-11. |
| `FakeClock` | `advance(ms)` fires due timers in time order, including timers scheduled by fired timers. Checked on 2026-12-11. |

## Scope

In scope, on the server: bookings (S-02 to S-06, S-09, S-10, S-12, S-14 to S-17, S-26), the queue and turn timers (S-08, S-11, S-18, and the server half of S-25 and S-27), the handover grace (S-13), outages with the heartbeat and the model probe (S-22), admin controls and maintenance (S-20, section 4.3), the capacity setting (S-21), the timer and cap settings (D-30), the state machine (section 4.3), the edge cases (section 4.7), the live status stream (section 8.3), booking retention (section 11.2), and the Phase 2 part of V-14 (a workstation restart during a booking) in the acceptance runbook. The Phase 1 part of V-14 (killing the service during a reply) is Part 7 of the Phase 1 acceptance runbook (Gaps, item 7).

Out of scope: the plugin and launcher, the status line, the cards and the Rejoin flow as screens, and the client half of S-25 and S-27 (Phase 3). Admin screens and hardware views (Phase 4). TLS, the network path, the installer, backups and alerts (Phase 5). Booking from a phone or off campus (deferred, D-43). Projects on bookings arrive with the projects table in Phase 3.

### Rule coverage

Every rule maps to the task and the named test that proves it. Test names are exact, and each test file lives under `service/test/`.

| Rule | Task | Test file | Test name |
|---|---|---|---|
| S-01 | 4 | `scheduler/walk-up.test.ts` | "S-01 and S-21: only one turn is ever open" |
| S-01 | 4 | `scheduler/walk-up.test.ts` | "two people sending in the same instant: exactly one turn starts" |
| S-02 | 6 | `scheduler/booking-cap.test.ts` | "S-02: the cap is 5 hours per local day" |
| S-02 | 6 | `scheduler/bookings.test.ts` | "S-02: a booking must end within 7 days" |
| S-03 | 7 | `scheduler/booked-turns.test.ts` | "S-03: nobody else can use the machine during a booked turn, whatever the queue" |
| S-04 | 7 | `scheduler/booked-turns.test.ts` | "S-04: a booking not started within exactly 5 minutes is released" |
| S-05 | 7 | `scheduler/booked-turns.test.ts` | "S-05: releasing a booked turn early frees the rest of the booking" |
| S-06 | 6 | `scheduler/bookings.test.ts` | "S-06: the owner can extend while the time after is free" |
| S-06 | 6 | `scheduler/bookings.test.ts` | "S-06: an extension may meet the next booking exactly and may not overlap it" |
| S-06 | 6 | `scheduler/booking-cap.test.ts` | "S-06: an extension is bounded by the cap, including on the next local day" |
| S-07 | 4 | `scheduler/walk-up.test.ts` | "S-07: a free machine with nothing booked starts a walk-up turn with no time limit" |
| S-07 | 5 | `scheduler/queue.test.ts` | "S-07: when the queue empties the walk-up limit is lifted" |
| S-08 | 5 | `scheduler/queue.test.ts` | "S-08: a walk-up turn ends exactly 15 minutes after someone joins" |
| S-08 | 5 | `scheduler/queue.test.ts` | "S-08: the next turn is also 15 minutes while anyone is still waiting" |
| S-09 | 7 | `scheduler/booked-turns.test.ts` | "S-09: a booked turn with no prompt for 30 minutes is released" |
| S-09 | 7 | `scheduler/booked-turns.test.ts` | "S-09: still-here holds the booking until 60 quiet minutes, then it is released regardless" |
| S-09 | 7 | `scheduler/booked-turns.test.ts` | "S-09: any prompt resets the quiet timer and clears still-here" |
| S-10 | 7 | `scheduler/booked-turns.test.ts` | "S-10: the still-there card is due at 25 quiet minutes" |
| S-11 | 4 | `scheduler/walk-up.test.ts` | "S-11: a walk-up turn ends at exactly 10 quiet minutes and a newcomer starts at once" |
| S-12 | 7 | `scheduler/booked-turns.test.ts` | "S-12: a walk-up holder is warned 5 and 1 minutes before a booking and the turn ends at its start" |
| S-13 | 4 | `scheduler/handover.test.ts` | "S-13: after a turn ends a streaming reply is aborted at exactly 60 seconds" |
| S-13 | 4 | `scheduler/handover.test.ts` | "S-13: no request is accepted during handover, from anyone" |
| S-13 | 4 | `gateway/sharing-gateway.test.ts` | "S-13: a hung upstream reply is cut 60 seconds after the turn ends" |
| S-14 | 7 | `scheduler/booked-turns.test.ts` | "S-14: the owner's first prompt in the reserved window starts the booking" |
| S-14 | 7 | `http/booked-turns.test.ts` | "S-14: I'm here starts the booking without a prompt" |
| S-15 | 6 | `scheduler/booking-cap.test.ts` | "S-15: early end, quiet release and no-show return the unused time to the cap" |
| S-15 | 10 | `scheduler/outage-matrix.test.ts` | "4.7: the service is down for 20 minutes of a booking: it ends on time and 20 minutes return to the cap" |
| S-16 | 7 | `scheduler/booked-turns.test.ts` | "S-16: a booking that ends with nothing next and nobody waiting continues as walk-up" |
| S-17 | 6 | `scheduler/bookings.test.ts` | "S-17: start and end must fall on 15-minute steps of the lab's local clock" |
| S-18 | 5 | `scheduler/queue.test.ts` | "S-18: the first in line is offered the machine and a request from them starts the turn at once" |
| S-18 | 5 | `scheduler/queue.test.ts` | "S-18: a member without contact for 2 minutes is removed" |
| S-18 | 5 | `http/queue.test.ts` | "S-18: joining is an explicit call and returns the position" |
| S-18 | 9 | `http/events.test.ts` | "8.3 and S-18: an open stream keeps its person listed past the contact timeout" |
| S-18 | 5 | `scheduler/queue.test.ts` | "S-18: a person who lets an offer lapse is removed, the next person is offered, and the lapsed person can rejoin" |
| S-18 | 5 | `scheduler/queue.test.ts` | "4.3: when every offer lapses the machine becomes free" |
| S-19 | 9 | `scheduler/status.test.ts` | "S-19: every signed-in person sees the holder, the queue with names and the next booking" |
| S-19 | 6 | `http/bookings.test.ts` | "S-19: the calendar shows current and upcoming bookings with names to every signed-in person" |
| S-20 | 8 | `http/admin-sharing.test.ts` | "S-20: an admin can cancel any booking and the action is audited" |
| S-20 | 8 | `http/admin-sharing.test.ts` | "S-20: an admin can end the current turn and the action is audited" |
| S-20 | 8 | `scheduler/maintenance.test.ts` | "S-20: a maintenance block cancels overlapping bookings, credits them and notifies their owners" |
| S-20 | 8 | `scheduler/maintenance.test.ts` | "4.3: the booking whose turn the maintenance switch ends is cancelled, credited and not a no-show" |
| S-20 | 8 | `scheduler/maintenance.test.ts` | "4.3: a booking that would start while the maintenance switch is on is cancelled at its start" |
| S-21 | 1 | `scheduler/setting-constraints.test.ts` | "S-21: capacity accepts only 1" |
| S-22 | 2 | `scheduler/heartbeat.test.ts` | "S-22: a restart records a service outage from the last heartbeat to startup" |
| S-22 | 2 | `scheduler/model-monitor.test.ts` | "S-22: two consecutive probe failures open a model outage at the first failure" |
| S-22 | 10 | `scheduler/outage-matrix.test.ts` | "S-22: each pausable timer is extended by a model outage and by a service outage (%s)", one case per timer |
| S-22 | 10 | `scheduler/outage-matrix.test.ts` | "S-22: booking start, booking end, warnings and the handover grace do not move" |
| S-23 | 6 | `scheduler/booking-cap.test.ts` | "S-23: on a 25-hour fall-back day the cap counts real hours" |
| S-23 | 6 | `scheduler/booking-cap.test.ts` | "S-02 and S-23: a booking across local midnight counts on both days" |
| S-24 | 4 | `scheduler/walk-up.test.ts` | "S-24: only model requests count as activity" |
| S-24 | 7 | `scheduler/booked-turns.test.ts` | "S-24: any model request keeps a booked turn active" |
| S-25 | 5 | `scheduler/queue.test.ts` | "S-25 server half: a queued person's held request is admitted when the offer arrives" |
| S-26 | 6 | `scheduler/bookings.test.ts` | "S-26: a booking must start at least 30 minutes ahead" |
| S-27 | 5 | `scheduler/queue.test.ts` | "S-27: a non-holder's requests are refused without queueing while held and start a turn when free" |
| 4.5 | 5 | `http/queue.test.ts` | "4.5: a refused request never joins the queue" |
| D-30 | 1 | `scheduler/setting-constraints.test.ts` | "D-30: every timer and cap in section 4.4 is a setting with the spec's default" |
| D-30 | 8 | `http/admin-sharing.test.ts` | "D-30: setting changes are audited and apply to running timers" |

### Edge-case coverage (section 4.7)

| Row | Task | Test file | Test name |
|---|---|---|---|
| Owner arrives 7 minutes late | 7 | `scheduler/booked-turns.test.ts` | "4.7: an owner 7 minutes late finds the booking released and can walk up or queue" |
| Booking starts while a walk-up reply streams | 7 | `scheduler/booked-turns.test.ts` | "4.7: a booking that starts while a walk-up reply streams lets it finish within 60 seconds, then the owner has the machine" |
| Agent mid-task when a turn ends (server half) | 5 | `scheduler/queue.test.ts` | "4.7: after a turn ends the agent's next request is refused without queueing and the person can rejoin" |
| Holder sends several requests at once | 4 | `gateway/sharing-gateway.test.ts` | "4.7: the holder's parallel requests are served one at a time and a waiting one survives a turn handoff to the same person" |
| One person on two laptops | 5 | `scheduler/queue.test.ts` | "4.7: one person on two devices is one holder and cannot queue behind themselves" |
| Service restarts mid-turn | 10 | `scheduler/outage-matrix.test.ts` | "4.7: the service restarts mid-turn: the holder keeps the turn and paused timers are extended" |
| Service down 20 minutes of a booking | 10 | `scheduler/outage-matrix.test.ts` | "4.7: the service is down for 20 minutes of a booking: it ends on time and 20 minutes return to the cap" |
| Maintenance mode switched on mid-turn | 8 | `scheduler/maintenance.test.ts` | "4.7: maintenance mode switched on mid-turn lets the reply finish within 60 seconds, then no turn starts until it is off" |
| Maintenance switch: interrupted booking | 8 | `scheduler/maintenance.test.ts` | "4.3: the booking whose turn the maintenance switch ends is cancelled, credited and not a no-show" |
| Maintenance switch: booking that would start while it is on | 8 | `scheduler/maintenance.test.ts` | "4.3: a booking that would start while the maintenance switch is on is cancelled at its start" |
| Maintenance block cancels bookings | 8 | `scheduler/maintenance.test.ts` | "S-20: a maintenance block cancels overlapping bookings, credits them and notifies their owners" |
| Unattended agent | 5 | `scheduler/queue.test.ts` | "4.7: an unattended agent's turn passes 15 minutes after someone joins and its later requests are refused without queueing" |
| Agent's command finishes after a quiet lapse | 5 | `scheduler/queue.test.ts` | "4.7: after a quiet lapse the agent's next request starts a new turn if free and is refused if not" |
| Booking starts while the agent is paused | 7 | `scheduler/booked-turns.test.ts` | "4.7: a person's booking starts while their agent is paused: booking_ready arrives and the held request starts it" |
| First in line closed their laptop | 5 | `scheduler/queue.test.ts` | "S-18: a member without contact for 2 minutes is removed" |
| Booking extended while people wait | 6 | `scheduler/bookings.test.ts` | "4.7 and D-34: people waiting in the queue do not limit an extension" |

The section 4.3 transitions are each covered by a named test in Task 3 (`scheduler/machine.test.ts`), listed in that task.

## Design

### Machine phases

The scheduler reports one phase at a time, matching section 4.3 plus maintenance.

| Phase | Meaning | Who a model request admits |
|---|---|---|
| `free` | No turn, no handover, no reserved booking, no offer, no maintenance. | Anyone: starts a walk-up turn (S-07). |
| `walk_up` | A walk-up turn is open. | The holder. Others are refused with `held`. |
| `booked` | A booked turn is open. | The holder. Others are refused with `held` (S-03). |
| `handover` | A turn ended while replies were in flight. Lasts until they finish or the grace ends (S-13). | Nobody. Refused with `handover`. |
| `reserved` | A booking's start has arrived and its owner has not started (S-04). | The owner: starts the booked turn (S-14). Others are refused with `reserved`. |
| `offered` | The first person in line holds an offer (S-18). | The offered person: starts a walk-up turn. Others are refused with `offered`. |
| `maintenance` | The switch is on, or a maintenance block covers now. | Nobody. Refused with `maintenance`. |

### Active time and pauses (S-22)

`outages` rows record service outages (from the last heartbeat to startup) and model outages (from the first of two failed probes to the first successful one). `activeElapsed(from, to)` is the wall span minus its overlap with the union of outages. A pausable timer stores its anchor in wall time and fires when the active time since the anchor reaches its duration. While an outage is open no pausable timer fires. Booking start and end, the S-12 warnings and the S-13 grace are wall-time deadlines and never move.

Pausable: the no-show window (S-04), booked quiet release, the card and the still-here hold (S-09, S-10), walk-up quiet lapse (S-11), the queue turn length (S-08), the claim window and the contact timeout (S-18).

### Reconciliation

`reconcile()` asks `nextAction(view)` for the next due action, applies it, and repeats until there is none (at most `RECONCILE_STEP_LIMIT` steps). It then emits a `changed` event if anything changed and sets one wake timer at `nextWake(view)`, clamped to `MAX_TIMER_MS`. It runs on startup, on the wake timer, in `beforeAdmit`, after every scheduler command, after a turn starts or ends, after a reply drains, when the model monitor changes state, and when a setting changes. A nested call while a pass runs sets a flag and returns, and the outer pass runs once more at its end.

## File Structure

```
shared/src/
  errors.ts                       + booking_refused, invalid_state, reason unions (Task 1)
  api/client.ts                   StatusResponse extended (Task 9), UsageResponse.bookings (Task 6)
  api/sharing.ts                  queue, booking, calendar, here, still-here schemas (Tasks 5, 6, 7)
  api/events.ts                   stream event schemas (Tasks 4, 9)
  api/admin.ts                    admin booking, turn and maintenance schemas (Task 8)
service/src/
  settings.ts                     + sharing keys (Task 1)
  db/migrations.ts                + migration 0002 (Task 1)
  records/audit.ts                + Phase 2 audit actions (Task 1)
  records/retention.ts            + bookings, outages, blocks (Task 6)
  scheduler/types.ts              + Phase 2 end reasons (Task 1)
  scheduler/setting-constraints.ts  durations, cross-key constraints (Task 1)
  scheduler/lab-time.ts           local days, steps, local time format (Task 1)
  scheduler/pause.ts              outage ledger, active time (Task 2)
  scheduler/heartbeat.ts          heartbeat, restart gap (Task 2)
  scheduler/model-monitor.ts      engine probe, model outages (Task 2)
  scheduler/machine.ts            pure transition function (Task 3)
  scheduler/scheduler.ts          runtime: reconcile, commands, events (Tasks 4, 5, 7, 8)
  scheduler/rules.ts              Phase 2 admission rules (Tasks 4, 5, 7, 8)
  scheduler/refusal.ts            machine_busy body (Phase 1 file per A-2, Task 4)
  scheduler/index.ts              installSharing, Sharing (Tasks 4, 9, 10)
  scheduler/queue.ts              queue rows (Task 5)
  scheduler/bookings.ts           booking rows, validation, charges (Task 6)
  scheduler/maintenance.ts        blocks and the switch (Task 8)
  scheduler/status.ts             status snapshot (Task 9)
  scheduler/stream-hub.ts         open streams, contact, notices (Task 9)
  scheduler/recovery.ts           startup consistency repair (Task 10)
  http/routes/sharing.ts          client queue, booking, here, still-here routes (Tasks 5, 6, 7)
  http/routes/admin-sharing.ts    admin booking, turn, maintenance routes (Task 8)
  http/routes/events.ts           GET /api/client/events (Task 9)
  main.ts                         installSharing wiring (Tasks 4, 11)
service/test/
  support/sharing-harness.ts      createSharingTestContext and helpers (Tasks 4, 6, 9)
  scheduler/*.test.ts, http/*.test.ts, gateway/sharing-gateway.test.ts, e2e/phase2.test.ts
docs/runbooks/phase-2-acceptance.md
```

### Data model (migration `0002`)

Section 8.4 names every table below: `bookings`, `queue_entries`, `maintenance_blocks`, `outages` and `scheduler_state`, plus the Phase 1 `turns` table that gains columns.

| Table | Columns |
|---|---|
| `bookings` | `id INTEGER PRIMARY KEY`, `owner_user_id INTEGER NOT NULL REFERENCES users(id)`, `start_at INTEGER NOT NULL`, `end_at INTEGER NOT NULL`, `state TEXT NOT NULL CHECK (state IN ('scheduled','active','completed','released','no_show','cancelled'))`, `created_at INTEGER NOT NULL`, `started_at INTEGER`, `ended_at INTEGER`, `end_reason TEXT`, `cancelled_by_user_id INTEGER`, `CHECK (end_at > start_at)`. Indexes on `(start_at)` and `(owner_user_id, start_at)`. |
| `queue_entries` | `id INTEGER PRIMARY KEY`, `user_id INTEGER NOT NULL UNIQUE REFERENCES users(id)`, `joined_at INTEGER NOT NULL`, `last_contact_at INTEGER NOT NULL`, `offered_at INTEGER` |
| `maintenance_blocks` | `id INTEGER PRIMARY KEY`, `start_at INTEGER NOT NULL`, `end_at INTEGER NOT NULL`, `created_at INTEGER NOT NULL`, `created_by_user_id INTEGER NOT NULL`, `removed_at INTEGER`, `CHECK (end_at > start_at)` |
| `outages` | `id INTEGER PRIMARY KEY`, `kind TEXT NOT NULL CHECK (kind IN ('service','model'))`, `started_at INTEGER NOT NULL`, `ended_at INTEGER` |
| `scheduler_state` | `id INTEGER PRIMARY KEY CHECK (id = 1)`, `heartbeat_at INTEGER`, `maintenance_mode INTEGER NOT NULL DEFAULT 0`, `maintenance_changed_at INTEGER`. The migration inserts the one row. |
| `turns` (added columns) | `last_reply_end_at INTEGER` (A-1 drain time, PA-24), `still_here_at INTEGER` (S-09), `queued_at INTEGER` (when the holder joined the queue, for queue-wait statistics, PA-38) |

A booked turn's booking is derived, not stored: it is the holder's `scheduled` or `active` booking with `start_at <= turn.started_at < end_at`. A person's scheduled and active bookings never overlap, so the match is unique. A rebooking can overlap one of the person's released, no-show or cancelled bookings, which the match ignores.

### Settings (D-30)

Added to the Phase 1 `SETTINGS` registry. Each change is validated, then audited by Phase 1's `setting.changed`. Values are integers unless stated.

| Key | Default | Rule | Schema |
|---|---|---|---|
| `booking.daily_cap_minutes` | 300 | S-02 | 15 to 1440 |
| `booking.horizon_days` | 7 | S-02 | 1 to 60 |
| `booking.no_show_minutes` | 5 | S-04 | 1 to 60 |
| `booking.quiet_release_minutes` | 30 | S-09 | 1 to 1440 |
| `booking.quiet_hold_minutes` | 60 | S-09 | 1 to 1440 |
| `booking.still_there_lead_minutes` | 5 | S-10 (the card appears this long before the quiet release, so at 25 quiet minutes by default) | 1 to 1440 |
| `booking.step_minutes` | 15 | S-17 | 1 to 1440 |
| `booking.lead_minutes` | 30 | S-26 | 0 to 1440 |
| `walk_up.queue_turn_minutes` | 15 | S-08 | 1 to 1440 |
| `walk_up.quiet_minutes` | 10 | S-11 | 1 to 1440 |
| `walk_up.booking_warning_minutes` | `[5, 1]` | S-12 | array of 0 to 3 integers, 1 to 60, strictly descending |
| `turn.handover_grace_seconds` | 60 | S-13 | 1 to 3600 |
| `queue.claim_minutes` | 2 | S-18 | 1 to 60 |
| `queue.contact_timeout_minutes` | 2 | S-18 | 1 to 60 |
| `machine.capacity` | 1 | S-21 | the literal 1 |
| `retention.bookings_days` | 365 | 11.2 (PA-49) | 1 to 3650 |

Cross-key constraints (Task 1): `still_there_lead < quiet_release`, `quiet_release <= quiet_hold`, `handover_grace_seconds < no_show_minutes * 60`, `1440 % step == 0`, `daily_cap % step == 0`.

### Routes

| Method and path | Credential | Task |
|---|---|---|
| `GET /api/client/status` (extended) | Device key | 9 |
| `GET /api/client/events` | Device key | 9 |
| `POST /api/client/queue` | Device key | 5 |
| `DELETE /api/client/queue` | Device key | 5 |
| `GET /api/client/calendar` | Device key | 6 |
| `GET /api/client/bookings` | Device key | 6 |
| `POST /api/client/bookings` | Device key | 6 |
| `POST /api/client/bookings/:id/extend` | Device key | 6 |
| `DELETE /api/client/bookings/:id` | Device key | 6, 7 |
| `POST /api/client/here` | Device key | 7 |
| `POST /api/client/still-here` | Device key | 7 |
| `POST /api/client/release` (Phase 1, S-05 semantics added) | Device key | 7 |
| `GET /api/admin/bookings` | Admin | 8 |
| `POST /api/admin/bookings/:id/cancel` | Admin | 8 |
| `POST /api/admin/turn/end` | Admin | 8 |
| `GET /api/admin/maintenance` | Admin | 8 |
| `PUT /api/admin/maintenance/mode` | Admin | 8 |
| `POST /api/admin/maintenance/blocks` | Admin | 8 |
| `DELETE /api/admin/maintenance/blocks/:id` | Admin | 8 |

Settings use the Phase 1 routes `GET /api/admin/settings` and `PUT /api/admin/settings/:key`.

### Error codes added (PA-44)

| Code | HTTP status | `details` |
|---|---|---|
| `booking_refused` | 409 | `{ reason: "step" \| "lead_time" \| "horizon" \| "conflict" \| "maintenance" \| "cap" \| "not_extendable" \| "invalid_range", day?, charged_ms?, requested_ms?, cap_ms?, conflict_with?: { start_at, end_at } }` |
| `invalid_state` | 409 | `{ reason: "holder" \| "not_reserved" \| "no_card" \| "turn_not_current" \| "handover" \| "maintenance" \| "not_cancellable" }`. `maintenance`: "I'm here" or "I'm still here" while the phase is maintenance (owner decision, 2026-12-11). `not_cancellable`: a cancel of a booking that has already finished or been cancelled (owner decision, 2026-12-11). Task 7 makes reserved and active bookings cancellable |

`machine_busy` details become `{ free_at: string | null, queue_position: number | null, reason: RefusalReason, free_at_may_move: boolean }` (PA-45).

### Phase 3 contract

Phase 3 builds the client half of S-18, S-25 and S-27 (holding requests, the Rejoin card, the cards and the status line) on these server surfaces only. The client is stock OpenCode with the IRL plugin (D-08). The plugin's server part holds the event stream open and passes events to its TUI part, holds a refused request through an `http.response` hook, and tells an instruction from an automatic request through the `prompt` hook (client plugin design, section 5.2). Nothing on the server depends on how the client does this. The schemas live in `shared/` and are the contract.

| Surface | Phase 3 use |
|---|---|
| `GET /api/client/status` | The footer line (section 4.6), the polling fallback (section 8.3), and the queue contact signal when the stream is down. |
| `GET /api/client/events` | One stream per client. Events: `status` (full snapshot on connect and after every change), `turn_started`, `turn_ended` (with `reason` and `grace_until`, which triggers the Rejoin card when an automatic request is held), `offer` (resend a held request now, S-18, S-25), `booking_ready` (resend a held request, which starts the booking, S-14, 4.7), `card` (`still_there` S-10, `booking_warning` S-12), `queue_removed`, `booking_cancelled`, `device_notice`. |
| `POST /api/client/queue` | Join after an instruction, `/queue` or Rejoin (S-18). Never called for an automatic request (S-27). |
| `DELETE /api/client/queue` | Leave, or cancel a wait (S-25). |
| `POST /api/client/here` | "I'm here" (S-14), and claiming an offer without a prompt (PA-35). |
| `POST /api/client/still-here` | The card's "I'm still here" (S-09). |
| `POST /api/client/release` | `/release` and the card's "Release it now" (S-05). |
| Booking routes | `/book`, `/calendar` and `/extend` (S-02, S-06, S-17, S-19, S-26). |
| `POST /v1/chat/completions` errors | `machine_busy` with `reason`, `free_at`, `free_at_may_move` and `queue_position`. `turn_ended`. Both at `MACHINE_BUSY_STATUS` with no `Retry-After` header (PA-59). OpenCode's own retry repeats a 409, so V-05 chooses a status that keeps that retry from running alongside the plugin's hold, and the constant takes its result. `model_unavailable`. A refused request leaves the queue untouched. |

---

### Task 1: Schema, sharing settings and lab time

**Files:**
- Modify: `service/src/db/migrations.ts`, `service/src/settings.ts`, `shared/src/errors.ts`, `service/src/records/audit.ts`, `service/src/scheduler/types.ts` (re-export `RefusalReason`)
- Create: `service/src/scheduler/setting-constraints.ts`, `service/src/scheduler/lab-time.ts`
- Test: `service/test/db/migration-0002.test.ts`, `service/test/scheduler/setting-constraints.test.ts`, `service/test/scheduler/lab-time.test.ts`

**Interfaces:**
- Consumes: Phase 1 `Db`, `migrate`, `SETTINGS`, `Settings`, `ApiError`, `localDay` from `service/src/records/requests.ts`.
- Produces:
  - Migration `0002` as in the Data model section.
  - `shared/src/errors.ts`: codes `booking_refused` and `invalid_state` (409), `type BookingRefusalReason`, `type InvalidStateReason` (the unions in the Error codes table), and `type RefusalReason`, moved from `service/src/scheduler/types.ts` unchanged.
  - `service/src/records/audit.ts`: `AuditAction` adds `"booking.cancelled" | "turn.ended" | "maintenance.mode_changed" | "maintenance.block_created" | "maintenance.block_removed"`.
  - `service/src/scheduler/types.ts`: `TurnEndReason` adds `"queue_turn_over" | "walk_up_quiet" | "booking_starting" | "booking_ended" | "booking_ended_continued" | "booking_chained" | "booking_started_own" | "booked_quiet" | "booked_quiet_final" | "admin_ended" | "booking_cancelled" | "maintenance"`. `NO_HANDOVER_REASONS: ReadonlySet<TurnEndReason>` = `booking_ended_continued`, `booking_chained`, `booking_started_own`, `account_disabled`.
  - `service/src/scheduler/setting-constraints.ts`: `interface SharingDurations { dailyCapMs: number; horizonMs: number; noShowMs: number; quietReleaseMs: number; quietHoldMs: number; stillThereLeadMs: number; stepMinutes: number; leadMs: number; queueTurnMs: number; walkUpQuietMs: number; bookingWarningsMs: number[]; handoverGraceMs: number; claimMs: number; contactTimeoutMs: number }`, `readDurations(settings: Settings): SharingDurations`, `SHARING_CONSTRAINTS: ReadonlyArray<{ id: string; check(all: Record<SettingKey, unknown>): boolean }>`, `withSettingConstraints(inner: Settings, onChange: (key: SettingKey) => void): Settings`.
  - `service/src/scheduler/lab-time.ts`: `interface DaySpan { day: string; start: number; end: number }`, `localDayOf(ms: number, tz: string): string` (re-exports Phase 1 `localDay`), `localMidnight(day: string, tz: string): number`, `nextDay(day: string): string`, `localDaySpans(fromMs: number, toMs: number, tz: string): DaySpan[]`, `localMinuteOfDay(ms: number, tz: string): number`, `isOnStep(ms: number, tz: string, stepMinutes: number): boolean`, `formatLocalTime(ms: number, tz: string): string`.

- [ ] **Step 1: Verify the Phase 1 prerequisites.** Check every row of the Phase 1 Prerequisites table, and every item of "Phase 1 Changes Made for Phase 2" against the code. Run `bun test`. Expected: PASS. Stop and ask the owner on any mismatch.

- [ ] **Step 2: Write the failing tests.**

```ts
// service/test/db/migration-0002.test.ts
test("migration 0002 creates the sharing tables and turn columns", () => { /* PRAGMA table_info for each table equals the Data model columns */ });
test("bookings reject end_at <= start_at and unknown states", () => { /* two inserts throw */ });
test("scheduler_state holds exactly one row", () => { /* count 1; inserting id 2 throws */ });
test("one queue entry per person", () => { /* second insert for the same user_id throws */ });

// service/test/scheduler/setting-constraints.test.ts
test("D-30: every timer and cap in section 4.4 is a setting with the spec's default", () => {
  expect(readDurations(settings)).toEqual({ dailyCapMs: 300 * MIN, horizonMs: 7 * DAY, noShowMs: 5 * MIN,
    quietReleaseMs: 30 * MIN, quietHoldMs: 60 * MIN, stillThereLeadMs: 5 * MIN, stepMinutes: 15, leadMs: 30 * MIN,
    queueTurnMs: 15 * MIN, walkUpQuietMs: 10 * MIN, bookingWarningsMs: [5 * MIN, 1 * MIN], handoverGraceMs: 60_000,
    claimMs: 2 * MIN, contactTimeoutMs: 2 * MIN });
});
test("S-21: capacity accepts only 1", () => { /* set("machine.capacity", 2) throws invalid_request */ });
test("constraints refuse a card lead at or beyond the quiet release", () => { /* lead 30 with release 30 */ });
test("constraints refuse a hold shorter than the quiet release", () => { /* ... */ });
test("constraints refuse a handover grace as long as the no-show window", () => { /* grace 300 s, no-show 5 */ });
test("constraints refuse a step that does not divide a day or the cap", () => { /* step 7 refused; step 45 with cap 360 accepted; step 45 or step 120 with cap 300 refused */ });
test("a refused combination stores nothing and writes no audit entry", () => { /* ... */ });
test("an accepted change is audited once and calls onChange with the key", () => { /* ... */ });

// service/test/scheduler/lab-time.test.ts
test("Chicago local days are 23, 24 and 25 hours long around DST", () => {
  const tz = "America/Chicago";
  expect(localMidnight("2027-03-14", tz)).toBe(Date.UTC(2027, 2, 14, 6));
  expect(localMidnight("2027-03-15", tz)).toBe(Date.UTC(2027, 2, 15, 5));
  expect(localMidnight("2027-11-07", tz)).toBe(Date.UTC(2027, 10, 7, 5));
  expect(localMidnight("2027-11-08", tz)).toBe(Date.UTC(2027, 10, 8, 6));
  expect(localMidnight("2026-12-02", tz) - localMidnight("2026-12-01", tz)).toBe(24 * HOUR);
});
test("localDaySpans splits an interval at local midnight", () => {
  expect(localDaySpans(Date.UTC(2026, 11, 2, 5), Date.UTC(2026, 11, 2, 7), "America/Chicago")).toEqual([
    { day: "2026-12-01", start: Date.UTC(2026, 11, 2, 5), end: Date.UTC(2026, 11, 2, 6) },
    { day: "2026-12-02", start: Date.UTC(2026, 11, 2, 6), end: Date.UTC(2026, 11, 2, 7) }]);
});
test("isOnStep uses local wall time", () => {
  expect(isOnStep(Date.UTC(2026, 11, 1, 0, 30), "Asia/Kolkata", 60)).toBe(true);  // 06:00 local
  expect(isOnStep(Date.UTC(2026, 11, 1, 1, 0), "Asia/Kolkata", 60)).toBe(false);  // 06:30 local
  expect(isOnStep(Date.UTC(2026, 11, 1, 15, 15, 1), "America/Chicago", 15)).toBe(false); // seconds
});
test("both copies of a fall-back repeated quarter hour are on step", () => { /* 2027-11-07T06:15Z and 07:15Z, both local 01:15 */ });
test("formatLocalTime renders the lab's 12-hour clock", () => {
  expect(formatLocalTime(Date.UTC(2026, 11, 1, 21, 0), "America/Chicago")).toBe("3:00 PM");
});
```

- [ ] **Step 3: Run the tests to verify they fail.** Run: `bun test service/test/db/migration-0002.test.ts service/test/scheduler/setting-constraints.test.ts service/test/scheduler/lab-time.test.ts`. Expected: FAIL, modules and tables missing.

- [ ] **Step 4: Implement.** Append migration `0002` to `MIGRATIONS`. Add the settings rows to `SETTINGS`. `withSettingConstraints.set` builds the prospective `all()` with the new value, runs every constraint, throws `ApiError("invalid_request", "That combination of settings is not allowed.", { constraint: id })` on failure, and otherwise delegates to `inner.set` and calls `onChange`. `localMidnight` finds the offset with `Intl.DateTimeFormat(..., { timeZone, hourCycle: "h23", year, month, day, hour, minute, second })`: let `u = Date.UTC(y, m - 1, d)`, `g = u - offset(u)`, `g = u - offset(g)`. If `localMinuteOfDay(g)` is not 0 (a zone whose DST change skips midnight), step forward minute by minute to the first instant of the day. `isOnStep` requires whole minutes (`ms % 60_000 === 0`) and `localMinuteOfDay % step === 0` (PA-28).

- [ ] **Step 5: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS, no type errors.

- [ ] **Step 6: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Run `bun test` once, read the whole diff, check `git status` for stray files and private data. Commit: `feat(service): add sharing schema, settings and lab time`.

### Task 2: Pause ledger, heartbeat and model monitor

**Files:**
- Create: `service/src/scheduler/pause.ts`, `service/src/scheduler/heartbeat.ts`, `service/src/scheduler/model-monitor.ts`, `service/test/support/wait.ts`
- Test: `service/test/scheduler/pause.test.ts`, `service/test/scheduler/heartbeat.test.ts`, `service/test/scheduler/model-monitor.test.ts`

**Interfaces:**
- Consumes: Task 1 tables `outages`, `scheduler_state`. Phase 1 `Db`, `Clock`, `Logger`, `FakeClock`, `openTestDb`.
- Produces:
  - `service/src/scheduler/pause.ts`: `type OutageKind = "service" | "model"`, `interface Outage { id: number; kind: OutageKind; startedAt: number; endedAt: number | null }`, `interface PauseLedger { isPaused(): boolean; open(kind: OutageKind, at: number): void; close(kind: OutageKind, at: number): void; activeElapsed(fromWall: number, toWall: number): number; overlap(fromWall: number, toWall: number): number; dueAt(anchorWall: number, durationMs: number): number | null; outages(fromWall: number, toWall: number): Outage[] }`, `createPauseLedger(db: Db, clock: Clock): PauseLedger`. `open` is idempotent per kind. `activeElapsed` and `overlap` return 0 for an empty or reversed span. `dueAt` returns `clock.now()` when already elapsed, `null` while paused, else `now + (duration - activeElapsed(anchor, now))`.
  - `service/src/scheduler/heartbeat.ts`: `HEARTBEAT_INTERVAL_MS = 5_000` (PA-22), `interface Heartbeat { beat(): void; start(onTick?: () => void): void; stop(opts: { graceful: boolean }): void }`, `createHeartbeat(db: Db, clock: Clock): Heartbeat`, `recordRestartGap(db: Db, clock: Clock, ledger: PauseLedger): { downMs: number }`.
  - `service/src/scheduler/model-monitor.ts`: `MODEL_PROBE_INTERVAL_MS = 5_000`, `MODEL_PROBE_TIMEOUT_MS = 3_000`, `MODEL_DOWN_AFTER_FAILURES = 2` (PA-23), `type Probe = (signal: AbortSignal) => Promise<boolean>`, `interface ModelMonitor { available(): boolean; start(): void; stop(): void; probeOnce(): Promise<void> }`, `createModelMonitor(deps: { clock: Clock; ledger: PauseLedger; probe: Probe; log: Logger; onChange: (available: boolean) => void }): ModelMonitor`, `createEngineProbe(opts: { baseUrl: string; apiKey: string; model: string; fetchImpl?: typeof fetch }): Probe` (`model` is `engine.upstream_model`).
  - `service/test/support/wait.ts`: `flush(): Promise<void>`, which awaits `setImmediate` a few times and reads no clock.
  - `service/test/support/harness.ts`: `interface FakeProbe { probe: Probe; setUp(up: boolean): void; calls(): number }` and `createFakeProbe(): FakeProbe`, up by default. Task 4 uses it in `createTestContext`.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/scheduler/pause.test.ts
test("activeElapsed subtracts outage overlap", () => {
  ledger.open("model", 10 * MIN); ledger.close("model", 15 * MIN);
  expect(ledger.activeElapsed(0, 20 * MIN)).toBe(15 * MIN);
});
test("overlapping service and model outages count once", () => { /* [5,15] and [10,20] => overlap 15 min */ });
test("an open outage pauses: dueAt returns null and resumes extended by its length", () => {
  // anchor 0, duration 10 min; open at 4 min; advance to 9 min => dueAt null; close at 9 min => dueAt === 15 min
});
test("dueAt returns now when the duration has already elapsed and no outage is open", () => { /* during an open outage it returns null, even when the duration has elapsed */ });
test("a reversed span counts as zero", () => { expect(ledger.activeElapsed(20, 10)).toBe(0); });
test("outages load from the database when the ledger is created", () => { /* new ledger on same db sees them */ });

// service/test/scheduler/heartbeat.test.ts
test("writes heartbeat_at every 5 seconds", () => { /* start; advance 15_000; heartbeat_at === now */ });
test("S-22: a restart records a service outage from the last heartbeat to startup", () => {
  hb.beat(); clock.advance(20 * MIN);
  expect(recordRestartGap(db, clock, createPauseLedger(db, clock))).toEqual({ downMs: 20 * MIN });
  // outages has one closed 'service' row [beat time, now]
});
test("an open model outage is closed at the last heartbeat on restart", () => { /* ... */ });
test("a fresh database records no outage", () => { /* heartbeat_at NULL => downMs 0 */ });
test("a heartbeat later than now (clock moved back) records no outage and does not throw", () => {
  // set heartbeat_at = now + 60_000 => downMs 0, no rows
});
test("a graceful stop writes a final heartbeat and a crash stop does not", () => { /* ... */ });

// service/test/scheduler/model-monitor.test.ts
test("S-22: two consecutive probe failures open a model outage at the first failure", async () => {
  probe.setUp(false); monitor.start();
  clock.advance(MODEL_PROBE_INTERVAL_MS); await flush(); expect(ledger.isPaused()).toBe(false);
  const firstFailure = clock.now();
  clock.advance(MODEL_PROBE_INTERVAL_MS); await flush();
  expect(ledger.isPaused()).toBe(true); expect(openModelOutage(db)!.started_at).toBe(firstFailure);
});
test("one success closes the outage", async () => { /* ... */ });
test("a failure followed by a success opens nothing", async () => { /* ... */ });
test("a hung probe counts as a failure after 3 seconds", async () => { /* probe never resolves; advance 3_000; signal aborted */ });
test("onChange fires once per transition", async () => { /* ... */ });
test("createEngineProbe sends only the engine key to GET /v1/models", async () => {
  // fake fetch records url, method, headers: url === `${baseUrl}/v1/models`, Authorization `Bearer ${key}`, no other auth header
});
test("the probe counts the engine as up only when it lists the configured model as loaded or with no status", async () => {
  // 200 with the configured id and status.value "loaded" => true; the configured id with no status object => true;
  // status.value "loading" or "unloaded" => false; 200 with an empty list => false; 200 listing another model only => false;
  // 503 => false; a refused connection => false; a body that is not JSON => false
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/pause.test.ts service/test/scheduler/heartbeat.test.ts service/test/scheduler/model-monitor.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** The ledger caches outages in memory and writes through to the table. Union overlap merges sorted intervals, treating an open outage as ending at `clock.now()`. `recordRestartGap` reads `heartbeat_at`. When it is not null and less than `now`, it closes any open outage at `heartbeat_at` and inserts a closed `service` outage `[heartbeat_at, now]` in one transaction (PA-22). Heartbeats are recurring `clock.setTimeout` calls. The monitor runs `probeOnce` every interval. `probeOnce` aborts its probe through a `clock.setTimeout` of `MODEL_PROBE_TIMEOUT_MS`, treats a throw or `false` as a failure, opens the outage at the first failure time once `MODEL_DOWN_AFTER_FAILURES` consecutive failures occur, and closes it at the first success. The real probe sends `GET <baseUrl>/v1/models` with exactly `Authorization: Bearer <apiKey>`. It returns true when the reply is 2xx and its `data` list holds an entry whose `id` is the configured model and whose `status.value` is `loaded`, or which has no `status` object (PA-23). Any other reply is a failure, including the model with status `loading` or `unloaded`, an empty list, and a list that names only other models.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Full suite, diff, `git status`. Commit: `feat(service): add outage ledger, heartbeat and model monitor`.

### Task 3: Transition function

**Files:**
- Create: `service/src/scheduler/machine.ts`
- Test: `service/test/scheduler/machine.test.ts`

**Interfaces:**
- Consumes: Task 1 `SharingDurations`, `TurnEndReason`. Phase 1 `TurnKind`.
- Produces (`service/src/scheduler/machine.ts`, no I/O, no clock):
  - `type Phase = "free" | "walk_up" | "booked" | "offered" | "reserved" | "handover" | "maintenance"`
  - `interface ViewTurn { id: number; holderUserId: number; kind: TurnKind; startedAt: number; quietFrom: number; stillHereAt: number | null; inflight: number; bookingId: number | null }` (`quietFrom` is `max(last_request_at, last_reply_end_at)`)
  - `interface ViewHandover { endedTurnId: number; holderUserId: number; endedAt: number; graceUntil: number; inflight: number }`
  - `interface ViewBooking { id: number; ownerUserId: number; startAt: number; endAt: number; state: "scheduled" | "active"; startedAt: number | null }`
  - `interface ViewQueueEntry { id: number; userId: number; joinedAt: number; lastContactAt: number; offeredAt: number | null; streaming: boolean }`
  - `interface ViewBlock { id: number; startAt: number; endAt: number }`
  - `interface MachineView { now: number; paused: boolean; elapsed(fromWall: number): number; dueAt(anchorWall: number, durationMs: number): number | null; d: SharingDurations; maintenanceMode: boolean; blocks: ViewBlock[]; turn: ViewTurn | null; handover: ViewHandover | null; bookings: ViewBooking[]; queue: ViewQueueEntry[] }` (`queue` in order, `bookings` sorted by `startAt`)
  - `type MachineAction = { type: "remove_queue_entry"; entryId: number } | { type: "finish_handover"; turnId: number } | { type: "end_turn"; turnId: number; reason: TurnEndReason } | { type: "continue_as_walk_up"; turnId: number; bookingId: number } | { type: "start_own_booking"; turnId: number; bookingId: number } | { type: "close_unstarted_booking"; bookingId: number } | { type: "cancel_for_maintenance"; bookingId: number } | { type: "withdraw_offer"; entryId: number } | { type: "offer_lapsed"; entryId: number } | { type: "make_offer"; entryId: number }`
  - `interface Deadlines { phase: Phase; turnHardEnd: number | null; limitAt: number | null; quietReleaseAt: number | null; cardAt: number | null; offerExpiresAt: number | null; noShowAt: number | null; handoverUntil: number | null; nextStartAt: number | null; nextStartKind: "booking" | "maintenance" | null; warningsAt: number[] }`
  - `phaseOf(v: MachineView): Phase`, `nextAction(v: MachineView): MachineAction | null`, `deadlines(v: MachineView): Deadlines`, `nextWake(v: MachineView): number | null`, `currentBooking(v): ViewBooking | null`, `reservedBooking(v): ViewBooking | null`, `limitAnchor(v): number | null`

- [ ] **Step 1: Write the failing tests.** A builder `view(overrides)` makes a `MachineView` with `now` 2026-12-01T15:00Z, default durations, and `elapsed`/`dueAt` backed by a list of outages in the test.

```ts
// service/test/scheduler/machine.test.ts
test("4.3 Free: a free machine needs no action", () => { expect(nextAction(view({}))).toBeNull(); expect(phaseOf(view({}))).toBe("free"); });
test("4.3 Free to Offered: someone waiting gets an offer", () => {
  expect(nextAction(view({ queue: [entry(1)] }))).toEqual({ type: "make_offer", entryId: 1 });
});
test("4.3 Offered: the offer lapses at exactly the claim window", () => {
  // offeredAt = now - 2*MIN + 1 => null; offeredAt = now - 2*MIN => offer_lapsed
});
test("4.3 Free to Reserved: a booking start on a free machine reserves it", () => { /* phase reserved, no action */ });
test("4.3 Reserved to Free: no-show at exactly 5 minutes after start", () => { /* close_unstarted_booking at start + 5 min, not at - 1 ms */ });
test("4.3 Booked to Handover: the booking ends with someone next", () => { /* queue non-empty => end_turn booking_ended; next booking of another owner => same */ });
test("4.3 Booked to WalkUp: the booking ends with nothing next and nobody waiting", () => { /* continue_as_walk_up */ });
test("4.3 Booked to Free: quiet release at 30 minutes", () => { /* end_turn booked_quiet */ });
test("still-here moves the release to 60 quiet minutes and a later prompt cancels it", () => { /* booked_quiet_final at 60; stillHereAt < quietFrom => release at 30 */ });
test("the card is due at quiet release minus the lead", () => { expect(deadlines(bookedQuiet).cardAt).toBe(quietFrom + 25 * MIN); });
test("4.3 WalkUp to Handover: a booking of another owner starts", () => { /* end_turn booking_starting at exactly startAt */ });
test("PA-32: a walk-up holder's own booking start converts the turn", () => { /* start_own_booking */ });
test("PA-32: back-to-back bookings of one owner chain", () => { /* booked turn at B.endAt with own N.startAt === B.endAt => start_own_booking */ });
test("4.3 WalkUp to Handover: the turn ends 15 minutes after the first joiner", () => { /* limitAnchor = joinedAt; end_turn queue_turn_over */ });
test("the limit anchor is the turn start when the queue was already waiting", () => { /* joinedAt < startedAt => anchor startedAt */ });
test("no limit applies while the queue is empty", () => { expect(deadlines(walkUpAlone).limitAt).toBeNull(); });
test("4.3 WalkUp to Free: quiet lapse at exactly 10 minutes", () => { /* end_turn walk_up_quiet */ });
test("PA-24: quiet time does not run while a reply is in flight", () => { /* inflight 1, quietFrom 20 min ago => null; quietReleaseAt null */ });
test("4.3 Handover: it finishes when replies drain or at the grace", () => { /* inflight 0 => finish; inflight 1 at graceUntil - 1 => null; at graceUntil => finish */ });
test("S-22: paused timers do not fire and their deadlines are null", () => { /* paused view: quiet, limit, no-show, claim, contact => no action, null deadlines */ });
test("S-22: booking start and end still act while paused", () => { /* paused; booking start => phase reserved; booked end => end_turn */ });
test("S-18: an entry without a stream loses contact at exactly 2 minutes", () => { /* remove_queue_entry; streaming entry never */ });
test("PA-34: an offer is withdrawn when a booking start arrives", () => { /* withdraw_offer */ });
test("4.3 maintenance: the switch or a block ends the turn and withdraws offers", () => { /* end_turn maintenance; withdraw_offer */ });
test("OQ-2: a booking reserved or starting while the switch is on is cancelled for maintenance, never closed as a no-show", () => {
  // switch on with a reserved booking => cancel_for_maintenance; a booking whose startAt arrives with the switch on => cancel_for_maintenance at exactly startAt;
  // no close_unstarted_booking is ever returned while the switch is on
});
test("PA-47: a booking whose whole window passed unstarted is closed", () => { /* not in maintenance mode */ });
test("PA-30: simultaneous due transitions follow the priority order", () => {
  // at one instant: contact lost, walk-up quiet and queue limit due => remove_queue_entry first, then (queue now empty) walk_up_quiet
});
test("S-12: warnings fall 5 and 1 minutes before the next start of another owner's booking or a block", () => { /* warningsAt; a turn that starts 3 minutes before lists both */ });
test("nextWake is the earliest pending deadline and null when nothing is pending", () => { /* ... */ });
```

- [ ] **Step 2: Run the test to verify it fails.** Run: `bun test service/test/scheduler/machine.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `nextAction` in this priority order (PA-30).** It returns the first match. Every comparison against a duration uses `v.elapsed(anchor) >= duration` (inclusive, PA-29) and returns nothing for that check while `v.paused`.

1. Queue: the earliest entry with `!streaming` and `elapsed(lastContactAt) >= contactTimeout` gives `remove_queue_entry`.
2. Handover: when `inflight === 0` or `now >= graceUntil`, give `finish_handover`. While a handover stands, return `null`.
3. Walk-up turn: (a) switch on, or a block with `startAt <= now < endAt`: `end_turn maintenance`. (b) A scheduled booking with `startAt <= now < endAt`: `start_own_booking` when its owner is the holder, else `end_turn booking_starting`. (c) Queue non-empty and `elapsed(limitAnchor) >= queueTurn`: `end_turn queue_turn_over`. (d) `inflight === 0` and `elapsed(quietFrom) >= walkUpQuiet`: `end_turn walk_up_quiet`.
4. Booked turn with booking B: (a) switch on: `end_turn maintenance`. (b) `now >= B.endAt`: with a scheduled booking N where `N.startAt === B.endAt`, give `start_own_booking` if N's owner is the holder, else `end_turn booking_ended`. Without N, give `end_turn booking_ended` when the queue is non-empty or a block covers now, else `continue_as_walk_up`. (c) `inflight === 0`: the release duration is `quietHold` when `stillHereAt !== null && stillHereAt >= quietFrom`, else `quietRelease`. When reached, give `end_turn booked_quiet_final` or `end_turn booked_quiet`.
5. No turn: (a) Switch on: the earliest scheduled booking with `startAt <= now` gives `cancel_for_maintenance` (OQ-2). (b) Switch off: a scheduled booking with `endAt <= now` gives `close_unstarted_booking`. (c) Switch on, or a block covers now: an offered entry gives `withdraw_offer`, else `null`. Bookings that overlap a block were already cancelled when the block was created (Task 8). (d) Reserved booking R: `elapsed(R.startAt) >= noShow` gives `close_unstarted_booking`, an offered entry gives `withdraw_offer`, else `null`. (e) An offered entry with `elapsed(offeredAt) >= claim` gives `offer_lapsed`. (f) No offered entry and a non-empty queue: `make_offer` for the head.

*Amended after the Phase 5 run (F-3).* Within 3 and within 4(b) and (c), when more than one end of the turn is due, the end dated earliest wins, and ends dated at the same instant keep the order listed. Each end is dated when its cause happened: a block or booking start at that start, or at the turn's start if that is later, a booking's end at that end, and the S-08 limit and a quiet time at the moment their timers ran out. A block that starts earlier in the minute in which it was created counts from its creation. The switch in 3(a) and 4(a) still comes first and is dated when the service acts.

`limitAnchor` is `max(turn.startedAt, min(queue.joinedAt))` for a walk-up turn with a non-empty queue, else `null` (PA-53). `deadlines` uses `v.dueAt` for every pausable deadline, so each is `null` while paused. `noShowAt` is capped at the booking's `endAt` (PA-47). `warningsAt` lists `nextStartAt - w` for every configured warning `w`, whether due or still in the future, so that Tasks 7 and 9 can see a warning already due when a turn starts (owner decision, 2026-12-11). `nextStartAt` is the next start of a block or of a booking whose owner is not the walk-up holder. `nextStartKind` says which of the two starts then, and a block at the same instant as a booking counts as `maintenance`. `nextWake` is the minimum of every non-null future deadline, including only the future entries of `warningsAt`, every queue contact deadline, the next booking start and end, the next block start and end, the card time and every warning time.

- [ ] **Step 4: Run the test to verify it passes.** Same command, then typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add the sharing state transition function`.

### Task 4: Scheduler runtime, handover and walk-up timers

**Files:**
- Create: `service/src/scheduler/scheduler.ts`, `service/src/scheduler/rules.ts`, `service/src/scheduler/index.ts`, `shared/src/api/events.ts`, `service/test/support/sharing-harness.ts`
- Modify: `service/src/scheduler/refusal.ts`, `service/src/context.ts`, `service/src/main.ts`, `service/test/support/harness.ts` (second parameter, sharing installed), `service/test/support/test-db.ts` (`reopenTestDb`), `service/test/support/fake-clock.ts` (`jump`, `timerDelays`), `service/test/support/fake-engine.ts` (`finishHeld`), `service/test/support/wait.ts` (`until`, moved from the two Phase 1 gateway test files, which then import it), `shared/src/index.ts`, `service/test/scheduler/refusal.test.ts` and `service/test/gateway/chat.test.ts` (the new `machineBusyBody` details and messages), `service/test/main.test.ts` and `service/test/e2e/phase1.test.ts` (each `startService` call passes a fake probe)
- Test: `service/test/scheduler/walk-up.test.ts`, `service/test/scheduler/handover.test.ts`, `service/test/scheduler/no-real-clock.test.ts`, `service/test/gateway/sharing-gateway.test.ts`

**Interfaces:**
- Consumes: Tasks 1 to 3. Phase 1 `TurnEngine` with A-1 and A-4, `createTurnEngine`, `singleHolderWalkUp`, `AdmissionRule`, `ServiceContext`, `createTestContext`, `startFakeEngine`.
- Produces:
  - `shared/src/api/events.ts`: Zod schemas for `NotifyEvent`, a discriminated union on `type`: `{ type: "turn_started"; turn_id: number; kind: "walk_up" | "booked"; booking_id: number | null }`, `{ type: "turn_ended"; turn_id: number; reason: string; grace_until: string | null }`, `{ type: "offer"; expires_at: string | null }`, `{ type: "booking_ready"; booking_id: number; no_show_at: string | null }`, `{ type: "card"; card: Card }` where `Card` is `{ type: "still_there"; release_at: string | null } | { type: "booking_warning"; starts_at: string; minutes_before: number; kind: "booking" | "maintenance" }`, `{ type: "queue_removed"; reason: "contact_timeout" | "offer_lapsed" }`, `{ type: "booking_cancelled"; booking_id: number; by: "admin" | "maintenance" }`. Task 9 adds `status` and `device_notice`.
  - `service/src/scheduler/scheduler.ts`: `MAX_TIMER_MS = 2_147_483_647`, `RECONCILE_STEP_LIMIT = 50`, `type SchedulerEvent = { type: "changed" } | { type: "notify"; userId: number; event: NotifyEvent }`, `interface Scheduler { attach(engine: TurnEngine): void; rules(): AdmissionRule[]; reconcile(): void; view(): MachineView; phase(): Phase; deadlines(): Deadlines; subscribe(listener: (e: SchedulerEvent) => void): () => void; stop(): void }`, `createScheduler(deps: { ctx: ServiceContext; ledger: PauseLedger }): Scheduler`. Tasks 5, 7 and 8 add commands to this interface.
  - `service/src/scheduler/rules.ts`: `createSharingRules(s: Scheduler): AdmissionRule[]`. This task: `handoverRule` (refuse `handover`, `freeAt` = `handover_until`, matching the status; owner decision, 2026-12-11) and `heldRule` (in `walk_up`: holder admitted, others refused with `held`, `freeAt` = earlier of `limitAt` and `turnHardEnd`, or null, and `queuePosition`). Tasks 5, 7 and 8 add rules.
  - `service/src/scheduler/refusal.ts`: `machineBusyBody` (A-2) returns `details: { free_at, queue_position, reason, free_at_may_move }` and the PA-45 messages.
  - `service/src/scheduler/index.ts`: `interface Sharing { scheduler: Scheduler; ledger: PauseLedger; heartbeat: Heartbeat; model: ModelMonitor; start(): void; stop(opts?: { graceful?: boolean }): void }`, `installSharing(ctx: ServiceContext, opts: { probe: Probe; background: boolean }): Sharing`.
  - `service/src/context.ts`: `sharing?: Sharing`, and `sharingOf(ctx: ServiceContext): Sharing`, which throws when sharing is not installed. Every Phase 2 route and the status handler use `sharingOf`. The setup command's `openContext` is unchanged and installs no sharing (see "Phase 1 behavior that constrains Phase 2").
  - `service/src/main.ts`: `startService(configPath: string, opts?: { clock?: Clock; probe?: Probe })` calls `installSharing(ctx, { probe: opts?.probe ?? createEngineProbe(...), background: true })`, then `sharing.start()`, and `stop()` calls `sharing.stop({ graceful: true })`.
  - `service/test/support/sharing-harness.ts`: `createSharingTestContext(opts?: { config?: Partial<ServiceConfig>; settings?: Partial<Record<SettingKey, unknown>>; background?: boolean; start?: number }): SharingTestContext`, with `SharingTestContext { ctx; clock: FakeClock; app; sharing: Sharing; engine: TurnEngine; probe: FakeProbe; logLines: string[]; user(name: string): { user: UserRow; key: string; device: DeviceRow }; secondDevice(userId: number): { key: string; device: DeviceRow }; startReply(turnId: number): () => void; abortedReplies(): number; events(userId: number): NotifyEvent[]; restart(opts?: { downMs?: number; graceful?: boolean }): SharingTestContext; cleanup(): void }`, built on `createTestContext`. Defaults: `lab_time_zone` `America/Chicago`, clock start 2026-12-01T15:00:00Z (the `FakeClock` default), `background` false. `restart` stops the old runtime (writing a final heartbeat only when `graceful`), advances the clock by `downMs`, calls `reopenTestDb` on the old test database, and builds the new context with `createTestContext(config, { testDb, clock, background })`, which starts sharing once. `openTestDb` always makes a new directory, so the restart cannot call it.
  - `service/test/support/test-db.ts`: `reopenTestDb(old: ReturnType<typeof openTestDb>): ReturnType<typeof openTestDb>` closes the old handle, removes the old cleanup from the set `cleanupTestDbs` uses, opens the same file, and returns a cleanup that closes the new handle before it deletes the directory.
  - `service/test/support/harness.ts`: `createTestContext` creates a `FakeProbe` (Task 2), calls `installSharing(ctx, { probe: fake.probe, background: opts?.background ?? false })` and `start()`, and returns the fake as `probe`, so every test, including the Phase 1 suite, runs on the wiring `startService` uses.
  - `service/test/support/fake-clock.ts`: `jump(ms: number): void` moves `now` forward without firing any timer. `advance` then fires an overdue timer at the current time, so time never moves backwards (`this.t = Math.max(this.t, due)`). `timerDelays(): number[]` lists, for each pending timer, the delay it was set with.
  - `service/test/support/fake-engine.ts`: `finishHeld(): void` sends `data: [DONE]` on every stream held open by `{ kind: "sse", hold: true }` and ends it.
  - `service/test/support/wait.ts`: `until(cond: () => boolean): Promise<void>`, moved unchanged from the Phase 1 gateway tests.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/scheduler/walk-up.test.ts
test("S-07: a free machine with nothing booked starts a walk-up turn with no time limit", () => {
  const a = t.user("Person A"); expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });
  for (let i = 0; i < 48; i++) { t.clock.advance(9 * MIN); t.engine.admit(a.user.id); } // 7.2 hours, never quiet for 10 min
  expect(t.engine.current()?.holderUserId).toBe(a.user.id); expect(t.sharing.scheduler.deadlines().limitAt).toBeNull();
});
test("S-11: a walk-up turn ends at exactly 10 quiet minutes and a newcomer starts at once", () => {
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN - 1); expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1); expect(t.engine.current()).toBeNull(); expect(lastTurn(t).end_reason).toBe("walk_up_quiet");
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true });
});
test("S-11 and PA-24: a reply in flight keeps the walk-up turn from lapsing", () => {
  // admit; finish = startReply(turn.id); advance 30 min => still held; finish() at 30 min; advance 10 min - 1 => held; +1 => ended
});
test("S-24: only model requests count as activity", async () => {
  // admit at 0; GET /api/client/status and POST /api/client/release by another person at 5 min do not move quietFrom; ends at 10 min
});
test("S-01 and S-21: only one turn is ever open", () => { /* admit A, admit B refused reason held; count open turns === 1 */ });
test("two people sending in the same instant: exactly one turn starts", async () => {
  const [r1, r2] = await Promise.all([chat(t, a.key), chat(t, b.key)]);
  expect([r1.status, r2.status].sort()).toEqual([200, MACHINE_BUSY_STATUS].sort());
});
test("A-4: transitions due at a request's arrival instant apply before admission", () => {
  // A holds; clock.jump(10 * MIN), so the wake timer has not fired; B admits => started (A lapsed first)
});
test("reconcile is not re-entered when it starts a turn", () => {
  // spy on nextAction calls during a continuation-style action (engine.admit inside apply): no recursion, pass completes, one changed event
});
test("wake timer delays are clamped below 2^31 milliseconds", () => {
  // settings horizon 60 days; a booking-like wake 40 days out => every clock.timerDelays() entry <= MAX_TIMER_MS; firing early recomputes, no transition
});
test("a disabled holder's turn ends at once with no handover", () => { /* disableUser; abortedReplies() === 1; phase free after the commit */ });
test("a setting change applies to the running quiet timer", () => {
  // admit at 0; at 4 min set walk_up.quiet_minutes 5 => ends at 5 min (PA-43)
});

// service/test/scheduler/handover.test.ts
test("S-13: after a turn ends a streaming reply is aborted at exactly 60 seconds", () => {
  const turn = admitTurn(t, a); t.startReply(turn.id); t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(60_000 - 1); expect(t.abortedReplies()).toBe(0);
  t.clock.advance(1); expect(t.abortedReplies()).toBe(1); expect(t.sharing.scheduler.phase()).toBe("free");
});
test("S-13: handover ends early when the last reply finishes", () => { /* finish() at 10 s => phase free at 10 s */ });
test("S-13: no request is accepted during handover, from anyone", () => {
  // during handover: admit(a) and admit(b) both refused with reason "handover"
});
test("a turn that ends with no reply in flight has no handover", () => { /* phase free at once */ });

// service/test/scheduler/no-real-clock.test.ts
test("scheduler and stream code read time only through the injected clock", () => {
  // read every file under service/src/scheduler and service/src/http/routes/events.ts;
  // none matches /Date\.now\(|new Date\(\)|performance\.now\(|(^|[^.\w])setTimeout\(|setInterval\(/m
});

// service/test/gateway/sharing-gateway.test.ts
test("S-13: a hung upstream reply is cut 60 seconds after the turn ends", async () => {
  // fake engine "hang" (no first byte, so the 300-second first-byte timeout cannot fire first); A's request in flight;
  // POST /api/client/release; clock.advance(60_000); await until(() => fake.aborted() === 1); the request row has outcome "cancelled"
});
test("4.7: the holder's parallel requests are served one at a time and a waiting one survives a turn handoff to the same person", async () => {
  // fake engine { kind: "sse", events: [one chunk], hold: true }; A holds walk-up with request 1 streaming and request 2 waiting for the slot;
  // engine.endTurn(turn, "booking_started_own") then engine.admit(A) (simulated PA-32 conversion); fake.finishHeld() ends request 1;
  // request 2 reaches the engine (A-3) and is recorded under the new turn id
});
test("machine_busy details carry reason, free_at, free_at_may_move and queue_position", async () => {
  // B refused while A holds walk-up alone: { reason: "held", free_at: null, free_at_may_move: false, queue_position: null }
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/walk-up.test.ts service/test/scheduler/handover.test.ts service/test/scheduler/no-real-clock.test.ts service/test/gateway/sharing-gateway.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement the runtime.**

`view()` reads, on every call: `engine.current()` plus its `last_request_at`, `last_reply_end_at` and `still_here_at` columns; `engine.inflight(turn.id)`; the in-memory handover; the open turn's own booking, whatever its end time, so a booked turn always has its end after a long outage (S-03); scheduled and active bookings with `end_at > now - 1 day` (a scheduled booking that ended more than a day earlier, which only a longer service downtime leaves behind, is closed by the startup repair in Task 10: as a no-show, or, if the maintenance switch is on, cancelled for maintenance as OQ-2 requires (owner decision, 2026-12-11). Every way a booking ends, cancellations by the owner, an admin or the disable hook included, records `ended_at` no later than its `end_at` (owner decision, 2026-12-11). While a turn is open, a `scheduled` booking whose end has passed is closed as a no-show at once (PA-47, owner decision, 2026-12-11)); the queue with in-memory streaming flags; blocks with `end_at > now` and `removed_at IS NULL`; `maintenance_mode`; `ledger.isPaused()`; and `readDurations(ctx.settings)`.

`reconcile()`:

```
if running: again = true; return
running = true; changed = false
for step in 1..RECONCILE_STEP_LIMIT:
  action = nextAction(view()); if !action: break
  apply(action); changed = true
else: log.error("scheduler.step_limit")
emitDueNotifications(view())          // cards, warnings, booking_ready, offer, keyed so each is sent once
scheduleWake(nextWake(view()))        // clearTimeout old; delay = min(max(wake - now, 0), MAX_TIMER_MS)
running = false
if again: again = false; reconcile()
if changed: emit({ type: "changed" })
```

This task applies `end_turn` (`engine.endTurn(id, reason)` without aborting) and `finish_handover` (`engine.abortInflight(id)`, then clear the handover). Tasks 5, 7 and 8 apply the other actions. Engine listeners: on `turn_ended`, if the reason is not in `NO_HANDOVER_REASONS` and `engine.inflight(turn.id) > 0`, record the handover with `graceUntil = now + handoverGraceMs`, notify `turn_ended` to the holder, and queue a microtask that reconciles. On `turn_started`, notify `turn_started`. On `inflight_drained` for the current turn, write `turns.last_reply_end_at`. For a handover turn, reconcile. `installSharing` wraps `ctx.settings` with `withSettingConstraints(settings, () => scheduler.reconcile())`, builds the engine with `rules: [...scheduler.rules(), singleHolderWalkUp]` and `beforeAdmit: () => scheduler.reconcile()`, attaches it, assigns `ctx.turns` and `ctx.sharing`, and keeps Phase 1's `endTurnOnDisable` hook first in `ctx.hooks.userDisabled`. That hook follows a replaced `ctx.turns`. In this task a disable reaches the scheduler only after its transaction commits, through the engine's `turn_ended` event. Task 7 adds a hook for bookings and the queue. `start()` runs `recordRestartGap` and then `reconcile`, and starts the heartbeat and the model monitor (whose `onChange` reconciles) only when `background` is true.

`machineBusyBody` messages (PA-45): `held` "The machine is in use by {name}[ until {time}]." `reserved` "The machine is reserved for a booking[ until {time}]." `offered` "The machine has been offered to the next person in line." `handover` "The machine is changing hands." `maintenance` "The machine is in maintenance[ until {time}]." Each adds " You are {ordinal} in line." when the caller is queued. `{time}` is `formatLocalTime` in the lab time zone.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then the Phase 1 suite (`bun test service/test`), then typecheck. Expected: PASS. The Phase 1 tests change only as "Phase 1 surfaces Phase 2 extends" lists: the exact `machineBusyBody` expectations, the moved `until`, and any test that assumed a walk-up turn with no timer. The worker names each changed Phase 1 test for the reviewer.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add scheduler runtime with handover and walk-up timers`.

### Task 5: The queue

**Files:**
- Create: `service/src/scheduler/queue.ts`, `shared/src/api/sharing.ts`, `service/src/http/routes/sharing.ts`
- Modify: `service/src/scheduler/scheduler.ts`, `service/src/scheduler/rules.ts`, `service/src/http/app.ts`, `service/src/http/routes/client.ts` (the status handler touches contact), `shared/src/index.ts`
- Test: `service/test/scheduler/queue.test.ts`, `service/test/http/queue.test.ts`

**Interfaces:**
- Consumes: Task 4 `Scheduler`, `SharingTestContext`. Task 3 actions `remove_queue_entry`, `make_offer`, `offer_lapsed`, `withdraw_offer`.
- Produces:
  - `service/src/scheduler/queue.ts`: `interface QueueEntryRow { id: number; user_id: number; joined_at: number; last_contact_at: number; offered_at: number | null }`, `listQueue(db: Db): QueueEntryRow[]` (by `joined_at`, then `id`), `insertQueueEntry(db: Db, userId: number, at: number): QueueEntryRow` (returns the existing row when present), `deleteQueueEntry(db: Db, userId: number): QueueEntryRow | null`, `touchQueueEntry(db: Db, userId: number, at: number): void`, `setOffer(db: Db, entryId: number, at: number | null): void`.
  - `Scheduler` adds `joinQueue(userId: number): { position: number; offered: boolean }` (throws `invalid_state` with reason `holder` for the holder, PA-37), `leaveQueue(userId: number): boolean`, `touch(userId: number): void`, `setStreaming(userId: number, open: boolean): void` (on close, `last_contact_at = now`), `queuePosition(userId: number): number | null`, `streamingUsers(): number[]`.
  - `rules.ts` adds `offeredRule`: in `offered`, the offered person starts a `walk_up` turn and others are refused with `offered`.
  - `shared/src/api/sharing.ts`: `QueueJoinResponse` `{ position: number; offered: boolean }`, `QueueLeaveResponse` `{ left: boolean }`.
  - `service/src/http/routes/sharing.ts`: `registerSharingRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void`. Routes `POST /api/client/queue` (200 `QueueJoinResponse`) and `DELETE /api/client/queue` (200 `QueueLeaveResponse`). Both call `touch` first.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/http/queue.test.ts
test("4.5: a refused request never joins the queue", async () => {
  await chat(t, a.key); const res = await chat(t, b.key);
  expect((await res.json()).error.code).toBe("machine_busy");
  expect(listQueue(t.ctx.db)).toEqual([]);
});
test("S-18: joining is an explicit call and returns the position", async () => {
  // A holds; B POST /api/client/queue => { position: 1, offered: false }; C => position 2
});
test("joining twice keeps one place and the holder cannot join", async () => { /* same position; A => 409 invalid_state holder */ });
test("joining a free machine produces an immediate offer", async () => { /* { position: 1, offered: true }; offer event */ });
test("leaving removes the entry and an outstanding offer", async () => { /* ... */ });

// service/test/scheduler/queue.test.ts
test("S-08: a walk-up turn ends exactly 15 minutes after someone joins", () => {
  t.engine.admit(a.user.id); keepActive(t, a, 20 * MIN);  // A prompts every 9 minutes, so quiet never lapses
  t.sharing.scheduler.joinQueue(b.user.id); t.sharing.scheduler.setStreaming(b.user.id, true);
  keepActive(t, a, 15 * MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1); expect(lastTurn(t).end_reason).toBe("queue_turn_over");
  expect(t.events(b.user.id).at(-1)).toMatchObject({ type: "offer" });
});
test("S-08: the next turn is also 15 minutes while anyone is still waiting", () => {
  // B starts from the offer while C is queued; B's limitAt === B's start + 15 min
});
test("S-07: when the queue empties the walk-up limit is lifted", () => { /* B leaves at 5 min; A keeps the turn past 15 min */ });
test("S-18: the first in line is offered the machine and a request from them starts the turn at once", () => {
  // offer to B; B admits => started walk_up; B's entry removed; turns.queued_at === B joined_at (PA-38)
});
test("S-18: anyone else is refused while an offer stands", () => { /* C admit => refused reason offered, queuePosition 2: the offered person B still counts first (owner decision, 2026-12-11) */ });
test("S-25 server half: a queued person's held request is admitted when the offer arrives", () => {
  // B refused (held), B joins, A's turn ends; at the offer event B's admit succeeds within the same instant
});
test("S-18: a member without contact for 2 minutes is removed", () => {
  // B joins at 0, no stream, no touch; at 2 min - 1 listed; at 2 min removed; queue_removed contact_timeout notified
});
test("S-18: contact by status poll or queue call keeps a member listed", () => { /* touch every 90 s for 10 min */ });
test("S-18: a person who lets an offer lapse is removed, the next person is offered, and the lapsed person can rejoin", () => {
  // B and C queued with streams open, machine becomes free at 0 => offer to B
  // at 2 min - 1: B still offered; at 2 min: B's entry deleted, queue_removed { reason: "offer_lapsed" } to B, offer to C
  // B joinQueue => position 2, behind C
});
test("4.3: when every offer lapses the machine becomes free", () => {
  // B and C queued, neither starts: B lapses at 2 min, C at 4 min; queue empty; phase free; D admits => walk_up
});
test("4.7: after a turn ends the agent's next request is refused without queueing and the person can rejoin", () => {
  // A's turn passes to B; A's admit refused (held), queue holds only C; A joinQueue => position after C
});
test("4.7: one person on two devices is one holder and cannot queue behind themselves", async () => {
  // A's second device chat is admitted (same turn); POST /api/client/queue from it => invalid_state holder
});
test("4.7: an unattended agent's turn passes 15 minutes after someone joins and its later requests are refused without queueing", () => {
  // A prompts every minute; B joins; at 15 min A's turn ends; A's next admits are refused; queue never contains A
});
test("4.7: after a quiet lapse the agent's next request starts a new turn if free and is refused if not", () => {
  // A lapses at 10 min; at 25 min A admits => new walk_up. Second run: B took the machine at 12 min => A refused, A not queued
});
test("S-27: a non-holder's requests are refused without queueing while held and start a turn when free", () => { /* ... */ });
test("PA-34: an offer is withdrawn at a booking start and the person stays first", () => {
  // uses a booking row inserted directly (Task 6 helper not yet available: raw INSERT in the test)
});
test("two people joining in the same instant are ordered by arrival", () => { /* joinQueue(b), joinQueue(c) with no advance => positions 1 and 2 */ });
test("restart: the queue order, an outstanding offer and its claim window survive a restart", () => {
  // offer at 0; t.sharing.heartbeat.beat() at 30 s; t2 = t.restart({ downMs: 5 * MIN }); offer still to B;
  // 90 s of the claim window remain, so offerExpiresAt === 0 + 2 min + 5 min of downtime
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/queue.test.ts service/test/http/queue.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement the queue store, the commands and the actions.** `remove_queue_entry` deletes the entry and notifies `queue_removed` with `contact_timeout`. `make_offer` sets `offered_at = now` and notifies `offer` with `expires_at = deadlines().offerExpiresAt`. `withdraw_offer` clears `offered_at` and keeps the entry's place (PA-34). `offer_lapsed` deletes the entry and notifies `queue_removed` with `offer_lapsed` (S-18, OQ-1), and the next reconcile step offers the machine to the new head or leaves it free. The `turn_started` listener deletes the holder's entry and writes `turns.queued_at` from its `joined_at`. `joinQueue` inserts the entry with `last_contact_at = now`, then reconciles, so a free machine is offered at once. The Phase 1 status handler calls `sharingOf(ctx).scheduler.touch(user.id)` before it answers.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add the queue with offers, contact and turn limits`.

### Task 6: Bookings, the cap and booking routes

**Files:**
- Create: `service/src/scheduler/bookings.ts`
- Modify: `shared/src/api/sharing.ts`, `service/src/http/routes/sharing.ts`, `shared/src/api/client.ts` (`UsageResponse.bookings`), `service/src/http/routes/client.ts` (usage), `service/src/records/retention.ts`, `service/test/support/sharing-harness.ts` (`seedBooking`)
- Test: `service/test/scheduler/bookings.test.ts`, `service/test/scheduler/booking-cap.test.ts`, `service/test/http/bookings.test.ts`, `service/test/records/retention-sharing.test.ts`

**Interfaces:**
- Consumes: Task 1 lab time and durations. Task 2 `PauseLedger`. Task 4 `Sharing`.
- Produces:
  - `service/src/scheduler/bookings.ts`:
    - `type BookingState = "scheduled" | "active" | "completed" | "released" | "no_show" | "cancelled"`
    - `interface BookingRow { id: number; owner_user_id: number; start_at: number; end_at: number; state: BookingState; created_at: number; started_at: number | null; ended_at: number | null; end_reason: string | null; cancelled_by_user_id: number | null }`
    - `type BookingCanceller = { kind: "owner"; userId: number } | { kind: "admin"; userId: number } | { kind: "maintenance"; blockId: number | null } | { kind: "account_disabled" }` (`blockId` is null for the maintenance switch)
    - `createBooking(ctx: ServiceContext, ownerId: number, input: { startAt: number; endAt: number }): BookingRow`
    - `extendBooking(ctx: ServiceContext, ownerId: number, bookingId: number, newEndAt: number): BookingRow`
    - `cancelScheduledBooking(ctx: ServiceContext, bookingId: number, by: BookingCanceller): BookingRow` (only while `now < start_at`, charge 0)
    - `heldWindow(b: BookingRow, now: number): { start: number; end: number } | null`
    - `chargedByDay(b: BookingRow, ledger: PauseLedger, now: number, tz: string): Map<string, number>`
    - `chargedForOwner(ctx: ServiceContext, ownerId: number, days: string[], excludeBookingId?: number): Map<string, number>`
    - `getBooking(db: Db, id: number): BookingRow | null`, `listCalendar(db: Db, from: number, to: number): Array<BookingRow & { owner_display_name: string }>`, `listOwnBookings(db: Db, ownerId: number, limit: number): BookingRow[]`, `markBookingStarted(db: Db, id: number, at: number): void`, `finishBooking(db: Db, id: number, state: Exclude<BookingState, "scheduled" | "active">, at: number, reason: string, byUserId?: number | null): void`
  - `shared/src/api/sharing.ts` adds: `BookingInfo` `{ id: number; owner: { display_name: string }; yours: boolean; start_at: string; end_at: string; state: BookingState; started_at: string | null; ended_at: string | null; end_reason: string | null }`, `CreateBookingRequest` `{ start_at: string; end_at: string }` (ISO 8601 UTC with `Z`, PA-51), `ExtendBookingRequest` `{ end_at: string }`, `BookingResponse` `{ booking: BookingInfo }`, `OwnBookingsResponse` `{ bookings: BookingInfo[]; cap: Array<{ day: string; charged_ms: number; cap_ms: number }> }`, `CalendarQuery` `{ from?: string; to?: string }`, `CalendarResponse` `{ bookings: BookingInfo[]; blocks: Array<{ id: number; start_at: string; end_at: string }>; time_zone: string }`.
  - Routes: `GET /api/client/calendar` (default `from` now, `to` now plus the horizon, span at most 14 days, PA-48), `GET /api/client/bookings` (newest 500 own bookings and the cap for each local day from today to the horizon's last day), `POST /api/client/bookings` (201), `POST /api/client/bookings/:id/extend` (200), `DELETE /api/client/bookings/:id` (204 for a scheduled booking before its start, `not_found` for another person's booking. Task 7 handles started and reserved bookings).
  - `UsageResponse` gains `bookings: BookingInfo[]` (all retained own bookings, PA-50). `RetentionReport` gains `bookings`, `outages` and `maintenanceBlocks`.
  - `sharing-harness.ts`: `seedBooking(t, ownerId: number, startAt: number, endAt: number, state?: BookingState): BookingRow` (a direct insert that skips the lead time and horizon checks, for timer tests).

Validation in `createBooking`, in order, each failure throwing `booking_refused` with its reason: `invalid_range` (`end <= start`), `step` (`isOnStep` fails for start or end), `lead_time` (`start < now + leadMs`), `horizon` (`end > now + horizonMs`, PA-27), `conflict` (overlap with any `scheduled` or `active` booking on half-open intervals), `maintenance` (overlap with a block, from Task 8 on), `cap`. The cap check computes, for each `DaySpan` of `[start, end)`, `chargedForOwner(day) + span length > dailyCapMs`. `extendBooking` checks ownership (`not_found`), state `scheduled` or `active` (`not_extendable`), `newEnd > end` (`invalid_range`), step, horizon, conflict and maintenance on `[end, newEnd)`, and the cap for the added spans. Each insert or update runs inside one `db.transaction`, so two calls in the same instant cannot both pass the overlap check.

`heldWindow` (PA-25, PA-55): `scheduled`, `active` and `completed` give `[start, end)`. `released`, `no_show`, and `cancelled` with `ended_at > start_at` give `[start, min(ended_at, end))`. `cancelled` before its start gives `null`. `chargedByDay` gives, per local day of the held window, the span length minus `ledger.overlap` within that span.

- [ ] **Step 1: Write the failing tests.** The clock starts at 2026-12-01T15:00:00Z (09:00 in Chicago). `at(h, m)` is `Date.UTC(2026, 11, 1, h, m)`.

```ts
// service/test/scheduler/bookings.test.ts
test("S-17: start and end must fall on 15-minute steps of the lab's local clock", () => {
  expect(() => createBooking(ctx, a, { startAt: at(16, 10), endAt: at(17, 0) })).toThrow(refused("step"));
  expect(createBooking(ctx, a, { startAt: at(16, 15), endAt: at(17, 0) }).state).toBe("scheduled");
});
test("S-17: steps follow local time in a zone with a half-hour offset", () => { /* tz Asia/Kolkata, step 60: 00:30Z accepted, 01:00Z refused */ });
test("S-26: a booking must start at least 30 minutes ahead", () => {
  expect(() => createBooking(ctx, a, { startAt: at(15, 15), endAt: at(16, 0) })).toThrow(refused("lead_time"));
  expect(createBooking(ctx, a, { startAt: at(15, 30), endAt: at(16, 0) }).id).toBeGreaterThan(0);
});
test("S-02: a booking must end within 7 days", () => {
  // end 2026-12-08T15:00Z accepted; end 2026-12-08T15:15Z refused horizon
});
test("bookings may not overlap and adjacent bookings are allowed", () => { /* conflict; [16,17) then [17,18) ok */ });
test("S-06: the owner can extend while the time after is free", () => { /* extend [16,17) to 17:30 */ });
test("S-06: an extension may meet the next booking exactly and may not overlap it", () => {
  // A [16,17), B [18,19): A extends to 18:00 ok; to 18:15 refused conflict
});
test("4.7 and D-34: people waiting in the queue do not limit an extension", () => { /* queue has B and C; extension accepted */ });
test("S-06: only the owner can extend, and only a scheduled or active booking", () => { /* not_found; not_extendable after release */ });
test("two bookings for the same slot in the same instant: exactly one succeeds", async () => {
  // Promise.all of two POST /api/client/bookings from A and B => statuses [201, 409]
});
test("an extension and a new booking racing for the same slot: exactly one succeeds", async () => { /* ... */ });

// service/test/scheduler/booking-cap.test.ts
test("S-02: the cap is 5 hours per local day", () => {
  createBooking(ctx, a, { startAt: at(16, 0), endAt: at(20, 45) });                 // 4 h 45 min
  expect(createBooking(ctx, a, { startAt: at(21, 0), endAt: at(21, 15) }).id).toBeGreaterThan(0);
  expect(() => createBooking(ctx, a, { startAt: at(22, 0), endAt: at(22, 15) })).toThrow(refused("cap"));
});
test("S-02 and S-23: a booking across local midnight counts on both days", () => {
  createBooking(ctx, a, { startAt: at(16, 0), endAt: at(20, 0) });                  // 4 h on 2026-12-01
  createBooking(ctx, a, { startAt: Date.UTC(2026, 11, 2, 5), endAt: Date.UTC(2026, 11, 2, 7) }); // 23:00 to 01:00: 1 h each day
  expect(() => createBooking(ctx, a, { startAt: at(21, 0), endAt: at(21, 15) })).toThrow(refused("cap"));
  // error details { day: "2026-12-01", charged_ms: 5 * HOUR, requested_ms: 15 * MIN, cap_ms: 5 * HOUR }
});
test("S-23: on a 25-hour fall-back day the cap counts real hours", () => {
  // clock 2027-11-05T15:00Z: 2027-11-07T05:00Z to 11:00Z (local 00:00 to 05:00, 6 real hours) refused cap;
  // 05:00Z to 10:00Z (local 00:00 to 04:00, 5 real hours) accepted
});
test("S-23: on a 23-hour spring-forward day the cap counts real hours", () => {
  // clock 2027-03-12T15:00Z: 2027-03-14T06:00Z to 11:00Z (local 00:00 to 06:00, 5 real hours) accepted
});
test("S-06: an extension is bounded by the cap, including on the next local day", () => { /* ... */ });
test("S-15: early end, quiet release and no-show return the unused time to the cap", () => {
  // seed three bookings of 2 h finished as released at +30 min, released (quiet) at +40 min, no_show at +5 min
  // chargedForOwner(day) === 30 + 40 + 5 minutes; a cancelled-before-start booking charges 0
});
test("S-15: outage time inside a booking is credited", () => { /* active booking with a closed 20-minute outage inside: charged 1 h 40 min of 2 h */ });

// service/test/http/bookings.test.ts
test("S-19: the calendar shows current and upcoming bookings with names to every signed-in person", async () => {
  // B sees A's booking with owner.display_name "Person A", yours false; finished bookings absent
});
test("S-23: times are returned as ISO strings ending in Z and a request with an offset is refused", async () => { /* ... */ });
test("own bookings list shows history and per-day cap use", async () => { /* ... */ });
test("an owner cancels a scheduled booking with full credit and another person's is not_found", async () => { /* ... */ });
test("usage includes the caller's own bookings only", async () => { /* ... */ });

// service/test/records/retention-sharing.test.ts
test("retention deletes bookings, outages and removed blocks one year after they end", () => { /* ... */ });
test("retention never deletes a scheduled or active booking", () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/bookings.test.ts service/test/scheduler/booking-cap.test.ts service/test/http/bookings.test.ts service/test/records/retention-sharing.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the store, the validations in the order above, the routes and the retention additions. The retention deletions run before `runRetention`'s closing `db.checkpoint()`. The `booking_refused` messages are: `step` "Bookings start and end on {step}-minute steps of the lab's clock.", `lead_time` "A booking must start at least {lead} minutes from now.", `horizon` "A booking must end within {days} days.", `conflict` "That time overlaps another booking.", `maintenance` "That time overlaps maintenance.", `cap` "That would exceed {cap} booked hours on {day}.", `not_extendable` "This booking can no longer be extended.", `invalid_range` "The end must be after the start." Each create, extend and cancel calls `scheduler.reconcile()`. Amended by PA-463.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add bookings with steps, lead time, horizon and the daily cap`.

### Task 7: Booked turns

**Files:**
- Modify: `service/src/scheduler/scheduler.ts`, `service/src/scheduler/rules.ts`, `service/src/scheduler/index.ts` (the `userDisabled` hook), `shared/src/api/sharing.ts`, `service/src/http/routes/sharing.ts`
- Test: `service/test/scheduler/booked-turns.test.ts`, `service/test/http/booked-turns.test.ts`

**Interfaces:**
- Consumes: Task 6 bookings store and `seedBooking`. Task 5 queue. Task 4 runtime. Task 3 actions `continue_as_walk_up`, `start_own_booking`, `close_unstarted_booking`.
- Produces:
  - `Scheduler` adds `imHere(userId: number): Turn` (starts the reserved booking or claims an offer through `engine.admit`, PA-35, and throws `invalid_state` with `not_reserved` or `handover` otherwise), `stillHere(userId: number): { quietReleaseAt: number | null }` (sets `turns.still_here_at = now` while the card shows, throws `invalid_state` with `no_card` otherwise, and is idempotent once set), `cancelBooking(bookingId: number, by: BookingCanceller): BookingRow`.
  - `rules.ts` adds `reservedRule` (in `reserved`, the owner starts a `booked` turn and others are refused with `reserved`, `freeAt` the booking's end, `free_at_may_move` true) and extends `heldRule` for `booked` (`freeAt` the booking's end, may move, S-06).
  - `shared/src/api/sharing.ts` adds `HereResponse` `{ turn: { kind: "walk_up" | "booked"; started_at: string } }` and `StillHereResponse` `{ quiet_release_at: string | null }`.
  - Routes `POST /api/client/here` and `POST /api/client/still-here`. `DELETE /api/client/bookings/:id` now also handles reserved and active bookings through `cancelBooking`.

Action and listener semantics:
- `continue_as_walk_up`: `engine.endTurn(id, "booking_ended_continued")`, then `engine.admit(holder)`, which starts a `walk_up` turn (S-16, PA-33). Since PA-465, `engine.replaceTurn` does both in one transaction, here and in the next line.
- `start_own_booking`: `engine.endTurn(id, reason)` with `booking_started_own` for a walk-up turn or `booking_chained` for a booked one, then `engine.admit(holder)`, which `reservedRule` turns into a `booked` turn (PA-32).
- `close_unstarted_booking`: `finishBooking(id, "no_show", min(now, end_at), "no_show")`.
- `turn_started` with kind `booked`: `markBookingStarted` on the derived booking.
- `turn_ended` for a booked turn: `booking_ended`, `booking_ended_continued` and `booking_chained` give `completed` at `end_at`. `released` gives `released` with reason `early_end` (S-05). `booked_quiet` and `booked_quiet_final` give `released` with that reason (S-09). `admin_ended` gives `released` with reason `admin_ended` (PA-42). `booking_cancelled` leaves the state `cancelBooking` set. `maintenance` is mapped in Task 8 (`cancelled`, OQ-2).
- `turn_ended` for a booked turn with `account_disabled` leaves the booking as the `userDisabled` hook set it. Phase 1's `endTurnOnDisable` has already ended the turn and aborted its replies, with no grace (section 5.7, PA-31).
- `cancelBooking`: before `start_at`, `cancelScheduledBooking`. In the reserved window, `cancelled` at `now`. Active, by the owner: `engine.release(owner)`, which is S-05. Active, by an admin: `cancelled` at `now`, then `end_turn` with `booking_cancelled` and the S-13 grace (PA-42). Admin and maintenance cancellations notify the owner with `booking_cancelled`.
- Notifications sent once each: `booking_ready` to the owner when the reserved window opens (with `no_show_at`), `card` `still_there` at `cardAt`, and `card` `booking_warning` to a walk-up holder at each `warningsAt` time (S-12, including a warning already due when the turn starts).
- The Phase 2 `userDisabled` hook runs after `endTurnOnDisable` inside `disableUser`'s transaction. It changes rows only, with no engine call: it cancels the account's scheduled, reserved and active bookings at `now` with reason `account_disabled` (`BookingCanceller` `account_disabled`) and deletes its queue entry. A failing hook therefore leaves the account as it was, as Phase 1's hooks do. It registers only the reconcile with `db.afterCommit`, because the engine's state changes only after the commit (section 5.7).

- [ ] **Step 1: Write the failing tests.** `B1` is a booking of Person A from 16:00 to 18:00 UTC on 2026-12-01, created with `seedBooking`.

```ts
// service/test/scheduler/booked-turns.test.ts
test("S-14: the owner's first prompt in the reserved window starts the booking", () => {
  t.clock.advance(HOUR); expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "booked" } });
  expect(getBooking(db, b1.id)).toMatchObject({ state: "active", started_at: at(16, 0) });
});
test("S-04: a booking not started within exactly 5 minutes is released", () => {
  t.clock.advance(HOUR + 5 * MIN - 1); expect(t.sharing.scheduler.phase()).toBe("reserved");
  t.clock.advance(1); expect(getBooking(db, b1.id)!.state).toBe("no_show"); expect(t.sharing.scheduler.phase()).toBe("free");
});
test("4.7: an owner 7 minutes late finds the booking released and can walk up or queue", () => {
  // at 16:07 A admits => walk_up turn; with B holding instead, A is refused and joinQueue works
});
test("S-03: nobody else can use the machine during a booked turn, whatever the queue", () => {
  // A booked; B and C join; 90 minutes with A prompting every 20 min: B and C refused (held), no queue_turn_over
});
test("S-05: releasing a booked turn early frees the rest of the booking", () => {
  // A releases at 16:30; booking released early_end; B admits => walk_up; A's cap charge for B1 is 30 min
});
test("S-09: a booked turn with no prompt for 30 minutes is released", () => { /* at quietFrom + 30 min: booked_quiet, booking released */ });
test("S-10: the still-there card is due at 25 quiet minutes", () => {
  // deadlines().cardAt === quietFrom + 25 min; card event to A exactly then and not before
});
test("S-09: still-here holds the booking until 60 quiet minutes, then it is released regardless", () => {
  // stillHere at 26 min; at 60 min - 1 held; at 60 min released booked_quiet_final; stillHere before 25 min => invalid_state no_card
});
test("S-09: any prompt resets the quiet timer and clears still-here", () => { /* ... */ });
test("S-24: any model request keeps a booked turn active", () => { /* A admits every 29 min for 2 h: never released */ });
test("S-12: a walk-up holder is warned 5 and 1 minutes before a booking and the turn ends at its start", () => {
  // B holds walk-up from 15:30; card booking_warning events at 15:55 and 15:59; at 16:00 B's turn ends booking_starting
});
test("4.7: a booking that starts while a walk-up reply streams lets it finish within 60 seconds, then the owner has the machine", () => {
  // B streaming at 16:00 => handover; A refused (handover) at 16:00:30; at 16:01 B's reply aborted; phase reserved; A admits => booked
});
test("S-16: a booking that ends with nothing next and nobody waiting continues as walk-up", () => {
  // at 18:00: turn ends booking_ended_continued, new walk_up turn for A, no handover, booking completed
});
test("4.3: a booking that ends with someone waiting hands over to the queue", () => { /* B queued: booking_ended, offer to B */ });
test("4.3: a booking that ends into another booking hands over to its reserved window", () => { /* C booking at 18:00 */ });
test("PA-32: a walk-up holder whose own booking starts keeps the machine as a booked turn", () => {
  // A walk-up at 15:50; at 16:00 the turn becomes booked with no handover and no warnings to A; booking active
});
test("PA-32: back-to-back bookings of one owner chain without handover", () => { /* B1 then A's [18,19) */ });
test("4.7: a person's booking starts while their agent is paused: booking_ready arrives and the held request starts it", () => {
  // B holds; A refused earlier (held request in the client); at 16:00 B's turn ends; booking_ready to A; A admits => booked
});
test("PA-35: I'm here claims a queue offer", () => { /* B offered; imHere(B) => walk_up */ });
test("a booking start and a walk-up request in the same instant: the booking wins", () => {
  // clock at 16:00 exactly without the wake firing; B admits => refused reserved (A-4)
});
test("an extension during a booked turn moves the turn's end", () => { /* extend to 18:30; turnHardEnd 18:30 */ });
test("restart: reserved, booked and still-here states survive a restart", () => {
  // three runs: restart in reserved (no-show extended by downtime), booked with still-here set (60-minute hold kept), booked end unchanged
});
test("5.7: disabling an account cancels its bookings and removes it from the queue", () => {
  // A holds a booked turn with a reply in flight, has a later scheduled booking, and B is queued; disable A:
  // the reply is aborted at once (no grace), both bookings cancelled with account_disabled, phase moves on to B's offer
});
test("5.7: disabling a queued person removes their entry after the commit", () => { /* ... */ });

// service/test/http/booked-turns.test.ts
test("S-14: I'm here starts the booking without a prompt", async () => {
  // at 16:02 POST /api/client/here => 200 { turn: { kind: "booked" } }; no request row is written
});
test("I'm here outside a reserved window or offer returns invalid_state", async () => { /* not_reserved */ });
test("cancelling an active booking ends the turn with the grace and cancelling a reserved booking frees the machine", async () => { /* ... */ });
test("the card's release button is POST /api/client/release", async () => { /* S-05 path over HTTP */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/booked-turns.test.ts service/test/http/booked-turns.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the rules, actions, listeners, notifications, commands, routes and the hook as listed above.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then the Task 4 to 6 tests and typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add booked turns, no-show, quiet release and warnings`.

### Task 8: Maintenance and admin controls

**Files:**
- Create: `service/src/scheduler/maintenance.ts`, `service/src/http/routes/admin-sharing.ts`
- Modify: `service/src/scheduler/scheduler.ts`, `service/src/scheduler/rules.ts`, `service/src/scheduler/bookings.ts` (block conflicts), `shared/src/api/admin.ts`, `service/src/http/app.ts`
- Test: `service/test/scheduler/maintenance.test.ts`, `service/test/http/admin-sharing.test.ts`

**Interfaces:**
- Consumes: Task 7 `cancelBooking`. Task 6 `listCalendar`, `chargedByDay`. Phase 1 `requireAdmin`, `appendAudit`, the settings routes.
- Produces:
  - `service/src/scheduler/maintenance.ts`: `interface BlockRow { id: number; start_at: number; end_at: number; created_at: number; created_by_user_id: number; removed_at: number | null }`, `listBlocks(db: Db, opts: { from: number; includeRemoved?: boolean }): BlockRow[]`, `insertBlock(db: Db, clock: Clock, input: { startAt: number; endAt: number }, byUserId: number): BlockRow`, `removeBlock(db: Db, clock: Clock, id: number): BlockRow | null`, `getMaintenanceMode(db: Db): boolean`, `setMaintenanceModeRow(db: Db, on: boolean, at: number): void`.
  - `Scheduler` adds `setMaintenanceMode(on: boolean, actor: AuditActor): void`, `addBlock(input: { startAt: number; endAt: number }, actor: AuditActor): { block: BlockRow; cancelledBookingIds: number[] }`, `removeBlock(id: number, actor: AuditActor): BlockRow`, `adminEndTurn(turnId: number, actor: AuditActor): Turn` (throws `invalid_state` with `turn_not_current`).
  - `rules.ts` adds `maintenanceRule`: in `maintenance`, everyone is refused with `maintenance`, `freeAt` the block's end or null.
  - `shared/src/api/admin.ts` adds: `AdminBooking` `BookingInfo & { owner_user_id: number; charged_ms: number }`, `AdminBookingListQuery` `{ from: string; to: string }`, `AdminBookingListResponse` `{ bookings: AdminBooking[] }` (span at most 31 days, all states), `AdminBookingResponse` `{ booking: AdminBooking }` (the reply to an admin cancel), `AdminEndTurnRequest` `{ turn_id: number }`, `AdminEndTurnResponse` `{ turn: { id; holder_user_id; kind; started_at; ended_at; end_reason } }`, `MaintenanceBlock` `{ id: number; start_at: string; end_at: string; removed_at: string | null }`, `MaintenanceResponse` `{ mode: boolean; blocks: MaintenanceBlock[] }`, `SetMaintenanceModeRequest` `{ on: boolean }`, `CreateBlockRequest` `{ start_at: string; end_at: string }`, `CreateBlockResponse` `{ block: MaintenanceBlock; cancelled_booking_ids: number[] }`.
  - Routes as in the Routes table. Audit actions: `booking.cancelled` (target booking, details `{ owner_user_id, state_before }`), `turn.ended` (target turn, details `{ holder_user_id, kind }`), `maintenance.mode_changed` (details `{ on }`), `maintenance.block_created` (target block, details `{ start_at, end_at, cancelled_count }`), `maintenance.block_removed`.

A block must end after it starts, start no earlier than the current minute, and use whole minutes (PA-41). Creating it cancels every `scheduled` or `active` booking that overlaps it, whole, with `BookingCanceller` `maintenance`. Its held time to that moment stays charged and the rest is credited, and each owner is notified. Removing a block does not restore cancelled bookings. `createBooking` and `extendBooking` refuse an overlap with an unremoved block (`maintenance`). A walk-up holder is warned 5 and 1 minutes before a block starts, as before a booking (Task 3 `warningsAt`).

The maintenance switch follows section 4.3 (OQ-2). Turning it on ends the current turn with reason `maintenance` and the S-13 grace. If that turn is booked, the `turn_ended` listener cancels its booking (`cancelled`, reason `maintenance`, `BookingCanceller` `{ kind: "maintenance", blockId: null }`). Turning it on also cancels a booking in its reserved window, and the `cancel_for_maintenance` action cancels each booking whose start arrives while the switch is on, at its start. Every such cancellation notifies the owner with `booking_cancelled` (`by: "maintenance"`), is credited under PA-25 (held time to the cancellation is charged, the rest is returned), and is never recorded as a no-show. Turning the switch off restores nothing.

- [ ] **Step 1: Write the failing tests.** Admin calls use a device enrolled with a one-time code (OQ-7).

```ts
// service/test/http/admin-sharing.test.ts
test("S-20: an admin can cancel any booking and the action is audited", async () => {
  // POST /api/admin/bookings/:id/cancel => 200; booking cancelled; audit booking.cancelled; owner notified booking_cancelled by admin
});
test("S-20: an admin can end the current turn and the action is audited", async () => {
  // POST /api/admin/turn/end { turn_id } => 200; turn end_reason admin_ended; audit turn.ended; handover applies to a streaming reply
});
test("ending a turn that is no longer current returns invalid_state", async () => { /* stale turn_id => 409 turn_not_current */ });
test("D-30: setting changes are audited and apply to running timers", async () => {
  // PUT /api/admin/settings/walk_up.quiet_minutes { value: 5 } while a walk-up turn is 4 min quiet => ends at 5 min; audit setting.changed
});
test("D-30: an invalid combination is refused over HTTP", async () => { /* booking.quiet_hold_minutes 20 => 400 invalid_request, details.constraint */ });
test("the admin booking list shows every state with charged time", async () => { /* ... */ });
test("every new admin route refuses a staff device", async () => {
  // covered by Phase 1's loop over app.routes; this test asserts the loop now includes the seven Phase 2 admin routes
});

// service/test/scheduler/maintenance.test.ts
test("S-20: a maintenance block cancels overlapping bookings, credits them and notifies their owners", () => {
  // bookings [16,17) A and [17:30,18:30) B; block [16:30, 18:00): both cancelled (whole, PA-41); A charged 0 (not started), notices to A and B
});
test("S-20: no turn starts inside a block and a walk-up turn ends at its start after warnings", () => { /* ... */ });
test("S-20: bookings and extensions cannot overlap a block", () => { /* refused maintenance */ });
test("4.7: maintenance mode switched on mid-turn lets the reply finish within 60 seconds, then no turn starts until it is off", () => {
  // A walk-up streaming; switch on => handover; reply aborted at 60 s; A and B refused maintenance; switch off => B admits
});
test("maintenance suspends offers and the queue resumes when it ends", () => { /* B queued; switch on => offer withdrawn; off => offer to B */ });
test("removing a block does not restore cancelled bookings", () => { /* ... */ });
test("4.3: the booking whose turn the maintenance switch ends is cancelled, credited and not a no-show", () => {
  // A's booked turn [16:00, 18:00) from 16:00; switch on at 16:40 => turn ends maintenance after the grace;
  // booking state cancelled, end_reason maintenance; charged 40 min; booking_cancelled { by: "maintenance" } to A
});
test("4.3: a booking that would start while the maintenance switch is on is cancelled at its start", () => {
  // switch on at 15:30; at 16:00 - 1 the booking is scheduled; at 16:00 cancelled, charged 0, A notified; never no_show
});
test("4.3: turning the maintenance switch on during a reserved window cancels the booking", () => { /* at 16:02, charged 2 min */ });
test("turning the maintenance switch off restores no cancelled booking", () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/maintenance.test.ts service/test/http/admin-sharing.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the store, commands, rule, routes and audit entries above, the `cancel_for_maintenance` action, and the `maintenance` branch of the `turn_ended` listener. Every command reconciles before it returns.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then the Task 3 to 7 tests and typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add maintenance and admin controls for bookings and turns`.

### Task 9: Live status and the event stream

**Files:**
- Create: `service/src/scheduler/status.ts`, `service/src/scheduler/stream-hub.ts`, `service/src/http/routes/events.ts`
- Modify: `shared/src/api/client.ts` (`StatusResponse`), `shared/src/api/events.ts` (`status`, `device_notice`, `StreamEvent`), `service/src/http/routes/client.ts` (status handler), `service/src/scheduler/index.ts` (`hub`, heartbeat tick), `service/src/http/app.ts`, `service/test/support/sharing-harness.ts` (`openStream`), `service/test/http/status.test.ts` (its exact expectations gain the new fields)
- Test: `service/test/scheduler/status.test.ts`, `service/test/http/events.test.ts`

**Interfaces:**
- Consumes: Tasks 4 to 8. Phase 1 `pendingDeviceNotices`, `toDeviceInfo`, `requireDevice`, `checkClientVersion`.
- Produces:
  - `shared/src/api/client.ts`: `StatusResponse` keeps every Phase 1 field (`machine.state` stays `"free" | "held"`, true to whether a turn is open) and adds:
    - `machine.phase: Phase`, `machine.free_at: string | null`, `machine.free_at_may_move: boolean`, `machine.handover_until: string | null`, `machine.offer: { to_you: boolean; display_name: string; expires_at: string | null } | null`, `machine.reserved: { booking_id: number; owner: { display_name: string }; yours: boolean; no_show_at: string | null; end_at: string } | null`
    - `model.available: boolean`, `timers_paused: boolean`, `maintenance: { mode: boolean; block: { id: number; start_at: string; end_at: string } | null }`
    - `your_turn: { kind: "walk_up" | "booked"; ends_at: string | null; limit_at: string | null; quiet_release_at: string | null; still_here: boolean } | null` (only when the caller holds)
    - `cards: Card[]` (only the caller's), `queue: { entries: Array<{ position: number; display_name: string; you: boolean; offered: boolean }>; your_position: number | null }`, `next_booking: { id: number; owner: { display_name: string }; yours: boolean; start_at: string; end_at: string } | null`, `your_last_turn: { kind: "walk_up" | "booked"; ended_at: string; reason: string } | null`, `time_zone: string`, `now: string`
  - `shared/src/api/events.ts`: `StreamEvent = { type: "status"; status: StatusResponse } | NotifyEvent | { type: "device_notice"; device: DeviceInfo }`. Wire format: `event: <type>` and `data: <JSON of the whole event>`, then a blank line.
  - `service/src/scheduler/status.ts`: `buildStatus(ctx: ServiceContext, userId: number): StatusResponse`.
  - `service/src/scheduler/stream-hub.ts`: `STREAM_PING_MS = 15_000`, `MAX_STREAMS_PER_DEVICE = 3` (PA-40), `interface StreamHub { open(userId: number, deviceId: number, send: (e: StreamEvent | { ping: true }) => void, close: () => void): () => void; tick(): void; count(): number }`, `createStreamHub(ctx: ServiceContext): StreamHub`. `Sharing` gains `hub: StreamHub`.
  - Route `GET /api/client/events`, answered with `streamSSE` from `hono/streaming`. The `/api/client/*` group already runs `checkClientVersion` and `requireDevice`, so the route adds neither.
  - `sharing-harness.ts`: `openStream(t, key): Promise<{ next(type?: string): Promise<StreamEvent>; close(): void }>`.

Hub behavior: `open` sends a `status` snapshot, calls `scheduler.setStreaming(userId, true)`, closes the device's oldest stream beyond `MAX_STREAMS_PER_DEVICE`, and starts a ping timer on `ctx.clock`. On `changed` the hub sends each open stream a fresh `status`, at most once per reconcile pass. A `notify` event goes to every stream of that person. Closing (client abort or server close) calls `setStreaming(userId, false)` when it was the person's last stream. `tick()` runs on each heartbeat: it persists `last_contact_at = now` for streaming people in the queue (PA-39), sends `device_notice` for notices this connection has not yet sent, and closes streams whose device no longer exists or whose account is disabled. Before the heartbeat runs (tests with `background` false), tests call `hub.tick()` directly.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/scheduler/status.test.ts
test("S-19: every signed-in person sees the holder, the queue with names and the next booking", () => {
  // A holds, B and C queued, D's booking next: buildStatus for C shows holder "Person A", entries B and C with you flags, next_booking
});
test.each(["free", "walk_up", "offered", "reserved", "booked", "handover", "maintenance"])("status reports phase %s", phase => { /* ... */ });
test("4.6: status carries what each footer line needs", () => {
  // free with next booking => next_booking.start_at; booked holder => your_turn.ends_at; walk-up with queue => limit_at;
  // queued person behind a booking => free_at === booking end, free_at_may_move true, your_position 1
});
test("S-22: while paused, deadlines are null and timers_paused is true", () => { /* model outage open */ });
test("cards and your_turn appear only for the holder", () => { /* B's status has cards [] and your_turn null */ });
test("status never contains a student ID, a hash or a device key", () => { /* JSON check */ });

// service/test/http/events.test.ts
test("8.3: the stream sends a status snapshot on connect and after each change", async () => { /* ... */ });
test("8.3: turn granted, offer, card, queue position and turn end arrive as events", async () => {
  // B's stream: status (position 1), offer, turn_started; A's stream: turn_ended { reason: "queue_turn_over" }
});
test("8.3 and S-18: an open stream keeps its person listed past the contact timeout", async () => {
  // B joins with a stream open; advance 10 min with hub.tick() every 5 s => B still listed
});
test("8.3: closing the stream starts the 2-minute contact timeout", async () => { /* close at 0; removed at 2 min */ });
test("8.3: a new-device notice arrives on the other devices' streams", async () => {
  // A has a stream; enroll a second device for A; hub.tick() => device_notice with that device
});
test("a removed device's stream is closed within one tick", async () => { /* DELETE device; tick; stream ends */ });
test("a disabled account's streams are closed within one tick", async () => { /* ... */ });
test("pings every 15 seconds and at most 3 streams per device", async () => { /* advance 15_000 => ': ping'; 4th open closes the 1st */ });
test("GET /api/client/status touches queue contact", async () => { /* ... */ });
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/status.test.ts service/test/http/events.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `buildStatus` from `scheduler.view()` and `scheduler.deadlines()`, the hub, the route, and the status handler (`touch`, then `buildStatus`). `free_at` follows PA-45: the current hold's expected end (`turnHardEnd` or `limitAt` for walk-up, the booking's end for booked and reserved, `handoverUntil` for handover, the block's end for maintenance), else null.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then the Phase 1 status tests and typecheck. Expected: PASS. The Phase 1 status tests keep their checks of the Phase 1 fields, and their exact comparisons include the new fields.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add live status and the server-sent event stream`.

### Task 10: Startup repair and the restart and outage matrix

**Files:**
- Create: `service/src/scheduler/recovery.ts`
- Modify: `service/src/scheduler/index.ts` (`start()` runs the repair before the first reconcile)
- Test: `service/test/scheduler/recovery.test.ts`, `service/test/scheduler/restart-matrix.test.ts`, `service/test/scheduler/outage-matrix.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `service/src/scheduler/recovery.ts`: `interface RecoveryReport { queueEntriesRemoved: number; offersCleared: number; bookingsActivated: number; bookingsClosed: number }`, `recoverAfterRestart(ctx: ServiceContext, engine: TurnEngine): RecoveryReport`. Logs one line, `{ event: "scheduler.recovered", ...RecoveryReport }`.

While a reply is in flight, the heartbeat writes `last_reply_end_at = now`, so time spent streaming a reply that a crash cut off is never counted as quiet time after the restart (owner decision, 2026-12-11).

Several Phase 2 writes follow an engine commit in a second transaction (Tasks 5 and 7 listeners). A crash between the two leaves rows that disagree. The repair is idempotent and runs once at startup: (1) delete the open turn holder's queue entry, (2) clear an offer when a turn is open, (3) mark the derived booking of an open booked turn `active`, (4) close an `active` booking with no open booked turn, using the end reason of the owner's last booked turn inside the booking's window (mapped as in Task 7), or as `completed` at `end_at` when no such turn exists.

- [ ] **Step 1: Write the failing tests.**

```ts
// service/test/scheduler/recovery.test.ts
test("a holder still listed in the queue is removed", () => { /* insert entry for holder directly; restart; gone */ });
test("an offer standing while a turn is open is cleared", () => { /* ... */ });
test("an open booked turn marks its booking active", () => { /* booking left scheduled; restart; active, started_at = turn start */ });
test("an active booking whose turn ended is closed with the turn's end reason", () => { /* turn ended booked_quiet; booking active; restart => released, booked_quiet */ });
test("repair is idempotent", () => { /* run twice; second report all zero */ });

// service/test/scheduler/restart-matrix.test.ts
test.each([
  ["free"], ["walk_up alone"], ["walk_up with a queue limit running"], ["offered"], ["reserved"],
  ["booked"], ["booked with still-here"], ["handover"], ["maintenance block"],
])("restart in %s restores the phase and extends paused timers by the downtime", name => {
  // build the state, heartbeat.beat(), restart({ downMs: 7 * MIN }); phase equal (handover becomes the next phase, since in-flight replies end with the process);
  // every pausable deadline after restart === its deadline before + 7 min; booking start and end unchanged
});

// service/test/scheduler/outage-matrix.test.ts
test.each([
  ["no-show", "booking.no_show_minutes"], ["booked quiet release", "booking.quiet_release_minutes"],
  ["still-there card", "booking.still_there_lead_minutes"], ["walk-up quiet lapse", "walk_up.quiet_minutes"],
  ["queue turn length", "walk_up.queue_turn_minutes"], ["claim window", "queue.claim_minutes"],
  ["contact timeout", "queue.contact_timeout_minutes"],
])("S-22: each pausable timer is extended by a model outage and by a service outage (%s)", () => {
  // run 1: probe down for 6 min mid-timer (open at first failure) => fires 6 min late, exactly
  // run 2: crash mid-timer, restart after 6 min => fires 6 min late, exactly
});
test("S-22: booking start, booking end, warnings and the handover grace do not move", () => { /* during a model outage */ });
test("4.7: the service restarts mid-turn: the holder keeps the turn and paused timers are extended", () => { /* walk-up and booked */ });
test("4.7: the service is down for 20 minutes of a booking: it ends on time and 20 minutes return to the cap", () => {
  // A's booked turn 16:00 to 18:00; beat at 16:30; restart({ downMs: 20 * MIN }); A still holds;
  // the booking ends at 18:00 exactly; chargedForOwner(A, "2026-12-01") === 100 minutes
});
test("S-22: an outage across local midnight credits each day with its own share", () => { /* ... */ });
test("PA-46: a request during a model outage starts the turn and is forwarded to Strata", async () => {
  // probe down twice => outage open; A's chat is admitted (turn started) and reaches the fake engine;
  // a fake engine answering 503 => model_unavailable; the timers stay paused until the probe succeeds
});
```

- [ ] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler/recovery.test.ts service/test/scheduler/restart-matrix.test.ts service/test/scheduler/outage-matrix.test.ts`. Expected: FAIL (recovery missing, and any timer that does not yet pause).

- [ ] **Step 3: Implement `recoverAfterRestart`** and call it in `Sharing.start()` after `recordRestartGap` and before `reconcile`. Fix any timer the matrices show is not paused, in the task file that owns it.

- [ ] **Step 4: Run the tests to verify they pass.** Same command, then the full `service/test/scheduler` folder and typecheck. Expected: PASS.

- [ ] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 6: Verify and commit.** Commit: `feat(service): add startup repair and restart and outage coverage`.

### Task 11: End-to-end test and workstation acceptance

**Files:**
- Create: `service/test/e2e/phase2.test.ts`, `docs/runbooks/phase-2-acceptance.md`
- Modify: `service/src/main.ts` (close any wiring gaps the test finds)

**Interfaces:**
- Consumes: `startService(configPath, { clock, probe })`, `runSetup`, `startFakeEngine`, all routes.
- Produces: the Phase 2 result from section 19, "Section 4 works end to end", shown offline by the test and on the workstation by the runbook.

- [ ] **Step 1: Write the failing end-to-end test.** It writes a temporary config pointing at a fake engine, runs `init` and `create-admin` (Person A, student ID `0000000`), and starts the service with a `FakeClock` and a fake probe. Over real HTTP on loopback it then: creates Person B (`0000001`) through the admin API and enrolls B; opens B's event stream (first event `status`, phase `free`); streams a chat for A (A holds); sends B's chat (`machine_busy`, reason `held`, and B is not in the queue); has B join (position 1) and checks that A's `your_turn.limit_at` is 15 minutes away; advances 15 minutes (B receives `offer`) and sends B's chat (admitted, B receives `turn_started`); books for A at the next step at least 30 minutes ahead (201); advances to 5 minutes before the start (B receives a `booking_warning` card) and then to the start (B receives `turn_ended` with `booking_starting`); calls A's `POST /api/client/here` (booked turn); stops the service and starts it again on the same config with the clock advanced 20 minutes (A still holds the booked turn, and A's cap for the day shows the booking minus 20 minutes); releases A (booking `released` with `early_end`, phase `free`); verifies the audit chain; and checks that no log line contains a student ID or a device key.

- [ ] **Step 2: Run it to verify it fails.** Run: `bun test service/test/e2e/phase2.test.ts`. Expected: FAIL until the wiring gaps are closed.

- [ ] **Step 3: Close the wiring gaps the test finds** in `service/src/main.ts`.

- [ ] **Step 4: Run it to verify it passes.** Same command, then the full suite and typecheck. Expected: PASS.

- [ ] **Step 5: Write `docs/runbooks/phase-2-acceptance.md`.** Formal register, placeholders only (`<data-dir>`, `<config-path>`, `<device-key>`). Sections, each with its expected result: prerequisites (Phase 1 acceptance passed, Basalt running from its scheduled task with idle unload and sleep off); the model probe (`GET /v1/models` on the engine with its key answers 2xx and lists the configured model with status `loaded`. The status while the model reloads after the engine process is stopped is recorded, and is expected to be `loading`); a second test account with student ID `0000001` on a second client; walk-up, queue, offer and the 15-minute limit with the turn length setting lowered to 2 minutes for the check and restored after; a booking with "I'm here", the card (quiet release lowered for the check) and early release; maintenance mode on and off; the event stream read with `curl -N`; a model outage (stop Basalt's engine: status shows `model.available` false and `timers_paused` true, then restart it and confirm the timers resume, extended. The detailed health check of section 8.2 is deferred to Phase 5 and is not checked); maintenance mode during a booking (the booking is cancelled, the owner's client is notified, and the time returns to the cap); V-14, Phase 2 part (restart the workstation mid-booking: after startup the booking is restored with its end unchanged, the paused timers are extended by the downtime, and the cap is credited with it). The Phase 1 part of V-14, a kill during a reply, is Part 7 of the Phase 1 acceptance runbook and is not repeated. Every setting changed for a check is restored at the end.

- [ ] **Step 6: Review.** WORKFLOW.md worker steps 3 and 4.

- [ ] **Step 7: Verify and commit.** Full suite, whole diff, `git status`, and a check that the runbook contains no real paths, hostnames, addresses or student IDs other than the two examples. Commit: `test(service): add Phase 2 end-to-end test and acceptance runbook`.

- [ ] **Step 8: Owner acceptance.** The owner runs the runbook on the workstation. Any failure becomes a follow-up task. Phase 2 is complete when every runbook step passes.

## Plan Assumptions

Each item is a value or behavior this plan chose where the spec gives none. Under D-46 the owner has accepted PA-22 to PA-55 as Proposed defaults: the build follows them, and each may change with test results. PA-59 was added on 2026-12-11 and awaits the owner's review with this update. PA-01 to PA-21 and PA-56 to PA-58 are in the Phase 1 plan.

| ID | Assumption |
|---|---|
| PA-22 | The heartbeat is written every 5 seconds. A restart records a service outage from the last heartbeat to startup, including after a clean stop. A heartbeat later than the current time (the clock moved back) records no outage. Amended by PA-464. |
| PA-23 | Model availability comes from probing the engine's `GET /v1/models` with the engine key every 5 seconds, with a 3-second timeout. A probe succeeds when the reply is 2xx and the list names the configured model with `status.value` `loaded`, or with no `status` object, for an engine that does not report one. A model that is loading or unloaded is down, so a reload after an engine crash pauses the timers. The model is down after 2 consecutive failures, from the time of the first, and up after 1 success. Amended on 2026-12-11 (F-1 of the Phase 2 acceptance run): Basalt reloads a stopped engine only when a request arrives. While the model is down, the service therefore keeps one minimal request in flight to the engine, at most one every 30 seconds and none during maintenance. |
| PA-24 | Quiet time (S-09, S-11) does not run while a reply is in flight. The quiet clock restarts when the last reply ends. Without this, a reply longer than 10 minutes would end its own walk-up turn. |
| PA-25 | A booking is charged for the time it held the machine, minus outage overlap: start to end when it runs out, start to release for an early end, a quiet release or an admin end, start to release (the no-show window) for a no-show, and nothing for a cancellation before its start. |
| PA-26 | The 5-hour cap counts real elapsed time inside each lab-local calendar day. A day is 23 or 25 hours long at a DST change. |
| PA-27 | "Up to 7 days ahead" means the booking's end is at most 7 × 24 hours from now. The same bound applies to extensions. |
| PA-28 | Steps are counted from local midnight on the lab's wall clock. A booking's start and end, and an extension's end, fall on whole steps. The step must divide 1440 and the cap. |
| PA-29 | A deadline fires at exactly its anchor plus its duration. At 10 quiet minutes the walk-up turn has ended. |
| PA-30 | Transitions due at the same instant apply in the order in Task 3 Step 3: queue contact removals, the handover, the current turn's end reasons in the listed order, unstarted bookings, then offers. Amended after the Phase 5 run (F-3): of several due ends of a turn, the one dated earliest wins, as Task 3 Step 3 states. Amended by PA-466. |
| PA-31 | Every turn end enters a handover while replies are in flight, except S-16 continuation, PA-32 conversion and chaining, and a disabled account (aborted at once, as in Phase 1). During a handover every model request and "I'm here" is refused. It ends when the replies finish or the grace ends, whichever comes first. |
| PA-32 | When a booking starts and its owner holds a walk-up turn, the turn becomes the booked turn at once and the booking counts as started. No S-12 warning is sent to the owner. Back-to-back bookings of one owner chain without a handover. |
| PA-33 | In S-16, "nothing booked next" means no booking starts at the instant the booking ends. The walk-up quiet clock restarts at the continuation. A back-to-back booking of another owner that passed entirely during downtime still counts: the turn ends `booking_ended`, and that booking is closed as a no-show at once. Another owner's booking that started during downtime and is still running also counts as booked next, so the turn ends `booking_ended` (owner decisions, 2026-12-11). Accepted limit: after more than a day of downtime, the startup repair closes such a booking before the first pass, so with nobody waiting the turn ends `booking_ended_continued` and the holder continues as walk-up (owner decision, 2026-12-11). Amended by PA-433. |
| PA-34 | An offer is withdrawn when a booking's start or maintenance arrives. The person keeps first place and receives a fresh offer, with a full claim window, when the machine is next free. |
| PA-35 | "I'm here" also claims a queue offer. "I'm here" counts as activity for the quiet clock, although it is not a model request (S-24). |
| PA-36 | "Still here" is accepted only while the still-there card shows. No second card is shown before the 60-minute release. (The card's timing itself now follows S-10: 5 minutes before the quiet release, through the setting `booking.still_there_lead_minutes`.) |
| PA-37 | Joining the queue is refused only for the holder. Joining twice keeps the first place. Joining a free machine produces an immediate offer. Joining during maintenance is allowed. |
| PA-38 | A person leaves the queue when they start any turn. The time they joined is kept in `turns.queued_at` for the queue-wait figures in section 10.3. No other queue history is stored. |
| PA-39 | Queue contact is an open event stream, a status poll, or a queue call. While a stream is open, contact is written to the database at every heartbeat. |
| PA-40 | The event stream sends a ping comment every 15 seconds. A device may hold 3 streams, and a fourth closes the oldest. New-device notices reach open streams within one heartbeat. The limit of 3 was raised to 8 by PA-67 and to 32 by PA-403. |
| PA-41 | A maintenance block cancels every booking that overlaps it, whole (section 4.7 says "inside"; a partial overlap is treated the same), credits the part not yet held, and notifies the owners. Removing a block does not restore them. A block uses whole minutes, starts no earlier than the current minute, and need not fall on booking steps. The S-12 warnings also precede a block. |
| PA-42 | An admin ending a turn or cancelling a booking applies the S-13 grace. An admin ending a booked turn frees the rest of the booking as an early end. An admin cancellation is credited as an early end. |
| PA-43 | A setting change applies at once to running timers, because anchors are stored and durations are read on every pass. Changes to booking rules (cap, step, lead time, horizon) apply to new bookings and extensions only. |
| PA-44 | Two new error codes: `booking_refused` and `invalid_state`, both 409, with a typed `details.reason`. |
| PA-45 | `machine_busy` gains `details.reason` and `details.free_at_may_move`. `free_at` is the current hold's expected end, not the time the caller will get the machine. The messages are those in Task 4. Amended by PA-434. |
| PA-46 | A request admitted during a model outage starts or keeps the turn and is forwarded to the engine as usual. The reply fails with `model_unavailable` when the engine cannot answer. The timers stay paused until the probe succeeds. A request sent while the engine reloads waits for the first byte up to the gateway's first-byte timeout. The default is 300 s, raised from 180 s after the Phase 1 acceptance run measured Basalt's reload at about 222 s, so such a request waits out the reload. A longer reload still fails with `model_unavailable`. Basalt unloads the model when idle only if `basalt serve` is given `--idle-unload SECONDS`, and the workstation's start command does not give it. |
| PA-47 | A no-show window never extends past the booking's end. A booking whose whole window passed unstarted (for example during an outage) is closed as a no-show at its end. Amended by PA-433. |
| PA-48 | The calendar shows current and upcoming bookings to everyone, with names. A person sees their own history through `GET /api/client/bookings`, and admins see all history through `GET /api/admin/bookings`. A calendar query spans at most 14 days. |
| PA-49 | Bookings, outages and removed maintenance blocks are kept one year after they end, under the setting `retention.bookings_days` (default 365), following section 11.2's one year for bookings and turns. Amended by PA-448. |
| PA-50 | `GET /api/client/usage` includes the caller's own bookings, since `/records` shows everything the service holds about a person (section 10.1). |
| PA-51 | Booking API times are ISO 8601 in UTC ending in `Z`. A request with another offset is refused. The client converts from local time. Status and calendar responses carry `time_zone`. |
| PA-52 | In S-07, "nothing is booked" means no booking is reserved or running at that instant. A later booking does not prevent a walk-up turn, and S-12 ends it at the booking's start. |
| PA-53 | The S-08 limit runs only while someone waits, from the later of the turn's start and the earliest current queue member's join time. If the queue empties, the limit is lifted, and a new joiner starts a fresh 15 minutes. |
| PA-54 | S-03 binds staff, not the admin actions of S-20 or maintenance. Section 4.7's maintenance row ends any turn, and S-20 allows an admin to end a turn. See Gaps, item 1. |
| PA-55 | An owner cancelling their own running booking is an early release (S-05). Cancelling it in the reserved window charges the reserved time up to the cancellation. |
| PA-59 | `machine_busy` and `turn_ended` carry no `retry_after_seconds` and so no `Retry-After` header. OpenCode's own retry repeats 408, 409, 429 and 5xx replies up to 10 times and honours `Retry-After` up to 15 minutes (client plugin design, section 5.2). A header would only lengthen those retries. Keeping that retry from running alongside the plugin's hold depends on the status code, which V-05 chooses and `MACHINE_BUSY_STATUS` takes. `free_at` carries the expected time instead. V-05 chose 423, which OpenCode does not retry (PA-62). |
| PA-60 | The record of which notifications were sent is kept in memory only. After a restart, a `booking_ready` notice, a still-there card that is already due and an S-12 warning whose time has passed are sent once more. The service sends each at most once per run. Amended by PA-432. |

## Gaps and Contradictions in the Architecture

OQ-1 and OQ-2 are answered (see Owner Decisions Recorded). The earlier gaps on section 8.4's missing tables and on the form of the card setting (S-10) are closed by the current ARCHITECTURE.md. None of the items below blocks a step.

1. **S-03 against S-20 and section 4.7.** S-03 says "No one can interrupt a booked turn". S-20 lets admins end a turn and cancel a booking, and 4.7 lets maintenance end the current turn. PA-54 reads S-20 and 4.7 as the exceptions.
2. **Missing transitions in section 4.3.** The diagram has no edge for a walk-up holder's own booking starting, for back-to-back bookings of one owner, for a booking start during an offer, or into and out of maintenance. PA-32, PA-34 and Task 3 supply them.
3. **The 15-minute timer after an offer.** Section 4.3 says "The 15-minute turn timer starts when they start". S-07 says a walk-up turn has no limit while no one is waiting. PA-53 applies the limit only while someone waits.
4. **The model probe and the detailed health check.** Section 13.3 says timers pause when the engine crashes or hangs, but the spec does not say how the service detects it. PA-23 probes `GET /v1/models` and counts the model as up only when its status is `loaded`. Under Strata, a stopped engine loaded again only on the next request, so pausing the timers would have let an absent walk-up holder keep the machine. Basalt also reloads only when a request arrives (F-1 of the Phase 2 acceptance run, 2026-12-11). The service therefore sends that request itself while the model is down, so a reload needs no person and pausing during it is safe. The detailed loopback check of section 8.2, the watchdog and the reload after an engine crash are deferred to Phase 5 (Phase 1 OQ-19), and this plan does not build them. When Phase 5 builds the check, it should report the model monitor's state rather than probe the engine separately, so the watchdog and the paused timers agree. *Built in Phase 5 in this way.*
5. **How much an interrupted booking is credited.** Section 4.3 and the 4.7 maintenance row say the time of a booking cancelled for maintenance "is credited back", without saying whether that is the whole booking or only the part not yet held. This plan applies PA-25 (the time held before the cancellation stays charged, the rest is returned), as for an early end. If "credited back" means the whole booking, only `heldWindow` for `cancelled` bookings with reason `maintenance` changes. *Resolved on 2026-12-11:* the owner chose the first reading (OQ-2).
6. **The handover grace inside the next booking.** At a booking boundary the previous holder's reply may run up to 60 seconds into the next booking, and those seconds count toward the next owner's 5-minute no-show window. Section 4.7 accepts this ("The booking's owner then has the machine"). A constraint keeps the grace shorter than the no-show window.
7. **V-14, part 1. Resolved on 2026-12-11.** Section 16 schedules part 1 of V-14 (killing the service during a reply) for the end of Phase 1, but the Phase 1 plan's Task 13 and the first version of its runbook left it out, and the first draft of this plan assumed the runbook included it. The owner delegated the choice. The Phase 1 acceptance runbook now carries it as Part 7, because that run had not yet taken place and the check covers Phase 1 code. It passed there on 2026-12-11.

## Self-Review

1. **Spec coverage.** S-01 to S-27 and the 4.7 rows each map to a named test in the coverage tables. Section 4.3: each transition has a Task 3 test, and Tasks 4, 5, 7 and 8 exercise them at runtime. Section 4.4: every value is a setting with its default (Task 1, D-30 test), and changes are audited and applied (Task 8). Section 4.5: the server is the only enforcer (rules in Tasks 4, 5, 7 and 8), a refused request never queues (Task 5), and turn state and the heartbeat persist (Tasks 1 and 2). Section 4.6: the status fields for each footer line (Task 9). Section 7.2: `machine_busy` details (Task 4). Section 8.3: the stream, the contact signal and new-device notices (Task 9). Section 11.2: booking retention and visibility (Tasks 6 and 9). Section 13.3: the engine outage and a service crash (Tasks 2 and 10). The Phase 2 part of V-14 is in the runbook (Task 11). Section 5.7: a disabled account's bookings and queue place (Task 7). The OQ-1 answer is in Task 5 (lapse removal, `queue_removed` with `offer_lapsed`, rejoining), and the OQ-2 answer is in Tasks 3 and 8 (`cancel_for_maintenance`, cancellation of an interrupted booking, credit, no no-show). Every S- rule, every 4.7 row (including the two maintenance-switch cases) and S-10's relative card timing has a named test in the coverage tables.
2. **Step scan.** Each code step names its file and signatures and pins the spec's values. Algorithm text appears only where the signatures leave the behavior open: the transition priority (Task 3), the reconcile loop (Task 4), the booking validation order and the charge rule (Task 6), local midnight (Task 1) and the startup repair (Task 10). No step is blocked.
3. **Type consistency.** `Scheduler` grows in Tasks 5, 7 and 8, `Sharing` in Task 9, and `StatusResponse` in Task 9, each as its Interfaces block states. `MachineView`, `MachineAction`, `Deadlines`, `BookingRow`, `BookingCanceller`, `QueueEntryRow`, `BlockRow`, `NotifyEvent`, `StreamEvent`, `SharingDurations` and `PauseLedger` are each defined once and used by those names. Phase 1 names (`TurnEngine`, `admit`, `endTurn`, `trackInflight`, `AdmissionRule`, `ServiceContext`, `machineBusyBody`) are used as amended by A-1 to A-4.
4. **Review Focus.** Each of the five items has a test in its owning task: timer clamping (Task 4), setting combinations (Task 1), re-entrant reconciliation (Task 4), the clock moving back (Task 2), and closing removed devices' streams (Task 9).
5. **Proportion.** The plan carries signatures, schemas, settings, test names and assertions, and leaves function bodies to the implementer, apart from the algorithms listed in item 2.

