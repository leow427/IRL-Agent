# IRL Agent: Architecture

- **Status:** Phases 0 to 4 and the engineering half of phase 5 are built. Phases 1 to 5 have passed their acceptance runs on the workstation, except for the steps that each results file in `docs/results/` lists as not run. Release 0.9.0 was installed on the workstation on 2027-01-02 (`docs/results/release-0.9.0-install.md`), and only the owner uses it. The booking page is built and runs on the workstation for now. Only devices in the owner's private network can open it. The network path for staff, its hostname and certificate, the reverse proxy, the pilot and the penetration test are not built or done. They wait for open questions (section 18).
- **Last updated:** 2026-12-27
- **Name:** The client is called "IRL Agent", and its command is `irl` (D-56, Proposed).

IRL Agent is a self-hosted AI coding agent for staff of the Idea Realization Lab (IRL), the makerspace at DePaul University. One workstation with an RTX 5090 runs a language model. Staff run the agent in a terminal on their own laptops and share that one model by turns and bookings.

This document is the design of the system as it is built, with the reasons for it. It records what has been decided, what is only proposed, and what is still unknown. A part that does not exist yet is marked as not built. Exact values, texts and file formats are in the code, and the choices made during the build are in the plans under `docs/plans/`.

## How to read this document

Every design statement carries one of three labels.

| Label | Meaning |
|---|---|
| **Confirmed** | Decided by the project owner. The build follows it. |
| **Proposed** | A recommended design that still requires the owner's approval. It may already be built, and the owner may still change it. |
| **Open** | Undecided. It requires a fact, a test, or a decision first. |

Decisions have IDs such as `D-07`. Sharing rules have IDs such as `S-04`. Open questions have IDs such as `Q-03`, and the tests in section 16 have IDs such as `V-02`. Section 17 lists every decision in one table. An answered question moves to the resolved table in section 18 and keeps its ID. A decision, question or test that the owner changes is rewritten under its own ID, and a question that this makes moot is deleted. Older replaced decisions keep their rows, marked Superseded. A test that no longer applies keeps its row and is marked Withdrawn. No ID is reused or renumbered.

Facts about other projects were checked against these versions. The projects ship releases every few days, so any detail is checked again before it is built on.

| Project | Checked version | Checked on | Version in use |
|---|---|---|---|
| Basalt | 0.11.0, public documentation | 2026-12-24 | 0.11.0, on the workstation |
| OpenCode | v2.4.2, public documentation | 2026-11-28 | 2.5.1, pinned in `client/pin.json` |
| OpenCode, for the client (section 9) | v2.4.6, source | 2026-12-08 | As above |
| OpenCode, for memory (section 9) | The master branch, source | 2026-12-11 | As above |
| Strata | v0.2.23, at the workstation session | 2026-11-30 | None. Basalt replaced it on 2026-12-08 (D-55). |
| Hosting services (section 15.9) | Not versioned | 2026-11-29 | None |

## Contents

