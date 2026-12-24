# Phase 2 acceptance run

- **Date run:** 2026-12-11
- **Procedure:** `docs/runbooks/phase-2-acceptance.md`, all parts. The optional Step 33a was not run (see "Conduct and deviations").
- **Versions:** repository commit `c85c872`, copied as a `git archive` zip (SHA-256 `a2da48038a736be57d95ba4db513501661e0a0a148fc93d90641aad7be81e4fe`, checked on the workstation). Bun 1.4.5. Basalt 0.7.2 under its scheduled task, serving model ID `qwen3.8-flash-next-iq3_s`.
- **Result:** Passed, with one finding (F-1) and the deviations below. Section 4's sharing rules worked end to end on the real workstation: walk-up, the queue and the offer, bookings with "I'm here", the still-there card, early release, maintenance mode, a model outage and a workstation restart during a booking. V-02 passed: Basalt started at boot with no one signed in and loaded the model without a request.

## Conduct and deviations

| Deviation | Reason |
|---|---|
| The commands were run over SSH by the agent, not over RustDesk by the owner. Each step was sent as a PowerShell script on standard input, never on the command line. | The owner delegated the run, as for Phase 1. |
| The service used new test folders under `%ProgramData%`, restricted to Administrators and SYSTEM and removed at the end, not the owner's real setup. Person A was a test admin with student ID `0000000`, created through standard input. Person B was the runbook's test account `0000001`. | The owner's real setup (Phase 1 runbook, Steps 4 to 13) is still to do, and the owner's student ID was not to pass through the agent. |
| The device keys were kept between steps in files in the test secrets folder, readable by Administrators and SYSTEM only, and were deleted with the folder. | Each SSH call is a new session, so session variables could not hold them. |
| The service and both event streams ran in the background, started through WMI, with their output in log files, instead of in Windows S, EA and EB. The streams ran `curl.exe -sSN -H "@<header file>"`, reading the key from the header files of Steps 9 and 10. | The processes had to outlive each SSH session. The runbook's `Start-Process` command line for the stream windows was therefore not exercised. The header files themselves, written with `Set-Content -NoNewline -Encoding ascii`, worked. |
| The service's configuration pointed at the existing service key file, which equals the key Basalt reads. | As in the Phase 1 run. Steps 6 and 27 read that file for the engine key. |
| Part 8 was run twice. The second time, the reload was started by one request sent directly to Basalt with the engine key, not through the service. | Basalt did not reload the model after the engine was stopped with no request in flight (F-1). A request through the service would have reset the quiet clock that Step 28 measures. |
| Step 33a was not run. | It is optional when RustDesk passes Step 2a, as here, and its RustDesk sign-in needs the owner. SSH over Tailscale was the agent's way back after the restart. |

## Part 1: Preparation

