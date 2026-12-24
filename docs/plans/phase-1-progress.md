# Phase 1: Progress and Handoff

- **Status:** Phase 1's build is complete. All 13 code tasks and the documentation task are committed. The acceptance run on the workstation (Task 13 Step 8) passed on 2026-12-11, against Basalt, with one finding and the follow-ups listed in `docs/results/phase-1-acceptance.md`.
- **Last updated:** 2026-12-24. The build ended on 2026-12-03. Later entries record what became of the open points.

This file records where the Phase 1 build stands, so that a new orchestrator can resume it. It also lists the owner decisions made during the build. The documentation task recorded them in the plan, as OQ-4 to OQ-20 under "Owner Decisions Recorded" (decision n is OQ-(n + 3)), and in ARCHITECTURE.md where they change the design.

## Task status

| Task | State | Commit | Review rounds |
|---|---|---|---|
| 1. Workspace packages, configuration, clock, logger, database | Committed | `cefa6c8` | 3 |
| 2. Error envelope and HTTP skeleton | Committed | `31ae34a` | 2 |
| 3. Audit log, security events, settings | Committed | `c81f014` | 3 |
| 4. Accounts, student ID hash, one-time codes | Committed | `e48067c` | 1 |
| 5. Device keys and authentication | Committed in two commits | `a176b81`, `92b192a` | 3 |
| 6. Enrollment with a student ID | Committed | `c87bbe8` | 2 |
| 7. Setup command and roster import | Committed | `c3850b0` | 3 |
| 8. Client and admin account API | Committed | `eccf0ac` | 1 |
| 9. Turn engine with walk-up turns | Committed | `0bde794` | 3 |
| 10. Gateway request path | Committed | `3a57a4f` | 2 |
| 11. Streaming, metering and request records | Committed. The round 3 fixes went in without another review, at the owner's approval. | `e737d04` | 3 |
| 12. Retention and own usage records | Committed | `648d34e` | 1 |
| 13. End-to-end test and acceptance runbook | Committed. The runbook was run on the workstation on 2026-12-11 and passed (`docs/results/phase-1-acceptance.md`). | `cf75efb` | 3 |
| Documentation: README, plan and architecture updates | Committed | `6421964` | |

Task 5 has two commits because an owner decision arrived after the first was pushed.

## Resuming