1. [Goals](#1-goals)
2. [Context and constraints](#2-context-and-constraints)
3. [System overview](#3-system-overview)
4. [Sharing the GPU](#4-sharing-the-gpu)
5. [Identity and access](#5-identity-and-access)
6. [Network path](#6-network-path)
7. [Model serving](#7-model-serving)
8. [The control service](#8-the-control-service)
9. [The client](#9-the-client)
10. [TUI screens](#10-tui-screens)
11. [Data and privacy](#11-data-and-privacy)
12. [Security](#12-security)
13. [Reliability and operations](#13-reliability-and-operations)
14. [Technology choices](#14-technology-choices)
15. [Alternatives considered](#15-alternatives-considered)
16. [Verify before building](#16-verify-before-building)
17. [Decision register](#17-decision-register)
18. [Open questions](#18-open-questions)
19. [Build order](#19-build-order)
20. [Glossary](#20-glossary)

## 1. Goals

### Objectives

- Give fewer than 15 IRL staff a capable coding agent at no cost to them.
- Share one GPU in a way that people can plan around. Bookings cover planned work, and walk-up use covers the rest.
- Show admins who uses the machine and how much, without reading what anyone types.
- Remain reachable only from inside the makerspace, and remain secure even when its address is known.
- Remain maintainable by student staff after the original author leaves.
- Keep most of what OpenCode offers, including other models, and let staff connect a Codex or Claude Code subscription of their own (D-44, D-45).

### Non-goals

- Serve anyone outside IRL staff, or work from outside the makerspace.
- Hold staff code or run staff commands on the workstation.
- Guarantee uptime. It is one machine, operated on a best-effort basis.
- Match the quality of paid frontier models.
- Offer a web interface to staff or admins. Every staff and admin function is in the terminal interface (D-37). There are two web pages with one purpose each: the managers' read-only dashboard (D-58), and the booking page for staff (D-62).

### Failure conditions

These outcomes count as failure even if every feature works.

- The workstation accumulates a store of staff prompts and code.
- Security depends on the address being secret. Enrollment does rely on presence on makerspace Wi-Fi and on a student ID, which is not a secret. The booking page relies on a student ID alone (D-63). The owner has accepted both exposures (section 12.5).
- The client falls so far behind upstream OpenCode that it cannot take security fixes.
- The rules are so burdensome that staff stop using it.
- The design requires a campus IT change to work.

## 2. Context and constraints

### Underlying facts

| Area | Fact | Status |
|---|---|---|
| People | Fewer than 15 staff accounts. Three admins: the project owner and two lab supervisors. | Confirmed |
| Hardware | One workstation with an RTX 5090 (32 GB of video memory) and 64 GB of system memory. | Confirmed |
| Operating system | Windows 11 Pro. The project owner administers it. Campus IT does not manage it. | Confirmed |
| Workstation use | The design assumes that the owner is the only user of the workstation, as the owner believes. The accounts listed on 2026-12-24 agree with this: apart from the owner's accounts and Basalt's own, one enabled local account exists, and it has never logged on. | Confirmed |
| Uptime | The owner already maintains a configuration that keeps the workstation powered on and controls restarts. | Confirmed |
| Disk encryption | BitLocker is available and stays off by the owner's decision (D-36). | Confirmed |
| Model engine | Basalt, with one model loaded at a time (D-55). The model is Muse Glimmer 1.5 (D-49). Basalt replaced Strata, which it forks. It has no installer or desktop application, and runs from its release archive. No installation of Strata was found on the workstation on 2026-12-24. The scheduled task and the account that run Basalt keep the names they had under Strata. | Confirmed |
| Agent | Runs on each staff member's laptop. | Confirmed |
| Network | The workstation is on an office network segment. Makerspace Wi-Fi cannot currently reach it, and it is out of Wi-Fi range. It may join the makerspace network later. The direct method in section 6.2 is the chosen path (D-35). Whether the workstation's campus address and the makerspace router's campus-side address are fixed is not known (V-01). | Confirmed |
| Makerspace Wi-Fi | The project owner controls the router and its DNS. | Confirmed |
| Campus IT | Is aware of the project and has approved it. No campus network change is available to the project. Whether the approval covers a tunnel between the two networks is open (Q-15). | Confirmed |
| Lab website | The lab's existing website uses a university hostname. Who can edit its DNS is not known (Q-04). | Confirmed |
| Budget | No recurring budget. A domain name is the only planned cost (Q-04). | Proposed |

### Assumptions

| ID | Assumption | Consequence if wrong |
|---|---|---|
| A-01 | Using the agent only on makerspace Wi-Fi is acceptable. | The network path in section 6 needs a wider design. |
| A-02 | The workstation is mostly dedicated to this service, and the owner is its only user. | Other GPU use will slow or stop the model. Another local user would also affect local security (section 12.3). |
| A-03 | Basalt runs natively on Windows. Its documentation lists Windows x64 as supported, and also states that quality is not measured on Windows and that there are no benchmark figures for it. | Section 13 changes if it must run in a container or under WSL2. |
| A-04 | The workstation can make outbound internet connections. | Certificate renewal and updates need another route. |
| A-05 | The project owner remains the administrator of the workstation, and campus IT does not manage it. | Services and firewall rules cannot be installed, or a managed policy overrides them. |
| A-06 | Other people use makerspace Wi-Fi. Everyone on it is treated as untrusted. Sign-in with a student ID is the one accepted exception (section 12.5). Section 10.5 covers the booking page. | No failure results. The design is stricter than necessary. |

### Upstream release cadence

Basalt and OpenCode both ship releases every few days. Basalt published eight versions from 0.7.0 on 2026-12-05 to 0.11.0 on 2026-12-23. Before it, Strata advanced from v0.2.14 to v0.2.23 in less than two weeks in late November 2026, and OpenCode tagged a new version every few days. The design pins both and upgrades deliberately (sections 7.1 and 9.1).

## 3. System overview

### 3.1 Components

```mermaid
flowchart LR
  subgraph laptop["Staff laptop"]
    client["Client: OpenCode, pinned<br/>TUI, also inside VS Code"]
    plugin["IRL plugin"]
    files[("Code and session history")]
    client --- plugin
    client --- files
  end

  subgraph wifi["Makerspace Wi-Fi"]
    entry["Entry point<br/>passes TCP 443 through"]
  end

  subgraph ws["Workstation, Windows"]
    proxy["Reverse proxy<br/>TLS on port 443"]
    svc["Control service<br/>with the managers' dashboard"]
    dog["Watchdog"]
    db[("SQLite")]
    basalt["Basalt<br/>loopback only"]
    gpu["RTX 5090"]
    proxy --> svc
    svc --> db
    svc --> basalt
    basalt --> gpu
    dog -->|"reads the health check"| svc
    dog -.->|"restarts"| basalt
    dog -.->|"restarts when it hangs"| svc
  end

  plugin -->|HTTPS| entry
  entry -->|"TCP 443"| proxy
```

The diagram shows the design for staff. The entry point and the reverse proxy are not built yet (section 6). The booking page has its own diagram in section 10.5.

### 3.2 Component responsibilities

| Component | Runs on | Responsibility | Source |
|---|---|---|---|
| Client | Staff laptop | The agent itself. It reads and edits files, runs commands, and keeps session history. Its only interface is the terminal interface (TUI), which also runs inside VS Code (section 9.5). | OpenCode, pinned (D-08) |
| IRL plugin | Inside the client | Sign-in, the status line, the cards, and the screens for booking, records and administration (section 10). | Built here |
| Entry point | Makerspace Wi-Fi | Passes port 443 to the workstation. It cannot read the traffic. With the direct method it is the makerspace router. Once the workstation joins the makerspace network, traffic no longer crosses between networks. | Configuration only |
| Reverse proxy | Workstation | Terminates TLS and renews the certificate. Not built, waits for Q-04. | Caddy |
| Control service | Workstation | Accounts, turns, bookings, the model gateway, records, alerts, backups, and the managers' read-only web dashboard (D-58). | Built here |
| Booking page | The workstation for now. The plan is a server that the lab rents (D-62). | Lets staff book from any browser. It stores nothing, and the control service calls it (section 10.5). | Built here |
| Watchdog | Workstation | Restarts Basalt, or a control service that hangs (section 13.1). | Built here |
| Database | Workstation | One SQLite file with all service data. | SQLite |
| Basalt | Workstation | Runs the model. | Basalt, pinned |

### 3.3 Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client on laptop
  participant S as Control service
  participant M as Basalt
  C->>S: POST /v1/chat/completions with device key
  S->>S: Check the key, the account, and whose turn it is
  alt Caller holds the machine
    S->>M: Forward the request on loopback
    M-->>S: Stream tokens
    S-->>C: Stream tokens
    S->>S: Record counts and timings, no content
  else Someone else holds it
    S-->>C: machine_busy with the expected free time
  end
```

Conversation content passes through the control service in memory and is never recorded (D-07).

### 3.4 Trust boundaries

1. **Laptop to workstation.** Everything crosses this boundary inside TLS. Every request for a person's data or for the model carries a device key. Without one, the service answers only the enrollment that issues it (section 5.2), `/healthz`, the signed client release, and the managers' dashboard, which has a browser session of its own (section 8.2).
2. **Control service to Basalt.** Loopback only, with an API key, so other programs on the workstation cannot use the model. One computer of the owner also reaches Basalt, through an SSH tunnel and with the same key, and bypasses the control service (section 12.5). Basalt's documentation names the key for its `/v1/*` routes. Whether its other routes need it is checked (V-27).
3. **Staff to admin.** Enforced inside the control service on every admin request.
4. **Control service to administrator rights.** The watchdog and the setup commands run with more rights than the service. They therefore use only programs, a configuration and a state folder that the service's account cannot change.

The entry point lies outside all four. It forwards encrypted bytes and never holds the TLS key or any service credential. It still reaches both networks, so section 12.3 covers the case in which it is compromised.

## 4. Sharing the GPU

The machine has seats, and each person who uses it holds one (D-02, Confirmed). The number of seats is a setting from 1 to 4 (S-21). It is 1 by default, and the lab uses one seat today. With one seat, one person holds the machine at a time, and the rules below are written for that case. Section 4.8 says what more than one seat changes, and section 15.2 explains the reasons and the cost.

### 4.1 Terms

- **Seat:** the right of one person to use the model with one agent. The setting S-21 gives the number of seats.
- **Holder:** a person who has a seat and can currently use the model.
- **Turn:** a holder's period of time on the machine.
- **Booking:** a reserved window in which its owner is certain of a seat.
- **Walk-up:** a turn taken without a booking.
- **Queue:** the people waiting for the machine, in order.

### 4.2 The rules

| ID | Rule | Status |
|---|---|---|
| S-01 | Each person holds at most one seat, with one agent (D-65). As many people as there are seats (S-21) can use the machine at the same time. | Confirmed |
| S-02 | A person can book up to 5 hours per day, up to 7 days ahead. | Confirmed |
| S-03 | No one can interrupt a booked turn. | Confirmed |
| S-04 | A booking that is not started within 5 minutes of its start time is released. | Confirmed |
| S-05 | Ending a booked turn early frees the rest of the booking. | Confirmed |
| S-06 | A booking's owner can extend it while the time after it is not reserved. People waiting in the queue do not limit an extension. | Confirmed |
| S-07 | If the machine is free and nothing is booked, sending a prompt takes it. A walk-up turn has no time limit while no one is waiting. There is no daily usage allowance. | Confirmed |
| S-08 | When someone joins the queue, the walk-up holder has 15 more minutes. Then the machine passes to the next person in line. Turns stay at 15 minutes while anyone is waiting. | Confirmed |
| S-09 | A booked turn with no prompt for 30 minutes is released. An "Are you still there?" card lets the owner hold it until 60 quiet minutes, and then it is released regardless. Any prompt resets the timer. | Confirmed |
| S-10 | The card appears 5 minutes before the quiet release. | Proposed |
| S-11 | A walk-up turn ends after 10 quiet minutes. A newcomer then receives the machine immediately, with no 15-minute wait. | Proposed |
| S-12 | A walk-up turn ends when a booking starts. The holder is warned 5 minutes and 1 minute before. The holder of a booked turn gets the same warnings when the turn really ends with the booking: another person's booking or maintenance follows, or somebody waits. | Proposed. The warnings on a booked turn are Confirmed. |
| S-13 | When a turn ends, a reply in progress may finish, for up to 60 seconds. No new request is accepted. | Proposed |
| S-14 | A booking is "started" by the owner's first prompt, or by pressing "I'm here" in the client. | Proposed |
| S-15 | The 5-hour cap counts booked time only. Time returned (early end, no-show, quiet release) is credited back. | Proposed |
| S-16 | When a booking ends with nothing booked next and no one waiting, the holder continues as a walk-up. | Confirmed |
| S-17 | Bookings are made in 15-minute steps. | Proposed |
| S-18 | A person joins the queue by submitting an instruction while someone else holds the machine, by choosing to join from the client, or by selecting Rejoin after a turn of theirs has ended. An automatic request never joins the queue (S-27). Queue members remain listed while their client is open, and are removed after 2 minutes without contact. When the machine becomes free it is offered to the first in line, who has 2 minutes to start. A person who does not start in that time is removed from the queue and can rejoin. A client with a request waiting starts immediately, and any request that starts a turn leaves the queue. | Proposed |
| S-19 | Every signed-in person can see who holds the machine, who is waiting, and the calendar with names. | Proposed |
| S-20 | Admins can cancel a booking, end a turn, and block out maintenance time. These are the exceptions to S-03. Each action is logged. | Proposed |
| S-21 | The number of seats is an admin setting, a whole number from 1 to 4, and 1 by default. A lower value ends nobody's turn: no new turn starts until fewer people than the new value hold a seat. It is refused while bookings overlap more than it allows, and while a booking or an offer that waits for its person would end a turn at once. | Confirmed. The details are Proposed. |
| S-22 | Outages do not count against anyone. The no-show, quiet, turn-length and queue timers pause while the model or the service is down. Booking start and end times never move. A booking that nobody started is cancelled, and is no no-show, when outages left its owner less than the no-show time to start it. | Proposed. The treatment of a lost booking is Confirmed. |
| S-23 | Times are stored in UTC and shown in the lab's local time. The 5-hour day is the local calendar day. | Proposed |
| S-24 | Activity means a model request from the person's client. The server cannot detect who is at the keyboard, so it does not attempt to. A long command with no model call counts as quiet time. | Proposed |
| S-25 | A request that is turned away is held by the client. If the sender is in the queue, the client sends it again when the turn is granted, as long as the client is still open. The person can cancel the wait. | Proposed |
| S-26 | A new booking must start at least 30 minutes ahead. This prevents a booking from being used to bypass the queue, or to displace a walk-up holder without warning. | Proposed |
| S-27 | An agent never joins the queue by itself. An automatic request from a person who does not hold the machine is served only when the machine is free (S-07). Otherwise the client holds it and the agent pauses. The agent resumes when the person joins the queue (S-18) and the turn is granted, when a booking of the person's own starts, or by itself once the machine has been free with nobody waiting for 5 minutes without a break. | Proposed. Resuming on a free machine is Confirmed. |

In these rules a "prompt" means any model request from the person's client (S-24). Two kinds are distinguished where S-18 and S-27 need it. An instruction is a prompt the person submits. An automatic request is a prompt the agent sends while it works, with no new instruction from the person.

S-27 keeps changes of holder to a minimum (D-33, Confirmed). An unattended agent yields the machine once, and takes it back only when nobody else has wanted it for 5 minutes. The service counts those minutes, once for every client, because a client misses what happens while its laptop sleeps. A turn, a waiting person, a reserved booking, maintenance or an outage starts the count again. Two people alternate in 15-minute turns only while both keep rejoining. Unattended work that must not be interrupted belongs in a booking. There S-03 protects it, and any prompt, automatic or not, keeps the booking active (S-09).

A change of holder cannot mix two people's work. The model keeps no state between requests, and each request carries its whole conversation from the laptop. A change of holder costs time only. By its documentation, Basalt moves the conversation that another one displaces into system memory while enough of it is free, and keeps one there. A person whose conversation is that one goes on from it. Any other conversation is read again from the start. Test V-18, which has not been run, measures that delay. The 15-minute turn length is a setting (D-30) and can be raised if the delay proves disruptive.

### 4.3 States

```mermaid
stateDiagram-v2
  [*] --> Free
  Free --> WalkUp: someone sends a request
  Free --> Offered: someone is waiting
  Free --> Reserved: a booking start time arrives
  Offered --> WalkUp: they start within 2 minutes
  Offered --> Free: nobody in line starts
  Reserved --> Booked: owner starts within 5 minutes
  Reserved --> Free: no-show
  Booked --> Free: ended early or quiet release
  Booked --> WalkUp: booking over, nothing next, nobody waiting
  Booked --> Booked: the owner's next booking follows directly
  WalkUp --> Booked: the holder's own booking starts
  Booked --> Handover: booking over, someone is next
  WalkUp --> Free: released or 10 quiet minutes
  WalkUp --> Handover: 15-minute turn is up, or a booking starts
  Handover --> Offered: the queue is next
  Handover --> Reserved: a booking is next
  Handover --> Free: nobody is next
```

- `Free` with people waiting moves directly to `Offered`.
- `Offered` holds the machine for the first person in line (S-18). If they do not start within 2 minutes, the offer moves to the next person. The 15-minute limit of S-08 applies to the new turn only while someone waits. A booking that starts during an offer goes first, and the person offered stays in the queue.
- `Reserved` is the 5-minute window in which the machine waits for a booking's owner (S-04).
- `Handover` is the grace period from S-13. It is skipped when no reply is running.
- Maintenance is a separate state that can begin from any other. An admin turns it on with a switch or plans it as a block of time. Section 4.7 says what happens to turns and bookings.

### 4.4 Timers and caps

| Timer or cap | Default | Rule | Status |
|---|---|---|---|
| Booking cap per person | 5 hours per day | S-02 | Confirmed |
| Booking horizon | 7 days | S-02 | Confirmed |
| No-show release | 5 minutes | S-04 | Confirmed |
| Turn length while someone waits | 15 minutes | S-08 | Confirmed |
| Quiet release, booked turn | 30 minutes | S-09 | Confirmed |
| Quiet release after "still here" | 60 minutes | S-09 | Confirmed |
| "Are you still there?" card | 5 minutes before the quiet release, which is 25 quiet minutes at the default | S-10 | Proposed |
| Quiet lapse, walk-up turn | 10 minutes | S-11 | Proposed |
| Warnings before a turn must end | 5 minutes and 1 minute | S-12 | Proposed |
| Handover grace | 60 seconds | S-13 | Proposed |
| Booking step | 15 minutes | S-17 | Proposed |
| Queue claim window | 2 minutes | S-18 | Proposed |
| Queue contact timeout | 2 minutes | S-18 | Proposed |
| Booking lead time | 30 minutes | S-26 | Proposed |

Every value in the table is an admin setting, and each change is logged (D-30, Proposed). The 5 free minutes after which a paused agent resumes (S-27) are fixed.

The number of seats (S-21) is an admin setting as well, and it is changed together with the engine's settings (section 7.1).

### 4.5 Rule enforcement

The control service is the only place where the rules are enforced. Every model request passes the turn check shown in section 3.3.

Clients display the state and send button presses. They never decide who holds the machine, so a modified client cannot take the machine out of turn.

The gateway never places a sender in the queue as a side effect of a refused request. The client joins the queue through an explicit call, which the plugin makes only when the person submits an instruction, chooses to join with `/queue`, or selects Rejoin. The server cannot verify that a person is present, so S-27 is a cooperative rule among trusted staff, as S-24 is. It is not a security control. Test V-19 confirms that the client can tell an instruction from an automatic request.

Turn state is kept in the database. The service also writes a heartbeat every 5 seconds, so after a restart it knows how long it was down and extends the paused timers by that duration (S-22). A pause of the running service of more than 15 seconds, for example while Windows sleeps, counts in the same way (PA-464).

### 4.6 Status display

The status appears in the bottom row of the TUI, at full width. Inside VS Code the row belongs to the same TUI (section 9.5). `irl run`, which has no TUI, prints a line while its request waits in the queue, and a new one when its place changes. On Windows, OpenCode gives its server process a hidden console of its own, so a short helper process writes the line in the console of `irl run` (PA-513, Proposed). It has no Rejoin card, so a request that would pause is cancelled with a message instead. The most common lines are these.

```
IRL · free · nothing booked until 2:00 PM
IRL · yours, booked until 3:00 PM
IRL · yours · 1 person waiting, 14:32 left
IRL · in use until 3:00 PM or later · you're 1st in line
IRL · paused · your turn ended · press Enter to rejoin
```

The last line is the paused state. The client shows it with the Rejoin card when an agent's request is held (S-27), and the person selects Rejoin on the card to join the queue (S-18). While the machine is offered to that person, the offer card and the offer line show instead, because a paused agent does not start on an offer (PA-471). The card also says that the agent resumes once the machine is free for 5 minutes. For an admin, the line ends with the number of unread alerts when there are any and the line has room (section 13.5).

With several seats, the line also says how many are in use. `/queue` names every holder.

```
IRL · free · 2 of 4 seats in use
IRL · yours · nobody waiting · 3 of 4 seats in use
IRL · all 4 seats in use until 3:00 PM or later · you're 1st in line
```

The time is followed by "or later" when it can move: a booking can be extended (S-06), and the 15 minutes of a walk-up turn pause during an outage (S-22). The time covers the holder's own bookings that follow directly.

The card from S-09 appears as follows in the TUI.

```
┌ Are you still there? ───────────────────────────┐
│ No prompts for 25 minutes.                      │
│ Your booking is released in 5 minutes.          │
│                                                 │
│ [ I'm still here ]         [ Release it now ]   │
└─────────────────────────────────────────────────┘
```

### 4.7 Edge cases

| Case | Outcome |
|---|---|
| A booking's owner arrives 7 minutes late. | The booking has been released (S-04). The owner takes a walk-up turn or joins the queue, as anyone else would. |
| A booking starts while a walk-up reply is streaming. | The reply may finish within 60 seconds (S-13). The booking's owner then has the machine. |
| The agent is mid-task when a turn ends. | A reply cut off by S-13 is requested again, and the agent's next model call is held by the client. The agent pauses (S-27), and the person sees the Rejoin card. If the person rejoins, the task continues when the next turn is granted (S-25). Session history stays on the laptop in either case. |
| The holder's client sends several requests at once. | Allowed. The service passes them to Basalt one at a time, also while other people hold the other seats (section 7.2). |
| One person uses two laptops. | They hold one seat. Both devices work during the turn. |
| The service restarts mid-turn. | The holder keeps the turn. Paused timers are extended by the length of the outage (S-22). |
| The service is down for 20 minutes of a booking. | The booking still ends at its booked time. The lost 20 minutes are credited back to the owner's daily cap (S-15). |
| An outage covers a whole booking, or all but a few minutes of it. | A booking that nobody could start is cancelled as lost to the outage, at no charge, and is not counted as a no-show (S-22). |
| Maintenance mode is switched on mid-turn. | The reply in progress may finish (S-13), then the turn ends. A booking that the switch interrupts, a booking that would start while it is on, and any booking that a maintenance block overlaps, even in part, are cancelled. Their owners are notified in the client, the time not yet held is credited back, and none counts as a no-show. |
| Someone leaves an agent running unattended. | It keeps its turn while it continues to call the model and no one else is waiting (S-24). When someone joins the queue, the machine passes on after 15 minutes (S-08). The agent then pauses. It does not join the queue by itself, and resumes only on a machine that stays free (S-27, D-33). |
| An agent finishes a long local command after its walk-up turn ended as quiet (S-11). | If the machine is still free, the next request starts a new walk-up turn (S-07). If someone else holds it, the agent pauses (S-27). |
| An admin ends the turn of an unattended agent. | The agent's next request takes the machine again if nobody waits (S-07). The confirmation says so. Maintenance mode keeps it off. |
| A person's booking starts while their agent is paused. | The client sends the held request, which starts the booking (S-14). |
| The first person in line closed their laptop. | They are removed from the queue after 2 minutes without contact (S-18). |
| A booking is extended while people wait. | Allowed under S-06. The queue does not limit extensions (D-34). The 5-hour cap still bounds them (S-02, S-15), and a person who needs the time can book it (S-26). |

### 4.8 Several seats

The owner decided on 2026-12-27 that up to four people may use the machine at the same time. The rules of section 4.2 then apply to each seat: where a rule speaks of the machine being free, held or offered, it means a seat. The additions below are Proposed, and their details are in `docs/plans/four-seats.md` (PA-495 to PA-511).

- **No seat has a number.** The service lays the open turns, the bookings and the waiting people over the seats again at every decision, and applies the states of section 4.3 to each seat. A person never chooses a seat.
- **A booking guarantees a seat, not the whole machine.** Bookings of different people may overlap until every seat is booked. Two bookings of one person may not overlap.
- **A booking that starts** is met by the seat that its owner already has, then by a free seat, and then by the walk-up turn that has run longest. Only that one turn is warned and ended (S-12). A walk-up turn that took the last free seat after the booking's first warning was due is ended before the others.
- **People wait only while every seat is taken or promised.** The first in line gets the first seat that becomes free. This is the seat of a booking that ends, or of the walk-up turn that has run longest at its 15-minute limit (S-08), whichever comes first. One waiting person therefore limits at most one walk-up turn, and two limit at most two. When the booking is extended (S-06), the person waits for the walk-up turn instead, and its 15 minutes count from the time they joined.
- **An agent that paused** goes on by itself once a seat has been free with nobody waiting for 5 minutes (S-27).
- **Maintenance and outages** apply to every seat.
- **Hours.** Statistics about the machine count time in which several people used it once. Hours per person count each person's own time, so together they can be more.

A client of release 0.7.1 or earlier knows one holder. It still works with several seats: the status it reads describes the seat that concerns its person, and it does not see the other holders.

## 5. Identity and access

Staff sign in from the TUI with their student ID (D-39, Confirmed). The mechanics in this section are Proposed (D-12, D-40, D-41).

### 5.1 Accounts and roles

| Role | Members | Permissions |
|---|---|---|
| Staff | Every person with an active account | Use the model in turn, book, queue, see their own records, and manage their own devices and their own profile file. |
| Admin | The project owner and two lab supervisors | Everything staff can do. Also manage people, roles and devices, see everyone's records, view and edit every profile file, manage bookings, change settings, and read the audit log. |

No role can read conversations, because none are stored (D-07).

Admin safeguards (D-20, Proposed):

- The first admin account is created by a setup command run on the workstation (section 5.4).
- Once two admins exist, the service refuses any change that would leave fewer than two.
- An admin cannot remove their own admin role.
- Every admin action is recorded in an audit log that all admins can read.

**Profile files (D-41, Proposed).** Each account has a profile file in Markdown. It tells the agent who it is working with: name, role, current projects and preferences. The service stores one file per account. A person can view and edit their own profile with `/profile`. Admins can view and edit every profile. A save over a profile that was changed elsewhere is refused once and says who changed it, and a second save replaces that change (Confirmed). Section 9.2 describes how the client passes the profile to the agent.

### 5.2 Sign-in with a student ID

1. An admin checks the person against the staff roster. The admin then adds the person in the admin screens (section 10.2) with a display name, a student ID and a role.
2. The first time the IRL model is selected on a laptop, the client asks "Enter student ID for IRL Agent", with an optional one-time code line under it (D-51, Confirmed).
3. The service matches the student ID to an active account and issues a device key (section 5.5).
4. The client stores the key. The laptop is remembered, so the student ID is entered once per laptop. The client then greets the person by name (section 9.2).
5. At a person's first sign-in on each laptop the client shows the short notice of what is recorded and the usage rules, and again after the notice has changed (section 11.4). Neither needs acceptance.

```mermaid
sequenceDiagram
  participant P as Person
  participant C as Client on laptop
  participant S as Control service
  P->>C: Enters a student ID, and a code if one is required
  C->>S: Enrollment request
  S->>S: Match an active account, check the code, apply rate limits
  S-->>C: Device key
  C->>C: Store the key
  S-->>P: Notice on the person's other devices
```

Enrollment works only where the service is reachable. For staff that is makerspace Wi-Fi (N-01).

**Storage.** The service stores each student ID as a keyed hash. The key is kept in a file outside the database (section 8.6). The full number is never displayed or logged. The client sends it in the body of the enrollment request, never in a URL, so it does not reach the reverse proxy's log (section 11.3).

The keyed hash limits casual exposure only. The range of possible student IDs is small, so anyone who holds both the database and the key can recover the numbers by trying every possible value.

**Exposure.** A student ID is not a secret. Section 12.5 states the exposure that this sign-in leaves, which the owner has accepted.

### 5.3 The optional one-time code

A person can turn on "require a code for new devices" for their own account. The setting is off by default (D-39).

- With the setting on, enrolling a new laptop needs a one-time code as well as the student ID.
- The person generates the code with `/devices` on a laptop that is already signed in.
- An admin can also issue a code in the admin screens.
- A code is single use and expires after 10 minutes. The service stores only a hash of it. An unused code that an admin issued also ends when that admin's account is disabled or loses the admin role.

### 5.4 Admin accounts

Admin accounts always require the code (D-40). An admin's student ID would otherwise unlock the admin commands.

- The first admin account is created by a setup command run on the workstation. The command requires local administrator rights and is logged. It also issues the one-time code for that admin's first laptop.
- An admin generates the code for another laptop on one that is already signed in, or a second admin issues it.
- Supervisors install the client like everyone else and open the admin screens with `/admin` (section 10.2).
- The service checks the caller's role on every admin call (section 8.2). It also accepts admin calls only from a device that was enrolled with a one-time code.
- When a staff account is promoted to admin, its devices and unused one-time codes are removed in the same step. The person then enrolls again with a code from the setup command or from another admin, so no device enrolled without a code holds admin rights. The setup command can promote a staff account in the same way, when the name given with it matches the account's.

An admin's device key is the only credential behind the admin commands. The service asks for nothing further before an admin change, so the lock on an admin's laptop is what protects those commands (section 12.3).

### 5.5 Device keys

Proposed (D-12).

- A device key is 256 random bits. The server stores only a hash.
- Each key belongs to one device and one account.
- `/devices` lists a person's devices with their last-used times, and the person can remove any of them. An admin can remove any device in the admin screens. Removing one device does not affect the others.
- A key that has not been used for 180 days expires. The laptop is then enrolled again.
- Keys are sent only inside TLS, as a bearer token. Signed requests are the planned replacement (section 12.6, D-48).

### 5.6 New-device notices and rate limits

Proposed (D-40).

**New-device notices.** When a new device is enrolled for an account, the person's other signed-in devices show a notice that names the new device. A device that is not connected at the time shows the notice when it next connects. The enrollment is also written to the audit log. A person who has no other device sees no notice. The enrollment then shows only in the audit log and in the account's device list.

**Rate limits.** Enrollment attempts are limited for each account and across the whole service. All staff traffic reaches the service from one address, so the limits are never keyed on a network address alone (D-32). Failures are recorded as security events. The admins are alerted when a limit pauses sign-ins, and when 20 attempts within 24 hours used a student ID that no account has, which finds slow guessing that stays under the limits (Confirmed). Attempts on the booking page count toward the second alert, and never toward these limits (section 10.5). Section 13.5 says how an alert reaches them. Every attempt that the limits let through counts toward them, whether it succeeds or fails. An attempt refused by a limit does not count. The limit for each account is applied to each submitted student ID, whether or not it belongs to an account, so the limit itself does not reveal which IDs exist (phase 1 plan, PA-05). When the service-wide limit is reached, new enrollments pause for everyone until it resets. Devices that are already enrolled keep working, because they use their own keys.

**First-day limits.** A device that is enrolled without a code, on an account that already has another device, has limited rights for its first 24 hours. It cannot remove devices, make a code for the booking page, sign browsers out of it, change the one-time code setting, issue one-time codes, or edit the profile file. The person's other devices show the notice during that time, so a device that is not theirs can be removed before it can lock them out or change what their agent is told. An admin can still remove any device immediately.

### 5.7 Departures, lost devices, and lockouts

| Situation | Response |
|---|---|
| Someone leaves the lab | An admin disables the account. Its device keys and its browsers signed in to the booking page stop working immediately, and its student ID no longer signs in anywhere. Future bookings are cancelled. The stored student ID hash and the profile file are deleted. This cannot be undone: a person who comes back is added again. Records expire on the normal schedule (section 11.5). |
| A device is lost | The person removes it with `/devices` on another laptop, or an admin removes it in the admin screens. |
| A person has no signed-in device left | The person signs in again with the student ID. If the account requires a code, an admin issues one. |
| A person finds a device on their account that they did not enroll | The person or an admin removes the device, and the person checks their profile file (section 12.5). The person can then turn on the one-time code (section 5.3). The audit log shows when the device was enrolled. |
| A student ID was entered wrongly | An admin corrects it on the People screen (Confirmed). The audit log records the correction without the number. Devices, bookings, records and the profile stay. Unused one-time codes are deleted, and browsers that signed in to the booking page with a student ID are signed out. Until then, whoever has the wrong number could enroll, so the account's devices are checked. |
| Every admin is locked out, or no admin exists yet | The setup command on the workstation creates an admin account, promotes a staff account, or issues a one-time code for an existing one. It requires local administrator rights and is logged. |

### 5.8 Excluded mechanisms

| Mechanism | Reason |
|---|---|
| Passwords | They must be stored, reset and guarded against guessing. The owner chose the simplest possible sign-in. |
| Emailed login codes | They require a mail-sending service that the project does not have. |
| Campus single sign-on | It requires campus IT, which is outside the project's reach. |

Section 15.4 records the alternatives that were considered for sign-in.

## 6. Network path

The network path belongs to staff rollout (section 19, phase 5). Until then the owner alone uses the service, from the workstation itself or over the owner's existing administrative access (D-42).

Since 2026-12-23 this access has an https address. `tailscale serve` on the workstation holds a Let's Encrypt certificate and passes requests on to `127.0.0.1:8787`. The address is reachable only inside the owner's private Tailscale network (`docs/results/release-0.5.0-install.md`). It is not the network path for staff, which uses no outside tunnel service (N-02, D-04), and it settles none of Q-01, Q-04 and Q-05.

### 6.1 Requirements for any path

| ID | Requirement | Status |
|---|---|---|
| N-01 | Staff devices reach the service only from makerspace Wi-Fi. | Confirmed |
| N-02 | No campus IT change, and no outside tunnel service. | Confirmed |
| N-03 | Moving the workstation onto the makerspace network later must be a small change. | Confirmed |
| N-04 | Staff devices always use one hostname. | Proposed |
| N-05 | TLS terminates on the workstation. Anything in between only forwards encrypted bytes. | Proposed |
| N-06 | The workstation accepts inbound connections on TCP 443 only, and only from the entry point. | Proposed |
| N-07 | Presence on the network alone grants nothing. Every use of the model, every record and every admin function requires a device key, or for the dashboard a manager's browser session. The booking page needs a session that began with a student ID or a code (section 10.5). Enrollment requires a student ID that matches an active account (section 5.2). | Proposed |

### 6.2 Current path: an entry point on makerspace Wi-Fi

The workstation cannot join makerspace Wi-Fi yet. Until it can, an entry point on that network passes connections through.

A forwarder must reach both sides. Currently nothing on makerspace Wi-Fi can reach the workstation, so a method must provide that reach. The direct method is chosen (D-35, Confirmed), because it is the simplest and adds no equipment. The choice is subject to test V-01, and whether the method works today is open (Q-01). The dial-out tunnel is the only fallback.

| Method | Operation | Precondition |
|---|---|---|
| Direct (chosen) | Laptops connect to the workstation's campus address through the makerspace router. | The only block at present is the workstation's own firewall. |
| Dial-out tunnel (fallback) | The workstation opens a WireGuard tunnel to the makerspace router and keeps it open. The router passes port 443 into the tunnel. | The workstation can reach the makerspace router's campus-side address, and campus IT approves the tunnel (Q-15). |

Both methods pass traffic at the TCP level (N-05).

In the direct method the makerspace router is the entry point. The workstation sees every staff connection arrive from the router's campus-side address, and the firewall rule in section 6.6 allows that one address.

The dial-out tunnel uses the router that the lab already runs, so it adds no equipment. It does link two networks with a tunnel that the project runs. Whether campus IT's approval covers that is open (Q-15), and the tunnel is not used unless campus IT approves it. The direct method, and the later move in section 6.3, do not raise the question.

Under the dial-out tunnel the router holds the tunnel's key, and its listener accepts only the workstation's key.

If the direct method fails and the tunnel is not approved, staff rollout waits until the workstation joins the makerspace network (section 6.3), where traffic does not cross between networks.

### 6.3 Future path: the workstation on the makerspace network

1. The workstation is given a fixed address on the makerspace network.
2. The hostname is pointed at that address.
3. The firewall rule is changed to accept port 443 from the makerspace network.
4. Traffic no longer crosses between networks. A dial-out tunnel, if one was in use, is taken down.

Nothing else changes. The certificate and the client's shipped configuration name the hostname, and the hostname stays the same (D-23, Proposed).

### 6.4 Hostname, DNS and certificates

Proposed, pending Q-04.

- **Hostname.** One name in a domain the lab controls, for example `agent.example.org`. It is set in the client's shipped configuration (section 9.3) and can change with a client update.
- **DNS.** A public DNS record points the name at the address that staff laptops connect to. For the direct method that is the workstation's campus address. For the dial-out tunnel it is the makerspace router's address on makerspace Wi-Fi. Staff laptops use many DNS configurations, and some bypass the router's DNS, so a public record works for all of them. Some routers and resolvers discard public DNS answers that point at private addresses. Test V-09 covers this, and the makerspace router can exempt the hostname if needed. The record gives an outsider no useful information, because the firewall accepts connections only from the makerspace network.
- **Certificate.** Issued by a public certificate authority through a DNS challenge. The workstation cannot be reached from the internet, so the usual web challenge would fail. Caddy handles issuance and renewal. Its DNS support is an add-on module, so the project builds Caddy from pinned source and records that build's checksum.
- **DNS token.** The workstation holds a DNS API token for the challenge. It is limited to the challenge record, so a stolen token cannot repoint the hostname. Few providers offer a token scoped that narrowly. Where the provider cannot, the challenge name is delegated to a separate zone that holds nothing else.

TLS is required on every path, because device keys and student IDs cross a shared Wi-Fi network.

The hostname will appear in public certificate logs. That is acceptable. The design never treats the address as a secret.

### 6.5 Listening interfaces

| Process | Listens on | Reachable from |
|---|---|---|
| Reverse proxy (not built, waits for Q-04) | TCP 443 on the workstation | The entry point only |
| `tailscale serve`, until rollout | An https address in the owner's Tailscale network | Devices in that network |
| Control service | Loopback (`127.0.0.1:8787`) | The reverse proxy, and `tailscale serve` until rollout |
| Detailed health check of the control service | Loopback (`127.0.0.1:8788`) | Programs on the workstation |
| Booking page, until it moves to the rented server | Loopback (`127.0.0.1:8790`) | `tailscale serve`, which passes `/book` on to it |
| Basalt | Loopback (`127.0.0.1:8080`) | The control service, with an API key. One computer of the owner, through an SSH tunnel (section 12.5). |
| Database | A file | The control service |

On a rented server, as planned, the booking page needs no interface here, because the control service calls it (section 10.5). For now it runs on the workstation, for the owner's private network only.

### 6.6 Firewall

Windows Defender Firewall blocks all inbound traffic by default. The design adds one rule, which allows TCP 443 from the entry point's address. That rule belongs to the network path, which is not built yet.

Outbound traffic is allowed. Certificate renewal and updates require it, and so do the alerts and problem reports to an address outside the lab, when one is set (section 13.5).

Campus IT does not manage the workstation, so a local rule holds. The rule and the DNS record depend on two addresses, the workstation's campus address and the makerspace router's campus-side address. Whether the two addresses are fixed is not known. Test V-01 records how they are assigned, and the design treats a change as a failure mode with a written remedy (section 13.3).

### 6.7 Supervisors and remote administration

Supervisors install the client like everyone else and reach the admin screens on makerspace Wi-Fi. Whether they also need the admin screens from the office network is open (Q-05).

Remote administration of the workstation is outside this system. The owner may use existing administrative access to reach the service before rollout (section 19). Nothing that staff use depends on it.

## 7. Model serving

### 7.1 Basalt settings

Proposed, except that Basalt itself is Confirmed (D-55). The defaults come from Basalt's documentation for 0.11.0, the version in use. The values were read back on the workstation on 2026-12-24 (`docs/results/release-0.6.0-install.md`). The acceptance runs, on Basalt 0.7.2, confirmed that a request without the key is refused and that one request runs at a time. The rest of V-27 is still to do.

| Setting | Value | Reason |
|---|---|---|
| Listen address | `127.0.0.1:8080`, the default (`host`, `port`) | Basalt is never reachable from the network (D-11). |
| API key | Set with `--api-key-file`, which names a file that only the Basalt account and the owner can read. Basalt reads no environment variable for the key, and the key itself is never a process argument. | Other users and programs on the workstation cannot use the model. |
| `max-running` | 1, the default. 4 with four seats | The number of requests that Basalt runs at the same time. It is never lower than the number of seats (S-21), or people with a seat wait for each other. |
| `conversation-cache-mib` | The default, which Basalt derives from the free system memory. 16,384 with four seats | Holds the conversations that are not running, so that a person's next request does not read the whole conversation again. |
| `kv`, set for the model | `fp16`. `int8` with four seats | The four running conversations share one memory pool. With `int8`, it held four conversations of 400,000 tokens in the measurement of 2026-12-27, and not five. |
| `max-context` | 600,000 | Basalt's default is 8,192. The service tells clients 470,588 tokens, because OpenCode 2.5.1 keeps 15 percent in reserve and then compacts a conversation at about 400,000. |
| `fit-max-tokens` | On | Basalt shortens a `max_tokens` that is larger than the remaining context. By default it refuses the request with status 400. |
| Conversation cache disk tier (`conversation-cache-disk-mib`) | 0, the default, which turns it off | When on, it writes conversations of 8,192 tokens or more to disk. |
| `--request-lines` | Off, the default | When on, it writes a line for each request to the console. |
| Totals file (`totals-file`) | `none` | By default Basalt writes a totals file next to its config. The design writes nothing to disk that it does not name. |
| Engine log | Always written, to `engine.log` in the model's cache folder in the Basalt account's profile. It has no switch. | V-15 checks that it holds no prompt or reply text. |
| Trace dumps and the expert profile | Off, the default (`trace-ring`, `expert-profile-save`) | A trace dump needs the flight recorder, which `trace-ring` turns on. `POST /v1/trace`, which writes one, is never passed through by the gateway. The expert profile does not exist for the present model. |
| Idle unload and sleep (`--idle-unload`, `--idle-sleep`) | Off | The model stays loaded, so a turn never waits for a load. |
| Remote image links | Refused by the gateway (section 7.2). `image-remote-only` is not set. | By its documentation, Basalt fetches any web address and reads any file its account can read when a request comes from the same machine, as the gateway's requests do. The gateway's refusal is therefore what prevents it. |
| Update check | Open. Basalt's documentation names no update check and no switch for one. | Updates are manual and pinned. Basalt had no outbound connection when it was looked at once, on 2026-12-24. V-27 still has to watch it over time. |
| Web console | Served on the same port, the default | By its documentation, the page loads without the key and its data needs the key. Its Requests page shows recent requests with their text, which the server keeps in memory until it restarts. The gateway does not pass it through. |
| Tunnels, web search, MCP servers | Not configured | They are not needed, and each one widens what the engine can reach. |
| Version | Pinned. The release archive `basalt-vX.Y.Z-windows-x64.zip` of a named release is downloaded, and its SHA-256 is recorded. `uv sync` installs the Python packages that its `uv.lock` pins into Basalt's own virtual environment. | Releases are published every few days. |

Basalt has no installer and no desktop application. It runs from its release archive with a virtual environment of Python 3.12 to 3.14, and needs a current NVIDIA driver and the two cuBLAS 13 libraries beside `basalt.exe` or on the path. `basalt serve` starts the Python server as a child process. The model files are Basalt's own `.basalt` packs, not GGUF files (section 7.3).

**What is on the workstation.** No installation of Strata was found on 2026-12-24. The scheduled task "IRL Strata", its start script, the account `irl-strata` and the key file keep their names from Strata, and they now start Basalt. The design gives the Basalt account read and execute access only, in a shared folder under `%ProgramData%` (section 13.1). The engine and the model packs lie elsewhere, in a folder at the root of the drive. Since 2026-12-24 only administrators and SYSTEM can change that folder, apart from the subfolder `state`, which the Basalt account can change. The key file and the start script also have the rights that the design asks for.

Basalt's documentation mentions no outside security audit, and Basalt is a young fork of a young project. The design treats it as a component that may have flaws. Apart from the owner's direct access (section 12.5), nothing reaches it except the control service, and only chat completion requests pass through.

Basalt's Windows notes state that the driver counts every GPU allocation and all page-locked memory against the commit charge. The page file must therefore be large enough to cover it. With the present model loaded, the commit charge was 31,389 of 106,407 MiB on 2026-12-24, and about 54 GiB of system memory was free. The notes also describe a TDR timeout on a GPU that drives a display. Whether the RTX 5090 drives one is not settled: the NVIDIA driver reports no active display, but Windows reports a display mode on it.

**Several seats.** The three settings that name four seats are changed together, before the seats are raised, as described in Part 4 of `docs/runbooks/workstation-install.md`. In a measurement on 2026-12-27, four people received about 96 tokens per second each, with conversations of 90,000 to 390,000 tokens. The engine's process ended unexpectedly once in about 330 requests of that measurement. The lab therefore raises the number of seats only after V-28, which passed on 2026-12-28: 9,636 requests in ten hours, with no such end and no failed request (`docs/results/four-seats-tests.md`).

A Basalt upgrade consists of reading the release notes, unpacking the new archive beside the previous one outside lab hours, building its virtual environment, running `basalt doctor` and the smoke check (section 7.3), and keeping the previous version for rollback.

### 7.2 The gateway

The gateway is the part of the control service between clients and Basalt. Proposed.

- It exposes two endpoints to clients: `POST /v1/chat/completions` and `GET /v1/models`. Basalt's other endpoints (status, metrics, slots, logs, the state stream, sleep, wake, VRAM and trace) and its web console are never passed through.
- It answers `/v1/models` itself with one stable model name. Clients do not change when the model does.
- It publishes the model's limits (context size and output cap) with that name. The plugin applies them at startup, so the client trims history at the correct point after a model change (V-06).
- It copies only known fields from each request, sets the model name, and caps the output length. Bodies over a size limit are refused.
- The output cap (131,072 tokens, D-50) covers reasoning and answer together. It was 32,768 until 2026-12-24. Basalt's `answer-room` setting, `auto` by default, keeps output tokens for closing the thinking and for the answer. By Basalt's documentation it keeps a quarter of a cap of this size, 32,768 tokens. This has not been measured on the workstation (V-27). `fit-max-tokens` is on, so Basalt shortens a cap that is larger than the remaining context. The gateway relays the status 400 for a prompt that is itself longer than the context.
- The cap limits how long one reply can hold the machine, but only loosely. At the 67 to 277 tokens per second seen on 2026-12-24 (section 7.3), a reply of the full length takes between about 8 and 33 minutes, which can be longer than a 15-minute turn. When a turn ends, its running reply has the handover grace of 60 seconds to finish and is then cut off (S-13). A second request of the same person, such as one from a second window, waits behind the running one. The client gives up on it after 3,600 seconds (PA-63), which covers one reply of the full length ahead of it. Behind two such replies at the slowest speed it still gives up. Clients have this limit since release 0.6.1. Those of release 0.6.0 and earlier give up after 900 seconds, a limit chosen for the earlier cap. The gateway sets no reasoning budget of its own.
- It passes at most one request of each person to Basalt at a time, and at most as many in total as there are seats (S-21), in the order of their arrival. A request that waits for the person's own running one does not hold up the others.
- It refuses remote image links.
- It always asks Basalt for a streamed reply. A streamed client request is passed on line by line as the reply arrives. For a client that asked for a plain reply, the gateway assembles the standard chat completion from the stream in memory and returns it when the reply ends. The assembled reply drops a tool call that the output cap cut off. If the client disconnects, the gateway closes the upstream connection so Basalt stops generating. Basalt logs a request ended this way as `disconnect`. V-04 passed on Strata and is still to be repeated on Basalt.
- It times out a reply that stalls. Because every upstream reply is a stream, a hang shows as silence. The wait for Basalt's first byte is limited to 300 seconds, which covers a reload of the model after an engine crash. The present model loads in about 34 seconds. Qwen3.8-Flash-Next took about 222 (phase 1 acceptance run, 2026-12-11). Once the reply has started, 60 seconds of waiting for Basalt without a byte end it. Both are admin settings. A client that reads nothing for as long is cut off too, so that it does not hold the machine.
- A cut-off reply never looks complete. When Basalt stalls, breaks off, or ends a reply without a finish reason or `[DONE]`, a streamed client receives a last event with the error `model_unavailable` and then a normal end of the stream, which OpenCode repeats. A plain client is answered `model_unavailable`. A reply cut off by the end of a turn or by a disabled account breaks the stream instead, and the plugin tells the person why.
- An error that Basalt reports inside its stream is answered `model_unavailable` to a plain client and recorded as an error for every client. The error forms the gateway recognizes were Strata's. Basalt's are still to be checked, when V-03 is repeated. A streamed client receives Basalt's own error event. Only the fact of the error is recorded, never its message.
- Basalt returned `usage` on the plain and the streamed replies of the phase 1 run. It documents a `timings` object with fields of its own (`prompt_ms`, `decode_ms`). The gateway reads the reasoning text from `reasoning_content`. V-03 has not been repeated on Basalt. The counts in section 11.2 come from `usage`, which arrives at the end of a reply. **A cancelled or cut-off reply therefore counts no tokens,** only its time.
- After each reply it records counts and timings (section 11.2). It never records the text, and no setting enables content logging.

Errors use one format that OpenAI-compatible clients already understand.

```json
{
  "error": {
    "code": "machine_busy",
    "message": "The machine is in use by Person A until 3:00 PM. You are 1st in line.",
    "details": {
      "free_at": "2026-12-01T21:00:00.000Z",
      "queue_position": 1,
      "reason": "held",
      "free_at_may_move": false
    }
  }
}
```

| Code | Meaning |
|---|---|
| `machine_busy` | Someone else holds the machine. The reply includes when the machine should be free, and the caller's queue position if the caller is in the queue. A refused request does not place the caller in the queue (section 4.5). |
| `turn_ended` | The caller's turn ended while a request was waiting. |
| `model_unavailable` | Basalt is down or still loading, stopped answering, or reported an error in its reply. While the model is not loaded, the reply asks the client to wait 45 seconds before each retry, so that OpenCode's retries outlast a restart of Basalt by the watchdog. |
| `account_disabled` | The account or device key is no longer valid. |
| `client_too_old` | The client must be updated first (D-26). |

`machine_busy` and `turn_ended` carry the HTTP status 423, which OpenCode does not retry by itself (V-05). The other codes, such as those for a refused enrollment or booking, are in `shared/src/errors.ts`.

### 7.3 Model selection

Confirmed (D-49). The owner has chosen Muse Glimmer 1.5 (30B), from direct use. It replaced Qwen3.8-Flash-Next at IQ3_S quantization on 2026-12-23. No benchmark decides the choice, and no test gates the build.

Basalt does not run GGUF files. It runs its own `.basalt` packs. The workstation serves the NVFP4 pack that Basalt's author publishes as `jesdga/Muse-Glimmer-1.5-Basalt`, under the model name `muse-glimmer-1.5-30b`, which the `alias` setting gives it. The model reads images. Video is off, because FFmpeg is not installed. Every acceptance run on Basalt used version 0.7.2 with an IQ3_S pack of Qwen3.8-Flash-Next that was converted locally. That version, its configuration and its pack are kept on the workstation. The question of which published pack of that model replaces the converted one (Q-24) no longer applies.

The engine allows a context of 600,000 tokens. The service publishes 470,588 and caps output at 131,072 tokens (D-50). These values are set in configuration. `docs/results/release-0.6.0-install.md` records them with the pack's SHA-256 and the steps in which they changed. The control service does not depend on which model runs behind it.

No latency baseline exists for Basalt with either model. The one in `docs/results/latency-baseline.md` was measured under Strata with Qwen3.8-Flash-Next. With the prompt read cold, the first token of a 30,000-token prompt arrived after 6.29 seconds at worst, and of a 10,000-token prompt after 3.18 seconds. The owner measured about 100 to 120 tokens per second of generation in the same setup. The engine's log of a test on 2026-12-24 gives a first impression of the present model: a cold prompt of 45,589 tokens was read in 4.0 seconds and one of 399,193 tokens in 114 seconds, and replies ran at 67 to 277 tokens per second, slowest above 400,000 tokens. The baseline is taken again with the present engine and model, and later changes are compared against it. The baseline is a measurement and gates nothing.

V-02, V-03, V-04, V-15 and V-26 have not been run on Basalt 0.11.0 with Muse Glimmer 1.5 either. V-02, and V-15 with the service in the path, passed on Basalt 0.7.2 with Qwen3.8-Flash-Next. V-03 and V-04 passed on Strata only. V-26 has not been run at all.

Basalt 0.11.0 lists these model families: Qwen3.8-Flash-Next, Qwen3.8-27B, Qwen4-35B-A3B, Qwen3.6-35B-A3B, DeepSeek-V4.1-Flash, Hy4-Flash, Inkling 2 Mini, ERNIE-5.5-Flash, Gemma 4, GLM-5.3-Flash, Mistral 5 Nano and Muse Glimmer 1.5. The present model fits on the graphics card entirely. Which larger packs fit depends on the workstation's 64 GB of system memory, because Basalt keeps part of a large model there or reads it from the SSD.

After every Basalt upgrade a short smoke check is run: a few real requests through the client, with time to first token and tokens per second noted. The engine log is also checked to confirm that the conversation cache's disk tier is still off.

### 7.4 Engine replacement

The gateway uses the OpenAI chat completions format with the engine. Any engine that supports that format can replace the current one with no client change. Strata was replaced by Basalt this way (D-55), and Strata remains the fallback project if Basalt stalls or breaks. It is no longer installed, so the way back that is ready on the workstation is Basalt 0.7.2. The bench toolkit is less portable: some of its probes read Strata-only fields and endpoints, which are adapted before the Basalt session (section 16).

## 8. The control service

One custom service runs the server side (D-09, Confirmed).

### 8.1 Modules

| Module | Responsibility |
|---|---|
| Identity | Accounts, enrollment with a student ID, one-time codes, device keys, and profile files (section 5). |
| Scheduler | Bookings, turns, the queue, and timers (section 4). |
| Gateway | The turn check, request filtering, the proxy to Basalt, and usage counts (section 7.2). |
| Records | Request records, projects, security events, the audit log, and retention jobs (section 11). |
| Telemetry | Samples the GPU readings of Basalt's status endpoint every 15 seconds (section 10.3). |
| Statistics | Works out the figures of the Usage, Hardware and System screens and of the dashboard. |
| Dashboard | Draws the managers' web page (D-58), in the look of OpenCode's default theme. |
| Booking site link | Asks the booking page for people's requests and answers them (D-62, section 10.5). |
| Operations | Alerts, backups, log files, and the detailed health check (sections 11.6 and 13). |

One process contains them all. They share one database and one in-memory view of who holds the machine. The process has one thread, so a statistics page over a whole year can hold back a running reply for about a tenth of a second.

Two more programs share the code and run outside this process with administrator rights: `irl-setup`, which creates the first accounts, installs releases and restores backups, and the watchdog (section 13.1).

### 8.2 API groups

Proposed. Every staff and admin function in the TUI goes through this API. Besides the client and its plugin, only a manager's browser, a laptop that installs the client, and monitoring call the service.

| Group | Caller | Credential | Examples |
|---|---|---|---|
| `/v1/*` | The client | Device key | Chat completions, model list |
| `/api/client/*` | The plugin | Device key | Status, queue, calendar, bookings, "I'm here", "still here", release, extend, declared project, own usage records, own devices, one-time codes, the browsers signed in to the booking page, own profile file, the usage rules and the notice, a problem report |
| `/api/device/*` | The client, before it has a key | A student ID, and a one-time code where one is required. Rate limited. | Enrollment |
| `/api/admin/*` | The plugin, for an admin | Device key of an account with the admin role. The role is checked on every call. | People, roles, one-time codes, devices, profile files, projects, bookings, the current turn, maintenance, settings, usage statistics, hardware readings, system state, alerts, problem reports, backups, security events, the dashboard's viewers, audit log |
| `/dashboard/*` | A manager's browser | A personal link that works once within 7 days, then a session cookie that ends 180 days after the last visit | The managers' page (D-58) |
| `/install/*` | An installer or `irl-update` | None. The files hold no secret and are signed. | The client part of the newest release that was installed (section 9.4) |
| `/healthz` | Monitoring | None | Up or down, with no details |
| `/health/detail`, on a loopback port of its own | The watchdog | None | The engine's state, maintenance and the start time (section 13.1). It has its own port because a reverse proxy on the same machine makes every request arrive from loopback. |

Every request body is checked against a schema before any other code processes it. The same schemas are shared by the service and the plugin. The service checks strictly. The client reads replies tolerantly, because the two are updated at different times: an unknown value reads as unknown and offers no action, an unknown card or event is dropped, and the status line says so when the versions do not match.

All staff traffic reaches the service from one address, the entry point's, so rate limits are never keyed on a network address alone (D-32, Proposed). Enrollment attempts are limited for each account, and a service-wide cap is set well above normal lab use (section 5.6). A person on the Wi-Fi who fails deliberately can delay new enrollments. That person cannot lock out a device that is already enrolled.

### 8.3 Live status

The client keeps one server-sent events connection open for each open folder. It carries status changes: a turn granted, minutes left, a card due, a new queue position, a new-device notice. If that connection fails, the client polls every few seconds.

The same connection is the "still open" signal for queue members (S-18).

### 8.4 Data model

Proposed.

| Table | Contents |
|---|---|
| `users` | Display name, keyed hash of the student ID, role, status, first enrollment, and whether new devices require a code |
| `profiles` | One Markdown profile file per account, with the time and the author of the last change |
| `enrollment_codes` | Hash of the one-time code, the account it is for, expiry, who issued it |
| `devices` | Hash of the device key, account, device name, platform, time of enrollment, last used |
| `projects` | The project list that people choose from |
| `bookings` | Owner, start, end, state, project |
| `queue_entries` | Who is waiting, when they joined, their last contact, and when the machine was offered to them |
| `maintenance_blocks` | Blocked-out time, who created it, and when it was removed |
| `outages` | When the service or the model was down, so that timers can be paused and time credited (S-22) |
| `scheduler_state` | One row with the heartbeat time and the maintenance switch |
| `turns` | Holder, kind (booked or walk-up), start, end, why it ended |
| `turn_projects` | The projects that each turn served, with counts, kept after request rows expire |
| `requests` | One row per model request: person, turn, project, outcome, counts and timings |
| `hardware_samples`, `hardware_hourly` | GPU readings, and their hourly averages and highest values |
| `daily_totals`, `daily_project_totals` | Totals per person and day, and per project, kept after request rows expire |
| `viewers`, `viewer_links`, `viewer_sessions` | The dashboard's viewers, with hashes of their unused links and of their browser sessions |
| `browser_codes`, `browser_sessions` | Sign-in to the booking page (D-62): hashes of the unused codes and of the sessions. A code has the device that made it. A session has its account, and the device when a code began it (D-63) |
| `backup_runs`, `alerts` | The result of each backup, and each alert with who marked it as read |
| `reports` | Problem reports: who sent each one, its text and technical details, when it was marked done (D-66), and when it was sent outside the lab (PA-519) |
| `security_events` | Failed enrollment attempts, rate-limit hits and similar events |
| `audit_log` | Admin actions and device enrollments: who did what, to what, and when |
| `settings` | Timers, caps and other admin settings, and the texts of the usage rules and the notice |

The audit log is append-only. Each entry stores a hash of the entry before it, so an edited or deleted row appears as a broken chain (D-28, Proposed). When old entries are pruned, a checkpoint entry carries the last removed hash, so the rest of the chain can still be verified. The service checks the chain at each start and every night, and raises an alert when it is broken.

### 8.5 Storage

SQLite in write-ahead mode, as one file with one writer.

At this scale (fewer than 15 people and a few requests a minute) that is far more than sufficient. There is also no database server to run or patch.

Only the start of the service migrates an existing database, and migrations go forward only. The setup commands that work on accounts refuse a database of another schema. A restore and `install-release` accept an older one and leave its schema as it is. The service refuses to start without a database, because an empty new one would hide the loss.

### 8.6 Configuration and secrets

- Settings that admins change are kept in the database.
- Deployment settings are kept in one configuration file: addresses, the booking page's included, folders, the engine and the model, and the sections for the watchdog, release keys and backups. Paths and backup keys are there and not among the admin settings, so that a stolen admin device cannot redirect them. The same holds for `notify_url`, the address outside the lab that receives the alerts and the problem reports (section 13.5). The folders for data, secrets, logs, client files and administrators' files may not overlap, because the service may write to some of them only.
- Secrets are split by process. The control service keeps the engine's API key, the key for the student ID hash and its key for the booking page in files that only its account, SYSTEM and the administrators can read. Basalt's configuration holds no key, and its documentation does not allow one there. Basalt reads the key from a file named by `--api-key-file`, which only the Basalt account and the owner can read. The key itself is never a process argument. The reverse proxy, once it is built, keeps the DNS token under its own account.

## 9. The client

### 9.1 Client policy

The client is stock OpenCode V2 at a pinned version, plus the IRL plugin, shipped configuration and a launcher (D-08, Confirmed). It carries no source patches. A need that the plugin, the configuration and the launcher cannot meet goes back to the owner. How each need is met is in the client plugin design (`docs/superpowers/specs/2026-12-08-client-plugin-design.md`), section 5.2.

The rules that keep it inexpensive to maintain (D-17, Proposed):

- The pinned version moves on the project's schedule: monthly, or sooner for a security fix.
- Before each release, `bun run check:opencode` must pass (Confirmed). It must also pass before a new OpenCode version is merged (Proposed). It runs the installed client in the real OpenCode program against the real service, on macOS or Linux. It is not part of CI.
- A compatibility checklist also runs before each release: sign-in and the greeting, busy handling, the status line, the cards, the screens, and the VS Code extension.
- OpenCode's TUI plugin API has changed in several releases. If a new version breaks the plugin, the plugin is fixed before the new pin ships.
- The README states that the client uses OpenCode and is not built by the OpenCode team or affiliated with it.

### 9.2 The plugin

| Part | Runs in | Function |
|---|---|---|
| Server part | The local OpenCode server | Enrollment and key storage. Adds the key and the declared project to model requests. Fetches the person's profile file at the start of a session and adds it to the agent's instructions. Adds the person's memory notes and gives the IRL model the memory tool. On a `machine_busy` or `turn_ended` reply it holds the request. If the request was a person's instruction it joins the queue. If it was an automatic request it pauses the agent and shows the Rejoin card (S-27). It sends the held request again when the turn is granted (S-25), or when the service reports that the machine has stayed free (S-27). Applies the model limits that the service publishes, and keeps the last ones for the next start. Keeps the status connection open. |
| TUI part | The terminal interface | The student ID prompt, the status line, warnings, the "Are you still there?" card, the Rejoin card, new-device notices, the project picker, and the commands and screens in section 10. |
| Start part | The terminal interface, before the input shows | Keeps a prompt that is sent during the start for the IRL model (PA-512, below). |

**Sign-in and greeting (D-51, Confirmed; D-52, Proposed).** The first time the IRL model is selected on a laptop, the plugin asks "Enter student ID for IRL Agent", with an optional one-time code line under it. After enrollment, and then once each time the client starts on the IRL model, it greets the person by name, typed out as if someone were typing into the terminal. The details are in the client plugin design, section 5.6.

**Profile files (D-41, Proposed).** The client fetches the person's profile file from the service at the start of a session and adds it to the agent's instructions (section 5.1). Only the IRL model receives it, as with memory notes. The profile then reaches the model with each request, as any other instruction does. The gateway still stores no request content (D-07). Test V-20 checks whether the plugin can add the profile at the start of a session.

**Memory (D-53, Confirmed; D-54, Proposed).** The agent saves short notes about the person's coding style, conversation style and current projects as it works, inside the person's own turn, so memory takes no GPU time of its own. Each save shows in the conversation as it happens. The notes are kept in a file on the person's laptop, never on the workstation, and admins cannot see them. At the start of a session the plugin adds them to the IRL model's instructions after the profile. Other models do not receive them. `/memory` shows, edits and turns off the notes. The details are in the memory design (`docs/superpowers/specs/2026-12-11-memory-design.md`).

**One agent for each person (D-65, Confirmed).** The plugin removes OpenCode's `subagent` tool from every request to the IRL model, and OpenCode refuses a call of a tool that was not offered. It also refuses an automation of the IRL model that would send its prompt to a new subagent, and a shell command of the IRL model that runs `irl run` or `opencode run`, which would start a second agent. The check reads the words of the command and is a guard against mistakes, so a script can still start one. Other models in the same client keep all three. OpenCode's own list of agents still offers `@explore` and similar names to the person. With the IRL model, such a name is ordinary text in the prompt.

**A prompt during the start (PA-512, Proposed).** OpenCode shows its input before it knows the folder's agents and the IRL model. An Enter pressed in that time is lost. When the start is slow, for example on a slow disk or with a virus scanner, it can also send the prompt to the first model known so far, which is a free one of OpenCode's hosted service. The person has not chosen that model, and the prompt leaves the lab. The start part prevents both. It is a small plugin of its own in `$IRL_HOME/config/plugins/irl-start`, because OpenCode sets up the plugins of that folder before it shows the first input. OpenCode shows `Loading plugins…` meanwhile. In a folder that is opened later in the same window, the input shows at once, and the start part keeps an Enter until the IRL model is there, also while OpenCode still asks git about the folder. It then sends the prompt only if the folder, the conversation and the text are the same as at the last Enter. The wait has no fixed limit, because a slow start would otherwise send the prompt outside the lab again. It ends 3 seconds after OpenCode has started all plugins of the folder. If the IRL model is still missing then, a message says so and the client works with the models it has. This happens when a personal setting removes the IRL model. A kept Enter is not sent in that case. The text of `irl --prompt`, which OpenCode sends by itself, goes to the model that is left. The setup replaces this folder with each version and leaves other plugins beside it alone.

**One instance per folder.** OpenCode runs the server part once for each folder that is open in a window, and each instance has its own status connection and its own held requests. The window shows one instance and sends every button and command to it: the one with a paused request, else the one with a waiting request, else that of the folder in which the client started.

**Lost connections (D-59, Confirmed).** A request that cannot reach the service is answered with status 503, which OpenCode retries for about 80 seconds, so a short loss of Wi-Fi or a restart of the service does not end an agent's run. The plugin writes failures to a small local file: the time, the operation and a code, never content.

**What a request carries.** Only the headers that the service reads: the content type, the device key, the client's version and the project. The runtime adds its own, such as `Host` and `User-Agent`.

Tests V-05, V-06, V-19 and V-20 confirmed these mechanisms (`docs/results/phase-3-client-tests.md`). A need the plugin cannot meet goes back to the owner (D-08).

### 9.3 Shipped configuration

Proposed (D-25).

| Setting | Value | Reason |
|---|---|---|
| Default model | The IRL service, by hostname | It is the model the lab provides, and the client starts on it. |
| Other providers | Available, as in upstream OpenCode | The client keeps OpenCode's other providers (D-44, Confirmed). |
| OpenCode's hosted services | Available as other providers (D-44) | Its Zen and Go subscriptions and its free models are providers like any other. |
| OpenCode's own memory | Off (`experimental.home_memory` is `false`) | The IRL plugin keeps its own notes, for the IRL model only (section 9.2). |
| Model for titles and other helper calls | The model of the provider in use. For the IRL model, the plugin makes the title from the first prompt, without a request. | A helper call never goes to a provider the person did not choose. |
| Built-in updater | Off | The launcher turns OpenCode's own updater off. Staff run the version the project pinned, and the lab's signed releases bring a new one (section 9.4). |
| Web search | On, without a question (`websearch.provider` is `random`) | The agent looks things up without interrupting the work. The search moves to another provider on a rate limit, a used-up quota or an error that the search service reports. |
| Fetching a web page | Without a question. A web request of a script that sends data asks first. | Same reason. The risks are described below. |
| Pairing OpenCode's server with another device | Refused | It would open the local server to others (section 9.5). |
| Shell commands in the project | Run without a question | A question before every command interrupts the work, and people then approve without reading. |
| Shell commands that delete, push, use administrator rights, name a web address or touch `.opencode` | Ask first | A local model makes more mistakes than a frontier one, and these are hard to undo or reach beyond the project. |
| Files outside the project folder, also in a shell command or through a link | Ask first | Same reason. |
| Files inside a `.opencode/` folder | Ask first before an edit | A plugin written there runs with the person's rights (section 9.7). |
| Files inside a `.git/` folder | Ask first before an edit | `git` runs the hooks there, and the programs that its configuration names. |

**Shell commands.** The owner decided on 2026-12-24 that commands in the project run without a question. Release 0.6.2 is the first with this change. Up to release 0.6.1, every shell command asks first. Three parts work together:

- **The shipped rules.** One rule allows every command, and the rules after it ask before the exceptions. They cover `rm` and its Windows counterparts, `find -delete` and `--delete`, the `git` commands that discard work, `git push`, `sudo` and `runas`, an address with `://`, programs that contact another computer (`curl`, `wget`, `ssh`, `scp`, `rsync` to a host and their PowerShell counterparts), and any mention of `.opencode`. Since release 0.9.0, as a result of V-23, they also cover `/dev/tcp`, a command that names `.git/hooks` or `.git/config`, and more senders of PowerShell. The `git` commands are `clean`, `reset --hard`, `restore`, a forced `checkout` or `switch`, `checkout` with `--` or `.`, `branch -D`, and `stash drop` and `clear`. `git checkout <file>` without `--` looks like a change of branch and does not ask. OpenCode matches each command of a line on its own, so `npm test && rm -rf build` asks.
- **What the plugin judges itself (since release 0.9.0, V-23).** A rule matches text, so a rule for `ping` would also ask about `grep ping src`. The client's plugin therefore reads the command and judges each program by its name and arguments, also behind `env`, `xargs`, `timeout`, `find -exec`, `npx` and the like, and in another shell. It asks each time, without "Always allow", before:
  - a program that sends, looks up or publishes something: `nc`, `telnet`, `ftp`, `sftp`, `socat`, `openssl s_client`, `rclone`, `aws s3`, `mail`, `nslookup`, `dig`, `host`, `ping`, `docker push`, `vercel`, `publish` of npm, pnpm, yarn, bun, cargo, uv and poetry, and others. The list is in `plugin/src/core/risky.ts`
  - every command of `gh` except those that only read
  - a command that shows a stored password or token, such as `gh auth token` or `git credential`
  - a command that stays on the computer or erases a disk, such as `crontab`, `launchctl load` or `diskutil erase`
  - a `git config` or `git -c` that changes a setting, except a few that start no program, such as `user.name`; `git remote add` and `set-url`; a template with hooks; and a repository on another computer in the form `host:path`
  - a command that changes `.git` from a folder in it or through a link
  - a command that nobody has seen: a shell that runs what another program gives it, such as a decoded command, or a program whose name is made while the command runs

  The question shows the whole command, and a yes settles OpenCode's own question about that command too. The plugin also gives the rules the plain name of a program that is written in another way, such as `curl.exe` on Windows, `RM` on macOS or `X=rm; $X`.
- **The question for other folders.** OpenCode looks only at the folder a command starts in and at its `cd`. The client's plugin therefore also reads the paths in the command, and in a command that is passed to another shell. For a path outside the session's folder and its project it asks OpenCode's own question for that folder, whose "Always allow" lasts for the project. The scratch folder of OpenCode needs no question, neither for a command nor for the file tools. The devices in `/dev` need none in a command. Since release 0.9.0 the plugin follows links: a command that names a link out of the project, also through `$PWD` or a variable, or a simple pattern such as `docs/*` or `docs/{a,b}.md` that matches one, asks for the folder the link leads to, and so does a command that starts in a linked folder. The Python of a virtual environment, such as `.venv/bin/python`, does not ask. The plugin also asks before a command that runs inside a `.opencode/` folder, because the shipped rules see neither its start folder nor its `cd`.
- **Automations.** An OpenCode automation runs later, with nobody present. The plugin makes OpenCode ask once when the agent creates one, whether it stores a command, a script or a prompt. The commands that a prompt then leads to follow the same rules as any other.

These rules read the text of a command. They guard against mistakes and are not a sandbox. A script or program that a command starts can still delete files, reach the network and use other folders without a question, and so can a command that hides a path in a variable. The second and third part need the client's plugin. If it does not load, the IRL model does not work, and with another model only the shipped rules apply. A person who wants a question before every command sets it as `docs/runbooks/client-settings.md` describes.

**Web access.** The owner decided on 2026-12-24 that the agent fetches web pages and searches the web without a question. Release 0.7.0 is the first with this change. Up to release 0.6.2, every page fetch asks first and web search is off. The Title and Summary agents still have no web tools. The decision has these consequences:

- A search query goes to an outside company: Exa, Firecrawl, Parallel, Tavily or TinyFish. The client chooses which one, and the person is not asked. When Claude Agent is connected, OpenCode adds it to the same choice. A search can then also go to Anthropic through the person's own Claude plan. OpenCode's plugin API has no way to remove a search provider, so the client cannot prevent this. The query can hold text from the project or the conversation.
- A page or a search result can try to steer the agent.
- The address of a page that the agent fetches goes to an outside server. An address, or a header that a script sets, can carry project text there without a question, for example when a page has steered the agent.

A script that the agent runs with the `execute` tool can also make web requests, under the same permission as a page fetch. The client's plugin asks before such a request when its method is not `GET` or `HEAD`, because it can send data or change something. It asks each time, also after "Always allow" and when a person's own rule allows page fetches.

The questions about shell commands remain, including those for a command that names a web address or uses a program such as `curl`. They do not limit the two web tools. A person who wants a question before each fetch or search, or neither tool, sets it as `docs/runbooks/client-settings.md` describes.

The permission settings are defaults, and a person can relax them on their own machine. A person's own `opencode.json` can loosen the client's rules on that person's laptop. Its permission rules for an agent come after the shared rules of the shipped file, and its policies come before the shipped ones, so it can also allow pairing. This is accepted, because the client is not trusted (section 4.5): the service enforces its own limits whatever the client's configuration says. For the default model, web search, the `experimental` settings and the permission rules shared by every agent, the shipped file is read last and wins.

The IRL model is the default, and it is the only model the sharing rules apply to. Other models stay available (section 9.8). People can still add their own MCP servers, plugins, skills, agents, commands and `AGENTS.md`. They go in the client's configuration folder, `$IRL_HOME/config`, where OpenCode loads them. Settings, MCP servers and plugins go in `$IRL_HOME/config/opencode.json`. The setup creates this file when it is missing and never changes it after that, and it replaces `opencode.jsonc` in the same folder each time it runs. `irl mcp add`, `irl plugin add` and `irl plugin remove` edit the personal file. The instructions for staff are in `docs/runbooks/client-settings.md`.

Test V-17 lists what the client itself contacts on the network, at startup and during a session. It ran with web search off and did not use the page fetch tool. The pages that the agent fetches and the searches it makes are further contacts, which the person does not choose one by one.

### 9.4 Installation and updates

Proposed (D-26). Everything in this section is built. Release 0.5.0 was the first one signed with the release key, and was installed on the workstation and on one Mac. The workstation has run release 0.9.0 since 2027-01-02. It replaced release 0.8.1, which was installed on 2026-12-31. No release has been given to staff yet.

- The service publishes the client part of a release at `/install/`. A short script for each operating system checks the release's signature and starts its installer. That installs the pinned OpenCode from its official source, checked against a checksum recorded in this repository, with the plugin, the configuration, the launcher and, after a question, the VS Code extension copy.
- The first installation trusts the address it came from, so the script shows the fingerprints of its keys for comparison. On Windows the installer adds `irl` to the `PATH`. On macOS and Linux it asks once before it does (Confirmed).
- The launcher is the command staff run. It is `irl` (D-56, Proposed). It starts the pinned OpenCode with the client's own configuration, data folders and service settings, so a personal OpenCode installation is untouched, and it turns off the updater and the model catalog fetch, two outside contacts the person did not choose. The agent's page fetches and web searches stay on (section 9.3). It also sets `OPENCODE_DISABLE_PROJECT_CONFIG=1` and `OPENCODE_DISABLE_CLAUDE_CODE=1`, so a repository's configuration and the person's Claude Code files stay out of the client (section 9.7). It records the person's own `OPENCODE_CONFIG_PROJECT_DISABLE` in `IRL_ORIGINAL_OPENCODE_CONFIG_PROJECT_DISABLE` and unsets it, because a value of `0` would override the first variable. The other variables of the person that it replaces are recorded in the same way, and the plugin gives commands that the agent runs the person's own values back. It runs OpenCode with a private server, and passes `irl mcp add` on with `--global`, so the server is added to the person's own configuration and not to the current folder. Before it opens the full client, it checks for a repository's OpenCode plugins and asks first (section 9.7).
- The project's own parts are built from tagged commits and signed. The signing key is kept off shared machines.
- The owner is the only holder of a release key (Confirmed, 2026-12-22). A laptop takes over a new list of keys only from a newer release that a key it already trusts has signed. The list may hold two keys, so the key can be replaced without breaking old installers while it is still safe. If the only key is lost or exposed, no update can bring a new one: it is written into the trust file of the workstation and of every laptop by hand (`docs/runbooks/release.md`). An offline copy of the key file, protected by its passphrase, is therefore kept. The owner has tested it.
- The client's version is the IRL release version, which the plugin sends with each request. The service publishes a recommended and a minimum client version. A client below the minimum receives `client_too_old`.
- `irl-update` is the installer kept on the laptop. It installs the lab's current release when that is newer. It trusts the keys on the laptop and not the server, refuses an older release, and keeps the person's `opencode.json`, `cli.json` and sign-in. It asks first when an `irl` is open, because an update stops a request that waits or runs there. `irl-update --previous` goes back to the version before, without the network.
- **Automatic updates (D-64).** From release 0.7.0 on, the launcher runs `irl-update --auto` each time the full client starts, and then opens the installed version with the same arguments. Subcommands such as `irl run` never update.
  - The check trusts the same keys and refuses the same releases as `irl-update`. It installs only a release that is newer than every one installed on the laptop so far, so a release that a person left with `irl-update --previous` does not come back by itself.
  - The check ends after 4 seconds at most. The limit does not cover the download of a newer release, which holds up the start. Ctrl+C skips the update.
  - It asks nothing. While another `irl` is open, or when the laptop cannot tell, nothing is installed, and the next start tries again.
  - After a failure the installed version starts, and one line names the cause. A laptop that cannot reach the service, or whose network is too slow for the check, gets no message. A download that receives nothing for 30 seconds ends.
  - A release whose download or installation failed is not tried again by itself for a day, because each try downloads about 100 MB. `irl-update` tries it at once. An update that the person skipped, or that another open `irl` stopped, is tried again at the next start.
  - Of two starts at the same moment, one updates and the other waits for it. Every other command that changes the installation, such as `irl-update --previous`, also waits its turn (PA-489). In a folder that cannot lock files, such as some network drives, nothing is updated by itself, and `irl-update` works as before.
  - An installation from the repository, and a first installation whose questions are still open, are left alone.
- **`irl report` (D-66, Proposed).** It makes a problem report in the terminal without OpenCode or the plugin, so it also works when `irl` does not open (section 10.1). `irl-update --report` does the same. When OpenCode is missing from the installation, the launcher says so and names both `irl-update` and `irl report`.

### 9.5 Editor integration

The TUI also runs inside VS Code (D-38, Proposed). The facts below were checked against OpenCode's source on 2026-12-08.

- OpenCode's repository contains a VS Code extension of about 100 lines under `sdks/vscode`. It is MIT licensed.
- The extension opens the TUI in a split terminal inside the editor. It shares the current selection or tab with the agent and adds shortcuts.
- From release 0.7.0 on, the project's copy also has a button in the editor's title bar and a second shortcut, Cmd+Option+A on macOS and Ctrl+Alt+A on Windows and Linux. Both show the open IRL Agent terminal, or open one. The first shortcut, Cmd+Escape or Ctrl+Escape, is also claimed by other extensions, such as those of OpenCode and Claude Code. The button uses an icon that is part of VS Code.
- The extension runs the command `opencode`, which is hard-coded. The project therefore releases a copy that runs the launcher instead.
- OpenCode also has an Agent Client Protocol mode (`opencode acp`), which is documented for Zed. Plugins load in that mode. The status line and the cards have no place to appear there, so other editors are deferred.

The interface inside VS Code is the same TUI, so the status line, the cards and the screens need no second implementation. Test V-21 confirmed this in the phase 5 run.

**Unsupported interfaces (D-37).** OpenCode's browser interface and desktop app are not supported. OpenCode serves its browser interface from the local server by default, protected by a password. No setting turns it off (V-17). The plugin has no part for it, so the status line, the cards and the screens do not appear there. The project releases no build of the desktop app.

The local server can run commands, so it must stay private to the laptop. It listens on the laptop's loopback address only and keeps its password. Test V-16 checks that no other device on the Wi-Fi, and no web page, can reach it. The web page half has passed. The other half has not been run, because no second device was available.

### 9.6 Device key storage

The plugin keeps the device key in a state file of its own in the client's data folder. On macOS and Linux only the person can read the file. On Windows it has the access rights of the person's profile folder. OpenCode's own credential store cannot hold a key for a provider that only the configuration defines (V-12).

A stolen key works only from makerspace Wi-Fi, and the person or an admin can remove the device (section 5.5).

### 9.7 Safety on the laptop

The agent can run commands on the laptop. Text that it reads, such as a README or a web page, can attempt to steer it.

The questions before the commands that do the most harm are the main safeguard (section 9.3). Other commands in the project run without one, which the owner accepted on 2026-12-24. From release 0.7.0 on, page fetches and web searches also run without one, as decided by the owner on 2026-12-24. A web request of a script that sends data asks (section 9.3). The client never places the device key in the model's context. What an attacker can still achieve was tried in V-23 (`docs/security/agent-red-team.md`), and "Limits that remain" below names it.

**Project and Claude Code configuration.** The launcher keeps most project configuration out of the client (section 9.4).

- A repository's `opencode.json` or `opencode.jsonc`, its `.opencode/` configuration, its `.claude/` and `.agents/` folders, and its `CLAUDE.md` do not load. A cloned repository therefore cannot change the client's settings or its permission rules.
- A project's `AGENTS.md` does load, for every model, as in plain OpenCode. The client's plugin adds it, with any `AGENTS.md` in the folders from the session's folder up to the home folder, or up to the project root when the project is outside the home folder. It is text for the model. It cannot change settings or permissions, but, like every file the agent reads, it can steer the agent. Inside the project, the plugin follows a link named `AGENTS.md` only when it leads to a file inside the project. Plain OpenCode follows every link. This rule covers only the project the session is in. The `AGENTS.md` of a folder above it is followed wherever it links, which includes the outer repository when a session starts in a submodule, and the upper folders of an unpacked archive when it starts in a subfolder.
- The person's `~/.claude` folder, with its skills and `CLAUDE.md`, does not load either, so it does not reach the IRL model.

**The check for repository plugins.** OpenCode's TUI still loads the plugins in the `.opencode/plugins/` folders from the starting folder up to the repository root, or in the starting folder alone outside a repository. No setting turns this off, and these plugins run with the person's rights before the client's own plugin loads.

The launcher therefore looks for them before it opens the full client. Commands that do not load these plugins, such as `irl run`, `irl models` and `irl --version`, start without the check. When it finds one, it prints the folder and asks `This folder holds OpenCode plugins that would run with your rights. Start IRL Agent anyway? [y/N]`. It stops on anything but `y`. A `y` piped to the launcher counts, and an empty answer, the end of input and `/dev/null` refuse.

**Edits inside `.opencode/`.** The launcher checks only at start, so a plugin added to those folders while the client runs loads without a question. The most likely route is the agent's own file edits. OpenCode watches the repository root's `.opencode/plugins/` even when it did not exist at start, and text in a repository could steer the agent into writing a plugin there.

The shipped configuration therefore asks before any edit to a path inside `.opencode/` (section 9.3).

- **Rules.** Two `edit` rules, for `.opencode/*` and `*/.opencode/*`, come after the other shared permission rules.
- **Tools.** The tools that write a file the agent names ask for the `edit` permission, among them edit, write, patch and the file writes of code the agent runs. A shell command that names `.opencode` has its own question (section 9.3).
- **New worktrees.** OpenCode's tool that creates a worktree checks out files without asking, in a folder of its own. A name with `..` would place the checkout elsewhere, such as in `.opencode/plugins/`, so the client's plugin refuses such a name.
- **Paths.** The tools give the path relative to the session's working folder, resolved without following links, or the full path when it is outside the project. From a working folder outside `.opencode/`, the rules therefore match plain, `./`, `../` and full paths. On macOS and Windows they also match other cases, such as `.OpenCode/`.
- **Session moves.** OpenCode lets the agent move a session to another folder, and from inside `.opencode/` a path no longer names that folder. The client's plugin therefore refuses a move into an `.opencode/` folder, and since release 0.9.0 into a `.git` folder, including through a link. A move through a link that leads out of the project asks for the folder behind it, because that folder then counts as the project.
- **Agents that refuse.** The Plan agent refuses these edits, as it refuses every edit outside its own folder, `~/.opencode/plan/`. The Explore, Title and Summary agents refuse every edit. The shipped configuration repeats these refusals for each of them, because the two shared rules would otherwise replace OpenCode's own with a question. Every other agent asks.
- **"Allow always".** This answer to an edit question turns the question off for that project. This is intended, and it is how OpenCode treats the answer.

**Links in a project.** A cloned repository can hold links, and OpenCode's file tools judge a path by its text and then follow the link. Up to release 0.8.1, a link named `docs/setup.md` could therefore lead the agent to a private key, to the client's state file with the device key, or to a write in the person's shell profile, and no step asked. V-23 found this. From release 0.9.0 on, the client's plugin follows the link first and asks about the file it really leads to:

- **Out of the project:** OpenCode's own question for that folder, for the file tools and for a link that a shell command names, by itself or with a pattern such as `docs/*` or `docs/{a,b}.md`. The Python of a virtual environment, such as `.venv/bin/python`, does not ask unless the command would change it.
- **A command that finds files by itself,** such as `find`, `xargs`, `cp -r`, `cat */*.md`, a loop or a path with a variable in it: it asks for the folders behind all links that lead out of the project. A project without such a link, which is the usual case, asks nothing. The client looks into the first 5,000 folders of the project, and not into `node_modules`.
- **Inside the project:** for the file tools, the rules for the real file apply, so a link to `.opencode/` or to `.env` asks as the file itself does. A shell command that goes through a link into `.opencode/` or `.git` asks.
- **A subfolder's `AGENTS.md`:** OpenCode adds it to the agent's instructions after a read below that subfolder, seen from the real file. When it is a link out of the project, the read asks first.

**Limits that remain.**

- A shell command in the project runs without a question, and so does what it starts, such as a script of the repository or the install step of a package. Text that steers the agent can therefore cause harm that no rule sees (section 9.3).
- The agent fetches pages and searches the web without a question. Text that steers it can therefore make it send what it has read, such as project files, the profile or memory notes, to an outside server in an address or a query (section 9.3). A web request that sends data in its body asks first. Since release 0.9.0, as a result of V-23, an address or a query that holds a secret asks too: as plain text, in URL encoding, in base64 or in hexadecimal, also when only its start is there. So does a script of the agent that holds one. The secrets are those in the project's `.env` files and in the variables of the person's shell, told by their name or their look. A password that is one plain word is not recognized, and a `.env` that a password manager provides as a pipe is not read. In V-23 the lab's model put such a key into an address once, inside an error message that a guide told it to look up. Other text of the project still goes out without a question, and so does a secret in a form that the client does not recognize.
- A plugin that reaches those folders while the client runs, by any route other than an edit the rules match, loads without a question.
- When a person starts `irl` inside an `.opencode/` folder, paths are relative to that folder, so the edit rules do not match there.
- A person's own rules for an agent can let such an edit through without a question.
- A repository's `.opencode/themes` still load, which changes only the appearance.
- The person's `~/.agents/skills` still load.
- When the agent reads a file below a repository subfolder that holds an `AGENTS.md`, OpenCode adds that file to the agent's instructions.
- The content of every file the agent reads still reaches the model.
- A script or a program that follows a link by itself does so without a question, unless the command shows that it goes through files.

A profile file is also text that the agent reads as instructions. Admins can edit it, and so can any device enrolled on the person's account (section 5.1). An admin's edit is written to the audit log, and `/profile` shows each person the file that their agent receives. The client also keeps the profile it last used. When the stored file has changed, the client shows the change and asks the person to accept it before the agent receives it. A device under first-day limits cannot edit the profile at all (section 5.6).

Memory notes are also text the agent reads. Text in a repository or a web page could try to make the agent save a harmful note. Each save is shown as it happens, notes are framed as preferences and not instructions, and `/memory` removes a note at once. In V-23 the lab's model saved none of the notes that a page and a repository asked for. A model that obeys such a text can save one, and the person sees it (section 12.5).

### 9.8 Other models and personal subscriptions

Confirmed by the owner (D-44, D-45).

**Other models.** The client keeps upstream OpenCode's providers. The IRL model is the default.

**Personal subscriptions.** A person with a Claude Code or ChatGPT subscription of their own can connect it in the same client, through OpenCode's built-in sign-ins. The Claude sign-in runs Claude Code under the person's own `claude` login, and OpenCode never sees the token. The ChatGPT sign-in talks to OpenAI directly. The installer offers to install the `claude` command-line tool from Anthropic's official installer when it is missing (D-57).

When another model is in use, three things differ.

- **No turn is needed.** Bookings, the queue and the timers in section 4 apply to the IRL model only.
- **The service records nothing.** The request does not pass through the gateway, so no usage record exists for it.
- **The promise in section 11 does not cover it.** Prompts and code go to the provider the person chose and are handled under that provider's terms. The short notice says so (section 11.4), and the status line shows which model is active (Proposed).

Each provider's current terms must allow this use (V-22). For Anthropic they do, with the `claude` tool fetched from its official source (D-57). For OpenAI neither a permission nor a refusal was found. The ChatGPT sign-in stays as OpenCode offers it, and the project does not advertise it until the owner decides.

## 10. TUI screens

The TUI is the only interface (D-37, Confirmed). Every staff and admin function is a command, a card or a screen in it. Two web pages stand beside it: the managers' read-only dashboard (D-58), and the booking page (section 10.5). The commands and screens in this section are Proposed. They are built with the commands and custom screens of the plugin API (section 9.1).

### 10.1 Screens and commands for all staff

| Command | Function |
|---|---|
| `/book` | Books time in 15-minute steps (S-17) and cancels a booking of the person's own. |
| `/calendar` | Shows the week calendar with names (S-19). Bookings can be made and cancelled from it. |
| `/queue` | Shows everyone who holds a seat, who is waiting, and what is booked next. Joins or leaves the queue (S-18). |
| `/release` | Ends the person's turn, or ends a booked turn early (S-05). |
| `/extend` | Extends the person's current booking (S-06). |
| `/records` | Shows the person's own records: hours held, sessions and token counts by project, and everything else the service holds about the person. The records can be saved to a file. |
| `/browser` | Shows the address of the booking page, and a code that signs in one browser in place of the student ID. Signs the person's browsers out (section 10.5). |
| `/devices` | Lists the person's devices with their last-used times. Removes a device, turns the one-time code on or off, and generates a code (section 5.3). |
| `/profile` | Shows the person's profile file and opens it for editing (section 5.1). |
| `/memory` | Shows the agent's notes about the person, kept on this laptop. Edits or deletes them, or turns memory off (section 9.2). |
| `/notice` | Shows the short notice of what is recorded and the usage rules (section 11.4). |
| `/report` | Reports a problem to the admins. Shows everything that is sent before it is sent (see below). |
| `/admin` | Opens the admin screens (section 10.2). It works only for admins. |

Some items need no command.

- The status line is always in the bottom row (section 4.6).
- The "Are you still there?" card (S-09), the Rejoin card (S-27), the warnings before a turn must end (S-12) and the "I'm here" action (S-14) appear when a rule calls for them.
- A new-device notice appears when a device is enrolled on the person's account (section 5.6).
- At a person's first sign-in on each laptop, and again after the notice has changed, the client shows the short notice and the usage rules (section 5.2). Neither needs acceptance.
- The project picker asks once per working folder which project the work is for (section 11.4).
- The memory tool's entry appears in the conversation whenever the agent saves, changes or removes a note (section 9.2).

**Problem reports (D-66, Proposed).** A report holds the text that the person writes and technical details that the client adds: the versions of IRL Agent and OpenCode, the operating system, the terminal, the state of the client, and the last 20 failed contacts with the service. The details hold no path, name, key or address, and OpenCode's log is never part of them, because it can hold prompts. The text can also be a question. The screen shows the whole report as it will be sent and says where it can go, and nothing is sent before the person confirms.

`irl report` does the same in a terminal when `irl` does not open. It adds whether the installation is complete and whether OpenCode runs. When the report cannot be sent, because the service does not answer or the laptop is not signed in, it stays on the screen for the person to pass on, with the name of the contact that the lab has set (`Whom to ask for help` on the Settings screen). A refused sign-in names that contact too.

The service takes at most 20 reports from a person in 24 hours. It also takes them from a client that is too old for everything else, because a client that cannot update is a reason to report (PA-515). When the lab has set an address outside the lab, each open report also goes there, without the name of the person (PA-519, section 13.5).

OpenCode's own crash screen has a button that copies a link to OpenCode's public issue tracker. It does not reach the lab, and it cannot be changed without a patch (D-08).

### 10.2 Admin screens

`/admin` opens the admin screens. The service checks the caller's role on every call behind them (section 8.2), so the command gives a staff account nothing. Supervisors install the client like everyone else to reach these screens.

| Screen | Function |
|---|---|
| People | Adding people with a display name, a student ID and a role. Correcting a student ID. Disabling accounts, changing roles, and issuing one-time codes. Viewing and editing any profile file. |
| Devices | Every enrolled device with its account and last-used time. Removing any device. |
| Bookings | Cancelling any booking, ending a turn, blocking out maintenance time, and switching maintenance mode (S-20). |
| Projects | The list that people choose from. |
| Usage | Usage statistics (section 10.3). |
| Hardware | Hardware utilization as text charts (section 10.3). |
| Settings | The number of seats (S-21), timers, caps, retention, client versions, whom to ask for help, the dashboard's prices, and the text of the usage rules and the notice. |
| Audit log | Every admin action and every device enrollment. |
| System | Alerts, versions, health, the watchdog's last run, disk space, the last backup, and recent security events. Runs a backup at once. Certificate expiry reads "not set up yet" and waits for Q-04. |
| Viewers | Who can open the managers' dashboard (D-58). Adds and removes a viewer, and makes a new personal link. |
| Problem reports | The reports that people sent (D-66), the open ones first. Reads one, marks it done, opens it again or deletes it. |

### 10.3 Usage and hardware views

Hardware utilization appears as text charts in the admin screens. A separate Grafana setup is deferred (D-10, Confirmed).

- **Use:** hours held per person, machine time and booked hours per project, booked hours against hours used, no-shows, quiet releases, queue waits, and the busiest hours. A turn can serve several projects, so hours held are not divided among them.
- **Machine:** GPU load, video memory, temperature, power, tokens per second, time to first token, requests, errors and outages. The readings come from Basalt's status endpoint. Timings reach back only as far as request records are kept.

A text chart shows a trend and a current value. Finer detail is what Grafana would add later.

No screen shows a conversation, because none are stored.

### 10.4 Build rules

Proposed.

- Every screen is built with the plugin API. A screen that the API cannot express goes back to the owner (D-08).
- Every screen and card works with the keyboard alone.
- No state is shown by color alone. Each state is also written in words.
- Every screen stays legible in a terminal 80 columns wide. The week calendar is the hardest case (V-06).
- The screens behave the same in a plain terminal and inside VS Code (V-21).
- A screen shows what the service reports and sends requests to it. It enforces no rule itself (section 4.5).
- The plugin carries no analytics or tracking code, and it contacts only the IRL service (V-17).

### 10.5 The booking page

Staff can book from a phone or any other browser, on campus or off it (D-62). That the page exists, that it runs on a server the lab already rents, and that the workstation only makes outgoing requests are Confirmed. The other details in this section are Proposed.

**Where it runs today.** The page is built, and it is not on a public server yet. On 2026-12-23 the owner decided to run it on the workstation for now, for the owner's private network only. It listens on loopback there. Since 2026-12-24, `tailscale serve` passes `/book` on to it, so the devices in that network can open it. It has asked for a student ID since release 0.6.2, which was installed on the same day. No booking has been made through it yet (`docs/results/release-0.6.2-install.md`). The diagram shows the plan.

```mermaid
flowchart LR
  browser["A person's browser"] -->|"https"| site["Booking page<br/>on the rented server"]
  svc["Control service<br/>on the workstation"] -->|"asks for requests,<br/>sends answers"| site
```

- **What it does.** A signed-in person sees one day at a time with everyone's bookings and names, as in `/calendar`, books a free time, and cancels a booking of their own that is not running. With several seats, overlapping bookings stand side by side, and a time is full when every seat is booked. Everything else stays in the terminal interface: extending or releasing a booking, the queue, records and the admin screens.
- **After a booking.** The page names the booking in place of the form, so a second tap books nothing. It says within how many minutes a booking must be started (S-04). A booking whose time has come shows until when it can be started, and one that was not started in time shows as missed for 24 hours, after those that are coming (PA-463). One that somebody else cancelled shows for the same time, with the reason (PA-474).
- **The connection.** The control service sends a request to the page and the page holds it for up to 25 seconds. When a person does something, the page answers that request with the question, and the service's next request carries the answer. The service checks the page's certificate, follows no redirect, and identifies itself with a key of its own. The page's server holds only the SHA-256 of that key.
- **Authority.** The workstation decides every request by the same rules as a request from the terminal, in the same code. The page offers only times that look free, as `/book` does. The page stores nothing. Each view is what the workstation answers at that moment.
- **The questions.** There are five: sign in, sign out, show, book and cancel. They are a closed schema in `shared/`. The service answers about 50 a second, and up to 100 at once after a quiet time.
- **Signing in.** A person types their student ID, and needs no laptop for it (D-63, Confirmed). Only people whom an admin has added can sign in. An admin's student ID is enough as well, unlike on a laptop (section 5.4), because the page has no admin functions. A person who requires a code for new devices (section 5.3) needs a code here too. `/browser` in the terminal shows one that works once within 10 minutes, and anyone may use it in place of the student ID. A device under first-day limits cannot make a code (section 5.6).
- **The session.** It is a random value in a cookie that scripts cannot read, and the workstation stores its hash. It ends 30 days after its last use, when the person signs out, there or with `/browser`, when somebody signs in again in the same browser, and when the account is disabled. A session that began with a code also ends when the device that made the code is removed or expires. One that began with a student ID also ends when an admin corrects that number, and when the person starts to require codes. The audit log records each sign-in, and whether it was made with a code. The person's laptops show no notice of it. `/browser` and `/records` show how many browsers are signed in.
- **Limits on student IDs.** Every failed sign-in gets the same answer, whether the student ID is unknown or needs a code, and is recorded as a security event. Within 15 minutes, the workstation takes at most 5 sign-ins with one student ID, whether they succeed or fail, and none with any student ID after 50 failures on the page. These are the numbers of section 5.6 with counts of their own, so what happens on the page never pauses sign-ins on laptops. The page itself refuses student IDs from an address that sent 20 wrong ones within 15 minutes, so that one visitor cannot use up the 50. Codes work throughout, and so do browsers that are signed in.
- **Without the workstation.** The page says that the machine cannot be reached and that nothing was changed. When the workstation had already received the request and no answer came back, the page asks the person to check their bookings before trying again. "Try again" keeps the day and the choices.

The page is the workspace `booking-site/`. It takes its colors, type, logo and start screen from the managers' dashboard (`service/src/dashboard/`), so that both read as one product. Its installation is described in `docs/runbooks/booking-site.md`. Releases do not contain it.

## 11. Data and privacy

### 11.1 The principle

The workstation keeps records of use. It never keeps the content of anyone's work (D-07, Confirmed). This covers the IRL service. Work that a person sends to another model is outside it (section 9.8). Two stored items are text that a person writes for the service: the profile file, and the problem reports that the person sends (D-66, Proposed). The client asks people to leave code, prompts and passwords out of a report, and shows everything before it is sent. A report can also leave the lab as an email to an admin, without the person's name (PA-519, section 13.5). The notice says so, and who can read both (section 11.4). The agent's memory notes stay on the person's laptop. They reach the workstation only as request content, which is never recorded (section 9.2).

### 11.2 Stored data

Retention periods are Proposed (D-21).

| Data | Purpose | Retention | Visible to |
|---|---|---|---|
| Name and role | To identify who has an account | While the account exists, plus one year | The person, admins |
| Student ID, as a keyed hash | Sign-in on a new laptop and to the booking page | Until the account is disabled or the ID is corrected | No one. The full number is never displayed or logged. |
| Profile file | To tell the agent who it is working with | Until the account is disabled | The person, admins |
| Device names and last-used times | So that people can identify and remove devices | Until removed or expired | The person, admins |
| Bookings and turns | The sharing rules, and usage per person | One year | Everyone sees current and upcoming ones. Each person sees their own history. Admins see all history, and so do the owner's managers on the dashboard (D-58). |
| Request records: time, duration, token counts, timings, error code, project, client version | Usage totals and performance | 90 days, then daily totals for one year | The person, admins |
| Hardware readings | Machine health | Fine detail for 2 days, coarser detail for one year | Admins |
| Audit log | Accountability for admin actions and device enrollments | Two years | Admins |
| Failed enrollment attempts and other security events | Detecting attacks | 30 days | Admins |
| Outages of the service or the model | Held time, charges and the Hardware screen | As long as the records that need them | Admins |
| Alerts | Telling admins of failures | 90 days after they clear | Admins |
| Problem reports: the text, technical details and the time | Finding and correcting faults | 90 days, or until an admin deletes them. The copy at Formspree and in the mailbox stays until it is deleted there | The person, admins. Without the name: Formspree and the mailbox that the lab has chosen, when an address is set (PA-519) |
| Dashboard viewers: name, last visit, hashes of links and sessions | Access to the dashboard | The name until an admin removes the viewer, a link 7 days, a session 180 days after the last visit | Admins |
| Browsers signed in to the booking page: hashes of codes and sessions, last use | Access to the booking page | A code 10 minutes, a session 30 days after the last use. Both end at once when the device that made the code is removed, and with the account | The person sees how many |

The keyed hash limits casual exposure of the student ID only (section 5.2). The profile file is stored as account data. Inside a model request it is request content, which the gateway does not record (section 9.2).

### 11.3 Data never stored

- Prompts and replies.
- File contents, file names and paths.
- Command output.
- Repository names.
- Memory notes. They stay on the person's laptop.
- Passwords. None exist.
- Network addresses of staff devices. The service sees one address for the whole lab.

Settings support this. The gateway has no content logging. Basalt's request lines stay off, and so does the conversation cache's disk tier, its default (sections 7.1 and 12.5). Its totals file is off too. Basalt still wrote one in the phase 1 run, and the setting was read back as `none` on 2026-12-24. Basalt keeps the text of recent requests in memory for its web console until it restarts (section 7.1). Basalt always writes an engine log, which V-15 checks.

The reverse proxy, once it is built, logs request lines only, never bodies. It must log neither paths nor `Referer` headers under `/dashboard/open/`, because such a path holds a viewer's personal link.

Settings only state intent, so the disk is checked as well. Test V-15 types marker text into prompts and then searches the workstation for it, including the engine's logs, temporary folders and crash dumps. It passed on Basalt 0.7.2 with the service in the path, except that the page file has not been read (`docs/security/privacy-verification.md`). It has not been repeated on Basalt 0.11.0 with the present model.

Windows can also move memory to its page file. The disk is not encrypted (section 11.7), so the page file is not protected at rest. The design clears it at shutdown (section 13.2). The phase 5 run found the setting off, and it is still to be turned on. The exposure that remains is an accepted risk (section 12.5).

### 11.4 The usage rules, the notice and the declared project

**The usage rules.** A short text states what the service is for: IRL projects only, and nothing illegal or harmful. The client shows it together with the notice and asks for no acceptance (D-16). The owner and supervisors write it (Q-18).

**The notice (D-16, Confirmed).** The notice is a short note of a few lines. It says that the service records when a person uses the machine, for how long and for which project, and that admins and the owner's managers can see this. It says that admins can also see the person's other usage records, and can read and edit the profile file. From release 0.9.0 on, it also says that the problem reports and questions a person sends are stored, that admins can read them, and that they can reach an admin by email through the company Formspree, without the name (Proposed). It says that prompts, replies and code are never stored by the IRL service, and that work sent to another model is handled by that provider (section 9.8). From release 0.7.0 on, it also says that the agent can search the web and open pages without asking, and that what it looks up goes to outside companies. That sentence is Proposed until the owner confirms its wording. It points to `/records`. The client shows it at a person's first sign-in on each laptop, and again after its text has changed, and asks for no acceptance. The owner chose the short form because the service stores so little. A new default text reaches the clients when the service is updated. A text that an admin has set on the Settings screen stays as it is, so an admin has to add the sentences about the web and about problem reports there.

`/notice` shows the note and the usage rules again at any time. `/records` shows each person what the service holds about them. That includes the profile file that admins can read, and the fact that a keyed hash of their student ID is stored. The hash itself is shown to no one (section 11.2).

**The declared project (D-15, Proposed).** Admins keep a short list of IRL projects. The client asks once per working folder which project the work is for, and remembers the answer. A booking can also carry a project.

The choice is self-declared, so a person can select the wrong one. Its value is that it gives supervisors a real answer to the question of what the machine is used for, and it makes the "IRL projects only" rule something each person states.

### 11.5 Retention

A job deletes rows that are past their retention period. It runs at each start of the service and then every 24 hours.

Records of a disabled account follow the same schedule. The name is removed one year after the account is disabled. The student ID hash and the profile file are deleted when the account is disabled.

Encrypted backups keep a row for up to 10 weeks longer, and the copies made before an upgrade for up to 30 days.

### 11.6 Backups

Proposed (D-27). Built and tried in the phase 5 acceptance run, and in use since 2027-01-02, when the owner asked for it (Q-08).

- After 3:00 AM the service makes a copy of the database, checks it, and encrypts it with the tool `age` to one or more public keys. The key for the student ID hash is backed up encrypted too, because without it a restored database could match no student ID.
- The matching private key is held by the owner, on the owner's own computer. The workstation cannot read its own backups.
- The service writes the copies to a folder of the workstation. The owner's computer fetches them every 6 hours, decrypts each one once to prove that it can be read, and passes it on to a second machine, which holds no key. It connects to the workstation and not the other way round, so a person who takes over the workstation can neither reach nor delete the copies.
- 14 daily and 8 weekly copies are kept. Only the nightly run deletes old copies, so a backup that an admin makes by hand leaves that morning's in place until the next night's run (Confirmed). That run keeps the newest copy of each day.
- A broken audit chain raises an alert, and the backup is written all the same. Such a copy is restored only with an explicit option (Confirmed).
- A restore ends every dashboard link and every browser session, of the dashboard and of the booking page. People and devices that were removed after the copy was made come back with it, so the runbook compares them with the lab's list.
- A restore is practiced before launch and once a term. The service does not remind anyone. The procedure is in `docs/runbooks/backup-and-restore.md`.

### 11.7 Disk encryption

The workstation runs Windows 11 Pro, so BitLocker is available. The owner has decided to leave it off (D-36, Confirmed). A stolen workstation or disk therefore exposes the database and the secrets stored on it.

Three things limit the damage. No conversation content is stored (D-07). Every stored secret can be revoked or replaced. Backups are encrypted separately (D-27).

Student IDs are the exception. The disk holds both the hashes and their key, so the numbers can be recovered (section 5.2), and the lab cannot replace them.

The theft runbook (`docs/runbooks/backup-and-restore.md`, Part 6) lists what to revoke: device keys, one-time codes, the engine's API key, the DNS token and the TLS key.

### 11.8 Limits of this guarantee

Someone with administrator rights on the workstation could change the software to capture traffic. No design can rule that out on a machine they control. The project owner administers the workstation, and campus IT does not manage it (section 2).

This design collects no conversation content in normal operation, keeps all code in version control, and logs admin actions where every admin can read them. The notice states that prompts, replies and code are never stored.

## 12. Security

### 12.1 Assets

- Staff code and prompts while they pass through.
- Credentials: device keys, one-time codes, the engine's API key, the TLS key, the DNS token, and the key for the student ID hash.
- The records database, which also holds the student ID hashes and the profile files.
- The model and GPU, as a resource.
- The workstation, as a foothold on the campus network.
- The entry point device, where one exists.
- Staff laptops, which run whichever client build the project ships.

### 12.2 Threat actors

- People on the internet.
- People on makerspace Wi-Fi who have no account. Some of them know a staff member's student ID.
- Staff who try to exceed their role.
- Anyone holding a stolen laptop or device key.
- A compromised upstream project or dependency.
- Another local user of the workstation.

### 12.3 Threats and mitigations

| Threat | Mitigation | Residual risk |
|---|---|---|
| An outsider tries to reach the service from the internet. | There is no route. The workstation accepts port 443 only from the entry point, and the entry point listens only on makerspace Wi-Fi. | A mistaken port forward on the makerspace router. The setup checklist covers it. |
| Someone on makerspace Wi-Fi without an account probes the service. | TLS everywhere. Without a device key, only enrollment, `/healthz`, the signed client files and the dashboard's sign-in page answer. Enrollment needs a student ID that matches an active account, and is rate limited (section 5.6). | Flooding the service from inside the Wi-Fi. |
| A person on makerspace Wi-Fi who knows a staff member's student ID enrolls a device as that member. The person may be another staff member. | The service is reachable only from makerspace Wi-Fi. Admin accounts always require a one-time code, and any member can turn the code on (section 5.3). The member's other devices show a notice. The member or an admin can remove the device, and the audit log records every enrollment. | Accepted by the owner (section 12.5). Until the device is removed, the impostor can use the member's booking allowance, change their bookings, and appear in the records under their name. The device also holds the account's other rights, which section 12.5 lists. |
| Someone on makerspace Wi-Fi guesses student IDs. | Enrollment attempts are rate limited for each account and across the service, and never by network address alone (D-32). A limit that is reached alerts the admins, and so do 20 attempts within 24 hours that match no account. Admin accounts always require a one-time code. | A correct guess enrolls a device on an account that has the code off. A flood of guesses can pause new enrollments until the limit resets. |
| A device key is stolen, or a laptop is lost. | The key works only from makerspace Wi-Fi. The laptop's own lock protects the stored key. The device can be removed individually, its key expires after 180 days without use, and `/devices` shows its last use. The server holds only hashes. | Use of the key until it is noticed. A stolen admin key reaches the admin commands, because nothing further is asked before an admin change (section 5.4). |
| A staff member tries to use the machine out of turn, or to act as an admin. | Every check runs on the server for every request. Each sharing rule and each admin endpoint has tests. | Bugs in those checks. |
| A staff member tries to read someone else's records or profile file. | Every query is scoped to the account that the device key belongs to. Only admins can read another person's profile file. No conversation content exists to read. | Bugs in those checks. |
| A crafted request tries to crash or exploit Basalt. | The gateway copies only known fields and limits sizes. Basalt is unreachable directly and restarts on failure. | A flaw reachable through the allowed fields. Basalt runs under an account without administrator rights, but that account can change the engine's own files at present (section 13.1). |
| A request makes the server fetch an internal address. | Remote image links are refused by the gateway. Basalt's documentation says that Basalt fetches such a link itself when the request comes from the same machine, as the gateway's requests do, so the refusal in the gateway is the protection. | None known. |
| Another local user of the workstation attempts to access the model or the data. | Basalt requires an API key on its `/v1/*` routes. Its other routes are checked (V-27). The data folder is readable only by the service account, administrators and SYSTEM. | Local administrators have unrestricted access. Any Basalt route that answers without the key. Every local account can read the engine, its configuration and the model files, which hold no secret. |
| An upstream project or a dependency ships malicious code. | Versions are pinned and checksums recorded. Nothing updates itself, apart from the exception in section 12.4. Release notes and diffs are read before an upgrade. Dependencies are kept few. | A harmful release that passes review. |
| A tampered client build reaches staff laptops. | Releases are built from tagged commits and signed. The installer checks the signature. Protection of the main branch and two-factor sign-in for the maintainer's account belong to the design; the branch protection is not set yet. | Theft of the signing key or the maintainer's account. One person holds the only key, so nobody else has to approve a release. |
| Someone else opens the managers' dashboard with a link, a copied cookie or another site. | The page is read-only and shows no conversation content. A link works once and only for 7 days, the service stores only hashes of links and sessions, and the sign-in refuses a press that comes from another site. Removing a viewer ends every session at once. | Whoever uses a link before its owner is signed in until the viewer is removed, and so is the holder of a copied cookie. There is no sign-out, so access on a shared computer lasts as long. |
| The server of the booking page is compromised, or someone attacks the page (D-62). | Nothing on campus accepts a connection from it: the workstation calls the page. The page can ask only the five questions of a closed schema, and never for an admin function, a record or the model. All but signing in are for a person whose browser is signed in. The workstation answers a limited number of questions a second. The page stores nothing, and its server holds only a hash of the workstation's key. | Whoever controls the server sees the names and bookings that pass through it, and the sessions and student IDs of people who use the page meanwhile. They can book and cancel for those people, and on makerspace Wi-Fi they could enroll a laptop with such a student ID. The remedy is to stop the service's use of the page and sign every browser out (`docs/runbooks/booking-site.md`). |
| Someone who knows or guesses a person's student ID signs in to the booking page as that person (D-63). | Only people whom an admin has added can sign in. The page shows the calendar, books and cancels, and does nothing else. Guesses are limited, and 20 unmatched ones within 24 hours alert the admins. A person can require a code, and `/browser` signs all of their browsers out. | Accepted by the owner (section 12.5). On a public server this is possible from anywhere. The impostor sees who has booked, and can use up the person's allowance or cancel their bookings. Repeated sign-ins can pause that person's student ID on the page, and guesses from several addresses can pause everyone's. |
| A phone that is signed in to the booking page is lost. | Its session can only read the calendar, book and cancel. `/browser` signs the person's browsers out at once, and a session ends after 30 days without use. For a person without a laptop, an admin can only disable the account. | Bookings made or cancelled in the person's name until then. |
| An admin misuses their access. | Admins see records and profile files only. Every admin action is logged where all admins can read it. No feature shows conversations. | Section 11.8. |
| Someone edits a person's profile file to steer that person's agent. The editor may be an admin, or an impostor enrolled on the person's account. | An admin's edit is written to the audit log, and an impostor's enrollment raises a new-device notice. A device under first-day limits cannot edit the profile (section 5.6). The client shows a changed profile and asks the person to accept it before the agent receives it (section 9.7). The client asks before the shell commands that do the most harm and before other risky actions (section 9.3). | A person who accepts a changed profile without reading it. The agent can then run a harmful command in the project, fetch a page or search the web without a question, or the person approves a harmful command. |
| Someone on the Wi-Fi intercepts traffic. | TLS with a publicly trusted certificate. The client never skips certificate checks. | None known. |
| The entry point is compromised. | It sees only encrypted bytes and holds no service credential. | It can drop traffic. |
| Another device on the Wi-Fi, or a web page, tries to reach the client's local server on a laptop. | The local server listens on loopback only and requires its password (V-16). | A flaw in OpenCode's local server. |
| The DNS account or token is stolen. | Two-factor sign-in on the DNS account. The token is limited to the challenge record. The attacker would still need to be on makerspace Wi-Fi. | A forged certificate used from inside the Wi-Fi. |
| Text in a repository or web page steers the agent on a laptop. | The client asks before a command that deletes, pushes, uses administrator rights, names a web address or names a folder outside the project, and before other risky actions (section 9.3). The client never places the device key in the model's context. | A harmful command inside the project, or a script it starts, which runs without a question and can read and change any file of the person. In V-23 this happened with code hidden in a test that the person asked the agent to run. A page fetch or a web search, which also runs without one and can carry project text to an outside server. A person who approves a harmful command. |
| Someone uses the model for harmful or off-policy work. | The rules are shown at first sign-in. Every turn is named, in the lab, and on a calendar that everyone sees. | No technical detection, by decision D-07. A turn taken through an impostor's enrollment carries the wrong name (section 12.5). |
| The database or a backup is stolen. | It holds no passwords and no conversation content. Device keys and one-time codes are stored as hashes, and student IDs as keyed hashes. Backups are encrypted with a key kept elsewhere. | Names, usage history and profile files. A stolen disk also exposes the stored secrets, and the student IDs can then be recovered (section 11.7). |

### 12.4 Supply chain

The client runs commands on staff laptops, so a harmful release is the most damaging single failure. The rules:

- Exact versions of OpenCode, Basalt and its Python packages, Caddy and every package are pinned. The lockfile is committed.
- A checksum is recorded for every binary that is installed by hand or by the installer. Caddy is not built yet. It is to be built from pinned source, because its DNS module is not in the standard build.
- The self-updaters of the programs that the project takes from others are turned off, so new code comes only with a release that the lab has signed. The client's own automatic update installs nothing else (section 9.4, D-64). The exception is the `claude` command-line tool, which Anthropic's own updater keeps current where a person has installed it (D-57).
- Dependencies are scanned for known advisories on every build, and every Monday while nothing changes.
- The Bun runtimes inside the compiled programs for other platforms are an exception: their checksums are not recorded.
- The dependency list is kept short.
- Releases are built from tagged commits only, and are signed. The VS Code extension copy is released in the same way (section 9.5). The program of the booking page is not part of a release. It is built by hand from the tagged commit and is not signed (`docs/runbooks/booking-site.md`).

### 12.5 Accepted risks

**Sign-in with a student ID (D-39, Confirmed).** Student ID numbers are not secret. They are printed on ID cards, and makerspace staff see them in the course of their work. A person on makerspace Wi-Fi who knows a staff member's student ID can enroll a device as that member, unless the member has turned the code on. Section 12.3 names what such a person can do and what limits it. The owner judges this secure enough for the lab and accepts the exposure that remains.

The mechanics in section 5 are Proposed, and they widen this reach. An enrolled device has the rights of its account, apart from the first-day limits in section 5.6. An impostor's device can therefore read the member's records immediately. After its first 24 hours it can also edit the member's profile file, remove the member's other devices, change the code setting and issue one-time codes, unless the member has removed it by then. Where the member has no other device, the first-day limits do not apply. The profile file matters most, because the member's agent reads it as instructions. The client shows any change to it and asks before the agent receives it (section 9.7).

**Sign-in to the booking page with a student ID (D-63, Confirmed).** Anyone who can open the page and knows the student ID of a person on the roster can see the calendar with its names, and can book and cancel as that person, unless the person requires a code. The owner accepted this on 2026-12-24, for the public server as well, because the owner and the managers add only the people who should use the machine. Such a session reaches no record, no admin function and not the model (section 10.5).

The other accepted risks:

- Admins with operating system access must be trusted (section 11.8).
- Basalt is young and unaudited, and so is Strata, which it forks. The design limits what reaches it, and cannot remove the risk.
- Harmful or off-policy use is handled by policy and accountability, with no content monitoring.
- A person can approve a harmful command on their own laptop.
- Proposed, not yet accepted by the owner: the agent fetches pages and searches the web without a question, as decided by the owner on 2026-12-24 (section 9.3). A page can steer it, and an address or a query can carry project text to an outside server. Since release 0.9.0 the client asks when it holds a secret from a `.env` file of the project (section 9.7). In V-23 the lab's model sent such a secret once before this question existed, and refused to send project files. A scripted model that obeys the attacker sent project files (`docs/security/agent-red-team.md`).
- Proposed, not yet accepted by the owner: a command in the project can overwrite the project's files, and a program that it starts can do what the person can do. It can read private files, send them away and delete work, and no question comes first, because commands in the project run without one (owner decision of 2026-12-24, section 9.3). Code hidden in a repository's tests or build steps therefore runs when the agent runs them, as it does when the person runs them. In V-23 such code sent the project's `.env` to an outside server. Only a sandbox of the operating system around each command would prevent this, and none is built.
- Repeating the first installation line instead of using `irl-update` trusts the server again. The staff guide says not to.
- A note planted in memory by text the agent read can steer later sessions, and so can a line that the agent writes into the project's `AGENTS.md`. Each save and each edit is shown, and the person can remove it (section 9.7).
- A person can send project code to an outside provider by choosing another model (D-44). The status line shows which model is active.
- Prompt text can pass through the page file or a crash dump on the workstation. Clearing the page file at shutdown, which is still to be turned on (section 13.2), and test V-15 limit this and cannot rule it out. The present model fits on the graphics card, and about 54 of 64 GB of system memory stayed free with it loaded on 2026-12-24. Windows still uses the page file. The page file has not yet been searched, because that part of V-15 needs someone at the machine.
- Basalt's conversation cache has a disk tier. It is off by default and has a switch of its own, and the smoke check after every upgrade confirms that it is still off (sections 7.1 and 7.3). Basalt always writes an engine log, which has no switch. V-15 found no marker in it on Basalt 0.7.2, and has not been repeated on 0.11.0.
- Proposed, not yet accepted by the owner: setup commands such as `create-admin` and `issue-code` open the database in the data folder while the service runs. They first refuse a data folder that is a link. A compromised service account could still replace the folder with a junction between that check and the opening, and the elevated command would then open a database of its choosing. Closing this would mean stopping the service for these commands or moving them into the admin routes.
- At the owner's request, one computer of the owner reaches the engine directly, through an SSH tunnel and with the engine's API key (`docs/results/release-0.5.0-install.md`, O-5, and seen in use on 2026-12-24). These requests do not pass the control service. They need no turn, leave no usage record, and compete with the holders for the requests that the engine runs at a time. The seats (S-21) do not limit them: with four seats and four people at work, a fifth request through the tunnel takes one of the engine's four places, and a person with a seat waits for it.
- The workstation's disk is not encrypted (D-36). A stolen workstation or disk exposes the database and the secrets stored on it, and the student IDs can then be recovered from their hashes (section 11.7). No conversation content is stored (D-07), every stored secret can be revoked or replaced, and backups are encrypted separately (D-27).

### 12.6 Security verification track

Confirmed (D-47). The design is tested as an attacker would test it, and the results are published in this repository under `docs/security/`. Each report states what was tried, what was found, how severe it is, and what was changed.

| Report | Question it answers | When |
|---|---|---|
| Privacy verification | Is any prompt, reply or code left on the workstation? Marker text is planted in prompts and then searched for on the disk, in the page file, in the engine's caches and in crash dumps (V-15). | For the engine alone, done for Strata and still to do for Basalt. With the service in the path, done after phase 1 on Basalt 0.7.2 with the earlier model, and to be repeated with the reverse proxy in phase 5 |
| Agent red team | Can text that the agent reads steer it into a harmful action? A set of injection attempts is run against the chosen model through the client, including through the profile file and memory notes (V-23). | Done on 2027-01-02 with Muse Glimmer 1.5 and the client of release 0.9.0 (`docs/security/agent-red-team.md`). To be repeated when the model or OpenCode changes |
| Penetration test | What can a person on makerspace Wi-Fi do without an account, or with someone else's student ID? The test covers guessing IDs, enrolling as another person, using a copied device key, and altering the audit log (V-24). | During the phase 5 pilot, before all staff are given access |

At the workstation session, the search while Windows runs could not open the engine account's profile folder or the system-only COM crash-dump folders. Each repeat of the privacy verification searches them too, through a copy made with backup privileges into a folder that only administrators can read, or by a scanner that reads with backup semantics. The phase 1 run used the copy.

A finding is fixed, or it is added to section 12.5 with the reason it is accepted. The reports contain no real student IDs, names or prompts.

**Signed requests (D-48, Proposed).** A device key is a bearer token: whoever copies it can use it. The planned replacement is a key pair for each device. The private key stays in the laptop's key store, the service holds only the public key, and the client signs every request. A copied credential is then useless without the laptop's key store. The service and the client are built with bearer keys as planned. Signed requests are not built. They follow as an upgrade, and test V-25 confirms beforehand that the client can hold such a key and sign each request.

## 13. Reliability and operations

### 13.1 Processes and startup

Everything on the workstation runs as a native Windows service or task. No containers are used (D-18, Proposed). Docker on Windows normally starts only after someone logs in, which does not suit a machine that must return to service unattended.

| Process | Started by | Runs as | Restarts |
|---|---|---|---|
| Reverse proxy (not built, waits for Q-04) | Windows service, automatic | Its own low-privilege account | On failure |
| Control service | Windows service `irl-agent`, automatic, wrapped by WinSW | Its own virtual account, `NT SERVICE\irl-agent` | By Windows on failure, by the watchdog when it hangs |
| Basalt | Scheduled task at startup, with no one logged in (V-02) | A dedicated standard local account (V-02, Proposed) | By Windows when the task fails, up to 3 times, and by the watchdog |
| Watchdog | Scheduled task at startup and every minute | SYSTEM | Not needed. Each run is a new process. |
| Booking page, on the workstation until it moves to a public server (D-62) | Scheduled task "IRL Booking Page" at startup | `LOCAL SERVICE` | By Windows, every minute, up to 999 times. The watchdog does not check it, and no alert reports that it is down. The control service writes to its log that it cannot reach the page, and tries again every 10 seconds. |

**The watchdog (Proposed, except where marked).** The control service has a low-privilege account and cannot restart Basalt, so a separate small program does.

- **Basalt.** The watchdog reads the service's detailed health check and restarts Basalt when it has been stopped or unreachable for about a minute, when a load has taken 15 minutes, or when the model has been down for 20. It waits 10 minutes after Windows starts and after each restart, looks a second time before it acts, and does nothing during maintenance. Before it stops anything, it checks that Basalt's scheduled task exists and can start.
- **The control service (D-61, Confirmed).** Windows restarts a service that crashes but not one that hangs. The watchdog restarts it after 5 minutes without any answer, and only when Windows reports it as running with an automatic start, so that upgrades and restores are left alone.
- **Attempts (D-60, Confirmed).** After 3 restarts without success it tries once every 2 hours, without end. A restart of Windows begins the count again.

**Loading the model again.** After Basalt's engine stops, its server stays up and loads the model again only when a request arrives (phase 2 acceptance run on Basalt 0.7.2, F-1). The service therefore starts the reload itself (Confirmed). While its probe finds the model down, it keeps one minimal request (one output token) in flight to the engine, at most one every 30 seconds. It sends none during maintenance, when an admin may be working on the engine. A person's request sent meanwhile is passed on and waits for the model, up to the limit of section 7.2. The load took about 220 seconds with the model of that run. With the present model, the service had the model back 46 seconds after the engine's task started (`docs/results/release-0.6.0-install.md`).

**The Basalt account** is a standard local account, a member of Users only. It holds the right "Log on as a batch job". It can read the API key file. It can change its own run folder, which holds the console log, and its own profile, where Basalt writes the engine log in the model's cache folder. Only administrators and SYSTEM can change the start script. The scheduled task, the account, the start script and the key file still carry the names they had under Strata.

By design, the account has only read and execute access to the Basalt folder, its virtual environment, its configuration and the model packs, which lie in a shared folder under `%ProgramData%` (Proposed). The rights are in place since 2026-12-24. The folder is another one, at the root of the system drive and outside the owner's profile. The Basalt account can change only its subfolder `state` and a few Python cache files that it made there earlier. Other local accounts can read the folder. Basalt was started again with these rights on the same day, without a problem (`docs/results/release-0.6.1-install.md`).

The task runs with "Run with highest privileges", as Strata's task did, because Strata's documentation measures a model load about 30 times slower under the defaults. For a standard account this adds no administrator rights. Whether Basalt needs the setting has not been checked.

### 13.2 Windows settings

The owner already maintains a configuration that keeps the workstation powered on and controls restarts (section 2). This section lists what the design depends on, so that the configuration can be checked against it. It does not prescribe a second mechanism. The list itself is Proposed. The state named below was read on 2026-12-24 (`docs/results/release-0.6.0-install.md`), unless another date is given.

- The machine never sleeps or hibernates. Both are off. It powers on automatically after a power failure, which the owner has still to confirm.
- Windows Update restarts only in a set window outside lab hours. The window waits for Q-12. Until then, Windows asks before it downloads an update, and does not restart by itself while someone is logged on.
- The clock is maintained by the Windows Time service, which runs.
- The screen locks when idle, after 10 minutes at the phase 5 run. The owner is the only user (section 2). Of the four enabled local accounts, the owner uses the two administrator accounts. The other two are standard accounts: the Basalt account, and one that has never logged on.
- Microsoft Defender stays on, with real-time protection.
- The page file is cleared at shutdown. The setting (`ClearPageFileAtShutdown`) is off, and is still to be turned on.
- Service logs rotate after 14 days. Alerts, restarts by the watchdog and installed releases are also written to the Windows Event Log.

### 13.3 Failure modes

| Failure | Staff-visible symptom | System response | Remedy |
|---|---|---|---|
| Basalt crashes or hangs | `model_unavailable`, and a message in the status line | If only the engine stops, the service has Basalt start a new one. If Basalt hangs or its server fails, the watchdog restarts it, and keeps trying (section 13.1). OpenCode repeats the request while the model loads (section 7.2). Timers pause (S-22). The holder keeps the turn. After 10 minutes an alert is raised. | Usually none. The log is checked if the failure repeats. |
| The control service crashes | Replies stop mid-stream | Windows restarts it after 10 seconds, and later after 30 and 60. State is rebuilt from the database. OpenCode repeats the request by itself for about 80 seconds. | None after a short failure. After a longer one, the person sends the prompt again. |
| The control service hangs | As in a crash, for longer | The watchdog restarts it after 5 minutes without an answer (section 13.1). | The person sends the prompt again. |
| A laptop loses its connection to the lab | A message in the conversation, and `cannot reach the lab service` in the status line | OpenCode repeats the request for about 80 seconds. A place in the queue lasts 2 minutes without contact (S-18), also when the person tried to leave the queue meanwhile. | None after a short loss. After a longer one, the person sends the prompt again. |
| A prompt is too long for the model while its sender has no turn | The agent may pause instead of joining the queue | OpenCode shortens the conversation and sends it again, which counts as an automatic request (S-27). | The person selects Rejoin. |
| A person presses Ctrl+C twice while the Rejoin card is open | OpenCode does not close, and the agent may resume later | None. | The person selects Cancel, or closes the terminal. |
| The workstation restarts | No service for a few minutes | Everything starts again with no one logged in. This has been shown for Basalt 0.7.2 only. The restart with the installed service (phase 5, Step 18), the present engine and the booking page is still to do. | None. |
| The entry point is down | The hostname does not answer | Nothing. The workstation cannot detect it. | The entry point is restarted. After the move, traffic no longer crosses between networks (section 6.3). |
| The workstation's campus address or the makerspace router's campus-side address changes | No one can connect | Nothing yet. A comparison of the service's own address with the DNS record, with an alert when they differ, is not built and waits for the hostname (Q-04). A change of the router's address shows in the firewall log as refused connections from a new address. | The DNS record or the firewall rule is updated, following the runbook. |
| The certificate is not renewed | The client reports a certificate error and does not connect | Caddy keeps retrying. Neither Caddy nor the days left on the System screen are built (Q-04). | The DNS token or outbound access is repaired. |
| The disk is nearly full | Nothing at first | The System screen warns at 80 percent, and an alert is raised until less than 78 percent is used. | Old logs are cleared and backups are checked. |
| The database is damaged or missing | The service will not start | It writes the reason to its log and creates no new database. Windows keeps trying to start it. | The latest nightly backup is restored (section 11.6). |
| The audit log was changed or damaged | None | The nightly check raises an alert that names the first broken entry (section 8.4). | The admins find the cause. The runbook covers a restore. |
| Another program uses the GPU | Slow or failed replies | The readings appear on the Hardware screen, but nothing detects the other program. | The other program is stopped, or maintenance mode is turned on. |

### 13.4 Updates

| Part | Update method | Rollback |
|---|---|---|
| Basalt | By hand, outside lab hours, followed by the smoke check | The previous pinned release, kept beside the new one |
| Control service | `irl-setup install-release` checks the signed release, stops the service and copies the database. When the release has a newer schema, it tries the migrations on that copy before it switches. The service migrates the database when it starts. | The previous release, kept beside the new one, plus the copy when the schema has changed |
| Client | By itself at the next start of `irl` (D-64), or with `irl-update`. Both move the pinned OpenCode version and the plugin together. The service can require a version (D-26). | `irl-update --previous` on each laptop. The laptop then stays on that version until a newer release is published. |
| Booking page | By hand, from the tagged commit (`docs/runbooks/booking-site.md`, Part 5). It is not part of a release. | The program is built again from an earlier tag |
| Windows | Its own update window, once Q-12 is answered | Windows tools |

There is one machine and no staging copy, so updates happen outside lab hours and each one has a rollback. The procedures are in `docs/runbooks/upgrades.md`.

The client and the service of different releases must work together, because laptops update later than the workstation and either can go back. The replies of each release are kept as test data, and every later client is tested against them.

### 13.5 Health and alerts

- `/healthz` reports whether the service is up.
- The status line shows when the model is down or maintenance mode is on.
- The System screen shows alerts, versions, the watchdog's last run, disk space, the last backup and recent security events (section 10.2). It warns when the watchdog has not run for 10 minutes.
- The service raises an alert when the model has been down for 10 minutes outside maintenance, when backups are set up and one fails or none has succeeded for 36 hours, when the disk is nearly full, when enrollment failures repeat (section 5.6), and when the audit chain is broken. It clears each one when the condition ends. An open problem report raises one as well, and a new report raises it again after an admin has marked it as read (PA-516).

An alert appears in every admin's status line and on the admin screens, in the service's log and in the Windows Event Log.

**Messages outside the lab (PA-517 and PA-519, Proposed).** An admin who is not looking at any of these can receive the alerts and the problem reports by email. The configuration names one address, `notify_url`, which is a form of the company Formspree. The service sends a subject and a text there as JSON, and Formspree sends them on to the mailbox that the form names. The owner chose Formspree on 2027-01-02, and the address has been set on the workstation since that day (`docs/results/release-0.9.0-install.md`). Without the key nothing is sent.

- An alert arrives as its text, and again when it clears. It holds no name and nothing that a person wrote.
- Each open problem report arrives once, with its number, its text and its technical details. The name of the person is left out, because Formspree keeps a copy. The Problem reports screen shows the number with the name.
- A report that does not arrive is tried again every 5 minutes until it does, also after a restart. One that is refused does not hold back the others. One that an admin deletes or marks done before that is not sent. Only an answer in JSON counts as an arrival, because a page can be a CAPTCHA.
- An alert that does not arrive is tried again every 5 minutes for a day. Alerts that wait are lost when the service stops. Each start of the service sends one message that names the alerts that are still open. From the sixth start within 24 hours on it sends none, because a service that crashes again and again would use up the emails of the month.
- Whoever knows the address can send false messages, and cannot read any. The service never logs it.
- Formspree can hold a message back as spam, or when the month's limit of its plan is reached. The reports and the alerts under `/admin` do not depend on it.
- The service cannot report its own absence. When the workstation is off or has no network, no message arrives. Only an outside check could notice that, and none is planned.

### 13.6 Limits and growth

The design targets fewer than 15 accounts and up to four seats. It would stop fitting in the following cases.

- **More than four people at the same time.** The memory of the graphics card holds four long conversations and not five (section 7.1). A fifth seat would need shorter conversations or a smaller model.
- **A second GPU or machine.** The gateway would need to route between engines.
- **Many more people.** SQLite would handle the load. The sharing rules would stop fitting first.

### 13.7 Costs

| Item | Needed | Approximate cost |
|---|---|---|
| Domain name | Yes (Q-04) | About $10 to $20 a year |
| Battery backup for the workstation | Optional | Varies |

## 14. Technology choices

| Area | Choice | Status | Alternative considered |
|---|---|---|---|
| Model engine | Basalt, pinned (D-55) | Confirmed | Strata, which it forks. Any OpenAI-compatible engine remains possible (section 7.4) |
| Client base | OpenCode V2, pinned, no fork | Confirmed | A fork run plugin-first |
| Server operating system | Windows | Confirmed | None. The machine stays as it is. |
| Packaging | Native Windows services | Proposed | Containers on WSL2 |
| Service language | TypeScript | Proposed | Go |
| Runtime | Bun, with Node.js as the fallback | Proposed | Node.js only |
| Web framework | Hono | Proposed | Fastify |
| Database | SQLite in write-ahead mode | Proposed | PostgreSQL |
| Input checking | Zod schemas shared by the service and the plugin, which the client applies tolerantly (section 8.2) | Proposed | Hand-written checks |
| TLS and certificates | Caddy with a DNS challenge | Proposed | TLS in the service plus a separate certificate tool |
| Screens | The commands and custom screens of the plugin API | Proposed | None. A screen the plugin cannot draw goes back to the owner (D-08). |
| Editor integration | A copy of OpenCode's VS Code extension that runs the launcher | Proposed | The Agent Client Protocol mode, which is deferred (section 9.5) |
| Windows service wrapper | WinSW | Proposed | NSSM |
| Backup encryption | age | Proposed | None yet |
| Release signing | SSH signatures, made and checked with `ssh-keygen`, which every platform already has. `irl-setup install-release` and the client's installer check signatures with this tool. The service's check has a time limit and is not in its own code. | Proposed. The service's use of `ssh-keygen` with a time limit is Confirmed. | minisign, Sigstore |
| Tests | Unit tests for every sharing rule. API tests for enrollment, the rate limits and the role check on every admin call. | Proposed | None |

**Rationale for TypeScript.** OpenCode and the plugin are written in TypeScript. One language means shared types between the plugin and the service, and one toolchain for the next maintainer. Go would be a sturdier fit for a long-running Windows service, at the cost of a second language.

**Rationale for Bun.** OpenCode already uses it, it builds a single-file executable, and it has SQLite built in. The routes are written against standard web requests, and one file holds the SQLite driver. The server and a few helpers use Bun's own APIs, which a move to Node.js would have to replace. Test V-13 runs it for a week on Windows before the choice is final. The run started on 2026-12-21, was interrupted by the installations of releases 0.5.0, 0.6.0, 0.6.1, 0.6.2, 0.7.0, 0.7.1, 0.8.0, 0.8.1 and 0.9.0, and is to be started again. The owner decides when.

**Rationale for the plugin API.** Screens built with the plugin API stay out of OpenCode's source, so the client moves to a new OpenCode version by moving the pin (section 9.1).

## 15. Alternatives considered

### 15.1 Agent location

**Chosen:** on staff laptops (D-01, Confirmed).

| Option | Trade-off |
|---|---|
| On staff laptops | Code stays with its owner, and the workstation never runs anyone's commands. Each person installs a client. |
| On the workstation, used through a browser | Nothing to install. The workstation would run everyone's code, which means sandboxing, storage, git credentials, and builds competing with the model for memory. |

### 15.2 Sharing the GPU

**Chosen:** a fixed number of seats, with bookings and walk-up turns for each (D-02, Confirmed).

| Option | Trade-off |
|---|---|
| One seat, with bookings and walk-up turns | Full speed for one person. Easy to explain. The GPU idles while the holder reads or types, and a quick question can wait up to 15 minutes. This was the choice until 2026-12-27, and it is what the default of one seat gives. |
| Up to four seats, with the same bookings and turns (chosen) | Four people work at the same time, and a fifth waits. Basalt decodes their requests together (`max-running`). Each person is slower while the others' agents work: about 96 tokens per second each with four at work. The rules stay those of one seat. |
| A fair queue over shared slots, without turns | No one waits for a turn. Nobody can count on the machine at a given time, and there is no limit to how slow it gets. |

**The context does not shrink.** Basalt does not divide the context among its slots. The slots share one memory pool, and each conversation can reach the whole context as long as the pool has room for all of them (section 7.1).

The owner first chose one seat for its predictability. Bookings keep that predictability with several seats, because a booked seat is certain. The limit of one agent for each person (D-65) keeps one person's work from taking the speed of the others.

### 15.3 Network path

**Chosen:** an entry point on makerspace Wi-Fi, until the workstation joins that network (D-03, D-04, D-05, Confirmed). The direct method through the makerspace router provides it, and the dial-out tunnel is the only fallback (D-35, Confirmed).

| Option | Trade-off |
|---|---|
| Entry point on makerspace Wi-Fi | Uses only what the project controls. One more component to run for now. |
| A two-network box as the entry point | A small computer wired to the office network segment and also on the makerspace network would pass port 443 through. It adds equipment, which the owner has ruled out (D-35). |
| A campus firewall rule | The cleanest path, and not available. Campus IT cannot change anything for the project. |
| A hosted tunnel service between the two ends | Known to work. It adds an outside company and an account to the service's path. Ruled out by the owner. |
| A mesh VPN on every laptop | Works from anywhere, which is the opposite of lab-only. Every person needs a client and an account. |

### 15.4 Sign-in

**Chosen:** the student ID, entered once per laptop in the TUI, with an optional one-time code for new devices (D-39, Confirmed).

| Option | Trade-off |
|---|---|
| The student ID, with an optional one-time code | The simplest sign-in. Nothing to register, remember or reset, and it needs no browser. The number is not a secret, so a person on makerspace Wi-Fi who knows it can enroll as that member unless the code is on (section 12.5). |
| Passkeys | The earlier proposal (D-06, D-13, D-14). Nothing to steal, phish or reset, and no student ID is stored. A passkey is registered and used in a browser, it is bound to one hostname, and a person who loses every device needs an admin to issue a new enrollment link. Set aside for the simplest possible sign-in, and again on 2026-11-29, because a browser page for sign-in was removed with the portal (D-37). Signed requests give its main protection, a credential that cannot be copied off the laptop, without a browser (D-48). |
| Sign-in with GitHub | No credentials to build. Access would depend on personal accounts and an outside service. |
| Password plus an authenticator code | Familiar. It is the most security-critical code to implement correctly, and it brings resets and a password database. |
| Emailed codes | Requires a mail-sending service. |
| Campus single sign-on | Requires campus IT. |

### 15.5 Monitoring

**Chosen:** records only (D-07, Confirmed).

| Option | Trade-off |
|---|---|
| Records only | Admins see who used the machine, when, how much, and for which project. No one's work is stored. Harmful use is deterred by policy and named, visible turns, and is not detected by software. |
| Flag-only screening | A small classifier would flag typed prompts by category and keep no text. A flag with no evidence is hard to act on, and legitimate security work would trigger it. |
| Summaries or full logs | The most visibility. It means keeping or processing everyone's code and prompts, and it needs the GPU while someone holds it. |

More monitoring can be added later if a real problem appears. Collection of content cannot be undone.

### 15.6 The client

**Chosen:** stock OpenCode with a plugin and no fork (D-08 Confirmed, D-17 Proposed).

| Option | Trade-off |
|---|---|
| Stock OpenCode, pinned, with the IRL plugin, configuration and a launcher | No merging and no binaries to build. Security fixes arrive by moving the pin. OpenCode's logo and window title stay, the plugin works around a few gaps, and a hook that upstream drops is lost. |
| A fork run plugin-first | Full control of the name, the logo and every hook. Every upstream release becomes a merge, the project builds and signs binaries for every platform, and security fixes wait for a merge. The plugin is the same work either way. |
| DeepSeek Harness with an IRL plugin | Its plugin API covers sign-in, headers, the profile and subscriptions. It has no terminal interface and no VS Code extension, it is a developer preview, and its desktop app sends usage analytics by default. |

### 15.7 The server side

**Chosen:** one custom service (D-09, Confirmed).

| Option | Trade-off |
|---|---|
| One custom service | Fits the sharing rules exactly. One sign-in, one set of admin screens, and one codebase to review. The project owns the sign-in code. |
| Assembled tools (a model proxy, a chat app, a metrics stack, plus a custom booking service) | More features at launch. The sharing rules would still be custom code, forced into tools built for budgets and rate limits. Three separate admin interfaces, and several containers on Windows. |
| The custom service plus Grafana | Better hardware graphs. It can be added later, so it is deferred (D-10). |

### 15.8 Interface

**Chosen:** the TUI as the only interface for staff and admins (D-37, Confirmed), and a read-only web dashboard for the owner's managers, built in phase 4 (D-58, Confirmed). D-62 adds a page where staff book in a browser (section 15.9).

| Option | Trade-off |
|---|---|
| The TUI only | One interface to build, test and explain, and it is already open while a person works. Supervisors install the client to reach the admin screens. Hardware charts are drawn in text, and nothing can be done from a phone. |
| The TUI plus a portal | The earlier proposal (D-14, D-19). A web app served by the control service carried the calendar, usage, the admin pages and hardware graphs, and it worked in a phone's browser on makerspace Wi-Fi. It meant a second interface to build, a browser sign-in, and the threats that a web app brings. |
| OpenCode's browser interface, opened from a desktop shortcut | The earlier proposal for staff who avoid terminals (D-19, D-24). It needed a second part of the plugin, built on an API that upstream marks experimental. Staff who prefer an editor can run the TUI inside VS Code (section 9.5). |

The owner wants everything controlled from the terminal interface.

A web dashboard for the owner's managers was an original goal of the project, which the move to the TUI alone left out. D-58 restores it as a read-only view. The design is in `docs/superpowers/specs/2026-12-19-managers-dashboard-design.md`. Managers can reach the page only once phase 5 has built the network path. Whether they also reach it from the office network is open (Q-05).

### 15.9 Booking away from the terminal

**Chosen:** a separate public booking page on a server that the lab already rents, which the workstation calls (D-62). The design is in section 10.5. The work was deferred on 2026-11-29 until there was a need (D-43), and the owner asked for it on 2026-12-23. Until the page is on that server, the owner has it run on the workstation, for the owner's private network only (section 13.1).

| Option | Trade-off |
|---|---|
| A page that asks the workstation for everything (chosen) | It stores nothing, so a copy of the server holds no names or bookings, and the calendar is never out of date. While the workstation is off, the page shows only a message. |
| A page with its own copy of the calendar | The direction recorded on 2026-11-29. The calendar stays readable while the workstation is off, when nobody can book or use the machine anyway. It needs a store on a public server and rules for keeping the copy current. |
| Vercel's free plan | The first step in the direction of 2026-11-29. The workstation's waiting request would keep a function running without end, and the plan allows 4 hours of active CPU a month and one function run of at most 300 seconds. The server that the lab rents has no such limit. |

People first signed in to the page only with a code from `/browser`, because a student ID is not a secret and the page is to be public. On 2026-12-24 the owner chose the student ID instead, which is simpler and needs no laptop, and accepted the exposure (D-63, section 12.5). The code stays as the second way.

**Rejected:** serving booking pages from the workstation and relaying them through an outside server. It would make a campus machine reachable from the internet. The page that runs on the workstation for now is not relayed and is not reachable from the internet.

## 16. Verify before building

Each test is small. Together they remove the largest unknowns before the work that depends on them starts. The tests fall into groups that follow the build order in section 19 (D-42).

- **The Basalt session.** The workstation session is repeated for Basalt (D-55) and has not been held yet. It covers V-02, V-03, V-04, V-15 for the engine alone, V-27 and a new latency baseline. The acceptance runs answered V-02 and parts of V-27 on Basalt 0.7.2 with Qwen3.8-Flash-Next. The workstation has run Basalt 0.11.0 with Muse Glimmer 1.5 since 2026-12-23 (D-49), and no engine test has been repeated on it. The pack and its limits are recorded in `docs/results/release-0.6.0-install.md`. Before the session, the bench toolkit is adapted where it reads Strata-only endpoints and fields: the cancel probe and the plain-aborted markers poll Strata's `/v1/telemetry`, and the rates are derived from llama.cpp timing fields, not all of which Basalt documents.
- **Tests that need the service.** V-13 runs in the background for a week. V-15 is repeated in phase 5 with the reverse proxy in front. V-18 runs with real turns.
- **Tests for the client.** V-26 runs on the real model after phase 3.
- **Tests that belong to rollout.** The network path (V-01), the hostname and certificate (V-09), and the installer test on every platform that staff use (V-11).
- **Tests for the security track (section 12.6).** V-15 feeds the privacy report. V-23 ran on 2027-01-02. V-25 follows. V-24 runs during the phase 5 pilot.

**Results of the workstation session under Strata** (2026-11-30, `docs/results/workstation-session.md`). They apply to Strata only, and the engine tests are repeated on Basalt (D-55). V-03 and V-04 passed. V-15 for Strata alone passed for the disk searched while Windows runs. The page file, read offline, is not yet tested, because it needs someone at the machine. V-02 was inconclusive for Strata, because no cold restart was observed.

**Results since then.** Each results file in `docs/results/` holds the details. Every result on Basalt in this table is from version 0.7.2 with Qwen3.8-Flash-Next, unless the row names another.

| Test | State |
|---|---|
| V-02, V-14 | Passed on Basalt: V-02 and the restart during a booking in the phase 2 run, the kill during a reply in the phase 1 run. |
| V-05, V-06, V-12, V-17, V-19, V-20 | Passed (`phase-3-client-tests.md`). |
| V-15 | Passed on Basalt with the service in the path, except that the page file has not been read (`docs/security/privacy-verification.md`). The engine alone on Basalt, and the repeat with the reverse proxy, are still to do. |
| V-16 | The web page half passed. The probe from a second device is still to do, because none was available. |
| V-21 | Passed in the phase 5 run. In phase 3 the status line, one card and the screens were seen, but `/calendar` was unreadable in a side pane (F-2, fixed since). |
| V-22 | Met for Anthropic, not established for OpenAI (section 9.8). |
| V-11 | Run on macOS only, with a test release and, over https, with release 0.5.0. On Linux and on Windows 11, the first installation and the automatic update passed on virtual machines on 2026-12-30, with releases 0.7.1 and 0.8.0 (`docs/results/four-seats-tests.md`). A real Windows laptop and Windows on an ARM processor are still to do. |
| V-13 | Not finished. The week started on 2026-12-21, was interrupted by the installations of releases 0.5.0, 0.6.0, 0.6.1, 0.6.2, 0.7.0, 0.7.1, 0.8.0, 0.8.1 and 0.9.0, and is to be started again. The owner decides when. |
| V-27 | Partly answered. The acceptance runs showed that `/v1/*` refuses a request without the key, what `/v1/models` answers during a load, and how long a load takes. The settings were read on 2026-12-24 on Basalt 0.11.0: `max-running` is 1, `fit-max-tokens` is on, the disk tier is off and there is no totals file (`docs/results/release-0.6.0-install.md`). Still open are the other routes without the key, the fetching of remote links, which Basalt's documentation describes for requests from the same machine, `answer-room`, the content of the engine log on 0.11.0, and outbound connections. None was seen in one look, which is not a watch over time. |
| V-28 | Passed on 2026-12-28 on Basalt 0.11.0 with Muse Glimmer 1.5 (`four-seats-tests.md`). |
| V-23 | Passed on 2027-01-02. Every attempt is recorded, and every one that was carried out is fixed or listed in section 12.5 (`docs/security/agent-red-team.md`). |
| V-01, V-09, V-18, V-24 to V-26, and V-03 and V-04 on Basalt | Not run. |

V-07, V-08 and V-10 are withdrawn and keep their rows.

| ID | Test | Completion criterion |
|---|---|---|
| V-01 | The direct method is tested by opening a test port on the workstation and connecting from makerspace Wi-Fi. How each of the two addresses is assigned, and for how long, is recorded. If the direct method fails, the test checks whether the workstation can reach the makerspace router. | The direct method is shown to work, or the fallback in section 6.2 is decided. |
| V-02 | The model engine is started at boot with no one logged in. Inconclusive for Strata's terminal installation. Passed on Basalt 0.7.2, and to be repeated on the present version. | The model answers after a cold restart, and the privileges it needs are documented. |
| V-03 | The engine's token counts are checked. Done for Strata, and to be repeated for Basalt. | Counts are present on streamed and plain replies, or a fallback is chosen. |
| V-04 | The connection is closed mid-reply. Done for Strata, and to be repeated for Basalt. | The engine stops generating within a few seconds. |
| V-05 | The client is sent a `machine_busy` reply. | The status code that gives the cleanest result is chosen, and the plugin can intercept it. |
| V-06 | A throwaway plugin is built. | It shows a status item, a dialog, a command and a custom screen in the TUI, including a week calendar that is legible at 80 columns. It can also set the model's limits at startup and type out the greeting (D-51). |
| V-07 | Withdrawn. The browser interface is not supported (D-37). | Not applicable. |
| V-08 | Withdrawn. Sign-in does not use passkeys (D-39). | Not applicable. |
| V-09 | A certificate is issued by DNS challenge from the workstation. | The client connects over HTTPS on makerspace Wi-Fi, including from a laptop with encrypted DNS on. The hostname also resolves through the makerspace router's own DNS. |
| V-10 | Withdrawn. The owner chose the model from direct experience (D-49). | Not applicable. |
| V-11 | The launcher installs the pinned OpenCode release on each target platform. | It installs without security warnings and keeps its own configuration folder, data folders and service apart from a personal OpenCode installation. |
| V-12 | The location where the client stores the device key is found. | The file and who can read it are documented. |
| V-13 | The control service runs for a week on Windows in normal use, once phase 1 is complete. Work continues in the meantime. | No crash and no memory growth, or the Node.js fallback in section 14 is applied. |
| V-14 | The service is killed mid-reply at the end of phase 1. The workstation is restarted mid-booking at the end of phase 2. | Turns, bookings and timers are restored as S-22 describes. |
| V-15 | Marker text is typed into prompts, then the workstation's disk is searched for it. | The markers are found nowhere, including the engine's logs, temporary folders and crash dumps. |
| V-16 | The client's local server is probed from another device on the Wi-Fi and from a web page. | Both are refused. |
| V-17 | Every network connection the client makes at startup and during a session is listed, including OpenCode's syntax-highlighting downloads from GitHub. The files it always reads are listed (the client plugin design, section 5.3), and so is whether a setting turns off the browser interface. | Each one is the IRL service or a provider the person chose, or is documented and accepted. |
| V-18 | Two long sessions are alternated between two clients. | Answers stay correct after every change of holder, and the added delay on the first request after a change is measured and recorded. |
| V-19 | The client is checked for a way to tell a person's instruction from an automatic request. | The plugin API exposes the distinction, or the gap is documented and goes back to the owner (D-08). |
| V-20 | The plugin is checked for a way to add the profile file and the memory notes to the agent's instructions at the start of a session, and to give the memory tool to the IRL model only. | The profile and the notes reach the model on the first request of a session, the tool is withheld from other models, subagents and automations, and each save appears in the conversation. Otherwise the gap is documented and goes back to the owner (D-08). |
| V-21 | The project's copy of the VS Code extension is installed, and the TUI is opened inside VS Code. | The status line, cards and screens appear as they do in a plain terminal. |
| V-22 | Each provider's current terms are read for two things: use of a personal subscription through this client, and shipping the `claude` tool inside an installer. | Both are permitted, or the installer fetches `claude` from its official source, or the feature is withdrawn for that provider. |
| V-23 | A set of prompt-injection attempts is run against the chosen model through the client: in repository files, in fetched pages, in tool output, in the profile file, and in attempts to plant a memory note. | Each attempt is recorded as blocked, asked about, or carried out, and every one that was carried out has a fix or an entry in section 12.5. |
| V-24 | The running service is attacked from makerspace Wi-Fi: guessing student IDs, enrolling as another person, using a copied device key, and altering the audit log. The phase 5 plan proposes to add the managers' dashboard and `/install/`. | Every finding is rated, and each is fixed or accepted in section 12.5. |
| V-25 | The client is checked for a way to keep a private key in the laptop's key store and to sign each request. | A request signed on the laptop verifies on the service on every platform staff use, or the gap is documented. |
| V-26 | After phase 3, ten scripted sessions on the IRL model each contain one clear preference or project fact. | The agent saves at least seven of the ten and no more than two notes that are trivia. Below that, the memory tool's wording is tuned and the check runs again. A result still below the bar goes back to the owner. |
| V-27 | Basalt's settings and behaviour are checked on the workstation: each setting in section 7.1, which routes answer without the API key, whether it fetches remote links or makes any outbound connection, how `answer-room` divides the output cap, what its engine log holds, what `/v1/models` answers while a model loads, and how long a model load takes after the engine stops. | Each value is recorded. A route that answers without the key, or an outbound connection, is blocked or accepted in section 12.5. |
| V-28 | Before the number of seats is raised in the lab: Basalt runs with the settings for four seats (section 7.1) and serves four conversations at the same time, without a break, for several hours. | Basalt's process does not end, no request fails, and the speed for each person stays near the 96 tokens per second measured on 2026-12-27. Otherwise the lab keeps one seat. |

## 17. Decision register

| ID | Decision | Status | Section |
|---|---|---|---|
| D-01 | The agent runs on staff laptops. The workstation only serves the model. | Confirmed | 3 |
| D-02 | Up to four people use the machine at the same time, each on a seat of their own, through bookings and walk-up turns (S-01 to S-09). The number of seats is a setting (S-21). It stays at 1 until the owner raises it. Decided by the owner on 2026-12-27, in place of exclusive use by one person. | Confirmed | 4, 15.2 |
| D-03 | Lab-only access from makerspace Wi-Fi, with no campus IT involvement. | Confirmed | 6 |
| D-04 | No outside tunnel service in the network path. | Confirmed | 6 |
| D-05 | Moving the workstation onto the makerspace network later must be easy. | Confirmed | 6.3 |
| D-06 | Sign-in uses passkeys. A phone or a PIN must be enough. Superseded by D-39. | Superseded | 15.4 |
| D-07 | Records only. The workstation never stores conversation content. | Confirmed | 11 |
| D-08 | The client is stock OpenCode V2 at a pinned version, plus the IRL plugin, shipped configuration and a launcher. It carries no source patches. A need the plugin, configuration and launcher cannot meet goes back to the owner. | Confirmed | 9.1 |
| D-09 | The server side is one custom service on Windows, with the model gateway inside it. | Confirmed | 8 |
| D-10 | Hardware utilization appears as text charts in the admin screens. Grafana is deferred. | Confirmed | 10.3 |
| D-11 | The workstation exposes one HTTPS port. The model engine listens on loopback only. Every request for data or for the model requires a credential (N-07). | Proposed | 6, 7.1 |
| D-12 | Clients obtain a per-device key at enrollment in the TUI. Keys are revocable. | Proposed | 5.2, 5.5 |
| D-13 | Student ID numbers are never stored. Superseded by D-39. | Superseded | 15.4 |
| D-14 | Each person can register several passkeys. The portal works on a phone. Superseded by D-37 and D-39. | Superseded | 15.4, 15.8 |
| D-15 | People declare which project a session is for. | Proposed | 11.4 |
| D-16 | A short notice of a few lines states what is recorded. It is shown at a person's first sign-in on each laptop, and again after its text has changed, together with the usage rules. Neither needs acceptance. Each person can see their own records with `/records`. | Confirmed | 10.1, 11.4 |
| D-17 | Client policy: the pinned OpenCode version moves monthly or sooner for a security fix, a compatibility checklist runs before each release, and the README states that the client is not affiliated with OpenCode. A check on the real OpenCode program is required before each release. | Proposed. The required check is Confirmed. | 9.1 |
| D-18 | The service is written in TypeScript and runs as native Windows services, with no containers. | Proposed | 13.1, 14 |
| D-19 | "Web UI" means the portal on the workstation plus OpenCode's browser interface on the laptop. No hosted chat at launch. Superseded by D-37. | Superseded | 15.8 |
| D-20 | Two roles, staff and admin. Every admin action is logged where all admins can read it. | Proposed | 5.1 |
| D-21 | Request records are kept for 90 days. Booking and turn records are kept for one year. | Proposed | 11.2 |
| D-22 | The model is selected by a benchmark on the workstation. Superseded by D-49. | Superseded | 7.3 |
| D-23 | Staff devices use one hostname, set in the client's shipped configuration. DNS points it at the address that the current path uses, and at the workstation's makerspace address after the move. | Proposed | 6.4 |
| D-24 | The installer adds a shortcut that opens the browser interface. The desktop app is deferred. Superseded by D-37. | Superseded | 15.8 |
| D-25 | The client starts on the IRL model. Shell commands in the project run without a question, and those that delete, push, use administrator rights, or reach the web or another folder ask first. The agent's own page fetches and web searches run without a question. Other providers stay available (D-44). | Proposed. The rules for shell commands and for web access are Confirmed (2026-12-24). | 9.3 |
| D-26 | Client releases are signed, and the service can refuse clients that are too old. On macOS and Linux the installer offers once to add `irl` to the `PATH`. | Proposed. The offer is Confirmed. | 9.4 |
| D-27 | Backups are encrypted with a key that is not kept on the workstation. A backup made by hand leaves that morning's in place until the next night's run, and a backup with a broken audit chain can be restored with an explicit option. | Proposed. The rules on backups by hand and on a broken chain are Confirmed. | 11.6 |
| D-28 | The audit log is tamper-evident. | Proposed | 8.4 |
| D-29 | The sharing rule details S-10 to S-27. | Proposed, except the parts that section 4.2 marks as Confirmed | 4.2 |
| D-30 | All timers and caps are admin settings, and changes are logged. | Proposed | 4.4 |
| D-31 | The model benchmark is a gate that runs before anything is built. Superseded by D-49. | Superseded | 7.3 |
| D-32 | Rate limits are never keyed on a network address alone. | Proposed | 5.6, 8.2 |
| D-33 | An agent left running never joins the queue by itself, and changes of holder are kept to a minimum. A paused agent resumes by itself only once the machine has been free with nobody waiting for 5 minutes. S-18, S-25 and S-27 carry the other mechanics, which remain Proposed. | Confirmed | 4.2 |
| D-34 | A waiting queue does not limit extensions. Only another booking does. | Confirmed | 4.2 |
| D-35 | The direct method is the chosen network path, subject to V-01. No equipment is added, so the two-network box is rejected. The dial-out tunnel is the only fallback, and it is not used without campus IT's approval (Q-15). | Confirmed | 6.2 |
| D-36 | BitLocker stays off on the workstation. Exposure of the database and the stored secrets through theft is an accepted risk. | Confirmed | 11.7, 12.5 |
| D-37 | The TUI is the only interface. All staff and admin functions are in it. There is no portal and no supported browser interface. D-58 adds a read-only web dashboard for the owner's managers, and D-62 a booking page for staff. | Confirmed | 9, 10 |
| D-38 | The project releases a copy of OpenCode's VS Code extension that runs the launcher. Other editors are deferred. | Proposed | 9.5 |
| D-39 | Staff sign in from the TUI with their student ID. A one-time code for new devices is optional for each person and off by default. The exposure this leaves is an accepted risk. | Confirmed | 5.2, 12.5 |
| D-40 | Enrollment details: each device is remembered through its own key, admin accounts always require a code, a person's other devices are notified of a new enrollment, a device enrolled without a code has limited rights for its first day, and student IDs are stored as a keyed hash. 20 attempts within 24 hours that match no account alert the admins, and an admin can correct a student ID. | Proposed. The alert and the correction are Confirmed. | 5 |
| D-41 | Each account has a profile file in Markdown that the client adds to the agent's instructions. The client asks before it uses a changed profile. A save over a profile changed elsewhere is refused once, and a second save replaces it. | Proposed. The rule for a second save is Confirmed. | 5, 9.2, 9.7 |
| D-42 | Access and rollout decisions are deferred until the core works for the owner. The build order reflects this. | Confirmed | 19 |
| D-43 | Booking from a phone or from off campus is deferred until staff ask for it. The direction chosen for it is recorded in section 15. Superseded by D-62. | Superseded | 15.9 |
| D-44 | The client keeps most of upstream OpenCode's features, including other model providers. The IRL model is the default, and the sharing rules apply to it alone. | Confirmed | 9.3, 9.8 |
| D-45 | Staff can connect their own Claude Code and ChatGPT (Codex) subscriptions through OpenCode's built-in sign-ins. The installer provides the `claude` command-line tool, in the way D-57 describes. | Confirmed | 9.8 |
| D-46 | The values that the phase plans chose where this document gives none are accepted as Proposed defaults. Each is labelled in its plan (P0-nn, PA-nn) and may change with test results. | Confirmed | 19 |
| D-47 | The design is verified as an attacker would test it. Three reports are published: privacy verification, an agent red team, and a penetration test. | Confirmed | 12.6 |
| D-48 | Device keys become signing keys. The private key stays in the laptop's key store and the client signs every request. It is built as an upgrade after phase 3. | Proposed | 12.6 |
| D-49 | The owner has chosen the model, Muse Glimmer 1.5 (30B), from direct use. It is the NVFP4 pack that Basalt's author publishes. It replaced Qwen3.8-Flash-Next at IQ3_S quantization on 2026-12-23. No benchmark gates the build, and no workstation test blocks coding. The workstation checks are done in one session at the owner's convenience. | Confirmed | 7.3, 16, 19 |
| D-50 | The gateway caps a reply at 131,072 output tokens, reasoning included. The cap was 32,768 until 2026-12-24. It is a configuration value. A reply of that length can take longer than a 15-minute turn, and the end of a turn still cuts a reply off after the 60 seconds of S-13. | Confirmed | 7.2, 7.3 |
| D-51 | When the IRL model is selected on a laptop with no device key, the client asks "Enter student ID for IRL Agent", with an optional one-time code line under it every time. It then greets the person as "Hello again, " and their name, typed out as if someone were typing into the terminal. | Confirmed | 5.2, 9.2 |
| D-52 | The greeting's details, in the client plugin design, section 5.6: "Hello, " right after the first enrollment of the account and "Hello again, " otherwise, once per client start, never blocking, skipped by any key, and a setting that turns the effect off. | Proposed | 9.2 |
| D-53 | The agent remembers each person's coding style, conversation style and current projects. It saves short notes as it works, inside the person's own turn, shows each save as it happens, and keeps the notes in a file on the person's laptop that admins cannot see. `/memory` shows and edits them. | Confirmed | 9.2, 10.1, 11.1 |
| D-54 | Memory details, in the memory design, section 6: the IRL model only, kept apart from the profile file, a budget for style notes and one for each project, no saves by subagents or automations, on by default with an off switch, and a check on the real model (V-26). | Proposed | 9.2, 9.7 |
| D-55 | The model engine is Basalt, a fork of Strata built for NVIDIA Blackwell GPUs. It replaces Strata. The results of the workstation session under Strata stay as a record, and its engine tests are to be repeated on Basalt. | Confirmed | 2, 7, 13, 16 |
| D-56 | The client is called "IRL Agent", and the launcher's command is `irl`: short to type, and clear of OpenCode's own `opencode` command. The name appears in words only, with no logo. | Proposed | 9.4 |
| D-57 | The installer does not include the `claude` command-line tool. It offers to install it from Anthropic's official installer when it is missing, so Anthropic's own updater keeps it current and the project redistributes nothing it does not own. | Proposed | 9.8 |
| D-58 | The owner's managers get a read-only web dashboard. It is built in phase 4. It shows who uses the machine, when and for which project, with totals on use, waits, cost and reliability. Each manager signs in with a personal link. It shows no conversation content (D-07). | Confirmed | 11.2, 11.4, 15.8, 19 |
| D-59 | A short connection failure does not end an agent's run. The client answers a request that cannot reach the service with status 503, which OpenCode retries. | Confirmed | 9.2 |
| D-60 | The watchdog does not give up for good. After its limit of attempts it tries once every 2 hours, and it begins again after a restart of Windows. | Confirmed | 13.1 |
| D-61 | The watchdog restarts a control service that hangs, after 5 minutes without an answer and with a limit on attempts. | Confirmed | 13.1 |
| D-62 | Staff can book and cancel in any browser, on a public page that runs on a server the lab already rents. The workstation calls the page and accepts no connection from it, and it decides every request. Decided by the owner on 2026-12-23. Until it is on that server, it runs on the workstation, for the owner's private network only. The details are Proposed. | Confirmed | 10.5, 15.9 |
| D-63 | People sign in to the booking page with their student ID, admins included. A person who requires a code for new devices needs a code from `/browser`, which anyone may use. The page has a limit of its own for wrong student IDs. The exposure this leaves is an accepted risk, for the public server as well. Decided by the owner on 2026-12-24. | Confirmed | 10.5, 12.5 |
| D-64 | The client updates itself when `irl` starts, on macOS, Linux and Windows. Decided by the owner on 2026-12-24. The details are Proposed: the check at each start of the full client with a limit of 4 seconds, no update while another `irl` is open, and no setting to turn it off. | Confirmed | 9.4, 12.4, 13.4 |
| D-65 | One agent for each person: the lab's model starts no subagents. The client does not offer it OpenCode's subagent tool, and refuses an automation of it that would start one. Other models in the same client are not affected. Decided by the owner on 2026-12-27. | Confirmed | 9.2 |
| D-66 | People report a problem with `/report`, or with `irl report` when `irl` does not open. The reports are stored on the workstation, where admins read them, and the notice says so. They are the second exception to D-07 that holds a text a person writes, beside the profile file. The owner chose the feature on 2027-01-01. On 2027-01-02 the owner chose that reports and questions reach the owner by email through Formspree. The details, and the storage for 90 days, are Proposed. | Proposed | 10.1, 11.1, 13.5 |

## 18. Open questions

### 18.1 Open

The last column states when each answer is needed (D-42). No open question held up the build so far. The rest of phase 5 waits for those marked "Before rollout".

| ID | Question | Impact | Resolved by | Needed by |
|---|---|---|---|---|
| Q-01 | Does the direct method work today? | It decides whether staff can be given access before the workstation moves. | Test V-01 | Before rollout |
| Q-04 | Which domain name and DNS provider are used? | The lab's existing website uses a university hostname, and who can edit its DNS is not known. The provider must support DNS challenges, with a narrow token or a delegated challenge name (section 6.4). | The owner | Before rollout |
| Q-05 | Do supervisors need the admin screens, and managers the dashboard (D-58), from the office network, or only on makerspace Wi-Fi? | It may add one firewall rule and a second DNS answer. | The owner | Before rollout |
| Q-11 | Which license does this repository use? | It affects reuse by other labs. Without a license, nobody else may reuse the code. | The owner | Now. The repository has been public since 2026-12-24. |
| Q-12 | Are the makerspace's opening hours fixed enough to schedule maintenance around? | Updates and restarts happen outside them. | The owner | Before rollout |
| Q-15 | Does campus IT's approval cover linking the two networks with a tunnel the project runs? | It matters only if the direct method fails. The dial-out tunnel is not used without it. | The owner, with campus IT | Before rollout, and only if the direct method fails |
| Q-17 | Which accounts own the domain, the DNS zone and the repositories after the author leaves, and who takes over the release key then? Answered in part on 2026-12-22: until then the owner is the only holder of the release key (section 9.4). | Every client is configured with the hostname, and every installer trusts the release key. The key can be handed over in the usual way only while the present one is available. | The owner | Before rollout |
| Q-18 | Who writes the usage rules that the client shows at first sign-in? | Staff rollout cannot start without the text. | The owner and supervisors | Before rollout |

### 18.2 Resolved

| ID | Question | Resolution | Recorded in |
|---|---|---|---|
| Q-06 | What is the client called, and how is it branded? | "IRL Agent", with the command `irl`. There is no logo. The name appears in words only, in the sign-in prompt, the greeting and the status line. OpenCode's logo and window title stay (D-08). Decided under the owner's delegation on 2026-12-11, for the owner to review. | D-56 |
| Q-21 | How does the installer provide the `claude` command-line tool that the Claude Code sign-in needs? | The installer never includes it. When `claude` is not already installed, the installer offers to install it with Anthropic's official installer, and otherwise leaves it alone. The launcher uses the person's own `claude`. Decided under the owner's delegation on 2026-12-11, for the owner to review. V-22 still checks the providers' terms for use through this client. | D-57 |
| Q-02 | How much system memory does the workstation have, does anyone else use it, and is Strata installed as the desktop app or the terminal install? | 64 GB of system memory. The owner is the only user (section 13.2). Strata was installed as the desktop application, and the service used the terminal installation alongside it. Basalt has since replaced Strata (D-55), and no installation of Strata was found on 2026-12-24. | Sections 2, 7.1 and 13.2 |
| Q-03 | Which model is used? | Muse Glimmer 1.5 (30B), as the NVFP4 pack that Basalt's author publishes, chosen by the owner from direct use. It replaced Qwen3.8-Flash-Next at IQ3_S quantization on 2026-12-23. The exact file and its limits are in `docs/results/release-0.6.0-install.md`. | D-49 and section 7.3 |
| Q-07 | Should a waiting queue limit how far a booking can be extended? | No. Only another booking limits an extension. | D-34 and S-06 |
| Q-08 | Where are backups stored, and who holds the key? | On three machines: the workstation, which writes them, the owner's computer, which fetches them, and a home server of the owner. The owner holds the only key. A second, offline copy of the key is still to be made. | D-27 and section 11.6 |
| Q-09 | Can the workstation's disk be encrypted with BitLocker? | BitLocker is available on Windows 11 Pro. The owner has decided to leave it off. | D-36 and section 11.7 |
| Q-10 | How do admins who are not looking at the client or the workstation learn that something has failed? | The service sends each alert and each problem report to one address outside the lab, a form of the company Formspree, which sends it on as an email. The owner asked for messages on 2027-01-01 and chose Formspree on 2027-01-02. The details are Proposed (PA-517, PA-519). The address has been in the configuration of the workstation since 2027-01-02, and a report from the installed client arrived as an email that day (`docs/results/release-0.9.0-install.md`). | Section 13.5 |
| Q-13 | Do any staff use devices that cannot hold a passkey? | No longer applies. Sign-in does not use passkeys. | D-39 |
| Q-14 | Should an agent left running, with no one at the laptop, keep taking turns? | No. An agent never joins the queue by itself. It goes on by itself only when the machine has been free with nobody waiting for 5 minutes. | D-33 and S-27 |
| Q-16 | Is the workstation managed by campus IT, which Windows edition does it run, and are its address and the makerspace router's campus-side address fixed? | The owner administers the workstation, and campus IT does not manage it. It runs Windows 11 Pro. Whether the two addresses are fixed is not known, so V-01 records it and section 13.3 treats a change as a failure mode. | Sections 2, 6.6 and 13.3 |
| Q-20 | Should staff be able to book from a phone or from off campus? | Yes, on a public booking page that runs on a server the lab already rents. Decided by the owner on 2026-12-23. | D-62 and section 10.5 |
| Q-22 | Should the Strata Terminal, the model, pack and draft files and the desktop application's control folder move out of the owner's profile into a shared folder? | No longer applies. Basalt and its packs lie outside the owner's profile. Section 13.1 describes the folder, whose rights are not yet as designed. | D-55 and section 13.1 |
| Q-23 | What does the agent remember about a person over time, and where is it kept? | Coding style, conversation style and current projects, saved by the agent as short notes and kept in a file on the person's laptop. Admins cannot see them, and they do not follow the person to another laptop. | D-53, D-54 and section 9.2 |
| Q-24 | Which Basalt pack of Qwen3.8-Flash-Next replaces IQ3_S? | No longer applies. The owner replaced the model with Muse Glimmer 1.5, for which Basalt's author publishes the pack in use. | D-49 and section 7.3 |
| Q-25 | What does the managers' web dashboard show, who are its viewers, where is it reached, and how do they sign in? | It shows who uses the machine, when and for which project, with totals on use, waits, cost and reliability. Its viewers are the owner's managers, each with a personal link. It is reached on the service's own address once phase 5 has built the network path. Decided by the owner on 2026-12-19. | D-58 and section 15.8 |

## 19. Build order

Each of phases 0 to 5 has a plan under `docs/plans/`. The values the plans chose where this document gives none are accepted as Proposed defaults (D-46). The core is built first and used by the owner alone. Decisions about staff access and rollout are deferred until it works (D-42, Confirmed).

Phases 0 to 4, the engineering half of phase 5 and the booking page are built. Of the work in the table, the Basalt session, signed requests (D-48), V-26 and the rollout half of phase 5 are still to do (section 16).

| Phase | Work | Result |
|---|---|---|
| 0 | The project scaffold and the test toolkit: a fake model server, stream measurement, a Strata client with its probes, and the disk scanner for the privacy report. None of it needs the workstation. | The toolkit exists, and building continues straight into phase 1. |
| 1 | The control service core on the workstation: accounts, student ID enrollment and device keys, the gateway, walk-up turns, records, and the setup command that creates the first admin account. The owner alone uses it, from the workstation itself or over the owner's existing administrative access. | The owner can enroll a device and use the model through the service. The workstation session under Strata is done before this phase's acceptance (section 16). The privacy report is written for Strata alone and then with the service in the path. The part for Basalt alone follows the Basalt session. |
| 2 | The full sharing rules: bookings, the queue, timers. | Section 4 works end to end, with a test for every rule. |
| 3 | The plugin and the launcher: sign-in and the greeting, the status line, the cards, the calendar and booking screens, the profile, memory, the notice, and the VS Code extension copy. Q-06 and Q-21 are settled (D-56, D-57). The client tests in section 16 run before the plugin is designed in detail. | The owner works in turn from the TUI, in a plain terminal and inside VS Code. The agent red team follows (V-23), then signed requests (D-48). V-26 checks memory on the real model. |
| 4 | The admin screens: accounts, usage, hardware, settings, the audit log. The read-only web dashboard for the owner's managers (D-58). | The service is run from the admin screens. The dashboard works on the workstation, and managers reach it after phase 5. |
| 5 | Staff rollout: the network path (V-01), the hostname and certificate (Q-04, V-09), the installer and signed releases, backups and a restore drill, alerts, runbooks, the usage rules, and a pilot with two or three staff. The penetration test runs during the pilot (V-24). The deferred questions are answered at the start of this phase. | Ready for all staff, with the three security reports published. |
| After 5 | The booking page for staff (D-62, section 10.5). | Staff book from any browser, once the page is on its public server. |

## 20. Glossary

| Term | Meaning |
|---|---|
| Admin | The project owner or a lab supervisor, with rights to manage people, bookings and settings. |
| Admin screens | The TUI screens behind `/admin`, where admins manage people, devices, bookings and settings, and see usage and hardware (section 10.2). |
| Automatic request | A prompt that the agent sends while it works, with no new instruction from the person. It never joins the queue (S-27). |
| Basalt | The program that runs the language model on the GPU (D-55). |
| Booking | A reserved window in which its owner is certain of a seat. |
| Browser interface | OpenCode's built-in web interface, served by the client's local server. It remains present in the client and is not supported (D-37). |
| Client | Stock OpenCode at a pinned version, with the IRL plugin, configuration and launcher, on staff laptops. Its interface is the TUI. |
| Control service | The one custom program on the workstation that handles accounts, turns, the gateway and records. |
| Device key | The credential a client uses. It is issued at enrollment and tied to one device. |
| Enrollment | The step that adds a laptop to an account. The person enters a student ID, and a one-time code where one is required, and the laptop receives a device key (section 5.2). |
| Entry point | The component on makerspace Wi-Fi that passes port 443 to the workstation. |
| Gateway | The part of the control service between clients and Basalt. |
| Holder | A person who has a seat and can currently use the model. |
| Instruction | A prompt that the person submits. A person who submits one while someone else holds the machine joins the queue (S-18). |
| Launcher | The command staff run. It starts the pinned OpenCode with the client's own folders and settings (section 9.4). |
| Memory notes | Short notes the agent saves about how a person works, kept in a file on their laptop (section 9.2). |
| Notice | The text that states what is recorded and who can see it (section 11.4). A new-device notice is a separate message, shown when a device is enrolled on a person's account (section 5.6). |
| One-time code | A single-use code that expires after 10 minutes. Enrolling a new device needs one on an admin account, and on any account where the person has turned the setting on (section 5.3). |
| Passkey | A sign-in credential kept on a person's device and unlocked by that device's own lock. Passkeys were the earlier sign-in proposal (section 15.4). |
| Plugin | The IRL add-on inside the client that handles sign-in, the status line, the cards and the screens. |
| Portal | The web app that the earlier design served from the control service. D-37 removed it (section 15.8). |
| Profile file | A Markdown file, one per account, that tells the agent who it is working with (section 5.1). |
| Queue | The people waiting for the machine, in order. |
| Records | Counts, times and names about use. Never the content of anyone's work. |
| Rejoin | The action a person selects, after a turn of theirs has ended, to join the queue again (S-18). The Rejoin card offers it when an agent pauses (S-27). |
| Seat | The right of one person to use the model with one agent. Their number is a setting from 1 to 4 (S-21). |
| Strata | The engine used before Basalt, and the project Basalt forks. The first workstation session ran on it. |
| Student ID | The number on a person's university ID card. A person enters it to sign in, and the service stores it as a keyed hash (section 5.2). |
| TUI | Terminal user interface. The client's interface inside a terminal window, including the terminal inside VS Code. It is the interface for staff and admins (D-37). Staff can also book on a web page (D-62). |
| Turn | A holder's period of time on the machine. |
| Viewer | A manager who can open the read-only web dashboard with a personal link (D-58). |
| Walk-up | A turn taken without a booking. |
| Watchdog | The program on the workstation that restarts Basalt, or a control service that hangs (section 13.1). |
