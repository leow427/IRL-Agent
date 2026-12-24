# Phase 1: Control Service Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. WORKFLOW.md overrides both skills where they differ: each task below is one WORKFLOW task, built test-first, reviewed by a fresh reviewer, and committed once at its end.

- **Status:** Built. Tasks 1 to 13 are committed. The acceptance run on the workstation (Task 13, Step 8) passed on 2026-12-11 with Basalt 0.7.2, with one finding (`docs/results/phase-1-acceptance.md`, F-1). The owner decisions made during the build are recorded under Owner Decisions Recorded (OQ-4 to OQ-20), and the plan text below follows them.
- **Engine change (2026-12-08):** Basalt replaced Strata (ARCHITECTURE.md D-55). The plan stays as the record of what was built against Strata. The Strata facts it relies on are checked again on Basalt, as listed in `docs/plans/phase-1-progress.md`, "Engine change". The Strata names in this plan were renamed in the code on the same day: `strata` to `engine`, `StrataClient` to `EngineClient`, `startFakeStrata` to `startFakeEngine`, and the rest as that section lists.
- **Changed since (2026-12-24):** This plan is a record, and `ARCHITECTURE.md` holds the present design. A reader should know these later changes: `MACHINE_BUSY_STATUS` is 423, not 409 (V-05, PA-62). The first-byte timeout is 300 seconds by default, not 180 (F-1). The bookings, the queue and the turn timers of Phase 2 changed walk-up turns and the end of a turn. The model and its limits changed on 2026-12-23 and 2026-12-24 (`docs/results/release-0.6.0-install.md`). An assumption that a later plan changed says so in its row.
- **Last updated:** 2026-12-24, for the status and the remarks on later changes only.

**Goal:** Build the control service core on the workstation so that the owner can enroll a device and use the model through the service.

**Architecture:** One Bun process (`service/`) listens on loopback and contains the identity, scheduler, gateway and records modules from ARCHITECTURE.md section 8.1, sharing one SQLite database in WAL mode and one in-memory view of the holder. Request and response schemas live in `shared/` as Zod schemas so the Phase 3 plugin can import them. The gateway forwards OpenAI-format chat completions to Strata on loopback, one request at a time, and records counts and timings only.

**Tech Stack:** TypeScript (strict), Bun runtime and `bun test`, Bun workspaces, Hono, Zod, SQLite through `bun:sqlite` behind a small adapter.

**Spec:** `ARCHITECTURE.md` (sections 4, 5, 7.2, 8, 11, 12, 19), `WORKFLOW.md`, `README.md`. The Phase 2 plan, `docs/plans/phase-2-sharing-rules.md`, section "Phase 1 Changes Made for Phase 2", defines amendments A-1 to A-4. They are applied in Tasks 9 and 10 below, so Phase 2 builds on Phase 1 code without changing it.

## Global Constraints