| Step | Result |
|---|---|
| 1 | Bun 1.4.5. The install left `bun.lock` unchanged (same SHA-256 as the commit's). `bun test`: 969 pass, 2 skip, 0 fail, 971 tests across 79 files. |
| 2 | Task `Running`, with `MSFT_TaskBootTrigger`. `idle options: False, lazy: False`. Standby and hibernate on AC both `0x00000000`. |
| 2a | `RustDesk`, `Tailscale` and `sshd` each `Running` and `Automatic`. Tailscale refused to show its settings with `running in server mode`, which is unattended mode. The runbook's `tailscale debug prefs 2>&1 \| Select-String` matched that text in PowerShell 5.1. No BitLocker key protectors on the system drive. Part 10 was eligible through both RustDesk and SSH. |
| 3 | `scheduler.recovered` with all four counts 0, `service.started` on port 8787, and `retention.ran`. No line contained a key or a student ID. |
| 4 | Person A, `role : admin`. Run start 19:56:40 UTC. |
| 5 | Every setting at the default of section 4.4. |

## Parts 2 to 4: Probe, second client and event streams

| Step | Result |
|---|---|
| 6 | `qwen3.8-flash-next-iq3_s loaded`, `model_available : True`, `timers_paused : False`. |
| 7, 8 | Person B created as `staff`. The one-time code expired 10 minutes after issue. Person B's device enrolled. |
| 9, 10 | Both streams showed `event: status` at once. |

## Part 5: Walk-up, the queue, the offer and the turn limit

| Step | Result |
|---|---|
| 11 | `2`. |
| 12 | `stop`. `phase : walk_up`, `held_by_you : True`, `kind : walk_up`, an empty `limit_at`, and `quiet_release_at` 10 minutes after the reply. Person A's stream showed `turn_started` with `"kind":"walk_up"`. |
| 13 | `machine_busy` with `"reason":"held"`, `"free_at":null` and `"queue_position":null`. Empty `your_position`. |
| 14 | `position : 1`, `offered : False`. Person A's `limit_at` was 2 minutes after the join. |
| 15 | At the limit, Person A's stream showed `turn_ended` with `"reason":"queue_turn_over"`, and Person B's showed `offer` with `expires_at` 2 minutes ahead. Person B's request returned `stop`, with `phase : walk_up` and `held_by_you : True`, and Person B's stream showed `turn_started`. |
| 16, 16a | `released : True`. The queue turn length was restored to 15. |

## Part 6: A booking with "I'm here", the card and early release

| Step | Result |
|---|---|
| 17 | `0`, then `5`. |
| 18 | A 30-minute booking on a 5-minute step, `scheduled`. Both streams showed `event: status`. |
| 19 | `booking_ready` at the start, `no_show_at` 5 minutes later, `yours : True`. A request from Person B was refused with `"reason":"reserved"` and `free_at` at the booking's end. |
| 20 | `kind : booked`, then `7`. Person A's stream showed `turn_started` with `"kind":"booked"`. |
| 21 | The `still_there` card arrived 2 minutes after "I'm here", with `release_at` equal to `quiet_release_at`, 7 minutes after "I'm here". `ends_at` at the booking's end, `still_here : False`. |
| 22 | `released : True`. The booking was `released` with `end_reason : early_end` and `ended_at` at the release. The quiet release was restored to 30, and the machine was free. |

## Part 7: Maintenance mode on and off

| Step | Result |
|---|---|
| 23 | `True`, `phase : maintenance`. Person B's request was refused with `"reason":"maintenance"`. |
| 24 | `False`, `phase : free`. |

## Part 8: A model outage

| Step | Result |
|---|---|
| 25 | `stop`, and Q0 10 minutes after the reply. |
| 26 | One engine process stopped. |
| 27 | 25 s after the stop: `model_available : False`, `timers_paused : True` and an empty `quiet_release_at`. Basalt listed the model as `unloaded`. |
| 28 | Not as expected (F-1). For 330 s Basalt listed the model as `unloaded`, `/health` showed `loaded : False` and `loading : False`, and no engine process ran. The service correctly kept the timers paused. One request then sent through the service made Basalt start loading within 6 s. The model was loaded about 220 s after that request, which received its reply within the 300 s first-byte timeout. |
| 25 to 28, repeated | Q0 recorded, the engine stopped, and after 30 s the timers paused with an empty `quiet_release_at`. One request sent directly to Basalt started the reload. `model.unavailable` was logged at 20:18:25.690 UTC and `model.available` at 20:22:25.883 UTC, 240.2 s apart. After the reload: `phase : walk_up`, `model_available : True`, `timers_paused : False`, and `quiet_release_at` later than Q0 by 245.2 s, the outage plus one 5 s probe interval, as expected. |
| 29 | `released : True`. |

## Part 9: Maintenance mode during a booking

| Step | Result |
|---|---|
| 30 | Today's `charged_ms` 122,867, which is Part 6's booking from its start to its release, and a new 30-minute booking. |
| 31 | `kind : booked`. |
| 32 | `True`. The booking was `cancelled`, not `no_show`, with `end_reason : maintenance` and `ended_at` at the switch. Its charge was 101.438 s, the time from its start to the switch. Person A's stream showed `booking_cancelled` with `"by":"maintenance"` and `turn_ended` with `"reason":"maintenance"`. |
| 33 | `False`, `phase : free`. |

## Part 10: V-14, Phase 2 part (a workstation restart during a booking)

| Step | Result |
|---|---|
| 34, 34a | A 60-minute booking within one lab-local day, started with "I'm here" as `booked`. |
| 35 | E0 at the booking's end. R0 30 minutes after "I'm here". C0 3,824,305 ms, which includes the whole 60 minutes of this booking, charged until credited. |
| 36 | T0 20:41:16.921 UTC. The workstation restarted. |
| 37 | Windows booted at 20:42:02 UTC. Basalt's launcher started at 20:42:23 with no one signed in, and its console log shows the model loaded after 204 s, at about 20:46, with no request (V-02 passed). The agent's first SSH attempts, made with a different command form, got no reply. `ssh` succeeded at about 21:01, and the run continued. The service started with `scheduler.recovered` counting 0 activated and 0 closed bookings. T1, the `service.started` time, was 21:02:32.281 UTC. A new device was enrolled for Person A with a code from `setup issue-code`. |
| 38 | `phase : booked`, `held_by_you : True`, `kind : booked`, and `ends_at` equal to E0. The timers were extended by 1,277.119 s, and 1,277.119 s was credited to the cap. T1 − T0 is 1,275.36 s. The 1.76 s difference is within the allowance for the last heartbeat before the restart. |
| 39 | `released : True`. The booking was `released` with `end_reason : early_end`. |

## Part 11: Restore and clean up

| Step | Result |
|---|---|
| 40 | All four changed settings restored. Every setting equal to Step 5. |
| 41 | No booking left to cancel. The device from before the restart and Person B's device were removed, and Person B was disabled. |
| 41a | Header files and the settings file deleted. The test folders were then removed, with the service stopped. Basalt was left running with the model loaded. |
| 42 | `ok : True`, `checked : 26`. The 22 entries since the run start: `user.created` 1, `code.issued` 1, `device.enrolled` 2 (Steps 8 and 37), `setting.changed` 10, `maintenance.mode_changed` 4, `setup.code_issued` 1, `device.removed` 2, `user.disabled` 1. |

## Findings

**F-1. Basalt does not reload the model after its engine stops unless a request arrives.** Severity: medium. After the engine process was stopped with no request in flight, Basalt's server did not start a new engine. The model stayed unloaded for more than five minutes, and would have stayed so, until a request arrived. A request then started the reload, which took about 220 s. At the Phase 1 run the engine came back by itself after about 6 s, but a request was in flight when it stopped. The service behaved correctly: the timers stayed paused for the whole outage, and the extension matched the outage once the model returned. The effects are these. After an engine crash with nobody using the machine, the model stays unavailable until someone sends a request, and that first request waits for the full reload. Until then, every holder's timers stay paused. The runbook's Step 28, the Phase 1 results and the Phase 2 plan's account of the restart all described a reload without a request. Fixed on 2026-12-11, as the owner asked: while the model is down, the service keeps one minimal request in flight to the engine, at most one every 30 seconds and none during maintenance, so Basalt starts the reload without waiting for a person (ARCHITECTURE.md section 13.1). The documents that stated Basalt restarts the engine by itself were corrected the same day.

## Follow-ups

1. F-1: fixed and documented on 2026-12-11, and checked on the workstation the same night. With a test service on commit `f5b5ba6` and no requests from anyone, the engine was stopped. The service logged `model.unavailable` and `model.wake_sent` 7.7 s later, Basalt showed `loading` 1.5 s after that, and `model.available` followed 215 s after the wake. The test service and its folders were then removed.
2. Run the stream windows' `Start-Process` command line of Steps 9 and 10 by hand once. This run did not exercise it.
3. The owner's real setup (Phase 1 runbook, Steps 4 to 13), with the owner's own student ID, is still to do. Overtaken: the Phase 5 run turned the service in use into a Windows service, and an admin account was made on 2026-12-23 (`docs/results/release-0.5.0-install.md`).
