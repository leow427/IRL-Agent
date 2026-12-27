# Four Seats

- **Status:** in progress since 2026-12-27.
- **Origin:** on 2026-12-27 the owner decided that up to four people may use the machine at the same time, each with exactly one agent that never starts a subagent. The owner approved this design as a direction and delegated the details. They are recorded here and in `ARCHITECTURE.md`.
- **Measurement of the same day:** with four slots in Basalt, four people receive about 96 tokens per second each in a realistic mix of contexts from 90,000 to 390,000 tokens. The engine's memory holds four full conversations of 400,000 tokens, and not five. The engine's process ended unexpectedly once in about 330 requests, so the lab turns on more than one seat only after a separate endurance test.

## Goal

Several people work at once, one agent each, under the rules that exist today. With the default of one seat, nothing changes.

## Design

1. **Setting.** `machine.capacity` (S-21) is a whole number from 1 to 4, with 1 as the default. Lowering it ends nobody's turn. It is refused while bookings overlap more than the new value allows.
2. **Scheduling.** The state machine stays pure and describes one seat. Every pass lays out the open turns, bookings and waiting people over the seats, and runs the state machine on each seat. No seat is stored.
   - A person holds at most one seat. A turn, and the grace after it, occupies one.
   - A booking guarantees its owner a seat. Bookings of different people may overlap up to the capacity. A person's own bookings may not overlap.
   - A booking goes to its owner's seat, then to a free seat, then to the walk-up turn that has run longest. A waiting person goes to a free seat, then to the walk-up turn that has run longest. One waiting person therefore limits one walk-up turn.
   - The other rules of section 4.2 apply to each seat. Maintenance and outages apply to all seats.
3. **Gateway.** At most one request of each person reaches the engine at a time, and at most as many in total as there are seats, in order of arrival.
4. **No subagents.** The lab's model is never offered OpenCode's subagent tool. Other models in the same client keep it.
5. **Display.** The status names the number of seats and every holder. The fields for a single holder remain, so a client of release 0.7.1 keeps working. The terminal, the managers' dashboard and the booking page show several holders and overlapping bookings. With one seat, their texts are unchanged.
6. **Documents.** `ARCHITECTURE.md` and the workstation runbook describe the seats, the engine settings that belong to them, and the way back.

## Out of scope

A release, a change on the workstation, and more than one seat in the lab. Each needs the owner's approval.

## Tests

Four people at once and a fifth who waits; a booking that starts while every seat is taken; one waiting person; overlapping bookings up to the capacity; parallel requests at the gateway; a restart with several open turns; two simultaneous requests for the last seat; a lowered capacity; a client of release 0.7.1; and the tools that the lab's model is offered.