- Records only, never content (D-07). No prompt, reply, file content, file name, path, command output or repository name is written to the database, a log line or any file. No setting enables content logging.
- The student ID is stored only as HMAC-SHA256 under a key held in a file outside the database (section 5.2). The full number is never displayed, logged, returned by an API, or accepted in a URL or command-line argument.
- Device keys are 256 random bits, stored only as a hash, and sent only as `Authorization: Bearer <key>` (section 5.5). A key unused for 180 days stops working.
- One-time codes are single use, expire after 10 minutes, and are stored only as a hash (section 5.3). Admin accounts always require one (D-40).
- The service listens on loopback only in this phase. Configuration that names a non-loopback listen address, or a non-loopback Strata address, is refused at startup (D-11, section 6.5).
- Strata's other endpoints (load, unload, settings, metrics, monitor) are never passed through. The gateway exposes only `POST /v1/chat/completions` and `GET /v1/models` (section 7.2).
- Rate limits are never keyed on a network address (D-32).
- Every request body is checked against a Zod schema before any other code processes it (section 8.2).
- Every admin action and every device enrollment is written to the hash-chained audit log (D-20, D-28).
- Times are stored in UTC as integer epoch milliseconds and returned by the API as ISO 8601 strings ending in `Z` (S-23).
- Tests are offline and deterministic: the fake Strata server, the fake clock, and an isolated temporary database per test. No test reaches the real Strata or the network.
- Allowed runtime dependencies, and no others: `hono` 4.x (HTTP layer, section 14, and its built-in `hono/body-limit` middleware) and `zod` 4.x (shared schemas, section 14). Both are pinned to an exact version with no range prefix, and `bun.lock` is committed. Everything else uses Bun built-ins or `node:` modules that Node.js also provides (`node:crypto`, `node:fs`, `node:path`, `node:util`, `node:os`). `bun:sqlite` is used in exactly one file, `service/src/db/sqlite.ts`, so the Node.js fallback in section 14 replaces one file.
- No new dependency is added during a task (WORKFLOW.md). Task 1 adds both, and no later task adds any.
- Repository text contains no personal names, emails, home directory paths, real hostnames or internal addresses. Example student IDs are `0000000` and `0000001` only. Example paths use `<data-dir>` and `<secrets-dir>`.
- No attribution lines in commits, files or pull requests.
- Plan assumptions are labelled `PA-nn` (to avoid collision with the architecture's `A-nn`). Each is a decision where the spec is silent and needs the owner's confirmation. They are listed at the end of this plan. PA-22 to PA-55 belong to the Phase 2 plan, so assumptions added to this plan later continue at PA-56. Owner decisions that block a step are labelled `OQ-n`, numbered after the Phase 2 plan's OQ-1 and OQ-2.
- A roster file holds student IDs. It stays on the workstation outside the repository, and the repository's `.gitignore` ignores `roster*.csv`, `roster*.txt` and `roster*.json`. No task copies, logs or echoes its contents.

## Review Focus

1. **The device key reaching Strata, or the Strata key reaching a client.** The gateway builds upstream headers from scratch, sends only the Strata key upstream, and copies no client header. Test added to Task 10.
2. **Content leaking through error paths.** Malformed JSON, a Zod failure that quotes the input, or a Strata error body that echoes the prompt must not put that text into a log line or the database. Tests added to Task 2 and Task 11.
3. **Output caps bypassed by values Strata reads as "no cap".** Strata treats `max_tokens` of `-1`, `0` or absent as no cap (Strata `docs/DETAILS.md`, "Using it"). The gateway must turn each of these, and `max_completion_tokens`, into the configured cap. Test added to Task 10.
4. **Enrollment responses that reveal which student IDs exist or which accounts require a code.** An unknown ID, a disabled account, a wrong code and a missing code must return byte-identical bodies (PA-58). Repeated failures for one ID must reach the rate limit at the same attempt whether or not the ID belongs to an account, and a rate-limit response must not say which limit applied. Tests added to Task 6.
5. **A client that disconnects, or a turn that ends, while a request waits for the upstream slot.** The waiting request must leave the line without reaching Strata, and a request whose turn ended while it waited must receive `turn_ended`. Tests added to Task 10.

## Phase 0 Prerequisites

Phase 0 creates the root scaffold. Task 1 verifies each item below before writing anything. Any mismatch stops the task, and the worker asks the owner.

| Item | Expected |
|---|---|
| Root `package.json` | `"private": true`, `"workspaces": ["shared", "service", "bench", "plugin"]` |
| Root scripts | `test` runs `bun test`. `typecheck` runs `tsc --noEmit` over every workspace. If Phase 0 uses other script names, this plan uses Phase 0's names and Task 1 records them. |
| `tsconfig.base.json` | `"strict": true`, ES module output, Bun types available. Each workspace's `tsconfig.json` extends it. |
| Root dev dependencies | `typescript` and `@types/bun`, pinned exactly |
| `bun.lock` | Present and committed |
| `.gitignore` | Covers `node_modules/`, and does not ignore `shared/` or `service/` |
| Workstation session results | Recorded in `docs/results/workstation-session.md` (2026-11-30). Phase 1 did not wait for them (D-49). The table below states what each task uses. |

`shared/package.json` and `service/package.json` may or may not exist after Phase 0. Task 1 creates each one that is missing and otherwise modifies it. The package names are `@irl/shared` and `@irl/service`. If Phase 0 chose other names, Task 1 stops and asks.

Phase 1 tasks that depend on Phase 0 results:

| Task | Depends on | How the plan handles it |
|---|---|---|
| 1 | V-13 (the service on Windows for a week) | V-13 now runs on the finished service after Phase 1, in the background (D-49). Phase 1 is built on Bun. If V-13 later fails, the Node.js fallback applies, and only `service/src/db/sqlite.ts` and `service/src/main.ts` change. |
| 10 | V-05 (status code for `machine_busy`) | One constant, `MACHINE_BUSY_STATUS` in `shared/src/errors.ts`, takes V-05's result. If V-05 has not settled it, the constant is `409` and the report flags it. |
| 10 | The model (chosen by the owner, D-49) | Configuration only (`strata.upstream_model`, `model.context_tokens`, `model.max_output_tokens`). Tests use fake values. The session recorded a context of 262,144 tokens and an output cap of 32,768 tokens (D-50). They go into the workstation's configuration at acceptance (Task 13). |
| 11 | V-03 (token counts on streamed and plain replies) | The meter reads a `usage` object wherever one appears and stores `NULL` counts otherwise. The configuration flag `strata.request_stream_usage` adds `stream_options.include_usage: true` upstream when V-03 shows Strata needs it. V-03 passed: Strata sends counts with no option, so the flag stays as specified and is left off on the workstation. |
| 11 | V-04 (closing the connection stops generation) | The gateway aborts the upstream fetch on client disconnect. Strata documents that "closing the connection" stops the model (`docs/DETAILS.md`). V-04 confirmed it on the workstation, for plain and streamed requests. |
| 10, 11 | Reload after an engine crash (sections 13.1 and 13.3, added after this plan was written) | Deferred by the owner on 2026-11-30 to Phase 5, with the watchdog and the detailed health check (Gaps, item 8). Phase 1 does not read Strata's model list and starts no reload. A reviewer does not report the missing reload as a gap. |
| 13 | V-02 (Strata starts at boot) and V-15 (marker search) | The acceptance runbook needs a running Strata, and repeats the V-15 marker search with traffic through the gateway. |

## Phase 1 Scope and the Sharing Rules

In scope: accounts, student ID enrollment, one-time codes, device keys, new-device notices, first-day limits, the admin account API, the gateway, walk-up turns with a single holder, records (request rows, daily totals, turn history, audit log, security events, settings), retention, and the setup command, including the roster import that loads accounts before the admin screens exist.

Out of scope, with the phase that owns it: bookings, the queue, all turn timers, maintenance mode, the heartbeat and live status stream (Phase 2). Profile files, the usage rules and the notice, projects and the declared project, the client plugin and launcher (Phase 3). Hardware samples, usage statistics for admins, and the admin screens (Phase 4). TLS, the hostname, the firewall, Windows service wrappers, file ACLs, backups and alerts (Phase 5).

### Sharing rules in Phase 1

| Rule | Phase 1 | Notes |
|---|---|---|
| S-01 | Implemented | One open turn at a time, enforced in memory and by a unique partial index on `turns`. |
| S-07 | Implemented | A request when the machine is free takes it as a walk-up turn, with no time limit and no daily allowance. Nothing is ever booked in Phase 1. |
| S-19 | Partly | `GET /api/client/status` shows who holds the machine. The queue and calendar are Phase 2. |
| S-23 | Partly | Storage in UTC. Display in local time is the client's (Phase 3). The lab time zone is used only to assign daily totals to a local day. |
| S-24 | Implemented as data | Every admitted model request updates `turns.last_request_at`. Phase 2's quiet timers read it. |
| S-02 to S-06, S-09, S-10, S-12, S-14 to S-17, S-26 | Phase 2 | Bookings. |
| S-08, S-11, S-18, S-25, S-27 | Phase 2 (server) and Phase 3 (client) | Queue and turn timers. Phase 1 already honors section 4.5: a refused request never joins a queue. |
| S-13 | Phase 2 | Phase 1 lets a released holder's reply finish, bounded by the output cap and the stall timeout. The in-flight registry in Task 9 (`inflight`, `abortInflight` and the `inflight_drained` event, A-1) is what Phase 2 uses to end a handover and to cut replies off after 60 seconds. |
| S-20 | Phase 2 | Admin end turn, cancel booking, maintenance. |
| S-21 | Phase 2 | Phase 1 has capacity 1 by construction. The setting is Phase 2. |
| S-22 | Phase 2 | Phase 1 restores the open turn after a restart (section 4.5, the restart row of 4.7). The heartbeat and timer pause have no timers to act on until Phase 2. |

### How Phase 2 extends the turn engine

The interface is in Task 9, as amended by A-1 to A-4. Phase 2 extends it in six places and rewrites none of it:

1. **Admission rules.** `createTurnEngine` takes an ordered `AdmissionRule[]`. Phase 1 passes `[singleHolderWalkUp]`. Phase 2 prepends rules for maintenance, reserved and booked windows, and the offered state. Each returns a decision or `null` to defer to the next rule. `AdmissionContext` is an object, so Phase 2 adds fields (request kind, queue state) without breaking Phase 1 rules.
2. **Refusal reasons (A-2).** A refusal carries a `RefusalReason`, and the refused `Admission` allows `holderUserId: null`, because in the reserved, offered, handover and maintenance states nobody holds the machine. The `machine_busy` message and details come from `machineBusyBody` in `service/src/scheduler/refusal.ts`, whose body Phase 2 replaces.
3. **The `beforeAdmit` hook (A-4).** `admit()` calls it first, outside its transaction, so transitions that fall due at the instant a request arrives apply before the decision. Phase 2 passes its scheduler's `reconcile`.
4. **End reasons.** `TurnEndReason` is a string union and `turns.end_reason` has no CHECK constraint. Phase 2 adds reasons with no migration. `turns.kind` already allows `'booked'`.
5. **Events.** `subscribe()` emits `turn_started`, `turn_ended` and `inflight_drained` (A-1). Phase 2 attaches timers, queue offers, the handover and the status stream to them.
6. **In-flight registry and hooks.** `trackInflight()`, `inflight()` and `abortInflight()` (A-1) let Phase 2 end a handover when the last reply finishes and cut replies off at the S-13 grace. `ctx.hooks.userDisabled` lets Phase 2 cancel a disabled person's future bookings (section 5.7).

The gateway checks after the upstream slot that the caller holds the open turn, not that the original turn row is still open (A-3), so a parallel request survives Phase 2 replacing one turn row with another for the same person. The upstream slot and the in-flight registration last until a streamed reply ends or is aborted (Task 11).

## File Structure

```
shared/
  package.json                 @irl/shared, depends on zod
  tsconfig.json                extends ../tsconfig.base.json
  src/index.ts                 re-exports
  src/errors.ts                error codes, HTTP statuses, error envelope
  src/chat.ts                  allowlisted chat completion request schema
  src/api/device.ts            enrollment schemas
  src/api/client.ts            /api/client/* schemas
  src/api/admin.ts             /api/admin/* schemas
  test/errors.test.ts
  test/chat.test.ts
service/
  package.json                 @irl/service, depends on hono, zod, @irl/shared
  tsconfig.json
  config.example.json          placeholder deployment configuration
  src/main.ts                  entry point: load config, open db, serve
  src/context.ts               ServiceContext type
  src/errors.ts                ApiError
  src/config.ts                configuration schema and loader
  src/clock.ts                 Clock interface and system clock
  src/log.ts                   structured logger with typed fields
  src/settings.ts              settings registry and store
  src/secrets.ts               secret files
  src/db/sqlite.ts             the only bun:sqlite import
  src/db/migrations.ts         forward-only migrations
  src/identity/student-id.ts   normalization and keyed hash
  src/identity/tokens.ts       device keys and one-time codes
  src/identity/users.ts        accounts and admin safeguards
  src/identity/codes.ts        one-time code issue and consume
  src/identity/devices.ts      device rows, authentication, notices
  src/identity/enrollment.ts   enrollment and rate limits
  src/records/audit.ts         hash-chained audit log
  src/records/security-events.ts
  src/records/requests.ts      request rows, daily totals, own usage
  src/records/retention.ts     retention job
  src/scheduler/types.ts       turn types and admission rule types
  src/scheduler/turns.ts       turn engine
  src/scheduler/walk-up.ts     Phase 1 admission rule
  src/scheduler/refusal.ts     machine_busy message and details (A-2)
  src/gateway/sanitize.ts      upstream body construction
  src/gateway/upstream.ts      Strata client and upstream slot
  src/gateway/meter.ts         usage and first-token meter
  src/gateway/assemble.ts      plain reply assembled from Strata's stream
  src/gateway/chat.ts          POST /v1/chat/completions
  src/gateway/models.ts        GET /v1/models
  src/http/app.ts              createApp
  src/http/errors.ts           error responses, onError
  src/http/auth.ts             requireDevice, requireAdmin, requireFullRights
  src/http/version.ts          client version check
  src/http/routes/health.ts
  src/http/routes/device.ts
  src/http/routes/client.ts
  src/http/routes/admin.ts
  src/cli/setup.ts             init, create-admin, issue-code, import-roster
  src/cli/roster.ts            roster file parsing and import
  src/cli/elevation.ts         local administrator check
  test/support/fake-clock.ts
  test/support/test-db.ts
  test/support/harness.ts      createTestContext, seedUser, seedDevice, request helpers
  test/support/fake-strata.ts
  test/**/*.test.ts            mirrors src/
docs/runbooks/phase-1-acceptance.md
```

### Data model (migration `0001`)

Tables from section 8.4 that Phase 1 needs. `profiles`, `projects`, `bookings`, `hardware_samples` and `notices` arrive with the phases that use them.

| Table | Columns |
|---|---|
| `users` | `id INTEGER PRIMARY KEY`, `display_name TEXT NOT NULL`, `student_id_hash TEXT UNIQUE` (NULL after disable), `role TEXT NOT NULL CHECK (role IN ('staff','admin'))`, `status TEXT NOT NULL CHECK (status IN ('active','disabled'))`, `require_code INTEGER NOT NULL DEFAULT 0`, `created_at INTEGER NOT NULL`, `disabled_at INTEGER`, `name_removed_at INTEGER` |
| `enrollment_codes` | `id INTEGER PRIMARY KEY AUTOINCREMENT` (OQ-9), `user_id INTEGER NOT NULL REFERENCES users(id)`, `code_hash TEXT NOT NULL`, `issued_at INTEGER NOT NULL`, `expires_at INTEGER NOT NULL`, `used_at INTEGER`, `issued_by_kind TEXT NOT NULL CHECK (issued_by_kind IN ('self','admin','setup'))`, `issued_by_user_id INTEGER` |
| `devices` | `id INTEGER PRIMARY KEY AUTOINCREMENT` (OQ-9), `user_id INTEGER NOT NULL REFERENCES users(id)`, `key_hash TEXT NOT NULL UNIQUE`, `name TEXT NOT NULL`, `platform TEXT NOT NULL`, `enrolled_at INTEGER NOT NULL`, `last_used_at INTEGER NOT NULL`, `enrolled_with_code INTEGER NOT NULL`, `limited_until INTEGER`, `notices_seen_at INTEGER NOT NULL` |
| `turns` | `id INTEGER PRIMARY KEY`, `holder_user_id INTEGER NOT NULL REFERENCES users(id)`, `kind TEXT NOT NULL CHECK (kind IN ('walk_up','booked'))`, `started_at INTEGER NOT NULL`, `ended_at INTEGER`, `end_reason TEXT`, `last_request_at INTEGER`. Index `turns_one_open`: `CREATE UNIQUE INDEX turns_one_open ON turns (ended_at IS NULL) WHERE ended_at IS NULL` |
| `requests` | `id INTEGER PRIMARY KEY`, `user_id INTEGER NOT NULL`, `turn_id INTEGER`, `started_at INTEGER NOT NULL`, `duration_ms INTEGER NOT NULL`, `ttft_ms INTEGER`, `prompt_tokens INTEGER`, `completion_tokens INTEGER`, `stream INTEGER NOT NULL`, `outcome TEXT NOT NULL CHECK (outcome IN ('ok','error','cancelled','refused'))`, `error_code TEXT`, `http_status INTEGER NOT NULL`, `client_version TEXT` |
| `daily_totals` | `day TEXT NOT NULL` (lab-local `YYYY-MM-DD`), `user_id INTEGER NOT NULL`, `request_count`, `refused_count`, `error_count`, `prompt_tokens`, `completion_tokens`, `busy_ms` (all `INTEGER NOT NULL DEFAULT 0`), `PRIMARY KEY (day, user_id)`. `busy_ms` is machine time (OQ-17). |
| `security_events` | `id INTEGER PRIMARY KEY`, `at INTEGER NOT NULL`, `type TEXT NOT NULL`, `user_id INTEGER`, `details TEXT NOT NULL DEFAULT '{}'`. Index `security_events_type_at` on `(type, at)` (OQ-12). |
| `audit_log` | `id INTEGER PRIMARY KEY`, `at INTEGER NOT NULL`, `actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user','setup','system'))`, `actor_user_id INTEGER`, `actor_device_id INTEGER`, `action TEXT NOT NULL`, `target_kind TEXT`, `target_id TEXT`, `details TEXT NOT NULL DEFAULT '{}'`, `prev_hash TEXT NOT NULL`, `hash TEXT NOT NULL UNIQUE`. Index `audit_log_action_at` on `(action, at)` (OQ-12). Trigger `audit_log_no_update` raises on any UPDATE. |
| `settings` | `key TEXT PRIMARY KEY`, `value TEXT NOT NULL` (JSON), `updated_at INTEGER NOT NULL`, `updated_by_user_id INTEGER` |

The only free-text columns are `display_name`, device `name` and `platform` (account data supplied by admins and the client), `client_version` (validated against a pattern), and the JSON `details` columns, whose values are typed in code and never hold request content.

### Routes

"Admin" means a device key of an admin account whose device was enrolled with a one-time code (OQ-7).

| Method and path | Credential | Task |
|---|---|---|
| `GET /healthz` | None | 2 |
| `POST /api/device/enroll` | None, rate limited | 6 |
| `GET /api/client/me` | Device key | 8 |
| `GET /api/client/devices` | Device key | 8 |
| `DELETE /api/client/devices/:id` | Device key, full rights | 8 |
| `PUT /api/client/require-code` | Device key, full rights | 8 |
| `POST /api/client/codes` | Device key, full rights (OQ-6) | 8 |
| `GET /api/client/device-notices` | Device key | 8 |
| `POST /api/client/device-notices/ack` | Device key | 8 |
| `GET /api/client/status` | Device key | 9 |
| `POST /api/client/release` | Device key | 9 |
| `GET /api/client/usage` | Device key | 12 |
| `GET /api/admin/users` | Admin | 8 |
| `POST /api/admin/users` | Admin | 8 |
| `PATCH /api/admin/users/:id` | Admin | 8 |
| `POST /api/admin/users/:id/disable` | Admin | 8 |
| `POST /api/admin/users/:id/codes` | Admin | 8 |
| `GET /api/admin/devices` | Admin | 8 |
| `DELETE /api/admin/devices/:id` | Admin | 8 |
| `GET /api/admin/audit` | Admin | 8 |
| `GET /api/admin/audit/verify` | Admin | 8 |
| `GET /api/admin/security-events` | Admin | 8 |
| `GET /api/admin/settings` | Admin | 8 |
| `PUT /api/admin/settings/:key` | Admin | 8 |
| `GET /v1/models` | Device key | 10 |
| `POST /v1/chat/completions` | Device key | 10, 11 |

### Error codes

All API errors use the envelope from section 7.2: `{"error": {"code", "message", "details"?}}`. The first five codes are the spec's. The rest are plan assumptions (PA-01).

| Code | HTTP status | Used for |
|---|---|---|
| `machine_busy` | `MACHINE_BUSY_STATUS` (V-05, placeholder 409) | Another person holds the machine. `details: { free_at: null, queue_position: null }` in Phase 1. |
| `turn_ended` | `MACHINE_BUSY_STATUS` | The caller's turn ended while the request waited for the upstream slot, or the service cut off the reply of an active account (OQ-17). |
| `model_unavailable` | 503 | Strata unreachable; returned 5xx, 429, 401 or 403 (OQ-17); sent no reply headers within the first-byte timeout; or, for a plain client, sent no first byte within the first-byte timeout, no byte within the stall timeout after that, or reported an error inside its stream (OQ-18). A streamed client whose reply has begun gets a failed stream on a stall, and Strata's stream unchanged on an error inside the stream. |
| `account_disabled` | 401 | Missing, malformed, unknown or expired device key, or a disabled account. |
| `client_too_old` | 426 | Client version below `client.min_version`, or missing while a minimum is set. |
| `invalid_request` | 400 | Schema failure, malformed JSON, remote image link, invalid setting value. |
| `request_too_large` | 413 | Body over the limit. |
| `not_found` | 404 | Unknown route or resource, or a resource that belongs to another account. |
| `forbidden` | 403 | A staff device on an admin route, or an admin's device that was not enrolled with a code (OQ-7). |
| `restricted_device` | 403 | A device under first-day limits (section 5.6). |
| `enrollment_failed` | 401 | Unknown student ID, disabled account, wrong code, or missing code where the account requires one. One fixed message (PA-58). |
| `enrollment_rate_limited` | 429 | A rate limit applies. `details: { retry_after_seconds }` and a `Retry-After` header. |
| `admin_minimum` | 409 | The change would break an admin safeguard (section 5.1). |
| `student_id_in_use` | 409 | An active account already has this student ID. |
| `internal_error` | 500 | Unhandled failure. |

---

### Task 1: Workspace packages, configuration, clock, logger and database

**Files:**
- Create or modify: `shared/package.json`, `shared/tsconfig.json`, `shared/src/index.ts`, `service/package.json`, `service/tsconfig.json`
- Create: `service/src/config.ts`, `service/src/clock.ts`, `service/src/log.ts`, `service/src/db/sqlite.ts`, `service/src/db/migrations.ts`, `service/config.example.json`
- Create: `service/test/support/fake-clock.ts`, `service/test/support/test-db.ts`
- Test: `service/test/config.test.ts`, `service/test/clock.test.ts`, `service/test/log.test.ts`, `service/test/db/sqlite.test.ts`

**Interfaces:**
- Consumes: the Phase 0 scaffold listed under Phase 0 Prerequisites.
- Produces:
  - `service/src/config.ts`: `ServiceConfig` (Zod-inferred), `loadConfig(path: string): ServiceConfig`, `parseConfig(raw: unknown): ServiceConfig`. Fields: `listen: { host: string; port: number }`, `data_dir: string`, `secrets_dir: string`, `lab_time_zone: string` (IANA name), `strata: { base_url: string; api_key_file: string; upstream_model: string; request_stream_usage: boolean }`, `model: { public_name: string; context_tokens: number; max_output_tokens: number }`. Defaults: `listen.port` 8787 (PA-02), `strata.base_url` `http://127.0.0.1:8080`, `strata.request_stream_usage` false, `model.public_name` `irl` (PA-03).
  - `service/src/clock.ts`: `type TimerId = number`, `interface Clock { now(): number; setTimeout(fn: () => void, ms: number): TimerId; clearTimeout(id: TimerId): void }`, `systemClock: Clock`.
  - `service/test/support/fake-clock.ts`: `class FakeClock implements Clock` with `constructor(start?: number)` (default `Date.UTC(2026, 11, 1, 15, 0, 0)`), `advance(ms: number): void` (fires due timers in time order, including timers scheduled by fired timers), `pendingTimers(): number`.
  - `service/src/log.ts`: `type LogValue = string | number | boolean | null`, `interface Logger { info(event: string, fields?: Record<string, LogValue>): void; warn(...same): void; error(...same): void }`, `createLogger(sink: (line: string) => void, clock: Clock): Logger`. Each call writes one JSON line `{ ts, level, event, ...fields }`.
  - `service/src/db/sqlite.ts`: `type SqlValue = string | number | null | Uint8Array`, `interface Db { run(sql: string, ...params: SqlValue[]): { changes: number; lastInsertRowid: number }; get<T>(sql: string, ...params: SqlValue[]): T | undefined; all<T>(sql: string, ...params: SqlValue[]): T[]; exec(sql: string): void; transaction<T>(fn: () => T): T; checkpoint(): void; close(): void }`, `openDb(path: string): Db`.
  - `service/src/db/migrations.ts`: `MIGRATIONS: readonly string[]`, `migrate(db: Db): void` (uses `PRAGMA user_version`).
  - `service/test/support/test-db.ts`: `openTestDb(): { db: Db; path: string; dir: string; cleanup(): void }` (a file in a fresh temporary directory, because WAL needs a file).

- [x] **Step 1: Verify the Phase 0 scaffold.** Check every row of the Phase 0 Prerequisites table. Run `bun install` and `bun test` at the root. Expected: both succeed. Record any script-name differences in the task report. Stop on any other mismatch.

- [x] **Step 2: Create or update the two workspace packages.** `shared/package.json`: name `@irl/shared`, `"type": "module"`, `"exports": { ".": "./src/index.ts" }`, dependency `zod` pinned exactly. `service/package.json`: name `@irl/service`, `"type": "module"`, dependencies `hono` and `zod` pinned exactly and `"@irl/shared": "workspace:*"`, script `"start": "bun run src/main.ts"`. Each `tsconfig.json` extends `../tsconfig.base.json`. Run `bun install`. Expected: `bun.lock` gains exactly `hono` and `zod` and their transitive dependencies, if any.

- [x] **Step 3: Write the failing tests.**

```ts
// service/test/config.test.ts
test("refuses a non-loopback listen host", () => {
  expect(() => parseConfig({ ...valid, listen: { host: "0.0.0.0", port: 8787 } })).toThrow();
});
test("refuses a non-loopback Strata address", () => {
  expect(() => parseConfig({ ...valid, strata: { ...valid.strata, base_url: "http://10.0.0.5:8080" } })).toThrow();
});
test("accepts 127.0.0.1, ::1 and localhost", () => { /* three parseConfig calls succeed */ });
test("refuses an unknown time zone", () => { /* lab_time_zone: "Mars/Olympus" throws */ });

// service/test/clock.test.ts
test("FakeClock fires timers in order and only when due", () => {
  const c = new FakeClock(0); const seen: number[] = [];
  c.setTimeout(() => seen.push(2), 200); c.setTimeout(() => seen.push(1), 100);
  c.advance(150); expect(seen).toEqual([1]); c.advance(50); expect(seen).toEqual([1, 2]);
});
test("cleared timers never fire", () => { /* ... */ });

// service/test/log.test.ts
test("writes one JSON line with ts, level and event", () => {
  const lines: string[] = []; const log = createLogger(l => lines.push(l), new FakeClock(0));
  log.info("service.started", { port: 8787 });
  expect(JSON.parse(lines[0]!)).toEqual({ ts: "1970-01-01T00:00:00.000Z", level: "info", event: "service.started", port: 8787 });
});

// service/test/db/sqlite.test.ts
test("openDb enables WAL and foreign keys and applies migrations", () => {
  const { db, cleanup } = openTestDb();
  expect(db.get<{ journal_mode: string }>("PRAGMA journal_mode")!.journal_mode).toBe("wal");
  expect(db.get<{ foreign_keys: number }>("PRAGMA foreign_keys")!.foreign_keys).toBe(1);
  expect(db.get<{ user_version: number }>("PRAGMA user_version")!.user_version).toBe(MIGRATIONS.length);
  cleanup();
});
test("migrate is idempotent", () => { /* run migrate twice, user_version unchanged */ });
test("transaction rolls back on throw", () => { /* ... */ });
test("turns_one_open rejects a second open turn", () => { /* insert two rows with ended_at NULL, second throws */ });
test("audit_log rejects UPDATE", () => { /* ... */ });
```

- [x] **Step 4: Run the tests to verify they fail.** Run: `bun test service/test/config.test.ts service/test/clock.test.ts service/test/log.test.ts service/test/db`. Expected: FAIL, modules not found.

- [x] **Step 5: Implement.** `openDb` sets `PRAGMA journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, then calls `migrate`. Migration `0001` creates every table, index and trigger in the Data model section above. The time zone check uses `new Intl.DateTimeFormat("en-US", { timeZone })` inside a try. `config.example.json` uses `<data-dir>` and `<secrets-dir>` placeholders, `lab_time_zone` `America/Chicago`, and `strata.upstream_model` `<model id chosen in Phase 0>`.

- [x] **Step 6: Run the tests to verify they pass.** Same command. Expected: PASS. Then `bun run typecheck`. Expected: no errors.

- [x] **Step 7: Review.** Follow WORKFLOW.md worker steps 3 and 4.

- [x] **Step 8: Verify and commit.** Run `bun test` once, read the whole diff, check `git status` for stray files and private data. Commit: `feat(service): add workspace packages, config, clock, logger and database`.

### Task 2: Shared error envelope and HTTP skeleton

**Files:**
- Create: `shared/src/errors.ts`, `service/src/errors.ts`, `service/src/context.ts`, `service/src/http/app.ts`, `service/src/http/errors.ts`, `service/src/http/routes/health.ts`, `service/src/main.ts`, `service/test/support/harness.ts`
- Modify: `shared/src/index.ts`
- Test: `shared/test/errors.test.ts`, `service/test/http/app.test.ts`

**Interfaces:**
- Consumes: Task 1 (`Clock`, `Logger`, `Db`, `ServiceConfig`).
- Produces:
  - `shared/src/errors.ts`: `ERROR_CODES` (the 15 codes in the Error codes table, as a `const` tuple), `type ErrorCode`, `MACHINE_BUSY_STATUS: number`, `ERROR_HTTP_STATUS: Record<ErrorCode, number>`, `ErrorBody` (Zod: `{ error: { code: enum, message: string, details?: Record<string, unknown> } }`), and `ErrorEnvelope`, an alias of `ErrorBody` kept for the Phase 0 bench. The 15 codes replace Phase 0's five-code enum, and the Phase 0 test checks that the five codes of section 7.2 are contained in the list (OQ-4).
  - `service/src/errors.ts`: `class ApiError extends Error { constructor(code: ErrorCode, publicMessage: string, details?: Record<string, unknown>) }`.
  - `service/src/context.ts`: `interface ServiceContext { config: ServiceConfig; db: Db; clock: Clock; log: Logger; hooks: { userDisabled: Array<(userId: number) => void> } }`. Later tasks add fields here: `settings` (Task 3), `studentIdKey: Uint8Array` (Task 4), `enrollmentLimiter` (Task 6), `turns` (Task 9), `strata` and `upstreamSlot` (Task 10).
  - `service/src/http/app.ts`: `type AppEnv`, `createApp(ctx: ServiceContext): Hono<AppEnv>`.
  - `service/src/http/errors.ts`: `errorResponse(code: ErrorCode, message: string, details?: Record<string, unknown>): Response`, `installErrorHandling(app: Hono<AppEnv>, log: Logger): void` (Hono `onError` and `notFound`).
  - `service/src/main.ts`: `startService(configPath: string): Promise<{ port: number; stop(): void }>`.
  - `service/test/support/harness.ts`: `createTestContext(overrides?: Partial<ServiceConfig>): { ctx: ServiceContext; clock: FakeClock; logLines: string[]; app: Hono<AppEnv>; cleanup(): void }`, `call(app, method: string, path: string, opts?: { key?: string; body?: unknown; rawBody?: string; headers?: Record<string, string>; signal?: AbortSignal }): Promise<Response>`.

- [x] **Step 1: Write the failing tests.**

```ts
// shared/test/errors.test.ts
test("every code has a status and the spec codes are present", () => {
  for (const c of ["machine_busy", "turn_ended", "model_unavailable", "account_disabled", "client_too_old"]) expect(ERROR_CODES).toContain(c);
  for (const c of ERROR_CODES) expect(ERROR_HTTP_STATUS[c]).toBeGreaterThanOrEqual(400);
});

// service/test/http/app.test.ts
test("GET /healthz returns 200 with no details", async () => {
  const res = await call(app, "GET", "/healthz");
  expect(res.status).toBe(200); expect(await res.json()).toEqual({ status: "ok" });
});
test("unknown route returns not_found envelope", async () => { /* 404, body.error.code === "not_found" */ });
test("an ApiError thrown in a handler maps to its code and status", async () => { /* test route throws ApiError("forbidden", ...) */ });
test("an unexpected throw returns internal_error and logs only the error name", async () => {
  // test route throws new Error("MARKER-7f3a")
  const res = await call(app, "GET", "/__throw"); expect(res.status).toBe(500);
  expect(logLines.join("\n")).not.toContain("MARKER-7f3a");
});
test("request log lines carry method, route pattern, status and duration only", async () => {
  await call(app, "GET", "/healthz?x=MARKER-q1");
  const line = JSON.parse(logLines.at(-1)!);
  expect(Object.keys(line).sort()).toEqual(["duration_ms", "event", "level", "method", "route", "status", "ts"]);
  expect(logLines.join("\n")).not.toContain("MARKER-q1");
});
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test shared/test/errors.test.ts service/test/http/app.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement.** The request logger records `c.req.routePath` (the pattern, never the concrete path or query). `onError` logs `{ event: "http.unhandled", route, error_name }` and never `error.message`, because messages from parsers can quote input. `/healthz` reports whether the service process is up and the database answers `SELECT 1` (PA-04). `startService` loads the config, opens `<data_dir>/irl.db`, builds the context, and calls `Bun.serve({ hostname, port, fetch: app.fetch, idleTimeout: 0 })`. Bun's default idle timeout closes quiet connections after about 10 seconds, which would cut a stream while Strata reads a long prompt. If the pinned Bun version does not accept `0`, use its maximum (255 seconds) and note it. Test-only routes (`/__throw`) are registered by the harness, not by `createApp`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then `bun run typecheck`. Expected: PASS, no type errors.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Full suite, diff, `git status`. Commit: `feat(service): add error envelope, HTTP skeleton and health endpoint`.

### Task 3: Audit log, security events and settings

**Files:**
- Create: `service/src/records/audit.ts`, `service/src/records/security-events.ts`, `service/src/settings.ts`
- Modify: `service/src/context.ts` (add `settings: Settings`), `service/test/support/harness.ts`
- Test: `service/test/records/audit.test.ts`, `service/test/records/security-events.test.ts`, `service/test/settings.test.ts`

**Interfaces:**
- Consumes: Task 1 `Db`, `Clock`. Task 2 `ApiError`.
- Produces:
  - `service/src/records/audit.ts`:
    - `type AuditActor = { kind: "user"; userId: number; deviceId: number | null } | { kind: "setup" } | { kind: "system" }`
    - `type AuditAction = "setup.admin_created" | "setup.code_issued" | "setup.roster_imported" | "user.created" | "user.updated" | "user.disabled" | "code.issued" | "device.enrolled" | "device.removed" | "require_code.changed" | "setting.changed" | "audit.checkpoint"` (Phase 2 extends the union)
    - `type AuditDetails = Record<string, string | number | boolean | null>`
    - `interface AuditRow { id: number; at: number; actor_kind: string; actor_user_id: number | null; actor_device_id: number | null; action: AuditAction; target_kind: string | null; target_id: string | null; details: AuditDetails; prev_hash: string; hash: string }`
    - `GENESIS_HASH = "0".repeat(64)`
    - `appendAudit(db: Db, clock: Clock, e: { actor: AuditActor; action: AuditAction; targetKind?: string | null; targetId?: string | null; details?: AuditDetails }): AuditRow`
    - `listAudit(db: Db, opts: { afterId?: number; limit: number }): AuditRow[]`
    - `verifyAuditChain(db: Db): { ok: true; checked: number } | { ok: false; brokenAtId: number }`
    - `pruneAudit(db: Db, clock: Clock, cutoffMs: number): number`
  - `service/src/records/security-events.ts`:
    - `type SecurityEventType = "enroll_no_match" | "enroll_bad_code" | "enroll_code_missing" | "enroll_rate_limited"`
    - `recordSecurityEvent(db: Db, clock: Clock, type: SecurityEventType, userId: number | null, details?: AuditDetails): void`
    - `countSecurityEvents(db: Db, q: { types: SecurityEventType[]; since: number; userId?: number }): { count: number; oldestAt: number | null }`
    - `listSecurityEvents(db: Db, opts: { limit: number }): Array<{ id: number; at: number; type: SecurityEventType; user_id: number | null; details: AuditDetails }>`
  - `service/src/settings.ts`:
    - `SETTINGS` registry, each entry `{ schema: ZodType; default: value }`. Phase 1 keys, defaults and bounds (PA-05, PA-06, PA-07, OQ-5). Every numeric setting is an integer with explicit inclusive bounds: `enroll.window_minutes` 15 (1 to 1440), `enroll.id_max_failures` 5 (1 to 1000), `enroll.service_max_failures` 50 (1 to 10000), `gateway.max_body_bytes` 16777216 (65536 to 67108864), `gateway.stall_timeout_seconds` 60 (1 to 3600), `gateway.first_byte_timeout_seconds` 180 (1 to 3600, OQ-18), `client.min_version` null (or a `MAJOR.MINOR.PATCH` string), `retention.requests_days` 90 (1 to 3650), `retention.daily_totals_days` 365 (1 to 3650), `retention.turns_days` 365 (1 to 3650), `retention.security_events_days` 30 (30 to 3650), `retention.audit_days` 730 (730 to 3650), `retention.disabled_name_days` 365 (1 to 3650). The two timeouts stay at or below 3600 seconds, far below the 2^31 - 1 ms at which Bun's timers overflow.
    - `type SettingKey = keyof typeof SETTINGS`, `type SettingValue<K extends SettingKey>`
    - `interface Settings { get<K extends SettingKey>(key: K): SettingValue<K>; set<K extends SettingKey>(key: K, value: unknown, actor: AuditActor): SettingValue<K>; all(): Record<SettingKey, unknown> }`
    - `createSettings(db: Db, clock: Clock): Settings`

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/records/audit.test.ts
test("each entry links to the previous hash and the first to GENESIS_HASH", () => {
  const a = appendAudit(db, clock, { actor: { kind: "setup" }, action: "setup.admin_created", targetKind: "user", targetId: "1" });
  const b = appendAudit(db, clock, { actor: { kind: "system" }, action: "setting.changed" });
  expect(a.prev_hash).toBe(GENESIS_HASH); expect(b.prev_hash).toBe(a.hash);
  expect(verifyAuditChain(db)).toEqual({ ok: true, checked: 2 });
});
test("a deleted middle row breaks the chain at the next row", () => { /* append 3, delete id 2, verify => { ok: false, brokenAtId: 3 } */ });
test("an edited row is detected", () => { /* drop the trigger in the test db, edit details of row 1, verify => brokenAtId 1 */ });
test("pruning appends a checkpoint and the chain still verifies", () => {
  // append 3 at t0, advance 800 days, append 1, pruneAudit(cutoff = now - 730 days) === 3
  // last row is action "audit.checkpoint" with details.last_removed_hash === hash of old row 3
  // verifyAuditChain(db).ok === true
});

// service/test/records/security-events.test.ts
test("counts by type, window and account and reports the oldest", () => { /* ... */ });

// service/test/settings.test.ts
test("get returns the default when unset", () => { expect(settings.get("enroll.window_minutes")).toBe(15); });
test("set validates, stores and writes setting.changed with old and new values", () => { /* ... */ });
test("set with an invalid value throws ApiError invalid_request and stores nothing", () => { /* set("enroll.window_minutes", -1) */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/records service/test/settings.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement.** The hash is SHA-256 hex of `JSON.stringify([at, actor_kind, actor_user_id, actor_device_id, action, target_kind, target_id, details, prev_hash])` with `details` serialized with sorted keys. `appendAudit` reads the last hash and inserts inside one `db.transaction`. `verifyAuditChain` walks rows by `id`. The first remaining row must have `prev_hash` equal to `GENESIS_HASH` or to `details.last_removed_hash` of the latest `audit.checkpoint` row. `pruneAudit` deletes rows with `at < cutoffMs` in one transaction (the trigger blocks UPDATE only, so DELETE needs no change to it) and then appends the checkpoint with `actor: { kind: "system" }` and details `{ last_removed_hash, removed_count }`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add hash-chained audit log, security events and settings`.

### Task 4: Accounts, student ID hashing and one-time codes

**Files:**
- Create: `service/src/secrets.ts`, `service/src/identity/student-id.ts`, `service/src/identity/tokens.ts`, `service/src/identity/users.ts`, `service/src/identity/codes.ts`
- Modify: `service/src/context.ts` (add `studentIdKey: Uint8Array`), `service/test/support/harness.ts` (fixed test key, `seedUser`)
- Test: `service/test/secrets.test.ts`, `service/test/identity/student-id.test.ts`, `service/test/identity/tokens.test.ts`, `service/test/identity/users.test.ts`, `service/test/identity/codes.test.ts`

**Interfaces:**
- Consumes: Task 3 `appendAudit`, `AuditActor`. Task 2 `ApiError`, `ServiceContext`.
- Produces:
  - `service/src/secrets.ts`: `createStudentIdKeyFile(path: string): "created" | "exists"` (32 random bytes as 64 hex characters, mode `0o600`, never overwrites), `readStudentIdKey(path: string): Uint8Array` (throws unless exactly 32 bytes), `createStrataKeyFile(path: string): "created" | "exists"` (base64url of 32 random bytes), `readStrataApiKey(path: string): string` (trimmed, non-empty).
  - `service/src/identity/student-id.ts`: `STUDENT_ID_PATTERN = /^[0-9]{5,12}$/` (PA-08), `normalizeStudentId(raw: string): string | null` (trims surrounding whitespace, returns null when the pattern fails), `hashStudentId(key: Uint8Array, normalized: string): string` (HMAC-SHA256, lowercase hex).
  - `service/src/identity/tokens.ts`: `DEVICE_KEY_PREFIX = "irld_"` (PA-09), `generateDeviceKey(): string` (prefix plus base64url of 32 bytes from `crypto.getRandomValues`), `hashToken(token: string): string` (SHA-256 hex), `CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"`, `generateOneTimeCode(): string` (format `XXXX-XXXX`, 40 bits, PA-10), `normalizeOneTimeCode(raw: string): string | null` (uppercase, removes spaces and hyphens, maps `O` to `0` and `I`, `L` to `1`, requires 8 alphabet characters).
  - `service/src/identity/users.ts`:
    - `type Role = "staff" | "admin"`
    - `interface UserRow { id: number; display_name: string; role: Role; status: "active" | "disabled"; require_code: boolean; created_at: number; disabled_at: number | null }`
    - `createUser(ctx: ServiceContext, input: { displayName: string; studentId: string; role: Role }, actor: AuditActor): UserRow` (throws `student_id_in_use`, `invalid_request`)
    - `getUser(db: Db, id: number): UserRow | null`
    - `findActiveUserByStudentId(ctx: ServiceContext, normalized: string): UserRow | null`
    - `listUsers(db: Db): Array<UserRow & { device_count: number }>`
    - `updateUser(ctx: ServiceContext, id: number, patch: { displayName?: string; role?: Role }, actor: AuditActor): UserRow`
    - `disableUser(ctx: ServiceContext, id: number, actor: AuditActor): UserRow`
    - `setRequireCode(ctx: ServiceContext, userId: number, enabled: boolean, actor: AuditActor): UserRow`
    - `codeRequired(user: UserRow): boolean` (true when `role === "admin"` or `require_code`)
    - `countActiveAdmins(db: Db): number`
  - `service/src/identity/codes.ts`: `CODE_TTL_MS = 600_000`, `issueCode(ctx: ServiceContext, userId: number, issuer: { kind: "self" | "admin" | "setup"; userId: number | null }, actor: AuditActor): { code: string; expiresAt: number }`, `consumeCode(ctx: ServiceContext, userId: number, normalizedCode: string): boolean`.
  - `service/test/support/harness.ts`: `seedUser(ctx, opts?: { role?: Role; studentId?: string; requireCode?: boolean; displayName?: string }): UserRow` (default student ID `0000000`).

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/identity/student-id.test.ts
test("hash is keyed HMAC-SHA256, not a plain digest", () => {
  const key = new Uint8Array(32).fill(7);
  const h = hashStudentId(key, "0000000");
  expect(h).toBe(createHmac("sha256", key).update("0000000").digest("hex"));
  expect(h).not.toBe(createHash("sha256").update("0000000").digest("hex"));
  expect(hashStudentId(new Uint8Array(32).fill(8), "0000000")).not.toBe(h);
});
test("normalizes surrounding whitespace and rejects other formats", () => {
  expect(normalizeStudentId(" 0000000\n")).toBe("0000000");
  expect(normalizeStudentId("00 00000")).toBeNull(); expect(normalizeStudentId("abc1234")).toBeNull();
});

// service/test/identity/users.test.ts
test("the database never holds the student ID", () => {
  createUser(ctx, { displayName: "Test Person", studentId: "0000001", role: "staff" }, setupActor);
  db.checkpoint();
  expect(readFileSync(dbPath).includes(Buffer.from("0000001"))).toBe(false);
  expect(db.get<{ student_id_hash: string }>("SELECT student_id_hash FROM users")!.student_id_hash).toBe(hashStudentId(ctx.studentIdKey, "0000001"));
});
test("a second active account with the same ID is refused with student_id_in_use", () => { /* ... */ });
test("with two admins, demoting or disabling one is refused with admin_minimum", () => { /* ... */ });
test("an admin cannot remove their own admin role or disable themselves", () => { /* actor userId === target id */ });
test("disable nulls the hash, deletes devices and codes, runs userDisabled hooks and audits", () => { /* ... */ });
test("codeRequired is true for every admin regardless of require_code", () => { /* ... */ });

// service/test/identity/codes.test.ts
test("a code works once", () => { /* consumeCode true then false */ });
test("a code expires after exactly 10 minutes", () => { /* advance 599_999 => true on a fresh code; advance 600_000 => false */ });
test("a code for one account does not work for another", () => { /* ... */ });
test("only the hash is stored", () => { /* code text absent from enrollment_codes rows */ });

// service/test/secrets.test.ts
test("key files are never overwritten", () => { /* create twice, second returns "exists", bytes unchanged */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/secrets.test.ts service/test/identity`. Expected: FAIL.

- [x] **Step 3: Implement.** Admin safeguards in `updateUser` and `disableUser`: refuse when the actor targets their own account and the change removes the admin role or disables it, and refuse when `countActiveAdmins(db) >= 2` and the change would leave fewer than two. Display names are trimmed and 1 to 80 characters. `disableUser` sets `status = 'disabled'`, `disabled_at`, `student_id_hash = NULL`, deletes the account's devices and unused codes, calls every function in `ctx.hooks.userDisabled`, and appends `user.disabled`. Re-enabling is not offered (PA-11). Audit details never contain a student ID, a hash or a code.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add accounts, keyed student ID hash and one-time codes`.

### Task 5: Device keys and authentication

**Files:**
- Create: `service/src/identity/devices.ts`, `service/src/http/auth.ts`, `service/src/http/version.ts`
- Modify: `service/src/http/app.ts`, `service/test/support/harness.ts` (`seedDevice`)
- Test: `service/test/identity/devices.test.ts`, `service/test/http/auth.test.ts`, `service/test/http/version.test.ts`

**Interfaces:**
- Consumes: Task 4 `UserRow`, `getUser`, `generateDeviceKey`, `hashToken`. Task 3 `Settings`.
- Produces:
  - `service/src/identity/devices.ts`:
    - `DEVICE_IDLE_EXPIRY_MS = 180 * 86_400_000`, `FIRST_DAY_MS = 86_400_000`
    - `interface DeviceRow { id: number; user_id: number; name: string; platform: string; enrolled_at: number; last_used_at: number; enrolled_with_code: boolean; limited_until: number | null; notices_seen_at: number }`
    - `insertDevice(ctx: ServiceContext, input: { userId: number; name: string; platform: string; withCode: boolean }): { device: DeviceRow; key: string }` (sets `limited_until = now + FIRST_DAY_MS` when `withCode` is false and the account already has an unexpired device, and `notices_seen_at = now`)
    - `authenticateDeviceKey(ctx: ServiceContext, key: string): { user: UserRow; device: DeviceRow } | null` (null for unknown hash, disabled account, or `last_used_at + DEVICE_IDLE_EXPIRY_MS <= now`. Updates `last_used_at` on success)
    - `listDevicesForUser(db: Db, userId: number): DeviceRow[]`, `listAllDevices(db: Db): Array<DeviceRow & { user_display_name: string }>`
    - `removeDevice(ctx: ServiceContext, deviceId: number, actor: AuditActor, ownerUserId?: number): boolean` (with `ownerUserId`, only that account's device. Appends `device.removed`)
    - `hasFullRights(device: DeviceRow, now: number): boolean`
    - `pendingDeviceNotices(db: Db, device: DeviceRow): DeviceRow[]` (other devices of the same account with `enrolled_at > device.notices_seen_at`)
    - `ackDeviceNotices(db: Db, deviceId: number, through: number): void` (sets `notices_seen_at = max(notices_seen_at, through)`)
  - `service/src/http/auth.ts`: `requireDevice: MiddlewareHandler<AppEnv>` (sets `c.var.user`, `c.var.device`, throws `account_disabled`), `requireAdmin` (throws `forbidden` unless the account is an admin and the device has `enrolled_with_code`, OQ-7), `requireFullRights` (throws `restricted_device`).
  - `service/src/http/version.ts`: `CLIENT_VERSION_HEADER = "X-IRL-Client-Version"` (PA-12), `CLIENT_VERSION_PATTERN = /^[0-9A-Za-z.+-]{1,32}$/`, `compareVersions(a: string, b: string): number` (numeric `MAJOR.MINOR.PATCH`, suffix after `-` or `+` ignored), `checkClientVersion: MiddlewareHandler<AppEnv>` (throws `client_too_old` when `client.min_version` is set and the header is missing, malformed or lower). Sets `c.var.clientVersion: string | null` when the header matches the pattern.
  - `service/test/support/harness.ts`: `seedDevice(ctx, userId: number, opts?: { withCode?: boolean; name?: string }): { device: DeviceRow; key: string }`.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/identity/devices.test.ts
test("stores only the SHA-256 of the key", () => { /* key absent from db file after checkpoint, key_hash === hashToken(key) */ });
test("a key unused for 180 days stops working", () => {
  const { key } = seedDevice(ctx, user.id);
  clock.advance(DEVICE_IDLE_EXPIRY_MS - 1); expect(authenticateDeviceKey(ctx, key)).not.toBeNull();
  clock.advance(DEVICE_IDLE_EXPIRY_MS); expect(authenticateDeviceKey(ctx, key)).toBeNull();
});
test("a disabled account's key stops working immediately", () => { /* ... */ });
test("first-day limits apply only without a code on an account with another device", () => {
  // first device without code: limited_until null. second without code: now + FIRST_DAY_MS. third with code: null.
});
test("removing one device leaves the others working", () => { /* ... */ });
test("notices list other devices enrolled after this one and clear on ack", () => { /* ... */ });

// service/test/http/auth.test.ts
test("missing, malformed and unknown keys all return account_disabled 401", async () => { /* three calls */ });
test("a staff device on an admin route returns forbidden 403", async () => { /* ... */ });

// service/test/http/version.test.ts
test("no minimum set: any or no version passes", async () => { /* ... */ });
test("minimum 2.5.0: 2.4.9 and missing fail with client_too_old, 2.5.0 and 2.10.0 pass", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/identity/devices.test.ts service/test/http`. Expected: FAIL.

- [x] **Step 3: Implement.** `requireDevice` accepts only `Authorization: Bearer irld_...`. Every failure returns the same `account_disabled` body with the message "Sign in again on this device." `checkClientVersion` runs before `requireDevice` on `/v1/*`, `/api/client/*` and `/api/device/*`. On `/api/client/*` and `/api/admin/*` the whole body is read, behind the 64 KiB limit, before the device key is checked, so a request held open cannot outlast a promotion, a device removal or a disable. `/v1/*` checks the key again after it has parsed the body (Task 10, OQ-10). `updateUser` (Task 4), when it promotes a staff account to admin, deletes the account's devices and unused one-time codes in the same transaction and records the counts in the `user.updated` details. The person enrolls again with a code from setup or another admin (OQ-8).

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add device keys, authentication and client version check`.

### Task 6: Enrollment with a student ID

**Files:**
- Create: `shared/src/api/device.ts`, `service/src/identity/enrollment.ts`, `service/src/http/routes/device.ts`
- Modify: `shared/src/index.ts`, `service/src/http/app.ts`, `service/src/context.ts`, `service/src/main.ts`, `service/test/support/harness.ts`
- Test: `service/test/identity/enrollment.test.ts`

**Interfaces:**
- Consumes: Task 4 `findActiveUserByStudentId`, `codeRequired`, `consumeCode`, `normalizeStudentId`, `normalizeOneTimeCode`. Task 5 `insertDevice`. Task 3 security events, settings, audit.
- Produces:
  - `shared/src/api/device.ts`: `EnrollRequest` (Zod: `{ student_id: string (1-32), code?: string (1-16), device_name: string (1-64, trimmed), platform: string (1-32) }`), `DeviceInfo` (`{ id: number; name: string; platform: string; enrolled_at: string; last_used_at: string; limited_until: string | null }`), `AccountInfo` (`{ id: number; display_name: string; role: "staff" | "admin"; require_code: { enabled: boolean; enforced_by_role: boolean } }`), `EnrollResponse` (`{ device_key: string; device: DeviceInfo; user: AccountInfo }`).
  - `service/src/identity/enrollment.ts`: `enroll(ctx: ServiceContext, input: EnrollRequest): { key: string; device: DeviceRow; user: UserRow }` (throws `enrollment_failed`, `enrollment_rate_limited`, `invalid_request`). `interface EnrollmentLimiter { attempts(idKey: string, since: number): { count: number; oldestAt: number | null }; recordAttempt(idKey: string, at: number): void; firstRefusal(scopeKey: string, periodStart: number): boolean }`, `createEnrollmentLimiter(): EnrollmentLimiter` (in memory only, drops timestamps older than the window on every call, PA-05. `firstRefusal` is true only for the first refusal of a limited period, OQ-12).
  - `service/src/context.ts`: `ServiceContext` gains `enrollmentLimiter: EnrollmentLimiter`. `startService` and the harness create one each.
  - Route: `POST /api/device/enroll`, body `EnrollRequest`, response 201 `EnrollResponse`. API bodies are limited to 64 KiB (PA-07). The client always offers the optional code field (section 5.2 sequence diagram), because the reply never says that a code is needed (PA-58).

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/identity/enrollment.test.ts
test("a matching active staff account without the code setting receives a key", async () => {
  seedUser(ctx, { studentId: "0000000" });
  const res = await call(app, "POST", "/api/device/enroll", { body: { student_id: "0000000", device_name: "laptop", platform: "macos" } });
  expect(res.status).toBe(201); const body = EnrollResponse.parse(await res.json());
  expect(body.device_key.startsWith("irld_")).toBe(true);
  expect(listAudit(db, { limit: 10 }).some(e => e.action === "device.enrolled")).toBe(true);
});
test("unknown ID, disabled account, wrong code and missing code return byte-identical bodies", async () => {
  // four responses: same status 401, same text body, code enrollment_failed
  // the missing-code case is an admin account and a staff account with require_code on
});
test("an admin account with a valid code receives a full-rights key and the code is spent", async () => { /* ... */ });
test("a supplied code must be valid even when the account does not require one", async () => { /* wrong code on a code-off account => enrollment_failed */ });
test("five failures for one ID rate-limit that ID and not another", async () => {
  // 5 x wrong code => 401; 6th with a correct code => 429 enrollment_rate_limited, details.retry_after_seconds > 0
  // another account still enrolls; after advancing 15 minutes the first account enrolls
});
test("a known and an unknown ID reach the limit at the same attempt", async () => {
  // 6 attempts without a code for an admin ID and 6 for an ID with no account
  // the two status sequences are equal: [401, 401, 401, 401, 401, 429], and the bodies match pairwise
});
test("50 failures across the service pause every new enrollment until the window passes", async () => { /* ... */ });
test("successful enrollments count toward the per-ID and service-wide limits", async () => { /* OQ-11 */ });
test("refused attempts write one security event per lockout, not one per attempt", async () => { /* OQ-12 */ });
test("the rate-limit body is identical for account and service limits", async () => { /* compare error.message and keys */ });
test("the student ID never appears in logs, the database file, audit details or security events", async () => {
  // run a success and a failure with "0000001"; checkpoint; grep logLines, db file bytes, audit_log, security_events
});
test("an existing device sees a notice for the new one", async () => { /* pendingDeviceNotices */ });
test("a student ID in the query string is ignored and the body is required", async () => { /* ?student_id=... with empty body => invalid_request */ });
```

- [x] **Step 2: Run the test to verify it fails.** Run: `bun test service/test/identity/enrollment.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement `enroll` in this order** (all synchronous, inside one `db.transaction`):

1. Normalize the student ID. A malformed ID is treated as no match (step 4), not as `invalid_request`, so format errors reveal nothing. Compute `idKey = hashStudentId(ctx.studentIdKey, normalized ?? raw.trim())`.
2. Service-wide check: `countSecurityEvents({ types: ["enroll_no_match", "enroll_bad_code", "enroll_code_missing"], since: now - window })` plus the `device.enrolled` audit rows in the same window, so successes count too (OQ-11). At or over `enroll.service_max_failures`, throw `enrollment_rate_limited`. The `enroll_rate_limited` event, with `user_id` NULL and details `{ scope: "service" }`, is recorded only for the first refusal of the limited period (OQ-12).
3. Per-ID check: `ctx.enrollmentLimiter.attempts(idKey, now - window)`. At or over `enroll.id_max_failures`, throw, recording `enroll_rate_limited` with details `{ scope: "id" }` once for the limited period. This check runs before the account lookup, so a known and an unknown ID behave the same.
4. Find the active account by keyed hash. None: record `enroll_no_match` and throw `enrollment_failed`.
5. Code check. A supplied code that does not normalize or that `consumeCode` rejects: record `enroll_bad_code` with the user and throw `enrollment_failed`. No code while `codeRequired(user)`: record `enroll_code_missing` with the user and throw `enrollment_failed`.
6. `insertDevice` with `withCode` true only when a code was consumed. Append `device.enrolled` with actor `{ kind: "user", userId, deviceId }` and details `{ device_id, platform, with_code }`, with no device name, because the audit log outlives the name's retention (OQ-13). Every attempt that reaches step 4, successful or not, then calls `recordAttempt(idKey, now)`. An attempt refused by a limit in steps 2 or 3 is not counted.

`retry_after_seconds` is `ceil((oldestAt + window - now) / 1000)` from whichever limit applied. The `enrollment_failed` message is "Enrollment failed. Check the student ID, and enter a one-time code if your account requires one." The rate-limit message is "Too many enrollment attempts. Try again later." Rate limits count every attempt that reaches the account lookup, successful or not (PA-05 as amended by OQ-11). An attempt refused by a limit is not counted, as the build applies OQ-11. The `idKey` lives only in memory and is never written to the database or a log.

- [x] **Step 4: Run the test to verify it passes.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add student ID enrollment with rate limits`.

### Task 7: Setup command and roster import

**Files:**
- Create: `service/src/cli/setup.ts`, `service/src/cli/elevation.ts`, `service/src/cli/roster.ts`
- Modify: `service/package.json` (script `"setup": "bun run src/cli/setup.ts"`)
- Test: `service/test/cli/setup.test.ts`, `service/test/cli/roster.test.ts`

**Interfaces:**
- Consumes: Task 4 `createUser`, `findActiveUserByStudentId`, `normalizeStudentId`, `issueCode`, key file functions. Task 3 `appendAudit`. Task 1 `loadConfig`, `openDb`.
- Produces:
  - `service/src/cli/roster.ts` (format PA-56, behavior PA-57):
    - `ROSTER_HEADER = ["display_name", "student_id", "role"]`, `ROSTER_MAX_BYTES = 1_048_576`, `ROSTER_MAX_ROWS = 1000`
    - `interface RosterRow { line: number; displayName: string; studentId: string; role: Role }` (`studentId` normalized)
    - `type RosterErrorReason = "header" | "columns" | "quoting" | "display_name" | "student_id" | "role" | "duplicate_in_file" | "too_large"`
    - `interface RosterError { line: number; reason: RosterErrorReason }` (a line number and a reason, never a field value)
    - `parseRoster(text: string): { rows: RosterRow[]; errors: RosterError[] }`
    - `interface RosterReport { rowsRead: number; createdStaff: number; createdAdmin: number; alreadyPresent: number; adminUserIds: number[]; errors: RosterError[]; dryRun: boolean }`
    - `importRoster(ctx: ServiceContext, rows: RosterRow[], opts: { dryRun: boolean }): RosterReport`
    - `formatRosterReport(r: RosterReport): string` (counts, line numbers, reasons and admin account ids only)
  - `service/src/cli/elevation.ts`: `isElevated(): boolean` (Windows: `%SystemRoot%\System32\whoami.exe /groups` exits 0 and lists the High Mandatory Level SID `S-1-16-12288`, OQ-15. Other platforms: `process.getuid?.() === 0`).
  - `service/src/cli/setup.ts`: `runSetup(argv: string[], io: { readLine(prompt: string): Promise<string>; write(text: string): void; isElevated(): boolean; clock: Clock }): Promise<number>` (exit code). Subcommands:
    - `init --config <path>`: creates `data_dir` and `secrets_dir`, the database, the student ID key file and the Strata API key file if missing. Prints the two secret file paths. It tells the owner to copy the Strata key into the key file that Strata's start script reads into `STRATA_API_KEY`, and to restart the scheduled task "IRL Strata". No reboot is needed (OQ-14). Never prints a secret.
    - `create-admin --config <path> --name <display name>`: reads the student ID from standard input, creates an admin account, appends `setup.admin_created` with actor `{ kind: "setup" }`, issues a one-time code (`setup.code_issued`), and prints the code and its expiry in UTC.
    - `issue-code --config <path> --user <id>`: issues a one-time code for an existing active account (section 5.7 lockout recovery) and prints it.
    - `import-roster --config <path> [--dry-run] <file>`: reads the roster file, refuses it when its resolved path lies inside the repository working tree, parses it, and imports it with `importRoster`. Prints `formatRosterReport`. Exit 0 when every row was imported or already present, exit 1 when any row is rejected (nothing is written in that case), exit 2 without elevation. For each admin account created, it prints the account id and states that the person needs a one-time code from `issue-code --user <id>` before enrolling (D-40). It ends with a reminder that the file holds student IDs and must stay outside the repository.
  - Every subcommand returns exit code 2 with the message "This command requires local administrator rights." when `isElevated()` is false. The student ID is never accepted as an argument.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/cli/setup.test.ts
test("refuses to run without local administrator rights", async () => {
  expect(await runSetup(["init", "--config", cfg], { ...io, isElevated: () => false })).toBe(2);
});
test("init creates the key files once and never prints their contents", async () => { /* run twice, file bytes unchanged, output has no key text */ });
test("create-admin reads the ID from stdin, creates an admin, audits and prints a code", async () => {
  // readLine returns "0000000"; exit 0; one admin; audit actions setup.admin_created and setup.code_issued;
  // output matches /[0-9A-Z]{4}-[0-9A-Z]{4}/ and never contains "0000000"
});
test("the printed code enrolls a device", async () => { /* use the code with POST /api/device/enroll against the same database */ });
test("create-admin rejects a student ID passed as an argument", async () => { /* --student-id flag => exit 1 */ });
test("issue-code works for an existing admin when no admin device remains", async () => { /* ... */ });

// service/test/cli/roster.test.ts  (roster files are written to the test's temporary directory)
test("parses quoted names, CRLF, a UTF-8 byte order mark and blank lines", () => {
  const { rows, errors } = parseRoster('﻿display_name,student_id,role\r\n"Person, A",0000000,staff\r\n\r\nPerson B,0000001,ADMIN\r\n');
  expect(errors).toEqual([]); expect(rows.map(r => [r.line, r.displayName, r.role])).toEqual([[2, "Person, A", "staff"], [4, "Person B", "admin"]]);
});
test("reports bad rows by line and reason only", () => {
  // header wrong => [{ line: 1, reason: "header" }]; a row with 2 fields => "columns"; "00x0000" => "student_id";
  // role "owner" => "role"; empty name => "display_name"; the same ID twice => both lines "duplicate_in_file"
});
test("a file with any rejected row imports nothing and exits 1", async () => { /* users table unchanged */ });
test("import creates staff and admin accounts and reports counts only", async () => {
  // exit 0; output contains "created: 1 staff, 1 admin" and the admin's id; output, logLines, audit details,
  // the database file and its WAL never contain "0000000" or "0000001"
});
test("re-running the same file creates nothing and reports every row as already present", async () => { /* ... */ });
test("an imported admin cannot enroll without a one-time code and can with one", async () => { /* enrollment_failed, then 201 with issue-code's code */ });
test("--dry-run validates and counts but writes nothing", async () => { /* no users, no audit rows */ });
test("a roster file inside the repository is refused", async () => { /* path under the repository root => exit 1, nothing read */ });
test("import-roster requires local administrator rights", async () => { /* exit 2 */ });
test("each created account is audited as user.created, with one setup.roster_imported summary", async () => {
  // summary details are counts only: { rows_read, created_staff, created_admin, already_present }
});
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/cli`. Expected: FAIL.

- [x] **Step 3: Implement** with `parseArgs` from `node:util` (strict mode, so unknown flags fail). The script's top level calls `runSetup(Bun.argv.slice(2), realIo)` only when it is the entry module. Roster parsing rules (PA-56): strip one leading byte order mark, split lines on LF with an optional preceding CR, skip lines that are empty after trimming, require the exact header (case-insensitive, trimmed), split fields on commas, and allow a field wrapped in double quotes in which `""` is a literal quote. A quoted field that spans lines or an unclosed quote is a `quoting` error. Fields are trimmed. The role is case-insensitive. Duplicates are found on the normalized student ID. A file over `ROSTER_MAX_BYTES` or with more than `ROSTER_MAX_ROWS` rows is one `too_large` error at line 0. `importRoster` runs in one `db.transaction`: for each row, an active account with the same keyed hash counts as already present and is not changed, otherwise `createUser` with actor `{ kind: "setup" }`. It then appends `setup.roster_imported`. In dry-run mode the same lookups run and nothing is written. The repository root for the inside-the-repository check is three directories above `service/src/cli/`, resolved with `node:path`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add setup command, recovery codes and roster import`.

### Task 8: Client and admin account API

**Files:**
- Create: `shared/src/api/client.ts`, `shared/src/api/admin.ts`, `service/src/http/routes/client.ts`, `service/src/http/routes/admin.ts`
- Modify: `shared/src/index.ts`, `service/src/http/app.ts`
- Test: `service/test/http/client-account.test.ts`, `service/test/http/admin.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 6.
- Produces (schemas in `shared/`, timestamps as ISO strings):
  - `shared/src/api/client.ts`: `MeResponse` `{ user: AccountInfo; device: DeviceInfo }`, `DeviceListResponse` `{ devices: Array<DeviceInfo & { current: boolean }> }`, `RequireCodeRequest` `{ enabled: boolean }`, `RequireCodeResponse` `{ require_code: { enabled: boolean; enforced_by_role: boolean } }`, `CodeResponse` `{ code: string; expires_at: string }`, `DeviceNoticesResponse` `{ notices: DeviceInfo[] }`, `AckNoticesRequest` `{ through: string }`.
  - `shared/src/api/admin.ts`: `AdminUser` `{ id; display_name; role; status: "active" | "disabled"; require_code: { enabled; enforced_by_role }; created_at: string; disabled_at: string | null; device_count: number }`, `AdminUserListResponse` `{ users: AdminUser[] }`, `CreateUserRequest` `{ display_name: string; student_id: string; role: "staff" | "admin" }`, `UpdateUserRequest` `{ display_name?: string; role?: "staff" | "admin" }` (at least one field), `AdminDevice` `DeviceInfo & { user_id: number; user_display_name: string }`, `AdminDeviceListResponse` `{ devices: AdminDevice[] }`, `AuditEntry` (fields of `AuditRow`, `at` as ISO), `AuditListResponse` `{ entries: AuditEntry[]; next_after_id: number | null }`, `AuditVerifyResponse` `{ ok: boolean; checked?: number; broken_at_id?: number }`, `SecurityEventListResponse` `{ events: Array<{ id; at: string; type; user_id: number | null; details: Record<string, unknown> }> }`, `SettingsResponse` `{ settings: Record<string, unknown> }`, `SetSettingRequest` `{ value: unknown }`.
  - Routes as listed in the Routes table for Task 8. `GET /api/admin/audit` takes `after_id` and `limit` (default 100, maximum 500). `GET /api/admin/security-events` takes `limit` (default 100, maximum 500). Responses never contain a student ID, a student ID hash, a key hash or a code hash.
  - `DELETE /api/client/devices/:id` returns 204, or `not_found` for a device of another account. `POST /api/client/codes` requires full rights: a device under first-day limits cannot issue one-time codes (OQ-6). `PUT /api/client/require-code` stores the flag, and `enforced_by_role` reports whether the role forces it.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/http/admin.test.ts
test("every /api/admin route refuses a staff device with forbidden", async () => {
  const adminRoutes = app.routes.filter(r => r.path.startsWith("/api/admin/") && r.method !== "ALL");
  expect(adminRoutes.length).toBeGreaterThanOrEqual(10);
  for (const r of adminRoutes) {
    const res = await call(app, r.method, r.path.replace(/:\w+/g, "1"), { key: staffKey, body: {} });
    expect(res.status).toBe(403); expect((await res.json()).error.code).toBe("forbidden");
  }
});
test("every /api/admin route refuses a missing key with account_disabled", async () => { /* same loop, no key, 401 */ });
test("creating a user never returns or logs the student ID", async () => { /* response, logLines, audit details */ });
test("admin safeguards surface as admin_minimum over HTTP", async () => { /* ... */ });
test("audit verify reports ok and then the broken row after tampering", async () => { /* ... */ });
test("setting changes are validated and audited", async () => { /* PUT enroll.window_minutes 20 => 200, -1 => invalid_request */ });

// service/test/http/client-account.test.ts
test("me returns the account and the calling device", async () => { /* ... */ });
test("a limited device cannot remove devices, change require-code, or issue a code", async () => {
  // 403 restricted_device for each of the three (OQ-6)
});
test("after 24 hours the same device has full rights", async () => { /* clock.advance(FIRST_DAY_MS) */ });
test("a device of another account is not_found on delete", async () => { /* ... */ });
test("notices appear, then clear after ack through the newest enrolled_at", async () => { /* ... */ });
test("an admin's require-code shows enforced_by_role true even when disabled", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/http/client-account.test.ts service/test/http/admin.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement.** Mount `requireDevice` on `/api/client/*` and `/api/admin/*`, then `requireAdmin` on `/api/admin/*`. `requireFullRights` guards `DELETE /api/client/devices/:id`, `PUT /api/client/require-code` and `POST /api/client/codes`. Validate every body and query with the shared schemas before calling the identity functions. Map rows to API shapes in one helper per type (`toDeviceInfo`, `toAccountInfo`, `toAdminUser`, `toAuditEntry`).

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add client and admin account API`.

### Task 9: Turn engine with walk-up turns

**Files:**
- Create: `service/src/scheduler/types.ts`, `service/src/scheduler/turns.ts`, `service/src/scheduler/walk-up.ts`
- Modify: `shared/src/api/client.ts` (status and release schemas), `service/src/context.ts` (add `turns: TurnEngine`), `service/src/http/routes/client.ts`, `service/src/main.ts`, `service/test/support/harness.ts`
- Test: `service/test/scheduler/turns.test.ts`, `service/test/http/status.test.ts`

**Interfaces:**
- Consumes: Task 1 `Db`, `Clock`. Task 4 `ctx.hooks.userDisabled`, `getUser`.
- Produces:
  - `service/src/scheduler/types.ts`:
    - `type TurnKind = "walk_up" | "booked"`
    - `type TurnEndReason = "released" | "account_disabled"` (Phase 2 extends)
    - `interface Turn { id: number; holderUserId: number; kind: TurnKind; startedAt: number; endedAt: number | null; endReason: TurnEndReason | null; lastRequestAt: number | null }`
    - `interface AdmissionContext { now: number; userId: number; current: Turn | null }` (Phase 2 adds fields)
    - `type RefusalReason = "held" | "handover" | "reserved" | "offered" | "maintenance"` (A-2. Phase 1 uses only `"held"`)
    - `type AdmissionDecision = { action: "admit" } | { action: "start"; kind: TurnKind } | { action: "refuse"; code: "machine_busy"; reason: RefusalReason; freeAt: number | null; queuePosition: number | null }`
    - `type AdmissionRule = (ctx: AdmissionContext) => AdmissionDecision | null`
    - `type Admission = { ok: true; turn: Turn; started: boolean } | { ok: false; code: "machine_busy"; reason: RefusalReason; freeAt: number | null; queuePosition: number | null; holderUserId: number | null }` (A-2. `holderUserId` is the current holder or null when nobody holds the machine)
    - `type TurnEvent = { type: "turn_started"; turn: Turn } | { type: "turn_ended"; turn: Turn } | { type: "inflight_drained"; turnId: number; at: number }` (A-1)
  - `service/src/scheduler/turns.ts`:
    - `interface TurnEngine { current(): Turn | null; admit(userId: number): Admission; isCurrent(turnId: number): boolean; release(userId: number): Turn | null; endTurn(turnId: number, reason: TurnEndReason, opts?: { abortInflight?: boolean }): Turn | null; trackInflight(turnId: number, abort: () => void): () => void; inflight(turnId: number): number; abortInflight(turnId: number): number; subscribe(listener: (e: TurnEvent) => void): () => void }`
      - `trackInflight` returns an untrack function that is safe to call more than once and after `abortInflight`.
      - `inflight(turnId)` returns how many requests are tracked for that turn (A-1).
      - `abortInflight(turnId)` calls and removes every abort tracked for that turn and returns how many it called (A-1). `endTurn(..., { abortInflight: true })` uses it.
      - `inflight_drained` is emitted once each time a turn's tracked count drops from above zero to zero, through untrack or `abortInflight`, with `at = clock.now()` (A-1).
    - `createTurnEngine(deps: { db: Db; clock: Clock; rules: AdmissionRule[]; beforeAdmit?: () => void }): TurnEngine` (loads the open turn from the database at construction, which is the restart restore). `admit()` calls `beforeAdmit` first, before reading any state and outside its transaction (A-4). An `admit()` made from inside `beforeAdmit` runs normally but does not call `beforeAdmit` again, and the outer `admit()` then reads fresh state.
  - `service/src/scheduler/walk-up.ts`: `singleHolderWalkUp: AdmissionRule` (holder is the caller: admit. Another holder: refuse with `reason: "held"`, `freeAt: null`, `queuePosition: null`. No turn: start `walk_up`).
  - `shared/src/api/client.ts` additions: `StatusResponse` `{ machine: { state: "free" | "held"; held_by_you: boolean; holder: { display_name: string } | null; turn: { kind: "walk_up" | "booked"; started_at: string } | null }; model: { name: string } }`, `ReleaseResponse` `{ released: boolean }`.
  - Routes: `GET /api/client/status`, `POST /api/client/release`. Phase 2 adds queue and booking fields to `StatusResponse`.
  - Wiring: `installTurns(ctx)` (used by `startService`, the setup command and the harness) builds the engine with `rules: [singleHolderWalkUp]` and pushes `endTurnOnDisable` onto `ctx.hooks.userDisabled`. It ends the account's open turn with `account_disabled` and `abortInflight: true`, and after the disable commits it aborts any reply still running from a turn the account released earlier (PA-21).

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/scheduler/turns.test.ts
test("S-07: a request on a free machine starts a walk-up turn", () => {
  const a = engine.admit(alice.id);
  expect(a).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up", holderUserId: alice.id } });
});
test("S-07: the holder keeps the turn with no time limit", () => {
  engine.admit(alice.id); clock.advance(8 * 3_600_000);
  expect(engine.admit(alice.id)).toMatchObject({ ok: true, started: false });
});
test("S-01: another person is refused with machine_busy and is not queued", () => {
  engine.admit(alice.id);
  expect(engine.admit(bob.id)).toEqual({ ok: false, code: "machine_busy", reason: "held", freeAt: null, queuePosition: null, holderUserId: alice.id });
  expect(db.get<{ n: number }>("SELECT count(*) AS n FROM turns")!.n).toBe(1);
});
test("S-24: each admitted request updates last_request_at", () => { /* advance, admit, check row */ });
test("release ends the caller's turn and frees the machine, and is a no-op for others", () => { /* ... */ });
test("the open turn survives a restart", () => {
  engine.admit(alice.id); const again = createTurnEngine({ db, clock, rules: [singleHolderWalkUp] });
  expect(again.current()?.holderUserId).toBe(alice.id);
});
test("rules run in order and the first decision wins", () => {
  const refuseAll: AdmissionRule = () => ({ action: "refuse", code: "machine_busy", reason: "reserved", freeAt: 123, queuePosition: 1 });
  const e = createTurnEngine({ db, clock, rules: [refuseAll, singleHolderWalkUp] });
  expect(e.admit(alice.id)).toMatchObject({ ok: false, reason: "reserved", freeAt: 123, holderUserId: null });
});
test("events fire on start and end", () => { /* subscribe, admit, release */ });
test("endTurn with abortInflight calls every tracked abort, release does not", () => { /* ... */ });
test("A-1: inflight counts tracked requests and abortInflight returns how many it aborted", () => {
  const t = engine.admit(alice.id) as Extract<Admission, { ok: true }>;
  const u1 = engine.trackInflight(t.turn.id, () => {}); engine.trackInflight(t.turn.id, () => {});
  expect(engine.inflight(t.turn.id)).toBe(2); u1(); u1(); expect(engine.inflight(t.turn.id)).toBe(1);
  expect(engine.abortInflight(t.turn.id)).toBe(1); expect(engine.inflight(t.turn.id)).toBe(0);
  expect(engine.abortInflight(t.turn.id)).toBe(0);
});
test("A-1: inflight_drained fires once when the count reaches zero, through untrack or abort", () => {
  // two tracked, untrack both => one event with at === clock.now(); track again, abortInflight => one more event
});
test("A-4: beforeAdmit runs first, outside the transaction, and its changes are seen", () => {
  // hook ends Alice's turn; engine.admit(bob.id) => ok, started, holder Bob
});
test("A-4: an admit made inside beforeAdmit does not call the hook again", () => {
  // hook calls engine.admit(alice.id) once; hook call count === 1; outer admit(bob.id) => machine_busy, reason "held"
});
test("disabling the holder ends the turn with account_disabled", () => { /* disableUser(...) */ });

// service/test/http/status.test.ts
test("status shows free, then held by you, then held by another person's name", async () => { /* S-19 */ });
test("POST /api/client/release returns released true for the holder", async () => { /* ... */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/scheduler service/test/http/status.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement.** `admit` must stay synchronous from the rule evaluation to the database insert, with no `await` in between, so two requests cannot both start a turn. It runs inside `db.transaction`, and the `turns_one_open` index is the backstop. On `admit` with an existing turn the engine updates `last_request_at`. On `start` it inserts the turn with `started_at = last_request_at = now`. The in-memory current turn is updated only after the transaction commits. `beforeAdmit` runs before the transaction opens, guarded by a depth flag so a nested `admit()` skips it. `release` calls `endTurn(id, "released")` without aborting in-flight requests. The in-flight registry is a map from turn id to a set of entries, so untrack after an abort is a no-op.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add turn engine with walk-up turns`.

### Task 10: Gateway request path

**Files:**
- Create: `shared/src/chat.ts`, `service/src/gateway/sanitize.ts`, `service/src/gateway/upstream.ts`, `service/src/gateway/chat.ts`, `service/src/gateway/models.ts`, `service/src/scheduler/refusal.ts`, `service/test/support/fake-strata.ts`
- Modify: `shared/src/index.ts`, `shared/src/openai.ts` (Phase 0's strict schemas renamed `BenchChatRequest` and `BenchChatMessage`, OQ-16), `shared/src/errors.ts` (`MACHINE_BUSY_STATUS` from V-05), `service/src/context.ts` (add `strata: StrataClient`, `upstreamSlot: UpstreamSlot`), `service/src/http/app.ts`, `service/src/main.ts`, `service/test/support/harness.ts`
- Test: `shared/test/chat.test.ts`, `service/test/gateway/sanitize.test.ts`, `service/test/gateway/upstream.test.ts`, `service/test/gateway/chat.test.ts`

**Interfaces:**
- Consumes: Task 9 `TurnEngine`, `Admission`, `RefusalReason`. Task 5 `requireDevice`, `checkClientVersion`. Task 3 settings `gateway.max_body_bytes`.
- Produces:
  - `shared/src/chat.ts`: `ChatCompletionRequest` (Zod object that strips unknown keys). Known top-level fields (PA-13): `model?`, `messages` (min 1), `stream?`, `stream_options?: { include_usage?: boolean }`, `max_tokens?`, `max_completion_tokens?`, `temperature?`, `top_p?`, `presence_penalty?`, `frequency_penalty?`, `seed?`, `stop?: string | string[]`, `tools?: Array<{ type: "function"; function: { name: string; description?: string; parameters?: Record<string, unknown> } }>`, `tool_choice?: "none" | "auto" | "required" | { type: "function"; function: { name: string } }`, `parallel_tool_calls?`, `response_format?: { type: "text" | "json_object" } | { type: "json_schema"; json_schema: Record<string, unknown> }`, `reasoning_effort?: "none" | "low" | "medium" | "high"`. `ChatMessage`: `{ role: "system" | "developer" | "user" | "assistant" | "tool"; content?: string | null | ContentPart[]; name?: string; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>; tool_call_id?: string; reasoning_content?: string }`. `ContentPart`: `{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } }`. Exports `hasRemoteImage(req: ChatCompletionRequest): boolean` (any `image_url.url` not starting with `data:`).
  - `service/src/gateway/sanitize.ts`: `buildUpstreamBody(req: ChatCompletionRequest, opts: { upstreamModel: string; maxOutputTokens: number; requestStreamUsage: boolean }): Record<string, unknown>` (copies parsed fields only, sets `model`, sets `max_tokens` to the cap when the request gives none or a value `<= 0` and otherwise to `min(value, cap)`, removes `max_completion_tokens`, always sets `stream: true` (Task 11, OQ-18), and adds `stream_options.include_usage: true` when `requestStreamUsage` is true).
  - `service/src/gateway/upstream.ts`: `interface StrataClient { chat(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> }`, `createStrataClient(opts: { baseUrl: string; apiKey: string; fetchImpl?: typeof fetch }): StrataClient` (POST `<baseUrl>/v1/chat/completions` with exactly `Authorization: Bearer <apiKey>`, `Content-Type: application/json` and `Accept`), `interface UpstreamSlot { acquire(signal: AbortSignal): Promise<() => void>; waiting(): number }`, `createUpstreamSlot(): UpstreamSlot` (FIFO, one holder, an aborted waiter leaves the line and its promise rejects).
  - `service/src/gateway/models.ts`: `GET /v1/models` returns `{ object: "list", data: [{ id: model.public_name, object: "model", created: 0, owned_by: "irl", limits: { context: model.context_tokens, output: model.max_output_tokens } }] }` (PA-14).
  - `service/src/gateway/chat.ts`: `registerChatRoute(app: Hono<AppEnv>, ctx: ServiceContext): void`, and an internal `forwardToStrata(...)` that Task 11 extends with streaming and metering.
  - `service/src/scheduler/refusal.ts` (A-2): `machineBusyBody(ctx: ServiceContext, a: Extract<Admission, { ok: false }>): { message: string; details: Record<string, unknown> }`. The Phase 1 body returns the message "The machine is in use by {display name}." when `a.holderUserId` is not null, otherwise "The machine is not available right now.", and `details: { free_at, queue_position }` (`free_at` as ISO 8601 or null). Phase 2 replaces the body and keeps the signature.
  - `service/test/support/fake-strata.ts`: `startFakeStrata(behaviour: FakeBehaviour): Promise<{ baseUrl: string; received: Array<{ headers: Record<string, string>; body: unknown }>; aborted(): number; stop(): void }>` on `Bun.serve({ port: 0, hostname: "127.0.0.1" })`. `FakeBehaviour`: `{ kind: "json"; status?: number; body: unknown } | { kind: "sse"; events: string[]; delayMs?: number } | { kind: "hang" } | { kind: "status"; status: number; body?: string }`.

Strata facts this task relies on, from `github.com/Niko1221/Strata`, `docs/DETAILS.md` (read 2026-11-29): the server listens on `http://127.0.0.1:8080` and serves `/v1/chat/completions`. Apps are pointed at `/v1` "with any API key", which OpenAI-compatible clients send as a bearer token, and the Prometheus scraper "sends it as a bearer token". `max_tokens` of `-1`, `0` or absent means no cap. Over-long requests "are refused, never cut silently", with no status stated. A key's `max_concurrent` gate queues extra requests and can answer `429` with `queue_wait_timeout`. The docs do not state the error body shape beyond an `error` object with a `code` field. The code therefore relays Strata's other 4xx responses unchanged, and treats 429 and 5xx as `model_unavailable`. A 401 or 403 means the service's own key is wrong, so it is also answered `model_unavailable` and never relayed (OQ-17).

- [x] **Step 1: Write the failing tests.**

```ts
// shared/test/chat.test.ts
test("unknown top-level and message fields are stripped", () => { /* parse({ ..., foo: 1 }) has no foo */ });
test("hasRemoteImage flags https and http links and allows data URLs", () => { /* ... */ });

// service/test/gateway/sanitize.test.ts
test.each([undefined, -1, 0])("max_tokens %p becomes the cap", v => {
  expect(buildUpstreamBody(req({ max_tokens: v }), opts).max_tokens).toBe(opts.maxOutputTokens);
});
test("max_completion_tokens is folded into max_tokens and removed", () => { /* ... */ });
test("a value above the cap is lowered and a value below is kept", () => { /* ... */ });
test("the model is always the configured upstream model", () => { /* ... */ });

// service/test/gateway/upstream.test.ts
test("the slot serves one at a time in arrival order", async () => { /* ... */ });
test("an aborted waiter leaves the line and never acquires", async () => { /* ... */ });

// service/test/gateway/chat.test.ts
test("forwards a non-streamed request as a stream and returns the assembled reply", async () => { /* fake sse; 200 (OQ-18) */ });
test("Strata receives only its own key and never the device key", async () => {
  await call(app, "POST", "/v1/chat/completions", { key: aliceKey, body: minimalChat });
  const h = fake.received[0]!.headers;
  expect(h["authorization"]).toBe(`Bearer ${TEST_STRATA_KEY}`);
  expect(JSON.stringify(h)).not.toContain(aliceKey);
  expect(Object.keys(h).filter(k => k.startsWith("x-irl"))).toEqual([]);
});
test("another person's request returns machine_busy with null free_at and queue_position", async () => {
  const res = await call(app, "POST", "/v1/chat/completions", { key: bobKey, body: minimalChat });
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect((await res.json()).error).toMatchObject({ code: "machine_busy", details: { free_at: null, queue_position: null } });
  expect(fake.received.length).toBe(1);
});
test("a remote image link returns invalid_request and never reaches Strata", async () => { /* ... */ });
test("a body over gateway.max_body_bytes returns request_too_large", async () => { /* set the setting low */ });
test("malformed JSON returns invalid_request", async () => { /* ... */ });
test("Strata down, 503 or 429 returns model_unavailable", async () => { /* stopped fake, status 503, status 429 */ });
test("a Strata 401 or 403 means the service's key is wrong: model_unavailable, body not relayed, logged without the key", async () => { /* ... */ });
test("the key is checked again after a slow body, right before admission", async () => { /* a disable while the body is in transit => account_disabled, no turn (OQ-10) */ });
test("a Strata 400 is relayed with its status and body", async () => { /* ... */ });
test("a waiting request whose client disconnects never reaches Strata", async () => {
  // first request holds the slot (hang); second from the same holder waits; abort its signal; release first
  // fake.received.length === 1
});
test("a waiting request whose turn ended receives turn_ended", async () => {
  // first request holds the slot; second waits; POST /api/client/release; first finishes; second => turn_ended
});
test("A-3: a waiting request is served under the new turn when its sender holds the machine again", async () => {
  // first request holds the slot (turn 1); second from the same person waits; release; a third request from the
  // same person starts turn 2 and waits; first finishes; second is served, tracked and recorded with turn_id 2
});
test("A-2: the machine_busy body comes from machineBusyBody", async () => {
  // message "The machine is in use by Person A." and details { free_at: null, queue_position: null }
});
test("GET /v1/models returns one stable name with limits and requires a key", async () => { /* ... */ });
test("Strata's other paths are not served", async () => {
  for (const p of ["/v1/load", "/v1/unload", "/metrics", "/health", "/slots", "/status"]) expect((await call(app, "GET", p, { key: aliceKey })).status).toBe(404);
});
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test shared/test/chat.test.ts service/test/gateway`. Expected: FAIL.

- [x] **Step 3: Implement the handler in this order:** `checkClientVersion`, `requireDevice` (both mounted on `/v1/*` by `createApp`), body limit (`hono/body-limit` with `gateway.max_body_bytes`, read per request), JSON parse, `ChatCompletionRequest.safeParse` (issues returned as `details.issues: [{ path, code }]` only), remote image check, the device key checked again, which also reads the account again (`account_disabled` when it is no longer active), then, with no `await` in between, `ctx.turns.admit(user.id)` (OQ-10) (a refusal is answered with `machineBusyBody`, A-2), `ctx.upstreamSlot.acquire(c.req.raw.signal)`, then the A-3 check: `const held = ctx.turns.current()` and `held?.holderUserId === user.id`, else `turn_ended`. Track with `ctx.turns.trackInflight(held.id, abortUpstream)` and record the request under `held.id`, which may differ from the turn returned by `admit`. Then `ctx.strata.chat(...)` with an `AbortController` linked to the request signal. Strata 401 and 403 mean the service's own key is wrong: they are answered `model_unavailable`, never relayed, and logged with the status only. For a plain reply, release the slot and untrack after the reply has been read and assembled (Task 11). For a streamed reply, the slot and the in-flight registration pass to the response stream and are released when it ends, errors or is cancelled (Task 11), never when the handler returns. The `turn_ended` message is "Your turn ended before this request started." The `model_unavailable` message is "The model is not available right now." If V-05 has a result, set `MACHINE_BUSY_STATUS` to it. Otherwise keep 409 and flag it in the task report.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add gateway request path to Strata`.

### Task 11: Streaming, metering and request records

**Files:**
- Create: `service/src/gateway/meter.ts`, `service/src/gateway/assemble.ts`, `service/src/records/requests.ts`
- Modify: `service/src/gateway/chat.ts`, `service/src/gateway/sanitize.ts`, `service/src/gateway/upstream.ts`, `service/src/settings.ts` (`gateway.first_byte_timeout_seconds`), `service/test/support/fake-strata.ts`
- Test: `service/test/gateway/meter.test.ts`, `service/test/gateway/assemble.test.ts`, `service/test/gateway/streaming.test.ts`, `service/test/records/requests.test.ts`, `service/test/privacy/no-content.test.ts`

**Interfaces:**
- Consumes: Task 10 `forwardToStrata`, `startFakeStrata`. Task 3 settings `gateway.stall_timeout_seconds` and `gateway.first_byte_timeout_seconds`. Task 1 `Clock`.
- Produces:
  - `service/src/gateway/meter.ts`: `interface MeterResult { firstTokenAt: number | null; promptTokens: number | null; completionTokens: number | null }`, `interface SseMeter { push(chunk: Uint8Array, at: number): void; result(): MeterResult; failed(): boolean }`, `createSseMeter(onEvent?: (event: object) => void): SseMeter`, `meterJsonBody(body: unknown): { promptTokens: number | null; completionTokens: number | null }`, `MAX_SSE_LINE_BYTES = 1_048_576`.
  - `service/src/records/requests.ts`: `type RequestOutcome = "ok" | "error" | "cancelled" | "refused"`, `type RecordErrorCode = ErrorCode | "stalled" | "client_disconnected" | "upstream_rejected"`, `interface RequestRecord { userId: number; turnId: number | null; startedAt: number; durationMs: number; busyMs: number; ttftMs: number | null; promptTokens: number | null; completionTokens: number | null; stream: boolean; outcome: RequestOutcome; errorCode: RecordErrorCode | null; httpStatus: number; clientVersion: string | null }`, `recordRequest(ctx: ServiceContext, r: RequestRecord): void` (inserts the row and upserts `daily_totals` in one transaction), `localDay(epochMs: number, timeZone: string): string`. `busyMs` is not a column. It feeds `daily_totals.busy_ms` (OQ-17).
  - `service/src/gateway/assemble.ts`: `createCompletionAssembler()`, which builds the standard non-streamed chat completion (content, `reasoning_content`, tool calls, `finish_reason` and `usage`) from Strata's parsed stream events, in memory and for one response only. A tool call that the output cap cut off is dropped, as Strata's own plain replies do (OQ-18). `createSseMeter` takes an optional per-event callback that feeds the assembler, and reports whether Strata sent an error inside the stream.

Strata facts this task relies on (`docs/DETAILS.md`, read 2026-11-29): with `"stream": true` output "arrives as it is made". While the model reads a long prompt "the stream sends keep-alives", format not stated. "Closing the connection or pressing stop in your app stops the model." Non-streamed replies carry a top-level `timings` object whose fields are not listed. The docs do not state whether a `usage` object appears on streamed or plain replies, or whether a `[DONE]` line ends the stream. V-03 settles the counts on the workstation. The code depends on none of these unstated details: it passes a streamed client's bytes through unchanged, builds a plain client's reply from the `data: <json>` events, treats an event with an `error` field, an `event: error` line or an `error:` line as an error inside the stream (OQ-18), ignores every other line, reads `usage.prompt_tokens` and `usage.completion_tokens` from any event or body that carries them, and stores `NULL` otherwise.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/gateway/meter.test.ts
test("reads usage from any data event and the first token time from the first non-empty delta", () => {
  const m = createSseMeter();
  m.push(enc(": keep-alive\n\n"), 10);
  m.push(enc('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'), 20);
  m.push(enc('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n'), 30);
  expect(m.result()).toEqual({ firstTokenAt: 20, promptTokens: 12, completionTokens: 3 });
});
test("handles events split across chunks, CRLF line endings and split UTF-8", () => { /* ... */ });
test("no usage anywhere gives null counts", () => { /* ... */ });
test("an over-long line is dropped without unbounded buffering", () => { /* 2 MiB with no newline, then a valid usage event still counts */ });
test("tool_calls and reasoning_content deltas count as the first token", () => { /* ... */ });

// service/test/gateway/streaming.test.ts
test("streams bytes through unchanged and in order", async () => { /* concatenated client bytes === fake events joined */ });
test("a client disconnect aborts the upstream request", async () => { /* abort mid-stream; fake.aborted() === 1; outcome cancelled, error_code client_disconnected */ });
test("no first byte within 180 s returns model_unavailable", async () => { /* hang; clock.advance(180_000) */ });
test("60 s of silence mid-stream errors the client stream instead of ending it normally", async () => {
  // reader.read() rejects after clock.advance(60_000); outcome error, error_code stalled
});
test("a plain request goes upstream as a stream and is answered with the assembled reply", async () => { /* OQ-18 */ });
test("an in-stream error gives a plain client model_unavailable and is relayed byte for byte to a streamed client", async () => {
  // both recorded as outcome error; Strata's error message reaches neither the database nor the logs
});
test("busy_ms counts machine time from dispatch, never the wait for the slot", async () => { /* OQ-17 */ });
test("request_stream_usage adds include_usage upstream", async () => { /* fake.received[0].body.stream_options */ });
test("the slot and the in-flight registration last until a streamed reply ends", async () => {
  // fake SSE with delays; after the handler has returned its Response and before the last event:
  // ctx.turns.inflight(turnId) === 1 and a second request still waits on the slot;
  // after the stream ends: inflight === 0, one inflight_drained event, and the second request proceeds
});
test("an aborted stream releases the slot and the registration", async () => { /* abortInflight(turnId) mid-stream => inflight 0, slot free */ });

// service/test/records/requests.test.ts
test("one row per model request, including refusals, with daily totals in the lab's local day", () => {
  // 2026-12-02T03:30Z is 2026-12-01 in America/Chicago
});

// service/test/privacy/no-content.test.ts  (D-07)
const MARKER = "MARKER-d07-9c1e";
test("prompt and reply text never reach the database, its WAL or the logs", async () => {
  // fake SSE replies with MARKER in content; request with MARKER in a user message, a tool result and a tool argument
  // plus one non-streamed request, one malformed request with MARKER, and one where Strata returns 400 echoing MARKER
  db.checkpoint();
  for (const f of [dbPath, `${dbPath}-wal`]) if (existsSync(f)) expect(readFileSync(f).includes(Buffer.from(MARKER))).toBe(false);
  expect(logLines.join("\n")).not.toContain(MARKER);
  for (const t of db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'"))
    expect(JSON.stringify(db.all(`SELECT * FROM "${t.name}"`))).not.toContain(MARKER);
});
test("the requests table has no column that could hold content", () => {
  const cols = db.all<{ name: string }>("PRAGMA table_info(requests)").map(c => c.name).sort();
  expect(cols).toEqual(["client_version", "completion_tokens", "duration_ms", "error_code", "http_status", "id", "outcome", "prompt_tokens", "started_at", "stream", "ttft_ms", "turn_id", "user_id"]);
});
test("a client version carrying text outside the pattern is not stored", async () => { /* header "MARKER-d07-9c1e please" => client_version NULL */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/gateway service/test/records/requests.test.ts service/test/privacy`. Expected: FAIL.

- [x] **Step 3: Implement.** Every upstream request is streamed (OQ-18). The first-byte timer (`gateway.first_byte_timeout_seconds`) runs from dispatch until Strata's first body chunk, and headers alone do not end it. From then on every chunk restarts the stall timer (`gateway.stall_timeout_seconds`). Both run on `ctx.clock` and are read per request. The Strata client passes `timeout: false` to `fetch`, because Bun's own idle timeout of 5 minutes would otherwise override the stall timer. For a streamed client, the response body is a `ReadableStream` that reads the upstream body, calls `meter.push(chunk, clock.now())` and enqueues the same bytes. For a plain client, the gateway reads the stream to its end, feeds each event to the assembler, and returns the assembled completion as JSON. An error that Strata reports inside its stream is answered `model_unavailable` to a plain client, and a streamed client receives the stream unchanged. Both are recorded as `outcome: "error"` with `error_code: "model_unavailable"`, and only that flag is kept, never the message. A streamed client's response headers are `Content-Type` from Strata and `Cache-Control: no-cache`, nothing else. An assembled plain reply has `Content-Type: application/json` only. On a stall the gateway aborts upstream. A streamed client's stream is failed with `controller.error(...)` so the client sees a failed stream (PA-15), and a plain client is answered `model_unavailable`. The stream's end, error and `cancel` paths each release the upstream slot and call the untrack function from `trackInflight`, exactly once, so `inflight_drained` marks the moment the reply finished (A-1). The meter keeps only the current partial line and the three numbers. It never stores parsed text. `ttft_ms` is measured from the upstream dispatch (PA-16). `recordRequest` runs in `finally` for every request that passed authentication and validation. Refused requests have `outcome: "refused"`, `turn_id` NULL, and increment `refused_count` only. Upstream 4xx other than 401, 403 and 429 is relayed and recorded as `error_code: "upstream_rejected"` with its status. `duration_ms` is the whole time from arrival. `busy_ms` in `daily_totals` adds only the time from the dispatch to Strata until the reply ends, and nothing for a request that never reached Strata (OQ-17). A request whose turn ended while it waited is recorded as `refused` with `turn_ended`. A reply that the service cuts off is answered `turn_ended` for an active account (`account_disabled` for a disabled one) and recorded as `cancelled`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4. The reviewer's mutation check includes writing a message field into `requests` and confirming `no-content.test.ts` fails.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): stream replies through and record counts and timings only`.

### Task 12: Retention and own usage records

**Files:**
- Create: `service/src/records/retention.ts`
- Modify: `service/src/records/requests.ts` (`usageForUser`), `shared/src/api/client.ts` (`UsageResponse`), `service/src/http/routes/client.ts`, `service/src/main.ts`
- Test: `service/test/records/retention.test.ts`, `service/test/http/usage.test.ts`

**Interfaces:**
- Consumes: Task 3 `pruneAudit`, settings `retention.*`. Tasks 4, 5, 9, 11 tables.
- Produces:
  - `service/src/records/retention.ts`: `interface RetentionReport { requests: number; dailyTotals: number; turns: number; securityEvents: number; audit: number; expiredDevices: number; codes: number; namesRemoved: number }`, `runRetention(ctx: ServiceContext): RetentionReport`, `scheduleRetention(ctx: ServiceContext): () => void` (runs once at startup, then every 24 hours on `ctx.clock`, PA-17, and returns a cancel function).
  - `service/src/records/requests.ts`: `usageForUser(db: Db, userId: number, opts: { limit: number }): { daily: DailyRow[]; turns: Turn[]; requests: RequestRow[] }`.
  - `shared/src/api/client.ts`: `UsageResponse` `{ account: AccountInfo & { created_at: string }; devices: DeviceInfo[]; daily: Array<{ day: string; request_count: number; refused_count: number; error_count: number; prompt_tokens: number; completion_tokens: number; busy_ms: number }>; turns: Array<{ kind: string; started_at: string; ended_at: string | null; end_reason: string | null }>; requests: Array<{ started_at: string; duration_ms: number; ttft_ms: number | null; prompt_tokens: number | null; completion_tokens: number | null; stream: boolean; outcome: string; error_code: string | null; client_version: string | null }> }`.
  - Route: `GET /api/client/usage` (newest 1000 request rows, PA-18). It returns only the caller's own records (section 12.3). Section 11.4 says `/records` also shows the profile file, which Phase 3 adds to `UsageResponse` with the profiles table.
  - `account` also carries `student_id_stored: boolean`. No API returns the hash itself (section 11.2, OQ-3 resolved).
  - The retention job logs one line, `{ event: "retention.ran", ...RetentionReport }`.

- [x] **Step 1: Write the failing tests.**

```ts
// service/test/records/retention.test.ts
test("deletes request rows after 90 days and keeps daily totals until one year", () => { /* ... */ });
test("deletes ended turns after one year and never the open turn", () => { /* ... */ });
test("deletes security events after 30 days", () => { /* ... */ });
test("prunes the audit log after two years with a verifiable checkpoint", () => { /* verifyAuditChain ok */ });
test("deletes devices unused for 180 days and expired or used codes", () => { /* ... */ });
test("replaces a disabled account's name one year after disabling", () => {
  // display_name becomes "Removed account", name_removed_at set (PA-11)
});
test("scheduleRetention runs at start and every 24 hours on the fake clock", () => { /* ... */ });

// service/test/http/usage.test.ts
test("a person sees only their own records", async () => { /* bob's rows absent from alice's response */ });
test("usage never contains the student ID, a key or code hash, or another account's data", async () => { /* ... */ });
test("usage says that a student ID hash is stored and never returns it", async () => { /* account.student_id_stored is true; no field in the body equals users.student_id_hash */ });
```

- [x] **Step 2: Run the tests to verify they fail.** Run: `bun test service/test/records/retention.test.ts service/test/http/usage.test.ts`. Expected: FAIL.

- [x] **Step 3: Implement.** Each deletion is one statement with a cutoff computed from `ctx.clock.now()` and the matching `retention.*` setting. Codes are deleted once used or past `expires_at`. `startService` calls `scheduleRetention(ctx)` and cancels it in `stop()`.

- [x] **Step 4: Run the tests to verify they pass.** Same command, then typecheck. Expected: PASS.

- [x] **Step 5: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 6: Verify and commit.** Commit: `feat(service): add retention job and own usage records`.

### Task 13: End-to-end test and workstation acceptance

**Files:**
- Create: `service/test/e2e/phase1.test.ts`, `docs/runbooks/phase-1-acceptance.md`
- Modify: `service/config.example.json` (final keys), `service/src/main.ts` (startup log line)

**Interfaces:**
- Consumes: everything above. `startService`, `runSetup`, `startFakeStrata`.
- Produces: the Phase 1 result from section 19, "the owner can enroll a device and use the model through the service", shown offline by the test and on the workstation by the runbook.

- [x] **Step 1: Write the failing end-to-end test.** It writes a temporary config pointing at a fake Strata, runs `runSetup(["init", ...])` and `runSetup(["create-admin", ...])` with an injected elevation check and the student ID `0000000`, calls `startService(configPath)` (real `Bun.serve` on loopback, port 0 through a config override), and then over real HTTP: enrolls with the printed code, reads `/v1/models`, streams one chat completion and reads it to the end, reads `/api/client/status` (held by you), releases, and reads `/api/client/usage` (one request row with the fake's token counts). It also asserts that the listening address is `127.0.0.1`, that the audit chain verifies, and that the startup log line contains the port and no secret. It stops the service and confirms the port is closed.

- [x] **Step 2: Run it to verify it fails.** Run: `bun test service/test/e2e/phase1.test.ts`. Expected: FAIL until the startup log line and any wiring gaps are fixed.

- [x] **Step 3: Close the wiring gaps the test finds** in `service/src/main.ts`. The startup log line is `{ event: "service.started", host, port, version }`.

- [x] **Step 4: Run it to verify it passes.** Same command, then the full suite and typecheck. Expected: PASS.

- [x] **Step 5: Write `docs/runbooks/phase-1-acceptance.md`.** Formal register, placeholders only. Sections: prerequisites (the Phase 0 toolkit built and the workstation session done, Strata running from its terminal installation per V-02 with an API key configured and the desktop application's server off, Bun installed at the pinned version), configuration (copy `service/config.example.json` to `<data-dir>/service.config.json` and fill in the model values recorded at the workstation session), setup (`bun run setup init` and `bun run setup create-admin` from an elevated terminal), the roster import when the owner has a roster (the file kept outside the repository, `--dry-run` first, the student ID column saved as text so leading zeros survive, then `issue-code --user <id>` for each imported admin when that person is ready to enroll), starting the service by hand (`bun run start -- --config <path>`, since Windows service wrappers are Phase 5), enrollment with `Invoke-RestMethod`, the student ID typed into the password field of a `Get-Credential` dialog so that it stays out of shell history and the clipboard, a chat request with the device key as the bearer token, an optional check with a stock OpenCode configured with the service as an OpenAI-compatible provider and the device key as its API key, confirming the Strata key header (the gateway sends `Authorization: Bearer`, so Strata must accept it, else stop and report), and a repeat of the V-15 marker search with all traffic through the gateway. The plain-aborted markers of `bench markers` cannot run through the gateway, because the command decides when to abort by polling Strata's `/v1/telemetry`, which the gateway does not pass through. The runbook marks those indices as expected failures and explains why. This is a known gap that the owner accepted, with no bench change (OQ-20). Each step states its expected result.

- [x] **Step 6: Review.** WORKFLOW.md worker steps 3 and 4.

- [x] **Step 7: Verify and commit.** Full suite, whole diff, `git status`, and a check that the runbook contains no real paths, hostnames, addresses or student IDs. Commit: `test(service): add Phase 1 end-to-end test and acceptance runbook`.

- [x] **Step 8: Owner acceptance.** The owner runs the runbook on the workstation. Any failure becomes a follow-up task. Phase 1 is complete when every runbook step passes. *Passed on 2026-12-11. The owner delegated the run. The roster import (Part 6) and the optional OpenCode check (Step 19) were not run.*

## Owner Decisions Recorded

**OQ-3. Who can see the stored student ID hash. Resolved.** Section 11.2 holds: no one sees the hash, and no API returns it. `/records` reports only that a keyed hash of the person's student ID is stored. Section 11.4 of the architecture was corrected to say the same. The full student ID is never returned.

OQ-4 to OQ-20 record the decisions made during the build, numbered 1 to 17 in `docs/plans/phase-1-progress.md`, in the same order. Each overrides the original plan text, and the plan text above has been corrected to match. All are resolved except OQ-17, which the orchestrator decided where the plan is silent and which awaits the owner's confirmation. In OQ-5, the bounds other than the retention floors and the stall timeout's maximum also await the owner's confirmation.

**OQ-4. Error codes (Task 2). Resolved.** The plan's 15 `ERROR_CODES` replace Phase 0's five-code enum. `ErrorEnvelope` remains as an alias of `ErrorBody`. The Phase 0 test checks that the five codes of section 7.2 are contained in the list.

**OQ-5. Setting bounds and retention floors (Task 3). Resolved.** Every numeric setting has explicit bounds, listed in Task 3. `retention.audit_days` is at least 730 and `retention.security_events_days` at least 30, the periods of section 11.2, so an admin can lengthen them but never shorten them. `gateway.stall_timeout_seconds` is at most 3600, because Bun's timers overflow above about 24.8 days. The other bounds were chosen by the workers and await the owner's confirmation (`docs/plans/phase-1-progress.md`, open items).

**OQ-6. First-day limits and one-time codes (Task 8). Resolved.** A device under first-day limits cannot issue one-time codes. `POST /api/client/codes` requires full rights. This reverses the original Task 8 text and its test.

**OQ-7. Admin devices (Task 5). Resolved.** `requireAdmin` accepts only a device of an admin account that was enrolled with a one-time code (`enrolled_with_code`).

**OQ-8. Promotion to admin (Task 5). Resolved.** Promoting an account from staff to admin deletes its devices and unused one-time codes in the same transaction. The person enrolls again with a code from setup or from another admin.

**OQ-9. Identifiers (Task 5). Resolved.** `devices` and `enrollment_codes` use `INTEGER PRIMARY KEY AUTOINCREMENT` in migration `0001`, so an identifier is never reused.

**OQ-10. Body before key (Task 5). Resolved.** On `/api/client/*` and `/api/admin/*` the whole body is read, behind the 64 KiB limit, before the device key is checked. On `/v1/*` the key is checked again after the body has been parsed, and the account is read again immediately before `ctx.turns.admit`, with no `await` in between (Task 10).

**OQ-11. Enrollment limits (Task 6). Resolved.** Every enrollment attempt that reaches the account lookup, successful or not, counts toward the per-ID and service-wide limits. This amends PA-05. The build applies the decision so that an attempt refused by a limit does not count. That rule is the build's reading of the decision and awaits the owner's confirmation. The setting names `enroll.id_max_failures` and `enroll.service_max_failures` are unchanged.

**OQ-12. Lockout events (Task 6). Resolved.** `enroll_rate_limited` is recorded once per limited period for each scope. Migration `0001` has indexes on `security_events (type, at)` and `audit_log (action, at)`.

**OQ-13. Audit details of an enrollment (Task 6). Resolved.** `device.enrolled` records `device_id`, `platform` and `with_code`, with no device name.

**OQ-14. Strata key (Task 7). Resolved.** Strata reads its API key from `STRATA_API_KEY`, which its start script fills from a key file. `init` tells the owner to copy the key into that file and to restart the scheduled task "IRL Strata". No reboot is needed. *Amended on 2026-12-11:* Basalt reads the key from the file named by `--api-key-file`, and `init` says so.

**OQ-15. Elevation check (Task 7). Resolved.** On Windows the setup command runs `%SystemRoot%\System32\whoami.exe /groups` and requires the High Mandatory Level SID `S-1-16-12288`. This replaces `net session`, which needs the Server service.

**OQ-16. Chat schema names (Task 10). Resolved.** Phase 0's strict schemas in `shared/src/openai.ts` are renamed `BenchChatRequest` and `BenchChatMessage`. The gateway's `ChatCompletionRequest` and `ChatMessage` in `shared/src/chat.ts` keep the plan's names.

**OQ-17. Request records (Task 11). Decided by the orchestrator where the plan is silent. Proposed.** `busy_ms` in `daily_totals` adds only the time from the dispatch to Strata until the reply ends, and nothing for a request that never reached Strata. `duration_ms` in `requests` is the whole time from arrival. A request whose turn ended while it waited is recorded as `refused` with `turn_ended`. Strata 401 and 403 become `model_unavailable`. A reply that the service cuts off is answered `turn_ended` for an active account and recorded as `cancelled`.

**OQ-18. Always stream upstream (Task 11). Resolved.** The gateway always sends `stream: true` to Strata. For a client that asked for a plain reply, it assembles the standard chat completion JSON in memory. This reverses the earlier choice to send plain requests to Strata as plain requests. An event that carries an error inside Strata's stream is answered `model_unavailable` (503) to a plain client and recorded as an error for every client. Only that flag is kept, never the message. The assembled plain reply drops tool calls that the output cap cut off, as Strata does. `gateway.stall_timeout_seconds` defaults to 60 (amending PA-06) and bounds the silence once Strata has sent its first byte. A new setting, `gateway.first_byte_timeout_seconds` (default 180), bounds the wait for the first byte, so a model load after an engine crash still succeeds. A hang is therefore detected within 60 seconds once a reply has started, and within 180 seconds before it starts. *Amended on 2026-12-11:* the default of `gateway.first_byte_timeout_seconds` is 300, because Basalt took about 222 seconds to load the model again (F-1 of the Phase 1 acceptance run).

**OQ-19. Reload after an engine crash. Resolved.** Deferred to Phase 5, with the watchdog and the detailed health check (Gaps, item 8). Reviewers do not report its absence. *Built since,* as Gaps, item 8 states.

**OQ-20. V-15 through the gateway (Task 13). Resolved.** The plain-aborted markers cannot run through the gateway, because `bench markers` polls Strata's `/v1/telemetry`, which the gateway does not pass through. The owner accepted this as a known gap. The runbook marks those indices as expected failures and explains why. The bench is not changed.

## Plan Assumptions

Each item is a decision where the spec is silent. The owner accepted them as Proposed defaults under D-46, except where a row says that a point still awaits confirmation.

| ID | Assumption |
|---|---|
| PA-01 | API errors outside the gateway use the section 7.2 envelope, with the ten extra codes in the Error codes table (OQ-4). An unknown, expired or missing device key returns `account_disabled`. |
| PA-02 | The service listens on `127.0.0.1:8787` by default. |
| PA-03 | The stable public model name is `irl`. |
| PA-04 | `/healthz` reports the service process and its database only. See Gaps, item 1. |
| PA-05 | Amended by OQ-11: every attempt that reaches the account lookup counts, successful or not. As built, an attempt refused by a limit does not count, which awaits the owner's confirmation. Enrollment rate limits count attempts in a sliding 15-minute window: 5 per submitted student ID (`enroll.id_max_failures`) and 50 across the service. The per-ID count applies whether or not the ID belongs to an account, so the limit itself reveals nothing. It is kept in memory, keyed by the keyed hash of the submitted ID, and resets when the service restarts. The service-wide count is read from `security_events` (failures) and from the `device.enrolled` audit entries (successes), and survives a restart. This is how the plan reads "limited for each account" in section 5.6. |
| PA-06 | Amended by OQ-18. The first-byte timeout is 180 seconds from the dispatch to Strata, and the stall timeout is 60 seconds without an upstream byte once the first byte has arrived, for streamed and plain replies alike. Amended on 2026-12-11: the first-byte timeout is 300 seconds (F-1 of the Phase 1 acceptance run). Amended by PA-451. |
| PA-07 | Chat request bodies are limited to 16 MiB and other API bodies to 64 KiB. |
| PA-08 | A student ID is 5 to 12 digits, with surrounding whitespace removed before hashing. |
| PA-09 | Device keys have the form `irld_` plus base64url of 32 random bytes, hashed with unkeyed SHA-256. |
| PA-10 | One-time codes are 8 Crockford base32 characters shown as `XXXX-XXXX`, hashed with SHA-256. |
| PA-11 | A disabled account cannot be re-enabled. One year after disabling, its name becomes "Removed account" and the row stays so records keep their references. |
| PA-12 | The client sends its version in `X-IRL-Client-Version`. `client.min_version` defaults to unset. |
| PA-13 | The chat request allowlist is the field list in Task 10. Unknown fields are dropped. Unknown content part types are refused. Phase 3 widens the list if the client tests show a need. |
| PA-14 | `/v1/models` publishes limits as `limits: { context, output }`. Response chunks keep Strata's own `model` value, because rewriting them would mean re-serializing each chunk. |
| PA-15 | A stream that stalls after it has started is failed, not ended normally, so the client does not take a truncated reply as complete. Amended by PA-449 and PA-457. |
| PA-16 | Time to first token is measured from the upstream dispatch, so it describes the machine and excludes time waiting for the slot. |
| PA-17 | The "nightly" retention job runs at startup and then every 24 hours. |
| PA-18 | `GET /api/client/usage` returns the newest 1000 request rows with all daily totals and turns. |
| PA-19 | A self-service device removal and a change to one's own code setting are also written to the audit log, alongside the admin actions and enrollments that section 8.4 requires. |
| PA-20 | Every model request that passes authentication and validation gets a request row, including refusals (`outcome: "refused"`). Phase 2's queue-wait statistics can use them. |
| PA-21 | When a holder releases a turn, their reply in progress continues to its end. Disabling an account aborts its replies at once. The 60-second cap of S-13 arrives in Phase 2. |
| PA-56 | The roster file is UTF-8 CSV with the header `display_name,student_id,role`, one person per line, commas as separators, optional double quotes around a field (with `""` for a literal quote, and no line breaks inside a field), an optional byte order mark, LF or CRLF line endings, and blank lines ignored. The role is `staff` or `admin`, case-insensitive. At most 1 MiB and 1000 rows. |
| PA-57 | The roster import is all or nothing: any rejected row (bad header, wrong field count, bad quoting, empty or over-long name, malformed student ID, unknown role, or a student ID repeated in the file) writes nothing and exits 1, and the report gives line numbers and reasons only. A row whose student ID already belongs to an active account is counted as already present and left unchanged, so re-running the same file creates nothing new. Name and role changes go through the admin API. The import issues no one-time codes, because a code expires after 10 minutes. It lists each new admin account's id for `issue-code`. It refuses a file inside the repository working tree. Each created account is audited as `user.created`, followed by one `setup.roster_imported` entry with counts only. Amended by PA-438. |
| PA-58 | Every failed enrollment returns the same `enrollment_failed` body: unknown ID, disabled account, wrong code and missing code alike. The separate `code_required` error does not exist. The client always offers the optional code field, as the section 5.2 sequence diagram shows ("a code if one is required"). A supplied code must be valid even on an account that does not require one. |

## Gaps and Contradictions in the Architecture

1. **`/healthz` and the watchdog.** Section 8.2 says `/healthz` reports "up or down, with no details". Section 13.1 says the watchdog reads the service's health endpoint to decide when to restart Strata, which needs Strata's state. Phase 1 implements the service-only reading. The owner decides before Phase 5 whether `/healthz` includes Strata or a second endpoint is added. *Resolved in Phase 5:* `/healthz` is unchanged, and the detailed check is `/health/detail` on a loopback port of its own (`listen.health_port`, 8788 by default).
2. **V-14 cannot run in Phase 0.** Section 16 lists V-14 (kill the service mid-reply, restart mid-booking) among the tests that gate the build, but it needs the service and bookings, which exist only after Phase 2. *Resolved:* V-14 was split into two parts, and both passed on 2026-12-11, in the Phase 1 and Phase 2 acceptance runs.
3. **New-device notices have no table.** Section 5.6 requires notices that wait for a device that is offline. Section 8.4 has no table for them. This plan derives them from `devices` with a `notices_seen_at` column.
4. **Per-account limits for unknown IDs.** Section 5.6 limits attempts "for each account", but an attempt with an unknown ID has no account, and a limit that applied only to real accounts would reveal which IDs exist. PA-05 limits each submitted ID instead.
5. **Who sees the student ID hash (OQ-3).** Resolved. No API returns it, and section 11.4 was corrected to match section 11.2.
6. **Unstated values.** The spec gives no stall timeout, body size limit, rate-limit numbers, key or code formats, student ID format, or error codes outside the gateway. PA-01 to PA-10 fill them.
7. **Daily totals by project.** Section 11.2 keeps request records by project. Projects arrive in Phase 3, and adding a project column to the `daily_totals` primary key then requires rebuilding that table in a migration. *Resolved in a later phase:* the totals by project have a table of their own, `daily_project_totals`, so `daily_totals` was not rebuilt.
8. **Reload after an engine crash.** Sections 13.1 and 13.3 now say that when Strata's model list is empty, the service starts the reload itself and answers `model_unavailable` until the model is loaded, and that the watchdog allows one model load before it restarts Strata. Both were added after this plan was written. The owner deferred them to Phase 5, with the watchdog and the detailed health check in item 1. Phase 1 still works after an engine crash: the next chat request makes Strata load the model again, which takes about 150 seconds, and the 180-second first-byte timeout (PA-06, as amended by OQ-18) covers it. The person waits for a slow first reply and sees no loading message. *Resolved:* since 2026-12-11 the service itself sends a minimal request that makes Basalt reload (F-1 of `docs/results/phase-2-acceptance.md`), and Phase 5 added the watchdog.

## Self-Review

1. **Spec coverage.** Section 5: accounts (Task 4), enrollment (6), codes (4, 8), admin accounts and setup (7), device keys (5), notices and first-day limits (5, 6, 8), departures and lockouts (4, 7). Profile files are Phase 3. Section 7.2: two endpoints (10), stable name and limits (10), known fields, output cap, size limit, remote images (10), streaming, disconnect, stall (11), records without text (11), error codes (2, 10). Section 8: modules map to `identity/`, `scheduler/`, `gateway/`, `records/`. Telemetry is Phase 4. API groups `/v1`, `/api/client`, `/api/device`, `/api/admin`, `/healthz` (2, 5, 8). Data model (1). Storage in WAL (1). Configuration and secrets (1, 4, 7). Section 11: stored and never stored (11 and the privacy test), retention (12). Backups and disk encryption are Phase 5 or decided. Section 12: each threat that touches Phase 1 code has a test (enrollment guessing in 6, role checks in 8, scoping in 8 and 12, crafted requests in 10, image links in 10, database theft in 4, 5 and 11). Section 4: as tabulated under Phase 1 Scope.
2. **Step scan.** Every code step names its file, signature and pinned values. Bodies appear only for the enrollment order, the audit hash input, the roster parsing rules and the meter's parsing rules, which the signatures do not determine. Task 1 Step 1 stops on a scaffold mismatch, and the owner decides. Task 10 uses the V-05 result when Phase 0 has one, and otherwise keeps 409 and flags it, so it does not wait.
3. **Type consistency.** `ServiceContext` grows in Tasks 2, 3, 4, 6, 9 and 10 as each Interfaces block states. `AuditActor`, `AuditAction`, `UserRow`, `DeviceRow`, `Turn`, `RefusalReason`, `Admission`, `TurnEvent`, `TurnEngine`, `EnrollmentLimiter`, `RosterRow`, `RosterReport` and `RequestRecord` are each defined once and used by those names. The A-1 to A-4 names match the Phase 2 plan exactly: `inflight`, `abortInflight`, `inflight_drained` with `turnId` and `at`, `RefusalReason` with its five values, `reason` on the refusal decision and the refused `Admission`, `holderUserId: number | null`, `machineBusyBody` in `service/src/scheduler/refusal.ts`, the `current()?.holderUserId === user.id` check, and `beforeAdmit?: () => void`. The setting is `enroll.id_max_failures` everywhere, and no `code_required` code remains.
4. **Review Focus.** All five items have tests in their owning tasks (2, 6, 10, 11). Item 4 now covers the missing code and the equal rate-limit count.
5. **Proportion.** The plan carries signatures, schemas, test names and assertions. Function bodies are left to the implementer.
6. **Assumptions.** PA-01 to PA-21 and PA-56 to PA-58 are listed in the Plan Assumptions table, and each is cited where it applies. PA-22 to PA-55 belong to the Phase 2 plan.
