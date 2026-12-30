# Four Seats

- **Status:** built on 2026-12-27, and part of release 0.8.0. The number of seats is 1 by default, and no lab uses more yet. Tested with four seats on 2026-12-27 and 2026-12-28 (`docs/results/four-seats-tests.md`). The decisions below were made under delegation and are Proposed.
- **Origin:** on 2026-12-27 the owner decided that up to four people may use the machine at the same time, each with exactly one agent that never starts a subagent. The owner approved this design as a direction and delegated the details. They are recorded here and in `ARCHITECTURE.md`.
- **Measurement of the same day:** with four slots in Basalt, four people receive about 96 tokens per second each in a realistic mix of contexts from 90,000 to 390,000 tokens. The engine's memory holds four full conversations of 400,000 tokens, and not five. The engine's process ended unexpectedly once in about 330 requests, so the lab turns on more than one seat only after a separate endurance test.

## Goal

Several people work at once, one agent each, under the rules that exist today. With the default of one seat, nothing changes.

## Design

1. **Setting.** `machine.capacity` (S-21) is a whole number from 1 to 4, with 1 as the default. Lowering it ends nobody's turn. It is refused while bookings overlap more than the new value allows.
2. **Scheduling.** The state machine stays pure and describes one seat. Every pass lays out the open turns, bookings and waiting people over the seats, and runs the state machine on each seat. No seat is stored.
   - A person holds at most one seat. A turn, and the grace after it, occupies one.
   - A booking guarantees its owner a seat. Bookings of different people may overlap up to the capacity. A person's own bookings may not overlap.
   - A booking goes to its owner's seat, then to a free seat, then to the walk-up turn that has run longest. A waiting person goes to a free seat, then to the seat that is expected to be free first: that of a booking that ends, or of the walk-up turn that has run longest at its 15-minute limit. One waiting person therefore limits at most one walk-up turn.
   - The other rules of section 4.2 apply to each seat. Maintenance and outages apply to all seats.
3. **Gateway.** At most one request of each person reaches the engine at a time, and at most as many in total as there are seats, in order of arrival.
4. **No subagents.** The lab's model is never offered OpenCode's subagent tool (D-65), and its shell commands `irl run` and `opencode run` are refused. Other models in the same client keep both.
5. **Display.** The status names the number of seats and every holder. The fields for a single holder remain, so a client of release 0.7.1 keeps working. The terminal, the managers' dashboard and the booking page show several holders and overlapping bookings. With one seat, their texts are unchanged.
6. **Documents.** `ARCHITECTURE.md` and the workstation runbook describe the seats, the engine settings that belong to them, and the way back.

## Decisions

| ID | Decision |
|---|---|
| PA-495 | Bookings under way, and bookings of people who have a seat, are laid out first and on that seat. The others follow in the order of their starts. Each takes a seat that no booking has at its start: a free one, then one in its grace, then the walk-up turn that has run longest, then a booked turn. A walk-up turn whose holder has a later booking of their own that overlaps is passed over while another one can end, unless that booking was made after the first warning was due. |
| PA-496 | A walk-up turn that began after a booking's first warning was due is the one that the booking ends. It took the seat that was kept for the booking, and its holder was told so. Of several such turns it is the last one, also when its holder has a later booking of their own. |
| PA-497 | Waiting people are matched to seats in the order of the queue. A person who was offered a seat keeps it. The others get a free seat, then one in its grace, then the one that is expected to be free first. A walk-up turn is expected to end at its 15-minute limit (S-08), and outages move that limit (S-22). A booked seat is expected to be free at the end of its bookings that follow each other without a gap. This includes the seat of a walk-up turn that a booking takes before the limit. At the end of a booking, its holder goes on as a walk-up unless a waiting person is matched to that seat. One limit remains: when a booking that would have ended just before the walk-up turn's limit is extended at the last moment, the walk-up turn may have only a short time left. Changed on 2026-12-28 after a test with simulated users. |
| PA-498 | The grace after a turn (S-13) occupies the seat, and its person gets no other one meanwhile. |
| PA-499 | After the number was lowered below the number of holders, one free seat needs several turns to end. The first booking and the first waiting person therefore end or limit as many walk-up turns as that takes. |
| PA-500 | Of several turns that change at the same instant, those that a starting booking ends are applied first, then the other ends, and then the turns that go on. A booking thus takes the seat of the person whom it warned. |
| PA-501 | A person's requests, status and refusals are about one seat: their own, else one reserved for them, else one offered to them, else a free one, else the one they wait for, else the one that is expected to be free first. |
| PA-502 | A paused agent goes on when a seat has been free with nobody waiting for 5 minutes (S-27). |
| PA-503 | Lowering the number is refused while bookings, the ones under way included, overlap more than the new value allows. The refusal names the first such time. It is also refused while it would end a turn at once, because a booking under way or an offer still waits for its person. Raising it is always possible. |
| PA-504 | At the gateway, a person's second request waits for the first and holds up nobody else. Lowering the number stops no running request. |
| PA-505 | Statistics about the machine count time in which several people used it once. Hours per person count each person's own time. The dashboard says so when there are several seats or the figures show it, and the administrators' usage screen when the figures show it. |
| PA-506 | The new fields of the status are optional additions, and a client of release 0.7.1 ignores them. The fields for a single holder describe the seat of PA-501. |
| PA-507 | With several seats, the texts count seats, and a refusal names no holder. An administrator who ends a turn chooses which one. With one seat, every text is unchanged. |
| PA-508 | An automation can send its prompt to a new subagent, so the client refuses to make such an automation for the lab's model. In an automation's script it looks for the word only. A session that another model started as a subagent can still use the lab's model. The gateway treats its requests as its person's own, one at a time. |
| PA-509 | The database allows one open turn for each person, in place of one in all. After a restart, every open turn goes on. |
| PA-510 | A walk-up turn that a booking ends has the whole warning (S-12), with four exceptions. An extension has no lead time, so it can take the seat that was planned for the next booking shortly before it starts. The same follows from a lower number of seats, from a booking whose start an outage delayed, and from the cancellation of a later booking for which a turn was passed over (PA-495). The turn then has the warning for the time that is left. |
| PA-511 | Amends PA-45. With several seats, for a person who waits in line, `free_at` is the time at which the seat can be theirs. When a scheduled booking of another person covers the expected end of the present hold, `free_at` is the end of that booking, or of the last booking of others that follows it without a gap, and it may then move (S-06). A booking of the waiting person ends this sequence. The status and the refusal give the same time. The grace after a turn (S-13), maintenance, the list of holders and what people outside the line are told do not change. With one seat nothing changes, because the texts put this time beside the name of the holder. Proposed on 2026-12-28 after a test with simulated users. |

## Out of scope

A release, a change on the workstation, and more than one seat in the lab. Each needs the owner's approval.

## Tests

Four people at once and a fifth who waits; a booking that starts while every seat is taken; one waiting person; overlapping bookings up to the capacity; parallel requests at the gateway; a restart with several open turns; two simultaneous requests for the last seat; a lowered capacity; a client of release 0.7.1; and the tools that the lab's model is offered.