Phase 1 is complete. The acceptance run passed on 2026-12-11. Its finding F-1 (the first-byte timeout was shorter than Basalt's model load) and the setup text that still named Strata were fixed the same day: the default first-byte timeout is 300 s, and `setup init` names Basalt. The run used a test account that was removed afterwards. The setup for real use followed on 2026-12-23, with release 0.5.0 (`docs/results/release-0.5.0-install.md`).

## Engine change (2026-12-08)

The owner replaced Strata with Basalt (ARCHITECTURE.md D-55). The service needs no change to reach Basalt, which serves the same OpenAI chat format, as the acceptance run of 2026-12-11 confirmed. The owner had that run go ahead before the Basalt session, with its Strata steps adapted as recorded in `docs/results/phase-1-acceptance.md`. The items below remained on that day. Each says what became of it by 2026-12-24.

1. **The Basalt session.** It repeats V-02, V-03, V-04 and V-15 for the engine alone, adds V-27, and takes a new latency baseline (ARCHITECTURE.md section 16). Phase 0's Task 8 procedure was written for Strata, so the session needs a Basalt version of it. Not held yet. V-02 has passed in the Phase 2 acceptance run. The question which pack replaces IQ3_S (Q-24) no longer applies, because the owner changed the model on 2026-12-23 (D-49).
2. **Bench toolkit changes, before that session.** `bench cancel` (V-04) and the plain-aborted markers (V-15) poll Strata's `/v1/telemetry` for `work.active`, which Basalt does not document. `deriveRates` reads llama.cpp timing fields (`prompt_n`, `predicted_n`, `predicted_ms`, `cache_n`), and Basalt documents `prompt_ms` and `decode_ms`, so the prompt and decode rates would be missing. The fake server copies Strata's endpoints and fields, so it changes with them. The marker scanner needs Basalt's locations, above all the engine log in the Basalt account's profile. Not done yet.
3. **Setup text.** Done on 2026-12-11. `setup init` now tells the owner to copy the key into the file Basalt reads with `--api-key-file` and to restart the task that runs Basalt. The configuration section is `engine` (renamed on 2026-12-08, see below), and `engine.upstream_model` takes Basalt's model name.
4. **Facts taken from Strata, checked again on Basalt** when V-03 and V-27 run: the in-stream error forms the meter recognizes; `reasoning_content` as the reasoning field, on which the first-token time and the assembled plain reply depend; the dropping of a cut-off tool call in plain replies; the first-byte timeout against Basalt's load time (PA-06), which is settled at 300 seconds since 2026-12-11; and Basalt's status 400 for a `max_tokens` above the remaining context, unless `fit-max-tokens` is on, as it is on the workstation (`docs/results/release-0.6.0-install.md`). Review Focus 3 holds either way, because the gateway always sets the cap.
5. **The acceptance runbook.** Done on 2026-12-11, before the Basalt session. Its steps for Strata's key file, ready file and scheduled task are revised for Basalt.

**Renamed on 2026-12-08.** The code's Strata names became engine names, so a later engine change leaves no stale names. The configuration section `strata` is now `engine`, and the service's key file in `config.example.json` is `engine-api-key`. `StrataClient` and `createStrataClient` are `EngineClient` and `createEngineClient`, in the service and in `bench/src/engine/client.ts`. `ServiceContext.strata` is `ServiceContext.engine`, `forwardToStrata` is `forwardToEngine`, `createStrataKeyFile` and `readStrataApiKey` are `createEngineKeyFile` and `readEngineApiKey`, and `startFakeStrata` is `startFakeEngine` in `service/test/support/fake-engine.ts`. The log event `strata.auth_rejected` is `engine.auth_rejected`. The bench's default key variable is `ENGINE_API_KEY`. Code comments that state a fact observed on Strata still name Strata, because those facts are checked again on Basalt. This file and the Phase 0 and Phase 1 plans keep the old names where they record what was built.

## Owner decisions made during the build

Each overrides the original plan text. The plan now records them as OQ-4 to OQ-20, in this order, and its text follows them.

1. **Error codes (Task 2).** The plan's 15 `ERROR_CODES` replace Phase 0's five-code enum. `ErrorEnvelope` remains as an alias of `ErrorBody`. The Phase 0 test checks that the five codes of section 7.2 are contained in the list.
2. **Retention floors (Task 3).** `retention.audit_days` is at least 730 and `retention.security_events_days` at least 30. Every numeric setting has explicit bounds. `gateway.stall_timeout_seconds` is at most 3600, because Bun's timer overflows above about 24.8 days.
3. **First-day limits (Task 8).** A device under first-day limits cannot issue one-time codes. `POST /api/client/codes` requires full rights. This reverses the plan's Task 8 text and its test.
4. **Admin devices (Task 5).** `requireAdmin` requires a device enrolled with a code (`enrolled_with_code`).
5. **Promotion (Task 5).** Promoting an account from staff to admin deletes its devices and unused one-time codes in the same transaction. The person enrolls again with a code from setup or another admin.
6. **Identifiers (Task 5).** `devices` and `enrollment_codes` use `INTEGER PRIMARY KEY AUTOINCREMENT` in migration 0001, so an id is never reused.
7. **Body before key (Task 5).** On `/api/client/*` and `/api/admin/*` the whole body is read, behind a 64 KiB limit, before the device key is checked. Task 10 must check the key again after it parses a `/v1` body.
8. **Enrollment limits (Task 6).** Every enrollment attempt, successful or not, counts toward the per-ID and service-wide limits. This amends PA-05. The setting names `enroll.id_max_failures` and `enroll.service_max_failures` are unchanged.
9. **Lockout events (Task 6).** `enroll_rate_limited` is recorded once per limited period for each scope. Migration 0001 has indexes on `security_events (type, at)` and `audit_log (action, at)`.
10. **Audit details (Task 6).** `device.enrolled` records `device_id`, `platform` and `with_code`, with no device name.
11. **Strata key (Task 7).** Strata reads its API key from `STRATA_API_KEY`, which its start script fills from a key file. `init` tells the owner to copy the key into that file and to restart the scheduled task "IRL Strata". No reboot is needed. Changed on 2026-12-11 for Basalt, which reads the key from the file named by `--api-key-file`.
12. **Elevation (Task 7).** On Windows the setup command runs `%SystemRoot%\System32\whoami.exe /groups` and requires the High Mandatory Level SID `S-1-16-12288`. This replaces `net session`, which needs the Server service.
13. **Chat schema names (Task 10).** Phase 0's strict schemas in `shared/src/openai.ts` are renamed `BenchChatRequest` and `BenchChatMessage`. The gateway's `ChatCompletionRequest` and `ChatMessage` in `shared/src/chat.ts` keep the plan's names.
14. **Request records (Task 11, orchestrator decision where the plan is silent).** `busy_ms` in `daily_totals` adds only the time from dispatch to Strata until the reply ends, and nothing for a request that never reached Strata. `duration_ms` in `requests` is the whole time from arrival. A request whose turn ended while it waited is recorded as `refused` with `turn_ended`. Strata 401 and 403 become `model_unavailable`. A reply the service cuts off is answered `turn_ended` for an active account and recorded as `cancelled`.
15. **Always stream upstream (Task 11).** An event that carries an error inside Strata's stream is answered `model_unavailable` (503) to a plain client and recorded as an error for every client; only a flag is kept, never the message. The assembled plain reply drops tool calls that the output cap cut off, as Strata does. The gateway always sends `stream: true` to Strata. For a client that asked for a plain reply, it assembles the standard chat completion JSON in memory. This reverses the earlier choice to send plain requests upstream as plain. `gateway.stall_timeout_seconds` defaults to 60 (amends PA-06) and bounds the silence once Strata has sent its first byte. A new setting, `gateway.first_byte_timeout_seconds` (default 180, and 300 since 2026-12-11), bounds the wait for the first byte, so a model load after an engine crash still succeeds. A hang is detected within 60 s once a reply has started, and within 180 s before it starts.
16. **Reload after an engine crash.** Deferred to Phase 5 (plan commit `3f9fadc`). Reviewers do not report its absence. Built since: the service's own reload request on 2026-12-11, and the watchdog in Phase 5.
17. **V-15 through the gateway (Task 13).** The plain-aborted markers cannot run through the gateway, because `bench markers` polls Strata's `/v1/telemetry`, which the gateway does not pass through. The owner accepted this as a known gap: the runbook marks those indices as expected failures and explains why. No bench change.

## Notes for later tasks

- **Task 10.** Read `docs/results/workstation-session.md`. The guards are mounted group-wide in `createApp`, so the task adds no second `requireDevice`. It checks the key again after parsing the body (decision 7). Immediately before `ctx.turns.admit`, with no `await` in between, it reads the account again and answers `account_disabled` when the account is no longer active. Otherwise a disable made while the body is in transit starts a turn that nothing in Phase 1 can end. A test covers a slow body with a disable during it.
- **Task 11.** V-03 and V-04 passed. `strata.request_stream_usage` stays as specified and is off on the workstation. Bun's `fetch` has its own idle timeout of 5 minutes, which overrides any `gateway.stall_timeout_seconds` above 300. The Strata client should pass `timeout: false` and rely on the stall timer. A reply the service cuts off for an active account is answered `turn_ended` and recorded as `cancelled`. Strata 401 and 403 become `model_unavailable`.
- **Documentation task.** Record in the plan: PA-06 as amended, `gateway.first_byte_timeout_seconds` in the Task 3 settings list, always streaming upstream, the in-stream error rule, and `service/src/gateway/assemble.ts` in the file list. ARCHITECTURE.md section 7.2 still says a plain client request goes to Strata as plain. Done in the documentation commit.
- **Task 12.** The retention job ends with `db.checkpoint()`, which runs a TRUNCATE checkpoint, so old WAL frames do not keep deleted pages.
- **Task 13.**
  - `config.example.json` can carry the recorded model values: Strata ID `qwen3.8-flash-next-iq3_s`, context 262,144, output cap 32,768 (D-50).
  - The configuration accepts port 0 for tests.
  - The runbook tells the owner to save the roster as "CSV UTF-8".
  - The runbook states that a promoted person must enroll again with a code.
- **Phase 2 plan note.** Inside the disable transaction, later `userDisabled` hooks still see the engine's state from before the disable. Phase 2's hook should defer its reconcile and its engine reads with `db.afterCommit`.

## Open items for the owner

- `MACHINE_BUSY_STATUS` stayed at the 409 placeholder until V-05 ran. Resolved on 2026-12-11: it is 423 (PA-62 in the Phase 3 plan).
- The setting bounds and other choices that workers or the orchestrator made need the owner's confirmation:
  - the bounds in Task 3 other than the retention floors and the stall timeout's maximum (OQ-5): `enroll.window_minutes` 1 to 1440, `enroll.id_max_failures` 1 to 1000, `enroll.service_max_failures` 1 to 10000, `gateway.max_body_bytes` 65536 to 67108864, `gateway.first_byte_timeout_seconds` 1 to 3600, the retention periods up to 3650 days, and `client.min_version` limited to `MAJOR.MINOR.PATCH`;
  - the request record rules of decision 14 (OQ-17), which the orchestrator decided where the plan is silent;
  - the rule that an enrollment attempt refused by a limit does not count toward the limits, which is how the build applies decision 8 (OQ-11), not part of the decision itself;
  - the status 499 recorded for a client that disconnects before any reply reaches it;
  - whether the gateway sets a reasoning budget, which the build did not decide (the gateway passes `reasoning_effort` through and sets no budget). ARCHITECTURE section 7.2 has since stated that it sets none.
- The PA-05 wording, and whether to rename the `enroll.*_max_failures` settings.
- A device that removes itself also removes its new-device notice for the person's devices that were offline. The audit log keeps the enrollment.
- Retention deletions and name removals are counted in the `retention.ran` log line, not written to the audit log. A system-actor audit entry can be added if wanted.
- Indexes on `requests.started_at` and `turns.ended_at` are not needed at the lab's size.
- ARCHITECTURE section 16 schedules part 1 of V-14 (killing the service mid-reply) for the end of Phase 1, but Task 13's text did not include it. Resolved on 2026-12-11, with the choice delegated by the owner: the acceptance runbook carries it as Part 7 (Steps 35 to 39), and the Phase 2 plan records the resolution (Gaps, item 7). It passed in the acceptance run of the same day.
- The Windows elevation check passed its first real test in the acceptance run.
- The acceptance run did not change the engine's key file, so the `icacls` grant on it is still untested. Basalt's console log states one parallel slot. The OpenCode v2 configuration key names were not checked in that run, because OpenCode is not installed on the workstation. The Phase 3 client tests have since used them (`docs/results/phase-3-client-tests.md`).
- The "With the service in the path" section of `docs/security/privacy-verification.md` is written, including the plain-aborted gap as an accepted limit. Its one proposal awaits the owner's review.
