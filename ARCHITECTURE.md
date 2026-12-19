# IRL Agent: Architecture

- **Status:** Design, partly built. Phases 0 to 3 are built. Phases 1 to 3 have passed their acceptance runs on the workstation, except Part 10 of phase 3. Phases 4 and 5 are not built.
- **Last updated:** 2026-12-19
- **Name:** The client is called "IRL Agent", and its command is `irl` (D-56, Proposed).

IRL Agent is a self-hosted AI coding agent for staff of the Idea Realization Lab (IRL), the makerspace at DePaul University. One workstation with an RTX 5090 runs a language model. Staff run the agent in a terminal on their own laptops and take turns on that one model.

This document is the design from which the project will be built. It records what has been decided, what is only proposed, and what is still unknown.

## How to read this document

Every design statement carries one of three labels.

| Label | Meaning |
|---|---|
| **Confirmed** | Decided by the project owner. The build follows it. |
| **Proposed** | A recommended design that still requires the owner's approval. Inexpensive to change at this stage. |
| **Open** | Undecided. It requires a fact, a test, or a decision first. |

Decisions have IDs such as `D-07`. Sharing rules have IDs such as `S-04`. Open questions have IDs such as `Q-03`, and the tests in section 16 have IDs such as `V-02`. Section 17 lists every decision in one table. An answered question moves to the resolved table in section 18 and keeps its ID. A decision, question or test that the owner changes is rewritten under its own ID, and a question that this makes moot is deleted. Older replaced decisions keep their rows, marked Superseded. A test that no longer applies keeps its row and is marked Withdrawn. No ID is reused or renumbered.

Facts about Basalt were checked against its public documentation on 2026-12-08 (Basalt 0.7.1). Facts about OpenCode were checked against its public documentation on 2026-11-28 (OpenCode v2.4.2). The hosting facts in section 15.9 were checked on 2026-11-29. The client facts in section 9 were checked against OpenCode's source at v2.4.6 on 2026-12-08, and the memory facts against its master branch on 2026-12-11. Basalt replaced Strata as the model engine on 2026-12-08 (D-55). Statements about Strata, which ran at the workstation session of 2026-11-30, refer to Strata v0.2.23. Both Basalt and OpenCode ship releases every few days, so any detail should be checked again before it is built on.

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
- Offer a web interface to staff or admins. Every staff and admin function is in the terminal interface (D-37). The one web page is the managers' read-only dashboard (D-58). Booking from a phone or from off campus is deferred until staff ask for it (D-43).

### Failure conditions

These outcomes count as failure even if every feature works.

- The workstation accumulates a store of staff prompts and code.
- Security depends on the address being secret. Enrollment does rely on presence on makerspace Wi-Fi and on a student ID, which is not a secret. The owner has accepted that exposure (section 12.5).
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
| Workstation use | The design assumes that the owner is the only user of the workstation, as the owner believes. Setup lists the local accounts to confirm it. | Confirmed |
| Uptime | The owner already maintains a configuration that keeps the workstation powered on and controls restarts. | Confirmed |
| Disk encryption | BitLocker is available and stays off by the owner's decision (D-36). | Confirmed |
| Model engine | Basalt, with one model loaded at a time (D-55). It replaced Strata, which it forks. Basalt has no installer or desktop application, and runs from its release archive. Strata's desktop application and terminal installation are still on the workstation from the first session, and must not serve a model (section 7.1). | Confirmed |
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
| A-06 | Other people use makerspace Wi-Fi. Everyone on it is treated as untrusted. Sign-in with a student ID is the one accepted exception (section 12.5). | No failure results. The design is stricter than necessary. |

### Upstream release cadence

Basalt and OpenCode both ship releases every few days. Basalt published 0.7.0 on 2026-12-05 and 0.7.1 on 2026-12-06. Before it, Strata advanced from v0.2.14 to v0.2.23 in less than two weeks in late November 2026, and OpenCode tagged a new version every few days. The design pins both and upgrades deliberately (sections 7.1 and 9.1).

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
    svc["Control service"]
    db[("SQLite")]
    basalt["Basalt<br/>loopback only"]
    gpu["RTX 5090"]
    proxy --> svc
    svc --> db
    svc --> basalt
    basalt --> gpu
  end

  plugin -->|HTTPS| entry
  entry -->|"TCP 443"| proxy
```

### 3.2 Component responsibilities

| Component | Runs on | Responsibility | Source |
|---|---|---|---|
| Client | Staff laptop | The agent itself. It reads and edits files, runs commands, and keeps session history. Its only interface is the terminal interface (TUI), which also runs inside VS Code (section 9.5). | OpenCode, pinned (D-08) |
| IRL plugin | Inside the client | Sign-in, the status line, the cards, and the screens for booking, records and administration (section 10). | Built here |
| Entry point | Makerspace Wi-Fi | Passes port 443 to the workstation. It cannot read the traffic. With the direct method it is the makerspace router. Once the workstation joins the makerspace network, traffic no longer crosses between networks. | Configuration only |
| Reverse proxy | Workstation | Terminates TLS and renews the certificate. | Caddy |
| Control service | Workstation | Accounts, turns, bookings, the model gateway, and records. | Built here |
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

1. **Laptop to workstation.** Everything crosses this boundary inside TLS. Every request carries a device key, except the enrollment request that obtains one (section 5.2).
2. **Control service to Basalt.** Loopback only, with an API key, so other programs on the workstation cannot use the model. Basalt's documentation names the key for its `/v1/*` routes. Whether its other routes need it is checked (V-27).
3. **Staff to admin.** Enforced inside the control service on every admin request.

The entry point lies outside all three. It forwards encrypted bytes and never holds the TLS key or any service credential. It still reaches both networks, so section 12.3 covers the case in which it is compromised.

## 4. Sharing the GPU

One person holds the machine at a time (D-02, Confirmed). Section 15.2 explains the reasons and the cost.

### 4.1 Terms

- **Holder:** the one person who can currently use the model.
- **Turn:** a holder's period of time on the machine.
- **Booking:** a reserved window that belongs to one person.
- **Walk-up:** a turn taken without a booking.
- **Queue:** the people waiting for the machine, in order.

### 4.2 The rules

| ID | Rule | Status |
|---|---|---|
| S-01 | One person holds the machine at a time. | Confirmed |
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
| S-12 | A walk-up turn ends when a booking starts. The holder is warned 5 minutes and 1 minute before. | Proposed |
| S-13 | When a turn ends, a reply in progress may finish, for up to 60 seconds. No new request is accepted. | Proposed |
| S-14 | A booking is "started" by the owner's first prompt, or by pressing "I'm here" in the client. | Proposed |
| S-15 | The 5-hour cap counts booked time only. Time returned (early end, no-show, quiet release) is credited back. | Proposed |
| S-16 | When a booking ends with nothing booked next and no one waiting, the holder continues as a walk-up. | Proposed |
| S-17 | Bookings are made in 15-minute steps. | Proposed |
| S-18 | A person joins the queue by submitting an instruction while someone else holds the machine, by choosing to join from the client, or by selecting Rejoin after a turn of theirs has ended. An automatic request never joins the queue (S-27). Queue members remain listed while their client is open, and are removed after 2 minutes without contact. When the machine becomes free it is offered to the first in line, who has 2 minutes to start. A person who does not start in that time is removed from the queue and can rejoin. A client with a request waiting starts immediately. | Proposed |
| S-19 | Every signed-in person can see who holds the machine, who is waiting, and the calendar with names. | Proposed |
| S-20 | Admins can cancel a booking, end a turn, and block out maintenance time. Each action is logged. | Proposed |
| S-21 | The number of people who can hold the machine at once is a setting, fixed at 1. | Proposed |
| S-22 | Outages do not count against anyone. The no-show, quiet, turn-length and queue timers pause while the model or the service is down. Booking start and end times never move. | Proposed |
| S-23 | Times are stored in UTC and shown in the lab's local time. The 5-hour day is the local calendar day. | Proposed |
| S-24 | Activity means a model request from the person's client. The server cannot detect who is at the keyboard, so it does not attempt to. A long command with no model call counts as quiet time. | Proposed |
| S-25 | A request that is turned away is held by the client. If the sender is in the queue, the client sends it again when the turn is granted, as long as the client is still open. The person can cancel the wait. | Proposed |
| S-26 | A new booking must start at least 30 minutes ahead. This prevents a booking from being used to bypass the queue, or to displace a walk-up holder without warning. | Proposed |
| S-27 | An agent never joins the queue by itself. An automatic request from a person who does not hold the machine is served only when the machine is free (S-07). Otherwise the client holds it and the agent pauses. The agent resumes when the person joins the queue (S-18) and the turn is granted, or when a booking of the person's own starts. The client does not retry a held automatic request by itself. | Proposed |

In these rules a "prompt" means any model request from the person's client (S-24). Two kinds are distinguished where S-18 and S-27 need it. An instruction is a prompt the person submits. An automatic request is a prompt the agent sends while it works, with no new instruction from the person.

S-27 keeps changes of holder to a minimum (D-33, Confirmed). An unattended agent yields the machine once and does not take it back. Two people alternate in 15-minute turns only while both keep rejoining. Unattended work that must not be interrupted belongs in a booking. There S-03 protects it, and any prompt, automatic or not, keeps the booking active (S-09).

A change of holder cannot mix two people's work. The model keeps no state between requests, and each request carries its whole conversation from the laptop. A change of holder costs time only. The engine's cache then holds the other person's conversation, so the first request after a change is read again from the start. Test V-18 measures that delay. The 15-minute turn length is a setting (D-30) and can be raised if the delay proves disruptive.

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
  Booked --> Handover: booking over, someone is next
  WalkUp --> Free: released or 10 quiet minutes
  WalkUp --> Handover: 15-minute turn is up, or a booking starts
  Handover --> Offered: the queue is next
  Handover --> Reserved: a booking is next
```

- `Free` with people waiting moves directly to `Offered`.
- `Offered` holds the machine for the first person in line (S-18). If they do not start within 2 minutes, the offer moves to the next person. The 15-minute turn timer starts when they start.
- `Reserved` is the 5-minute window in which the machine waits for a booking's owner (S-04).
- `Handover` is the grace period from S-13.
- Maintenance mode is a separate admin switch. Turning it on ends the current turn after the reply in progress, and no new turn starts until it is off. A booking that the switch interrupts, or that would start while it is on, is cancelled. Its owner is notified in the client, the time is credited back (S-15), and it is not counted as a no-show.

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
| Booking warnings to a walk-up holder | 5 minutes and 1 minute | S-12 | Proposed |
| Handover grace | 60 seconds | S-13 | Proposed |
| Booking step | 15 minutes | S-17 | Proposed |
| Queue claim window | 2 minutes | S-18 | Proposed |
| Queue contact timeout | 2 minutes | S-18 | Proposed |
| Booking lead time | 30 minutes | S-26 | Proposed |

Every value is an admin setting, and each change is logged (D-30, Proposed).

### 4.5 Rule enforcement

The control service is the only place where the rules are enforced. Every model request passes the turn check shown in section 3.3.

Clients display the state and send button presses. They never decide who holds the machine, so a modified client cannot take the machine out of turn.

The gateway never places a sender in the queue as a side effect of a refused request. The client joins the queue through an explicit call, which the plugin makes only when the person submits an instruction, chooses to join with `/queue`, or selects Rejoin. The server cannot verify that a person is present, so S-27 is a cooperative rule among trusted staff, as S-24 is. It is not a security control. Test V-19 confirms that the client can tell an instruction from an automatic request.

Turn state is kept in the database. The service also writes a heartbeat every few seconds, so after a restart it knows how long it was down and extends the paused timers by that duration (S-22).

### 4.6 Status display

The status appears in the TUI footer only. Inside VS Code the footer belongs to the same TUI (section 9.5).

```
IRL · free · nothing booked until 2:00 PM
IRL · yours, booked until 3:00 PM
IRL · yours · 1 person waiting, 14:32 left
IRL · in use until 3:00 PM · you're 1st in line
IRL · paused · your turn ended · press Enter to rejoin
```

The last line is the paused state. The client shows it with the Rejoin card when an agent's request is held (S-27), and the person selects Rejoin on the card to join the queue (S-18).

For a person waiting behind a booking, the status display notes that the end time can move, because the booking can be extended (S-06).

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
| The agent is mid-task when a turn ends. | Its next model call is held by the client and the agent pauses (S-27). The person sees the Rejoin card. If the person rejoins, the task continues when the next turn is granted (S-25). Session history stays on the laptop in either case. |
| The holder's client sends several requests at once. | Allowed. The service passes them to Basalt one at a time. |
| One person uses two laptops. | There is still one holder. Both devices work during the turn. |
| The service restarts mid-turn. | The holder keeps the turn. Paused timers are extended by the length of the outage (S-22). |
| The service is down for 20 minutes of a booking. | The booking still ends at its booked time. The lost 20 minutes are credited back to the owner's daily cap (S-15). |
| Maintenance mode is switched on mid-turn. | The reply in progress may finish (S-13), then the turn ends. A booking that the switch interrupts, a booking that would start while it is on, and any booking inside a maintenance block are cancelled. Their owners are notified in the client, the time is credited back, and none counts as a no-show. |
| Someone leaves an agent running unattended. | It keeps its turn while it continues to call the model and no one else is waiting (S-24). When someone joins the queue, the machine passes on after 15 minutes (S-08). The agent then pauses and does not rejoin by itself (S-27, D-33). |
| An agent finishes a long local command after its walk-up turn ended as quiet (S-11). | If the machine is still free, the next request starts a new walk-up turn (S-07). If someone else holds it, the agent pauses (S-27). |
| A person's booking starts while their agent is paused. | The client sends the held request, which starts the booking (S-14). |
| The first person in line closed their laptop. | They are removed from the queue after 2 minutes without contact (S-18). |
| A booking is extended while people wait. | Allowed under S-06. The queue does not limit extensions (D-34). The 5-hour cap still bounds them (S-02, S-15), and a person who needs the time can book it (S-26). |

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

**Profile files (D-41, Proposed).** Each account has a profile file in Markdown. It tells the agent who it is working with: name, role, current projects and preferences. The service stores one file per account. A person can view and edit their own profile with `/profile`. Admins can view and edit every profile. Section 9.2 describes how the client passes the profile to the agent.

### 5.2 Sign-in with a student ID

1. An admin checks the person against the staff roster. The admin then adds the person in the admin screens (section 10.2) with a display name, a student ID and a role.
2. The first time the IRL model is selected on a laptop, the client asks "Enter student ID for IRL Agent", with an optional one-time code line under it (D-51, Confirmed).
3. The service matches the student ID to an active account and issues a device key (section 5.5).
4. The client stores the key. The laptop is remembered, so the student ID is entered once per laptop. The client then greets the person by name (section 9.2).
5. At a person's first sign-in the client shows the short notice of what is recorded and the usage rules (section 11.4). Neither needs acceptance.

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
- A code is single use and expires after 10 minutes. The service stores only a hash of it.

### 5.4 Admin accounts

Admin accounts always require the code (D-40). An admin's student ID would otherwise unlock the admin commands.

- The first admin account is created by a setup command run on the workstation. The command requires local administrator rights and is logged. It also issues the one-time code for that admin's first laptop.
- An admin generates the code for another laptop on one that is already signed in, or a second admin issues it.
- Supervisors install the client like everyone else and open the admin screens with `/admin` (section 10.2).
- The service checks the caller's role on every admin call (section 8.2). It also accepts admin calls only from a device that was enrolled with a one-time code.
- When a staff account is promoted to admin, its devices and unused one-time codes are removed in the same step. The person then enrolls again with a code from the setup command or from another admin, so no device enrolled without a code holds admin rights.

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

**Rate limits.** Enrollment attempts are limited for each account and across the whole service. All staff traffic reaches the service from one address, so the limits are never keyed on a network address alone (D-32). Repeated failures are recorded as security events and alert the admins. How an alert reaches them is open (Q-10). Every attempt that the limits let through counts toward them, whether it succeeds or fails. An attempt refused by a limit does not count. The limit for each account is applied to each submitted student ID, whether or not it belongs to an account, so the limit itself does not reveal which IDs exist (phase 1 plan, PA-05). When the service-wide limit is reached, new enrollments pause for everyone until it resets. Devices that are already enrolled keep working, because they use their own keys.

**First-day limits.** A device that is enrolled without a code, on an account that already has another device, has limited rights for its first 24 hours. It cannot remove devices, change the one-time code setting, issue one-time codes, or edit the profile file. The person's other devices show the notice during that time, so a device that is not theirs can be removed before it can lock them out or change what their agent is told. An admin can still remove any device immediately.

### 5.7 Departures, lost devices, and lockouts

| Situation | Response |
|---|---|
| Someone leaves the lab | An admin disables the account. Its device keys stop working immediately, and its student ID no longer enrolls a device. Future bookings are cancelled. The stored student ID hash and the profile file are deleted. Records expire on the normal schedule (section 11.5). |
| A device is lost | The person removes it with `/devices` on another laptop, or an admin removes it in the admin screens. |
| A person has no signed-in device left | The person signs in again with the student ID. If the account requires a code, an admin issues one. |
| A person finds a device on their account that they did not enroll | The person or an admin removes the device, and the person checks their profile file (section 12.5). The person can then turn on the one-time code (section 5.3). The audit log shows when the device was enrolled. |
| Every admin is locked out, or no admin exists yet | The setup command on the workstation creates an admin account, or issues a one-time code for an existing one. It requires local administrator rights and is logged. |

### 5.8 Excluded mechanisms

| Mechanism | Reason |
|---|---|
| Passwords | They must be stored, reset and guarded against guessing. The owner chose the simplest possible sign-in. |
| Emailed login codes | They require a mail-sending service that the project does not have. |
| Campus single sign-on | It requires campus IT, which is outside the project's reach. |

Section 15.4 records the alternatives that were considered for sign-in.

## 6. Network path

The network path belongs to staff rollout (section 19, phase 5). Until then the owner alone uses the service, from the workstation itself or over the owner's existing administrative access (D-42).

### 6.1 Requirements for any path

| ID | Requirement | Status |
|---|---|---|
| N-01 | Staff devices reach the service only from makerspace Wi-Fi. | Confirmed |
| N-02 | No campus IT change, and no outside tunnel service. | Confirmed |
| N-03 | Moving the workstation onto the makerspace network later must be a small change. | Confirmed |
| N-04 | Staff devices always use one hostname. | Proposed |
| N-05 | TLS terminates on the workstation. Anything in between only forwards encrypted bytes. | Proposed |
| N-06 | The workstation accepts inbound connections on TCP 443 only, and only from the entry point. | Proposed |
| N-07 | Presence on the network alone grants nothing. Every request requires a device key, and enrollment requires a student ID that matches an active account (section 5.2). | Proposed |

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
| Reverse proxy | TCP 443 on the workstation | The entry point only |
| Control service | Loopback | The reverse proxy |
| Basalt | Loopback (`127.0.0.1:8080`) | The control service, with an API key |
| Database | A file | The control service |

### 6.6 Firewall

Windows Defender Firewall blocks all inbound traffic by default. One rule allows TCP 443 from the entry point's address.

Outbound traffic is allowed. Certificate renewal and updates require it.

Campus IT does not manage the workstation, so a local rule holds. The rule and the DNS record depend on two addresses, the workstation's campus address and the makerspace router's campus-side address. Whether the two addresses are fixed is not known. Test V-01 records how they are assigned, and the design treats a change as a failure mode with a written remedy (section 13.3).

### 6.7 Supervisors and remote administration

Supervisors install the client like everyone else and reach the admin screens on makerspace Wi-Fi. Whether they also need the admin screens from the office network is open (Q-05).

Remote administration of the workstation is outside this system. The owner may use existing administrative access to reach the service before rollout (section 19). Nothing that staff use depends on it.

## 7. Model serving

### 7.1 Basalt settings

Proposed, except that Basalt itself is Confirmed (D-55). The values come from Basalt's documentation for 0.7.1 and have not been checked on the workstation yet. The Basalt session reads each one back (V-27).

| Setting | Value | Reason |
|---|---|---|
| Listen address | `127.0.0.1:8080`, the default (`host`, `port`) | Basalt is never reachable from the network (D-11). |
| API key | Set with `--api-key-file`, which names a file that only the Basalt account and the owner can read. Basalt reads no environment variable for the key, and the key itself is never a process argument. | Other users and programs on the workstation cannot use the model. |
| `max-running` | 1, the default | One holder at a time (S-01). The whole context is allocated to one session. It replaces Strata's `parallel`, which Basalt 0.7.0 removed. |
| `max-context` | 262,144 | Basalt's default is 8,192. |
| Conversation cache disk tier (`conversation-cache-disk-mib`) | 0, the default, which turns it off | When on, it writes conversations of 8,192 tokens or more to disk. Unlike Strata's disk tier, it has a switch of its own. |
| `--request-lines` | Off, the default | When on, it writes a line for each request to the console. |
| Totals file (`totals-file`) | `none` | By default Basalt writes a totals file next to its config. The design writes nothing to disk that it does not name. |
| Engine log | Always written, to `engine.log` in the model's cache folder in the Basalt account's profile. It has no switch. | V-15 checks that it holds no prompt or reply text. |
| Trace dumps and the expert profile | Never requested. `expert-profile-save` stays off, the default. | Trace dumps are written only on request, through `POST /v1/trace`, which the gateway never passes through. |
| Idle unload and sleep (`--idle-unload`, `--idle-sleep`) | Off | The model stays loaded, so a turn never waits for a load. |
| Remote image links | Open. Basalt's documentation names no `--offline` flag. | The gateway refuses remote image links in any case (section 7.2). Whether Basalt would fetch one itself is checked (V-27). |
| Update check | Open. Basalt's documentation names no update check and no switch for one. | Updates are manual and pinned. V-27 checks that Basalt makes no outbound connection. |
| Tunnels, web search, MCP servers | Not configured | They are not needed, and each one widens what the engine can reach. |
| Version | Pinned. The release archive `basalt-vX.Y.Z-windows-x64.zip` of a named release is downloaded, and its SHA-256 is recorded. The Python packages from its `requirements.txt` are installed into Basalt's own virtual environment, and the installed versions are recorded. | Releases are published every few days. |

Basalt has no installer and no desktop application. It runs from its release archive with a Python 3.12 virtual environment, and needs a current NVIDIA driver and the CUDA 13 runtime on the path. `basalt serve` starts the Python server as a child process. The model files are Basalt's own `.basalt` packs, not GGUF files (section 7.3).

Strata's desktop application and its terminal installation remain on the workstation from the first session. Neither may serve a model while Basalt runs, because both use port 8080 and compete for video memory. Setup removes the "IRL Strata" scheduled task and keeps the desktop application's server and its start at login off, or uninstalls Strata.

Basalt's documentation mentions no outside security audit, and Basalt is a young fork of a young project. The design treats it as a component that may have flaws. Nothing reaches it except the control service, and only chat completion requests pass through.

Basalt's Windows notes state that the driver counts every GPU allocation and all page-locked memory against the commit charge. Little system memory is free with the model loaded (section 12.5), so the page file must be large enough to cover the commit charge. The notes also describe a TDR timeout on a GPU that drives a display. The Basalt session records the commit charge and whether the RTX 5090 drives a display.

A Basalt upgrade consists of reading the release notes, unpacking the new archive beside the previous one outside lab hours, building its virtual environment, running the smoke check (section 7.3), and keeping the previous version for rollback.

### 7.2 The gateway

The gateway is the part of the control service between clients and Basalt. Proposed.

- It exposes two endpoints to clients: `POST /v1/chat/completions` and `GET /v1/models`. Basalt's other endpoints (status, metrics, slots, logs, the state stream, sleep, wake, VRAM and trace) are never passed through.
- It answers `/v1/models` itself with one stable model name. Clients do not change when the model does.
- It publishes the model's limits (context size and output cap) with that name. The plugin applies them at startup, so the client trims history at the correct point after a model change (V-06).
- It copies only known fields from each request, sets the model name, and caps the output length. Bodies over a size limit are refused.
- The output cap (32,768 tokens, D-50) covers reasoning and answer together. Basalt's `answer-room` setting, `auto` by default, keeps output tokens for closing the thinking and for the answer. Strata's version of it ended the thinking when a quarter of the cap was left, which left about 8,192 tokens for the answer at the full cap. How Basalt's `auto` divides the cap is checked (V-27). Basalt refuses a `max_tokens` larger than the remaining context with status 400, unless `fit-max-tokens` is on, and the gateway relays that 400. Whether `fit-max-tokens` is turned on is Open, and is decided at the Basalt session. This cap is a deliberate limit on how long one reply holds the machine, about 5 minutes at the owner's measured 100 to 120 tokens per second (section 7.3). Whether the gateway also sets a reasoning budget is decided in phase 1.
- It refuses remote image links.
- It always asks Basalt for a streamed reply. A streamed client request is passed through as the reply arrives. For a client that asked for a plain reply, the gateway assembles the standard chat completion from the stream in memory and returns it when the reply ends. The assembled reply drops a tool call that the output cap cut off, as Strata's own plain replies did. If the client disconnects, the gateway closes the upstream connection so Basalt stops generating. Strata stopped within about 0.13 seconds for plain and streamed requests alike (V-04). Basalt logs a request ended this way as `disconnect`, and V-04 is repeated on Basalt.
- It times out a reply that stalls. Because every upstream reply is a stream, a hang shows as silence. The wait for Basalt's first byte is limited to 300 seconds, which covers its model reload of about 222 seconds after an engine crash (Phase 1 acceptance run, 2026-12-11). Once the reply has started, 60 seconds without a byte ends it. Both are admin settings. A stalled streamed reply fails the client's stream, so a cut-off reply never looks complete, and a stalled plain reply is answered `model_unavailable`.
- An error that Basalt reports inside its stream is answered `model_unavailable` to a plain client and recorded as an error for every client. The error forms the gateway recognizes were Strata's. Basalt's are checked when V-03 is repeated. A streamed client receives the stream unchanged. Only the fact of the error is recorded, never its message.
- Strata returned `usage` and `timings` on plain and streamed replies, with or without `stream_options.include_usage`, and sent reasoning text in `reasoning_content` (V-03). Basalt documents a `timings` object with fields of its own (`prompt_ms`, `decode_ms`). Whether it returns `usage` on both kinds of reply, and which field carries reasoning, are checked when V-03 is repeated on Basalt. The counts in section 11.2 come from `usage`.
- After each reply it records counts and timings (section 11.2). It never records the text, and no setting enables content logging.

Errors use one format that OpenAI-compatible clients already understand.

```json
{
  "error": {
    "code": "machine_busy",
    "message": "The machine is in use until 3:00 PM. You are 1st in line.",
    "details": { "free_at": "2026-12-01T21:00:00Z", "queue_position": 1 }
  }
}
```

| Code | Meaning |
|---|---|
| `machine_busy` | Someone else holds the machine. The reply includes when the machine should be free, and the caller's queue position if the caller is in the queue. A refused request does not place the caller in the queue (section 4.5). |
| `turn_ended` | The caller's turn ended while a request was waiting. |
| `model_unavailable` | Basalt is down or still loading, stopped answering, or reported an error in its reply. |
| `account_disabled` | The account or device key is no longer valid. |
| `client_too_old` | The client must be updated first (D-26). |

The HTTP status code that carries `machine_busy` is settled by test V-05.

### 7.3 Model selection

Confirmed (D-49). The owner has chosen Qwen3.8-Flash-Next at IQ3_S quantization, from direct experience with it. No benchmark decides the choice, and no test gates the build.

Basalt does not run GGUF files. It runs its own `.basalt` packs, published as `jesdga/Qwen3.8-Flash-Next-Basalt`, and offers no IQ3_S pack. The nearest is `UD-IQ3_XXS`. Basalt's default is `NVFP4-DQ6_K`. Which pack replaces IQ3_S is Open (Q-24).

The workstation session recorded the model under Strata (`docs/results/workstation-session.md`, Part B): the file `Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S` in two GGUF shards, Strata model ID `qwen3.8-flash-next-iq3_s`, and a context of 262,144 tokens. Strata states an output limit of 262,136 tokens. The gateway caps output at 32,768 tokens (D-50). Strata reports no checksum for the model files. Under Basalt the model name in the API is the pack's own name unless the `alias` setting changes it. The Basalt session records the pack, its SHA-256, the model name and the limits again. These values are set in configuration. The control service does not depend on which model runs behind it.

The owner measures about 100 to 120 tokens per second of generation with this model. Time to first token on long prompts is slow, and the owner intends to tune it. The owner's figure and the latency baseline in `docs/results/latency-baseline.md` were measured under Strata. With the prompt read cold, the first token of a 30,000-token prompt arrived after 6.29 seconds at worst, and of a 10,000-token prompt after 3.18 seconds. The baseline is taken again under Basalt with the chosen pack, and later changes are compared against the Basalt baseline. The baseline is a measurement and gates nothing.

Basalt 0.7.1 lists these model families: Qwen3.8-Flash-Next, Qwen3.8-27B, Qwen4-35B-A3B, Qwen3.6-35B-A3B, DeepSeek-V4.1-Flash, Hy4-Flash, Inkling 2 Mini, ERNIE-5.5-Flash, Gemma 4 and GLM-5.3-Flash. Which packs fit depends on the workstation's system memory, because Basalt keeps part of a large model there or reads it from the SSD. The workstation has 64 GB of system memory.

After every Basalt upgrade a short smoke check is run: a few real requests through the client, with time to first token and tokens per second noted. The engine log is also checked to confirm that the conversation cache's disk tier is still off.

### 7.4 Engine replacement

The gateway uses the OpenAI chat completions format with the engine. Any engine that supports that format can replace the current one with no client change. Strata was replaced by Basalt this way (D-55), and Strata remains the fallback if Basalt stalls or breaks. The bench toolkit is less portable: some of its probes read Strata-only fields and endpoints, which are adapted before the Basalt session (section 16).

## 8. The control service

One custom service runs the server side (D-09, Confirmed).

### 8.1 Modules

| Module | Responsibility |
|---|---|
| Identity | Accounts, enrollment with a student ID, one-time codes, device keys, and profile files (section 5). |
| Scheduler | Bookings, turns, the queue, and timers (section 4). |
| Gateway | The turn check, request filtering, the proxy to Basalt, and usage counts (section 7.2). |
| Records | Request records, turn history, the audit log, and retention jobs (section 11). |
| Telemetry | Samples GPU and system readings and Basalt's metrics for the admin screens (section 10.3). |

One process contains all five. They share one database and one in-memory view of who holds the machine.

### 8.2 API groups

Proposed. The client and its plugin are the only callers. Every staff and admin function in the TUI goes through this API.

| Group | Caller | Credential | Examples |
|---|---|---|---|
| `/v1/*` | The client | Device key | Chat completions, model list |
| `/api/client/*` | The plugin | Device key | Status, queue, calendar, bookings, "I'm here", "still here", release, extend, declared project, own usage records, own devices, one-time codes, own profile file, the usage rules and the notice |
| `/api/device/*` | The client, before it has a key | A student ID, and a one-time code where one is required. Rate limited. | Enrollment |
| `/api/admin/*` | The plugin, for an admin | Device key of an account with the admin role. The role is checked on every call. | People, roles, one-time codes, devices, profile files, projects, bookings, maintenance, settings, usage statistics, hardware readings, audit log |
| `/healthz` | Monitoring | None | Up or down, with no details. A second, detailed check reports whether Basalt answers. It is served on loopback only, for the watchdog (section 13.1). |

Every request body is checked against a schema before any other code processes it. The same schemas are shared by the service and the plugin.

All staff traffic reaches the service from one address, the entry point's, so rate limits are never keyed on a network address alone (D-32, Proposed). Enrollment attempts are limited for each account, and a service-wide cap is set well above normal lab use (section 5.6). A person on the Wi-Fi who fails deliberately can delay new enrollments. That person cannot lock out a device that is already enrolled.

### 8.3 Live status

The client keeps one server-sent events connection open for status changes: a turn granted, minutes left, a card due, a new queue position, a new-device notice. If that connection fails, the client polls every few seconds.

The same connection is the "still open" signal for queue members (S-18).

### 8.4 Data model

Proposed.

| Table | Contents |
|---|---|
| `users` | Display name, keyed hash of the student ID, role, status, and whether new devices require a code |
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
| `requests` | One row of counts and timings per model request |
| `hardware_samples` | GPU and system readings over time |
| `daily_totals` | Per-person and per-project totals, kept after request rows expire |
| `security_events` | Failed enrollment attempts, rate-limit hits and similar events |
| `audit_log` | Admin actions and device enrollments: who did what, to what, and when |
| `notices` | The text of the usage rules and of the short "what is recorded" notice |
| `settings` | Timers, caps and other admin settings |

The audit log is append-only. Each entry stores a hash of the entry before it, so an edited or deleted row appears as a broken chain (D-28, Proposed). When old entries are pruned, a checkpoint entry carries the last removed hash, so the rest of the chain can still be verified.

### 8.5 Storage

SQLite in write-ahead mode, as one file with one writer.

At this scale (fewer than 15 people and a few requests a minute) that is far more than sufficient. There is also no database server to run or patch.

### 8.6 Configuration and secrets

- Settings that admins change are kept in the database.
- Deployment settings are kept in one configuration file.
- Secrets are split by process. The control service keeps the engine's API key and the key for the student ID hash in files that only its account can read. Basalt's configuration holds no key, and its documentation does not allow one there. Basalt reads the key from a file named by `--api-key-file`, which only the Basalt account and the owner can read. The key itself is never a process argument. The reverse proxy keeps the DNS token under its own account.

## 9. The client

### 9.1 Client policy

The client is stock OpenCode V2 at a pinned version, plus the IRL plugin, shipped configuration and a launcher (D-08, Confirmed). It carries no source patches. A need that the plugin, the configuration and the launcher cannot meet goes back to the owner. How each need is met is in the client plugin design (`docs/superpowers/specs/2026-12-08-client-plugin-design.md`), section 5.2.

The rules that keep it inexpensive to maintain (D-17, Proposed):

- The pinned version moves on the project's schedule: monthly, or sooner for a security fix.
- Before each release a compatibility checklist runs: sign-in and the greeting, busy handling, the status line, the cards, the screens, and the VS Code extension.
- OpenCode's TUI plugin API has changed in several releases. If a new version breaks the plugin, the plugin is fixed before the new pin ships.
- The README states that the client uses OpenCode and is not built by the OpenCode team or affiliated with it.

### 9.2 The plugin

| Part | Runs in | Function |
|---|---|---|
| Server part | The local OpenCode server | Enrollment and key storage. Adds the key and the declared project to model requests. Fetches the person's profile file at the start of a session and adds it to the agent's instructions. Adds the person's memory notes and gives the IRL model the memory tool. On a `machine_busy` or `turn_ended` reply it holds the request. If the request was a person's instruction it joins the queue. If it was an automatic request it pauses the agent and shows the Rejoin card (S-27). It sends the held request again when the turn is granted (S-25). Applies the model limits that the service publishes. Keeps the status connection open. |
| TUI part | The terminal interface | The student ID prompt, the status line, warnings, the "Are you still there?" card, the Rejoin card, new-device notices, the project picker, and the commands and screens in section 10. |

**Sign-in and greeting (D-51, Confirmed; D-52, Proposed).** The first time the IRL model is selected on a laptop, the plugin asks "Enter student ID for IRL Agent", with an optional one-time code line under it. After enrollment, and then once each time the client starts on the IRL model, it greets the person by name, typed out as if someone were typing into the terminal. The details are in the client plugin design, section 5.6.

**Profile files (D-41, Proposed).** The client fetches the person's profile file from the service at the start of a session and adds it to the agent's instructions (section 5.1). Only the IRL model receives it, as with memory notes. The profile then reaches the model with each request, as any other instruction does. The gateway still stores no request content (D-07). Test V-20 checks whether the plugin can add the profile at the start of a session.

**Memory (D-53, Confirmed; D-54, Proposed).** The agent saves short notes about the person's coding style, conversation style and current projects as it works, inside the person's own turn, so memory takes no GPU time of its own. Each save shows in the conversation as it happens. The notes are kept in a file on the person's laptop, never on the workstation, and admins cannot see them. At the start of a session the plugin adds them to the IRL model's instructions after the profile. Other models do not receive them. `/memory` shows, edits and turns off the notes. The details are in the memory design (`docs/superpowers/specs/2026-12-11-memory-design.md`).

Tests V-05, V-06, V-19 and V-20 confirm what works before the plugin is designed in detail. A need the plugin cannot meet goes back to the owner (D-08).

### 9.3 Shipped configuration

Proposed (D-25).

| Setting | Value | Reason |
|---|---|---|
| Default model | The IRL service, by hostname | It is the model the lab provides, and the client starts on it. |
| Other providers | Available, as in upstream OpenCode | The client keeps OpenCode's other providers (D-44, Confirmed). |
| OpenCode's hosted services | Available as other providers (D-44) | Its Zen and Go subscriptions and its free models are providers like any other. |
| OpenCode's own memory | Off (`experimental.home_memory` is `false`) | The IRL plugin keeps its own notes, for the IRL model only (section 9.2). |
| Model for titles and other helper calls | The model of the provider in use | A helper call never goes to a provider the person did not choose. |
| Built-in updater | Off | The launcher turns it off. Staff run the version the project pinned. |
| Web search | Off by default | It sends queries to outside search services. |
| Shell commands | Ask first | A local model makes more mistakes than a frontier one. |
| Files outside the project folder | Ask first | Same reason. |
| Files inside a `.opencode/` folder | Ask first before an edit | A plugin written there runs with the person's rights (section 9.7). |

The permission settings are defaults, and a person can relax them on their own machine. A person's own `opencode.json` can loosen the client's rules on that person's laptop. Its permission rules for an agent come after the shared rules of the shipped file, and its policies come before the shipped ones, so it can also allow pairing. This is accepted, because the client is not trusted (section 4.5): the service enforces its own limits whatever the client's configuration says. For the default model, web search, the `experimental` settings and the permission rules shared by every agent, the shipped file is read last and wins.

The IRL model is the default, and it is the only model the sharing rules apply to. Other models stay available (section 9.8). People can still add their own MCP servers, plugins, skills, agents, commands and `AGENTS.md`. They go in the client's configuration folder, `$IRL_HOME/config`, where OpenCode loads them. Settings, MCP servers and plugins go in `$IRL_HOME/config/opencode.json`. The setup creates this file when it is missing and never changes it after that, and it replaces `opencode.jsonc` in the same folder each time it runs. `irl mcp add`, `irl plugin add` and `irl plugin remove` edit the personal file. The instructions for staff are in `docs/runbooks/client-settings.md`.

Test V-17 lists everything the client contacts on the network, so that nothing leaves the laptop without the person having chosen it.

### 9.4 Installation and updates

Proposed (D-26). The installer and signed releases belong to staff rollout (section 19, phase 5).

- An install script for each operating system installs the pinned OpenCode release from its official source, checked against a checksum recorded in this repository, with the plugin, the configuration, the launcher and the VS Code extension copy.
- The launcher is the command staff run. It is `irl` (D-56, Proposed). It starts the pinned OpenCode with the client's own configuration, data folders and service settings, so a personal OpenCode installation is untouched, and it turns off outside contacts the person did not choose. It also sets `OPENCODE_DISABLE_PROJECT_CONFIG=1` and `OPENCODE_DISABLE_CLAUDE_CODE=1`, so a repository's configuration and the person's Claude Code files stay out of the client (section 9.7). It records the person's own `OPENCODE_CONFIG_PROJECT_DISABLE` in `IRL_ORIGINAL_OPENCODE_CONFIG_PROJECT_DISABLE` and unsets it, because a value of `0` would override the first variable. It runs OpenCode with a private server, and passes `irl mcp add` on with `--global`, so the server is added to the person's own configuration and not to the current folder. Before it opens the full client, it checks for a repository's OpenCode plugins and asks first (section 9.7).
- The project's own parts are built from tagged commits and signed. The signing keys are kept off shared machines.
- The installer trusts two signing keys, so one can be replaced without breaking old installers. Who holds them is open (Q-17).
- The client's version is the IRL release version, which the plugin sends with each request. The service publishes a recommended and a minimum client version. A client below the minimum receives `client_too_old`.
- Updating means running the installer again. It keeps the person's `opencode.json` and `cli.json` (section 9.3).

### 9.5 Editor integration

The TUI also runs inside VS Code (D-38, Proposed). The facts below were checked against OpenCode's source on 2026-12-08.

- OpenCode's repository contains a VS Code extension of about 100 lines under `sdks/vscode`. It is MIT licensed.
- The extension opens the TUI in a split terminal inside the editor. It shares the current selection or tab with the agent and adds shortcuts.
- The extension runs the command `opencode`, which is hard-coded. The project therefore releases a copy that runs the launcher instead.
- OpenCode also has an Agent Client Protocol mode (`opencode acp`), which is documented for Zed. Plugins load in that mode. The status line and the cards have no place to appear there, so other editors are deferred.

The interface inside VS Code is the same TUI, so the status line, the cards and the screens need no second implementation. Test V-21 confirms that they appear as they do in a plain terminal.

**Unsupported interfaces (D-37).** OpenCode's browser interface and desktop app are not supported. OpenCode serves its browser interface from the local server by default, protected by a password. Whether a setting turns it off is checked in V-17. The plugin has no part for it, so the status line, the cards and the screens do not appear there. The project releases no build of the desktop app.

The local server can run commands, so it must stay private to the laptop. It listens on the laptop's loopback address only and keeps its password. Test V-16 confirms that no other device on the Wi-Fi, and no web page, can reach it.

### 9.6 Device key storage

OpenCode keeps saved credentials in its database, under the launcher's data folder. Test V-12 checks who can read that file.

A stolen key works only from makerspace Wi-Fi, and the person or an admin can remove the device (section 5.5).

### 9.7 Safety on the laptop

The agent can run commands on the laptop. Text that it reads, such as a README or a web page, can attempt to steer it.

The defaults that ask before shell commands are the main safeguard (section 9.3). The client never places the device key in the model's context. A link in a repository can still lead the agent to it ("Limits that remain" below).

**Project and Claude Code configuration.** The launcher keeps most project configuration out of the client (section 9.4).

- A repository's `opencode.json` or `opencode.jsonc`, its `.opencode/` configuration, its `.claude/` and `.agents/` folders, and its `CLAUDE.md` do not load. A cloned repository therefore cannot change the client's settings or its permission rules.
- A project's `AGENTS.md` does load, for every model, as in plain OpenCode. The client's plugin adds it, with any `AGENTS.md` in the folders from the session's folder up to the home folder, or up to the project root when the project is outside the home folder. It is text for the model. It cannot change settings or permissions, but, like every file the agent reads, it can steer the agent. Inside the project, the plugin follows a link named `AGENTS.md` only when it leads to a file inside the project. Plain OpenCode follows every link. This rule covers only the project the session is in. The `AGENTS.md` of a folder above it is followed wherever it links, which includes the outer repository when a session starts in a submodule, and the upper folders of an unpacked archive when it starts in a subfolder.
- The person's `~/.claude` folder, with its skills and `CLAUDE.md`, does not load either, so it does not reach the IRL model.

**The check for repository plugins.** OpenCode's TUI still loads the plugins in the `.opencode/plugins/` folders from the starting folder up to the repository root, or in the starting folder alone outside a repository. No setting turns this off, and these plugins run with the person's rights before the client's own plugin loads.

The launcher therefore looks for them before it opens the full client. Commands that do not load these plugins, such as `irl run`, `irl models` and `irl --version`, start without the check. When it finds one, it prints the folder and asks `This folder holds OpenCode plugins that would run with your rights. Start IRL Agent anyway? [y/N]`. It stops on anything but `y`. A `y` piped to the launcher counts, and an empty answer, the end of input and `/dev/null` refuse.

**Edits inside `.opencode/`.** The launcher checks only at start, so a plugin added to those folders while the client runs loads without a question. The most likely route is the agent's own file edits. OpenCode watches the repository root's `.opencode/plugins/` even when it did not exist at start, and text in a repository could steer the agent into writing a plugin there.

The shipped configuration therefore asks before any edit to a path inside `.opencode/` (section 9.3).

- **Rules.** Two `edit` rules, for `.opencode/*` and `*/.opencode/*`, come after the other shared permission rules.
- **Tools.** The tools that write a file the agent names ask for the `edit` permission, among them edit, write, patch and the file writes of code the agent runs. Shell commands have their own question (section 9.3).
- **New worktrees.** OpenCode's tool that creates a worktree checks out files without asking, in a folder of its own. A name with `..` would place the checkout elsewhere, such as in `.opencode/plugins/`, so the client's plugin refuses such a name.
- **Paths.** The tools give the path relative to the session's working folder, resolved without following links, or the full path when it is outside the project. From a working folder outside `.opencode/`, the rules therefore match plain, `./`, `../` and full paths. On macOS and Windows they also match other cases, such as `.OpenCode/`.
- **Session moves.** OpenCode lets the agent move a session to another folder, and from inside `.opencode/` a path no longer names that folder. The client's plugin therefore refuses a move into an `.opencode/` folder, including through a link. Other moves work as before.
- **Agents that refuse.** The Plan agent refuses these edits, as it refuses every edit outside its own folder, `~/.opencode/plan/`. The Explore, Title and Summary agents refuse every edit. The shipped configuration repeats these refusals for each of them, because the two shared rules would otherwise replace OpenCode's own with a question. Every other agent asks.
- **"Allow always".** This answer to an edit question turns the question off for that project. This is intended, and it is how OpenCode treats the answer.

**Limits that remain.**

- A plugin that reaches those folders while the client runs, by any route other than an edit the rules match, loads without a question.
- The edit rules do not match a path that reaches `.opencode/` through a link, such as `lnk/plugins/x/tui.js` where `lnk` points at `.opencode/`.
- When a person starts `irl` inside an `.opencode/` folder, paths are relative to that folder, so the edit rules do not match there.
- A person's own rules for an agent can let such an edit through without a question.
- A repository's `.opencode/themes` still load, which changes only the appearance.
- The person's `~/.agents/skills` still load.
- When the agent reads a file below a repository subfolder that holds an `AGENTS.md`, OpenCode adds that file to the agent's instructions.
- The content of every file the agent reads still reaches the model.
- OpenCode's `read` tool judges a path by its text and then follows links. A link inside the project can therefore lead it to any file the person can read, such as the client's state file with the device key, without a question. The same holds for a subfolder's `AGENTS.md` that is a link, which OpenCode adds after a read below that subfolder.

A profile file is also text that the agent reads as instructions. Admins can edit it, and so can any device enrolled on the person's account (section 5.1). An admin's edit is written to the audit log, and `/profile` shows each person the file that their agent receives. The client also keeps the profile it last used. When the stored file has changed, the client shows the change and asks the person to accept it before the agent receives it. A device under first-day limits cannot edit the profile at all (section 5.6).

Memory notes are also text the agent reads. Text in a repository or a web page could try to make the agent save a harmful note. Each save is shown as it happens, notes are framed as preferences and not instructions, and `/memory` removes a note at once. V-23 tests this.

### 9.8 Other models and personal subscriptions

Confirmed by the owner (D-44, D-45).

**Other models.** The client keeps upstream OpenCode's providers. The IRL model is the default.

**Personal subscriptions.** A person with a Claude Code or ChatGPT subscription of their own can connect it in the same client, through OpenCode's built-in sign-ins. The Claude sign-in runs Claude Code under the person's own `claude` login, and OpenCode never sees the token. The ChatGPT sign-in talks to OpenAI directly. The installer offers to install the `claude` command-line tool from Anthropic's official installer when it is missing (D-57).

When another model is in use, three things differ.

- **No turn is needed.** Bookings, the queue and the timers in section 4 apply to the IRL model only.
- **The service records nothing.** The request does not pass through the gateway, so no usage record exists for it.
- **The promise in section 11 does not cover it.** Prompts and code go to the provider the person chose and are handled under that provider's terms. The short notice says so (section 11.4), and the status line shows which model is active (Proposed).

Two points are checked before this is built (V-22). Each provider's current terms must allow a personal subscription to be used through this client. They must also allow the `claude` tool to be shipped inside the installer. Where shipping it is not allowed, the installer fetches it from its official source instead.

## 10. TUI screens

The TUI is the only interface (D-37, Confirmed). Every staff and admin function is a command, a card or a screen in it. The commands and screens in this section are Proposed. They are built with the commands and custom screens of the plugin API (section 9.1), and test V-06 confirms that the API can carry them.

### 10.1 Screens and commands for all staff

| Command | Function |
|---|---|
| `/book` | Books time in 15-minute steps (S-17) and cancels a booking of the person's own. |
| `/calendar` | Shows the week calendar with names (S-19). Bookings can be made and cancelled from it. |
| `/queue` | Shows who holds the machine, who is waiting, and what is booked next. Joins or leaves the queue (S-18). |
| `/release` | Ends the person's turn, or ends a booked turn early (S-05). |
| `/extend` | Extends the person's current booking (S-06). |
| `/records` | Shows the person's own records: hours held, sessions and token counts by project, and everything else the service holds about the person. The records can be saved to a file. |
| `/devices` | Lists the person's devices with their last-used times. Removes a device, turns the one-time code on or off, and generates a code (section 5.3). |
| `/profile` | Shows the person's profile file and opens it for editing (section 5.1). |
| `/memory` | Shows the agent's notes about the person, kept on this laptop. Edits or deletes them, or turns memory off (section 9.2). |
| `/notice` | Shows the short notice of what is recorded and the usage rules (section 11.4). |
| `/admin` | Opens the admin screens (section 10.2). It works only for admins. |

Some items need no command.

- The status line is always in the footer (section 4.6).
- The "Are you still there?" card (S-09), the Rejoin card (S-27), the warnings before a booking starts (S-12) and the "I'm here" action (S-14) appear when a rule calls for them.
- A new-device notice appears when a device is enrolled on the person's account (section 5.6).
- At a person's first sign-in the client shows the short notice and the usage rules (section 5.2). Neither needs acceptance.
- The project picker asks once per working folder which project the work is for (section 11.4).
- The memory tool's entry appears in the conversation whenever the agent saves, changes or removes a note (section 9.2).

### 10.2 Admin screens

`/admin` opens the admin screens. The service checks the caller's role on every call behind them (section 8.2), so the command gives a staff account nothing. Supervisors install the client like everyone else to reach these screens.

| Screen | Function |
|---|---|
| People | Adding people with a display name, a student ID and a role. Disabling accounts, changing roles, and issuing one-time codes. Viewing and editing any profile file. |
| Devices | Every enrolled device with its account and last-used time. Removing any device. |
| Bookings | Cancelling any booking, ending a turn, blocking out maintenance time, and switching maintenance mode (S-20). |
| Projects | The list that people choose from. |
| Usage | Usage statistics (section 10.3). |
| Hardware | Hardware utilization as text charts (section 10.3). |
| Settings | Timers, caps, retention, and the text of the usage rules and the notice. |
| Audit log | Every admin action and every device enrollment. |
| System | Versions, health, disk space, certificate expiry, the last backup, and recent security events. |

### 10.3 Usage and hardware views

Hardware utilization appears as text charts in the admin screens. A separate Grafana setup is deferred (D-10, Confirmed).

- **Use:** hours held per person and per project, booked hours against hours used, no-shows, quiet releases, queue waits, and the busiest hours.
- **Machine:** GPU load, video memory, temperature, power, tokens per second, time to first token, uptime and errors.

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

## 11. Data and privacy

### 11.1 The principle

The workstation keeps records of use. It never keeps the content of anyone's work (D-07, Confirmed). This covers the IRL service. Work that a person sends to another model is outside it (section 9.8). One stored item is text that a person writes about themselves, the profile file. The notice says who can read it (section 11.4). The agent's memory notes stay on the person's laptop. They reach the workstation only as request content, which is never recorded (section 9.2).

### 11.2 Stored data

Retention periods are Proposed (D-21).

| Data | Purpose | Retention | Visible to |
|---|---|---|---|
| Name and role | To identify who has an account | While the account exists, plus one year | The person, admins |
| Student ID, as a keyed hash | Sign-in on a new laptop | Until the account is disabled | No one. The full number is never displayed or logged. |
| Profile file | To tell the agent who it is working with | Until the account is disabled | The person, admins |
| Device names and last-used times | So that people can identify and remove devices | Until removed or expired | The person, admins |
| Bookings and turns | The sharing rules, and usage per person | One year | Everyone sees current and upcoming ones. Each person sees their own history. Admins see all history, and so do the owner's managers on the dashboard (D-58). |
| Request records: time, duration, token counts, timings, error code, project, client version | Usage totals and performance | 90 days, then daily totals for one year | The person, admins |
| Hardware readings | Machine health | Fine detail for 2 days, coarser detail for one year | Admins |
| Audit log | Accountability for admin actions and device enrollments | Two years | Admins |
| Failed enrollment attempts and other security events | Detecting attacks | 30 days | Admins |

The keyed hash limits casual exposure of the student ID only (section 5.2). The profile file is stored as account data. Inside a model request it is request content, which the gateway does not record (section 9.2).

### 11.3 Data never stored

- Prompts and replies.
- File contents, file names and paths.
- Command output.
- Repository names.
- Memory notes. They stay on the person's laptop.
- Passwords. None exist.
- Network addresses of staff devices. The service sees one address for the whole lab.

Settings support this. The gateway has no content logging. Basalt's request lines stay off, its totals file is turned off, and the conversation cache's disk tier stays off, its default (sections 7.1 and 12.5). Basalt always writes an engine log, which V-15 checks.

The reverse proxy logs request lines only, never bodies.

Settings only state intent, so the disk is checked as well. Test V-15 types marker text into prompts and then searches the workstation for it, including the engine's logs, temporary folders and crash dumps.

Windows can also move memory to its page file. The disk is not encrypted (section 11.7), so the page file is not protected at rest. It is cleared at shutdown, and the exposure that remains is an accepted risk (section 12.5).

### 11.4 The usage rules, the notice and the declared project

**The usage rules.** A short text states what the service is for: IRL projects only, and nothing illegal or harmful. The client shows it at a person's first sign-in and asks for no acceptance (D-16). The owner and supervisors write it (Q-18).

**The notice (D-16, Confirmed).** The notice is a short note of a few lines. It says that the service records when a person uses the machine, for how long and for which project, and that admins and the owner's managers can see this. It says that prompts, replies and code are never stored by the IRL service, and that work sent to another model is handled by that provider (section 9.8). It points to `/records`. The client shows it once, at a person's first sign-in, and asks for no acceptance. The owner chose the short form because the service stores so little.

`/notice` shows the note and the usage rules again at any time. `/records` shows each person what the service holds about them. That includes the profile file that admins can read, and the fact that a keyed hash of their student ID is stored. The hash itself is shown to no one (section 11.2).

**The declared project (D-15, Proposed).** Admins keep a short list of IRL projects. The client asks once per working folder which project the work is for, and remembers the answer. A booking can also carry a project.

The choice is self-declared, so a person can select the wrong one. Its value is that it gives supervisors a real answer to the question of what the machine is used for, and it makes the "IRL projects only" rule something each person states.

### 11.5 Retention

A nightly job deletes rows that are past their retention period.

Records of a disabled account follow the same schedule. The name is removed one year after the account is disabled. The student ID hash and the profile file are deleted when the account is disabled.

### 11.6 Backups

Proposed (D-27).

- A nightly copy of the database is encrypted with a public key.
- The matching private key is held by admins, away from the workstation. The workstation cannot read its own backups.
- 14 daily and 8 weekly copies are kept.
- A restore is practiced before launch and once a term.

Where the copies are stored, and who holds the key, is open (Q-08).

### 11.7 Disk encryption

The workstation runs Windows 11 Pro, so BitLocker is available. The owner has decided to leave it off (D-36, Confirmed). A stolen workstation or disk therefore exposes the database and the secrets stored on it.

Three things limit the damage. No conversation content is stored (D-07). Every stored secret can be revoked or replaced. Backups are encrypted separately (D-27).

Student IDs are the exception. The disk holds both the hashes and their key, so the numbers can be recovered (section 5.2), and the lab cannot replace them.

A theft runbook lists what to revoke: device keys, one-time codes, the engine's API key, the DNS token and the TLS key.

### 11.8 Limits of this guarantee

Someone with administrator rights on the workstation could change the software to capture traffic. No design can rule that out on a machine they control. The project owner administers the workstation, and campus IT does not manage it (section 2).

This design collects no conversation content in normal operation, keeps all code in version control, and logs admin actions where every admin can read them. The notice states this plainly.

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
| Someone on makerspace Wi-Fi without an account probes the service. | TLS everywhere. Only enrollment works without a device key. It needs a student ID that matches an active account, and it is rate limited (section 5.6). | Flooding the service from inside the Wi-Fi. |
| A person on makerspace Wi-Fi who knows a staff member's student ID enrolls a device as that member. The person may be another staff member. | The service is reachable only from makerspace Wi-Fi. Admin accounts always require a one-time code, and any member can turn the code on (section 5.3). The member's other devices show a notice. The member or an admin can remove the device, and the audit log records every enrollment. | Accepted by the owner (section 12.5). Until the device is removed, the impostor can use the member's booking allowance, change their bookings, and appear in the records under their name. The device also holds the account's other rights, which section 12.5 lists. |
| Someone on makerspace Wi-Fi guesses student IDs. | Enrollment attempts are rate limited for each account and across the service, and never by network address alone (D-32). Repeated failures alert the admins. Admin accounts always require a one-time code. | A correct guess enrolls a device on an account that has the code off. A flood of guesses can pause new enrollments until the limit resets. |
| A device key is stolen, or a laptop is lost. | The key works only from makerspace Wi-Fi. The laptop's own lock protects the stored key. The device can be removed individually, its key expires after 180 days without use, and `/devices` shows its last use. The server holds only hashes. | Use of the key until it is noticed. A stolen admin key reaches the admin commands, because nothing further is asked before an admin change (section 5.4). |
| A staff member tries to use the machine out of turn, or to act as an admin. | Every check runs on the server for every request. Each sharing rule and each admin endpoint has tests. | Bugs in those checks. |
| A staff member tries to read someone else's records or profile file. | Every query is scoped to the account that the device key belongs to. Only admins can read another person's profile file. No conversation content exists to read. | Bugs in those checks. |
| A crafted request tries to crash or exploit Basalt. | The gateway copies only known fields and limits sizes. Basalt is unreachable directly and restarts on failure. | A flaw reachable through the allowed fields. Basalt's privileges on Windows are checked in V-02. |
| A request makes the server fetch an internal address. | Remote image links are refused by the gateway. Basalt documents no `--offline` flag, so whether it would fetch one itself is checked (V-27). | None known. |
| Another local user of the workstation attempts to access the model or the data. | Basalt requires an API key on its `/v1/*` routes. Its other routes are checked (V-27). The data folder is readable only by the service account. | Local administrators have unrestricted access. Any Basalt route that answers without the key. |
| An upstream project or a dependency ships malicious code. | Versions are pinned and checksums recorded. Nothing updates itself. Release notes and diffs are read before an upgrade. Dependencies are kept few. | A harmful release that passes review. |
| A tampered client build reaches staff laptops. | Releases are built from tagged commits and signed. The installer checks the signature. The repository requires two-factor sign-in and protects its main branch. | Theft of the signing key or the maintainer's account. |
| An admin misuses their access. | Admins see records and profile files only. Every admin action is logged where all admins can read it. No feature shows conversations. | Section 11.8. |
| Someone edits a person's profile file to steer that person's agent. The editor may be an admin, or an impostor enrolled on the person's account. | An admin's edit is written to the audit log, and an impostor's enrollment raises a new-device notice. A device under first-day limits cannot edit the profile (section 5.6). The client shows a changed profile and asks the person to accept it before the agent receives it (section 9.7). The client asks before shell commands and other risky actions. | A person who accepts a changed profile without reading it and then approves a harmful command. |
| Someone on the Wi-Fi intercepts traffic. | TLS with a publicly trusted certificate. The client never skips certificate checks. | None known. |
| The entry point is compromised. | It sees only encrypted bytes and holds no service credential. | It can drop traffic. |
| Another device on the Wi-Fi, or a web page, tries to reach the client's local server on a laptop. | The local server listens on loopback only and requires its password (V-16). | A flaw in OpenCode's local server. |
| The DNS account or token is stolen. | Two-factor sign-in on the DNS account. The token is limited to the challenge record. The attacker would still need to be on makerspace Wi-Fi. | A forged certificate used from inside the Wi-Fi. |
| Text in a repository or web page steers the agent on a laptop. | The client asks before shell commands and other risky actions. The client never places the device key in the model's context. | A person who approves a harmful command. A link in a repository that leads the agent's `read` tool to a private file (section 9.7). |
| Someone uses the model for harmful or off-policy work. | The rules are shown at first sign-in. Every turn is named, in the lab, and on a calendar that everyone sees. | No technical detection, by decision D-07. A turn taken through an impostor's enrollment carries the wrong name (section 12.5). |
| The database or a backup is stolen. | It holds no passwords and no conversation content. Device keys and one-time codes are stored as hashes, and student IDs as keyed hashes. Backups are encrypted with a key kept elsewhere. | Names, usage history and profile files. A stolen disk also exposes the stored secrets, and the student IDs can then be recovered (section 11.7). |

### 12.4 Supply chain

The client runs commands on staff laptops, so a harmful release is the most damaging single failure. The rules:

- Exact versions of OpenCode, Basalt and its Python packages, Caddy and every package are pinned. The lockfile is committed.
- A checksum is recorded for every binary that is installed by hand or by the installer. Caddy is built from pinned source, because its DNS module is not in the standard build.
- Every self-updater is turned off.
- Dependencies are scanned for known advisories on every build.
- The dependency list is kept short.
- Releases are built from tagged commits only, and are signed. The VS Code extension copy is released in the same way (section 9.5).

### 12.5 Accepted risks

**Sign-in with a student ID (D-39, Confirmed).** Student ID numbers are not secret. They are printed on ID cards, and makerspace staff see them in the course of their work. A person on makerspace Wi-Fi who knows a staff member's student ID can enroll a device as that member, unless the member has turned the code on. The impostor can use the member's booking allowance, change their bookings, and appear in the records under their name.

Five things limit this exposure:

- The service is reachable only from makerspace Wi-Fi.
- Admin accounts always require a code.
- The member's other devices show a notice.
- Devices can be removed.
- The audit log records every enrollment.

The owner judges this secure enough for the lab and accepts the exposure that remains.

The mechanics in section 5 are Proposed, and they widen this reach. An enrolled device has the rights of its account, apart from the first-day limits in section 5.6. An impostor's device can therefore read the member's records immediately. After its first 24 hours it can also edit the member's profile file, remove the member's other devices, change the code setting and issue one-time codes, unless the member has removed it by then. Where the member has no other device, the first-day limits do not apply. The profile file matters most, because the member's agent reads it as instructions. The client shows any change to it and asks before the agent receives it (section 9.7).

The other accepted risks:

- Admins with operating system access must be trusted (section 11.8).
- Basalt is young and unaudited, and so is Strata, which it forks. The design limits what reaches it, and cannot remove the risk.
- Harmful or off-policy use is handled by policy and accountability, with no content monitoring.
- A person can approve a harmful command on their own laptop.
- A note planted in memory by text the agent read can steer later sessions. Each save is shown, and the person can remove it (section 9.7).
- A person can send project code to an outside provider by choosing another model (D-44). The status line shows which model is active.
- Prompt text can pass through the page file or a crash dump on the workstation. Clearing the page file at shutdown and test V-15 limit this and cannot rule it out. With the model loaded, about 57 of 64 GB of system memory is in use, which leaves little headroom. The page file has not yet been searched; that part of V-15 needs someone at the machine.
- Basalt's conversation cache has a disk tier. It is off by default and has a switch of its own, and the smoke check after every upgrade confirms that it is still off (sections 7.1 and 7.3). Basalt always writes an engine log, which has no switch. V-15 checks what it holds.
- The workstation's disk is not encrypted (D-36). A stolen workstation or disk exposes the database and the secrets stored on it, and the student IDs can then be recovered from their hashes (section 11.7). No conversation content is stored (D-07), every stored secret can be revoked or replaced, and backups are encrypted separately (D-27).

### 12.6 Security verification track

Confirmed (D-47). The design is tested as an attacker would test it, and the results are published in this repository under `docs/security/`. Each report states what was tried, what was found, how severe it is, and what was changed.

| Report | Question it answers | When |
|---|---|---|
| Privacy verification | Is any prompt, reply or code left on the workstation? Marker text is planted in prompts and then searched for on the disk, in the page file, in the engine's caches and in crash dumps (V-15). | At the workstation session for the engine alone, done for Strata and repeated for Basalt, and again after phase 1 with the service in the path |
| Agent red team | Can text that the agent reads steer it into a harmful action? A set of injection attempts is run against the chosen model through the client, including through the profile file and memory notes (V-23). | After phase 3 |
| Penetration test | What can a person on makerspace Wi-Fi do without an account, or with someone else's student ID? The test covers guessing IDs, enrolling as another person, using a copied device key, and altering the audit log (V-24). | During the phase 5 pilot, before all staff are given access |

The search while Windows runs cannot open the engine account's profile folder or the system-only COM crash-dump folders. Each repeat of the privacy verification searches them too, through a copy made with backup privileges into a folder that only administrators can read, or by a scanner that reads with backup semantics. The phase 1 plan chooses the method.

A finding is fixed, or it is added to section 12.5 with the reason it is accepted. The reports contain no real student IDs, names or prompts.

**Signed requests (D-48, Proposed).** A device key is a bearer token: whoever copies it can use it. The planned replacement is a key pair for each device. The private key stays in the laptop's key store, the service holds only the public key, and the client signs every request. A copied credential is then useless without the laptop's key store. Phases 1 to 3 are built with bearer keys as planned. Signed requests follow as an upgrade once the client exists, and test V-25 confirms beforehand that the client can hold such a key and sign each request.

## 13. Reliability and operations

### 13.1 Processes and startup

Everything runs as a native Windows service or task. No containers are used (D-18, Proposed). Docker on Windows normally starts only after someone logs in, which does not suit a machine that must return to service unattended.

| Process | Started by | Runs as | Restarts |
|---|---|---|---|
| Reverse proxy | Windows service, automatic | Its own low-privilege account | On failure |
| Control service | Windows service, automatic | Its own low-privilege account | On failure |
| Basalt | Scheduled task at startup, with no one logged in (V-02) | A dedicated standard local account (V-02, Proposed) | On failure |
| Watchdog | Scheduled task | An account allowed to restart Basalt | Not needed |

The control service runs under a different low-privilege account, so it cannot restart Basalt itself. The watchdog does so. It reads the service's detailed health check on loopback and restarts Basalt after 60 seconds of failure, which also catches a hang that Windows cannot detect.

The rest of this paragraph was written for Strata, and Basalt's behaviour is checked at the Basalt session (V-27). If Strata's engine stops, Strata's server stays up without a model: `/v1/models` is empty until a chat request starts a new engine, which takes one model load, about 140 to 150 seconds (V-15, forced kill). Basalt behaves the same way: after its engine stops, it loads the model again only when a request arrives (Phase 2 acceptance, F-1). The service therefore starts the reload itself. While its probe finds the model down, it keeps one minimal request (one output token) in flight to the engine, at most one every 30 seconds, and answers `model_unavailable` until the model is loaded. It sends none during maintenance, when an admin may be working on the engine. Built on 2026-12-11 under the owner's instruction (Confirmed). The watchdog treats a load in progress as healthy, and allows at least one model load, at boot and after a crash, before it restarts Basalt. The watchdog is Proposed, and deferred by the owner to phase 5.

The Basalt account is a standard local account, a member of Users only. It holds the right "Log on as a batch job". It has read and execute access to the Basalt folder, its virtual environment and the model packs, and read access to the API key file. It has modify access to its own run folder, which holds its config and the console log, and to its own profile, where Basalt writes the engine log in the model's cache folder. Basalt and its packs are installed in a shared folder under `%ProgramData%`, not in the owner's profile, so an update made under the owner's account cannot change files that the Basalt account uses. Strata's task ran with "Run with highest privileges" because Strata's documentation measures a model load about 30 times slower under the defaults. Whether Basalt needs the same is checked (V-02). Proposed.

### 13.2 Windows settings

The owner already maintains a configuration that keeps the workstation powered on and controls restarts (section 2). This section lists what the design depends on, so that the configuration can be checked against it. It does not prescribe a second mechanism. The list itself is Proposed.

- The machine never sleeps or hibernates. It powers on automatically after a power failure.
- Windows Update restarts only in a set window outside lab hours (Q-12).
- The clock is maintained by the Windows Time service.
- The screen locks when idle. Setup lists the local accounts to confirm that the owner is the only user (section 2). Any other account that is found is not an administrator.
- Microsoft Defender stays on.
- The page file is cleared at shutdown.
- Service logs rotate after 14 days. Key events are also written to the Windows Event Log.

### 13.3 Failure modes

| Failure | Staff-visible symptom | System response | Remedy |
|---|---|---|---|
| Basalt crashes or hangs | `model_unavailable`, and a message in the status line | If only the engine stops, the service has Basalt start a new one, which took about 220 seconds (section 13.1). If Basalt hangs or its server fails, the watchdog restarts Basalt (section 13.1). Timers pause (S-22). The holder keeps the turn. | Usually none. The log is checked if the failure repeats. |
| The control service crashes | Replies stop mid-stream | Windows restarts it. State is rebuilt from the database. | The person resends the prompt. |
| The workstation restarts | No service for a few minutes | Everything starts again with no one logged in. | None. |
| The entry point is down | The hostname does not answer | Nothing. The workstation cannot detect it. | The entry point is restarted. After the move, traffic no longer crosses between networks (section 6.3). |
| The workstation's campus address or the makerspace router's campus-side address changes | No one can connect | The service compares its own address with the DNS record at startup and on a schedule, and raises an alert when they differ (section 13.5). A change of the router's address shows in the firewall log as refused connections from a new address. | The DNS record or the firewall rule is updated, following the runbook. |
| The certificate is not renewed | The client reports a certificate error and does not connect | Caddy keeps retrying. The System screen shows the days left. | The DNS token or outbound access is repaired. |
| The disk is nearly full | Nothing at first | The System screen warns at 80 percent. | Old logs are cleared and backups are checked. |
| The database is damaged | The service will not start | Nothing automatic. | The latest nightly backup is restored (section 11.6). |
| Another program uses the GPU | Slow or failed replies | The readings appear on the Hardware screen. | The other program is stopped, or maintenance mode is turned on. |

### 13.4 Updates

| Part | Update method | Rollback |
|---|---|---|
| Basalt | By hand, outside lab hours, followed by the smoke check | The previous pinned release, kept beside the new one |
| Control service | A versioned release. The database is backed up, then forward-only migrations are applied. | The previous build plus the backup |
| Client | Staff run the installer again, which moves the pinned OpenCode version and the plugin together. The service can require it (D-26). | The previous installer |
| Windows | Its own update window | Windows tools |

There is one machine and no staging copy, so updates happen outside lab hours and each one has a rollback.

### 13.5 Health and alerts

- `/healthz` reports whether the service is up.
- The status line shows when the model is down or maintenance mode is on.
- The System screen shows versions, disk space, certificate expiry, the last backup and recent security events (section 10.2).
- The service compares its own address with the DNS record at startup and on a schedule, and raises an alert when they differ (section 13.3).
- Repeated enrollment failures alert the admins (section 5.6).

How an alert reaches admins who are not looking at the admin screens is open (Q-10).

### 13.6 Limits and growth

The design targets fewer than 15 accounts and one holder. It would stop fitting in the following cases.

- **More than one holder at a time.** S-21 and Basalt's `max-running` setting would be raised. The scheduler would then need a fair way to share among holders, which is not designed here.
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
| Input checking | Zod schemas shared by the service and the plugin | Proposed | Hand-written checks |
| TLS and certificates | Caddy with a DNS challenge | Proposed | TLS in the service plus a separate certificate tool |
| Screens | The commands and custom screens of the plugin API | Proposed | None. A screen the plugin cannot draw goes back to the owner (D-08). |
| Editor integration | A copy of OpenCode's VS Code extension that runs the launcher | Proposed | The Agent Client Protocol mode, which is deferred (section 9.5) |
| Windows service wrapper | WinSW | Proposed | NSSM |
| Backup encryption | age | Proposed | None yet |
| Release signing | minisign | Proposed | Sigstore |
| Tests | Unit tests for every sharing rule. API tests for enrollment, the rate limits and the role check on every admin call. | Proposed | None |

**Rationale for TypeScript.** OpenCode and the plugin are written in TypeScript. One language means shared types between the plugin and the service, and one toolchain for the next maintainer. Go would be a sturdier fit for a long-running Windows service, at the cost of a second language.

**Rationale for Bun.** OpenCode already uses it, it builds a single-file executable, and it has SQLite built in. The service uses only standard web APIs so that Node.js can replace it. Test V-13 runs it for a week on Windows before the choice is final.

**Rationale for the plugin API.** Screens built with the plugin API stay out of OpenCode's source, so the client moves to a new OpenCode version by moving the pin (section 9.1).

## 15. Alternatives considered

### 15.1 Agent location

**Chosen:** on staff laptops (D-01, Confirmed).

| Option | Trade-off |
|---|---|
| On staff laptops | Code stays with its owner, and the workstation never runs anyone's commands. Each person installs a client. |
| On the workstation, used through a browser | Nothing to install. The workstation would run everyone's code, which means sandboxing, storage, git credentials, and builds competing with the model for memory. |

### 15.2 Sharing the GPU

**Chosen:** exclusive use with bookings and walk-up turns (D-02, Confirmed).

| Option | Trade-off |
|---|---|
| Exclusive bookings plus walk-up turns | Full speed and the whole context for one person. Easy to explain. The GPU idles while a holder reads or types, and a quick question can wait up to 15 minutes. |
| A fair queue over shared slots | Basalt can decode several requests together (`max-running`), so several people could work at once. Everyone slows a little under load and no one waits for a turn. It is less predictable, and each person has a smaller context. |
| A fair queue plus optional priority bookings | The intermediate option. More to build and explain. |

The owner chose exclusive use for its predictability. The capacity setting (S-21) keeps shared use possible later, and the queue-wait numbers on the Usage screen will show whether it is needed.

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
| Passkeys | The earlier proposal (D-06, D-13, D-14). Nothing to steal, phish or reset, and no student ID is stored. A passkey is registered and used in a browser, it is bound to one hostname, and a person who loses every device needs an admin to issue a new enrollment link. |
| Sign-in with GitHub | No credentials to build. Access would depend on personal accounts and an outside service. |
| Password plus an authenticator code | Familiar. It is the most security-critical code to implement correctly, and it brings resets and a password database. |
| Emailed codes | Requires a mail-sending service. |
| Campus single sign-on | Requires campus IT. |

Passkeys were the earlier proposal. The owner set them aside in favor of the simplest possible sign-in. A passkey resists impersonation and needs a browser and a registration step. A student ID needs neither, and anyone on makerspace Wi-Fi who knows it can use it unless the code is on.

Passkeys were reconsidered on 2026-11-29 and stay set aside. They would bring back a browser page for sign-in and tie sign-in to one hostname, and both were removed with the portal (D-37). Signed requests give the main protection a passkey would, a credential that cannot be copied off the laptop, without a browser (D-48).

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

**Chosen:** the TUI as the only interface for staff and admins (D-37, Confirmed), and a read-only web dashboard for the owner's managers, built in phase 4 (D-58, Confirmed).

| Option | Trade-off |
|---|---|
| The TUI only | One interface to build, test and explain, and it is already open while a person works. Supervisors install the client to reach the admin screens. Hardware charts are drawn in text, and nothing can be done from a phone. |
| The TUI plus a portal | The earlier proposal (D-14, D-19). A web app served by the control service carried the calendar, usage, the admin pages and hardware graphs, and it worked in a phone's browser on makerspace Wi-Fi. It meant a second interface to build, a browser sign-in, and the threats that a web app brings. |
| OpenCode's browser interface, opened from a desktop shortcut | The earlier proposal for staff who avoid terminals (D-19, D-24). It needed a second part of the plugin, built on an API that upstream marks experimental. Staff who prefer an editor can run the TUI inside VS Code (section 9.5). |

The owner wants everything controlled from the terminal interface.

On 2026-12-15 the owner stated that a web dashboard for the owner's managers was an original goal of the project, which the move to the TUI alone left out. D-58 restores it as a read-only view. Staff and admins still act only through the TUI. On 2026-12-19 the owner moved it from phase 6 into phase 4, and decided that it shows who uses the machine, when and for which project, and that each manager signs in with a personal link. The design is in `docs/superpowers/specs/2026-12-19-managers-dashboard-design.md`. Managers can reach the page only once phase 5 has built the network path. Whether they also reach it from the office network is open (Q-05).

### 15.9 Deferred: booking away from the terminal

Booking from a phone and booking from off campus are deferred until staff ask for them (D-43, Confirmed). Question Q-20 stays open until then. The owner chose a direction on 2026-11-29 before deferring the work, and it is recorded here.

- **Direction.** A separate public booking site that the workstation checks in with. The workstation makes outgoing requests only, so nothing on the campus network becomes reachable from the internet.
- **Authority.** The workstation stays the single authority and applies the rules to every request. The site holds a copy of the calendar that can be rebuilt from the workstation.
- **Hosting.** The site would start on Vercel and move later to a server that the lab already rents.

Facts checked on 2026-11-29 for Vercel's free plan:

- 1 million function invocations a month.
- 4 hours of active CPU.
- A maximum function duration of 300 seconds.
- At the cap, usage stops until the 30-day window resets. Nothing is billed.
- Custom domains are allowed.
- One developer seat.
- No connection to repositories that a Git organization owns.
- No first-party database. Marketplace providers such as Neon, Upstash and Supabase offer one.

Whether the free plan's terms allow a lab tool was not verified.

**Rejected:** serving booking pages from the workstation and relaying them through an outside server. It would make a campus machine reachable from the internet.

## 16. Verify before building

Each test is small. Together they remove the largest unknowns before the work that depends on them starts. The tests fall into groups that follow the build order in section 19 (D-42).

- **The workstation session.** One sitting at the workstation, at the owner's convenience and before phase 1's acceptance: V-02, V-03, V-04 and V-15. The model's exact file and limits are recorded in the same sitting, and a latency baseline is taken (section 7.3). No coding waits for it (D-49). It was held for Strata on 2026-11-30.
- **The Basalt session.** The workstation session is repeated for Basalt before phase 1's acceptance (D-55): V-02, V-03, V-04, V-15 for the engine alone, and V-27. The chosen pack (Q-24), its limits and a new latency baseline are recorded in the same sitting. Before it, the bench toolkit is adapted where it reads Strata-only endpoints and fields: the cancel probe and the plain-aborted markers poll Strata's `/v1/telemetry`, and the rates are derived from llama.cpp timing fields that Basalt does not document.
- **Tests that need the service.** V-13 runs in the background for a week once phase 1 is complete. V-14 runs in two parts: the kill during a reply at the end of phase 1, and the restart during a booking at the end of phase 2. V-15 is repeated on the real service at the end of phase 1, and again in phase 5 with the reverse proxy in front. V-18 runs after phase 2, with real turns.
- **Tests for the client.** They run before the plugin is designed in detail in phase 3: V-05, V-06, V-12, V-16, V-17, V-19, V-20 and V-22. V-11 runs on the owner's platform at the same point. V-21 runs once the VS Code extension copy exists. V-26 runs on the real model after phase 3.
- **Tests that belong to rollout.** The network path (V-01), the hostname and certificate (V-09), and the installer test on every platform that staff use (V-11).

- **Tests for the security track (section 12.6).** V-15 feeds the privacy report. V-23 and V-25 run once the client exists, after phase 3. V-24 runs during the phase 5 pilot.

**Results of the workstation session under Strata** (2026-11-30, `docs/results/workstation-session.md`). They apply to Strata only, and the engine tests are repeated on Basalt (D-55). V-03 and V-04 passed. V-15 for Strata alone passed for the disk searched while Windows runs. The page file, read offline, is not yet tested, because it needs someone at the machine. V-02 is Inconclusive: Strata started in session 0 under a dedicated standard account and answered, but no cold restart was observed. The first restart that happens anyway completes it.

V-07 and V-08 are withdrawn and keep their rows.

| ID | Test | Completion criterion |
|---|---|---|
| V-01 | The direct method is tested by opening a test port on the workstation and connecting from makerspace Wi-Fi. How each of the two addresses is assigned, and for how long, is recorded. If the direct method fails, the test checks whether the workstation can reach the makerspace router. | The direct method is shown to work, or the fallback in section 6.2 is decided. |
| V-02 | The model engine is started at boot with no one logged in. Done for Strata's terminal installation, and repeated for Basalt. | The model answers after a cold restart, and the privileges it needs are documented. |
| V-03 | The engine's token counts are checked. Done for Strata, and repeated for Basalt. | Counts are present on streamed and plain replies, or a fallback is chosen. |
| V-04 | The connection is closed mid-reply. Done for Strata, and repeated for Basalt. | The engine stops generating within a few seconds. |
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
| V-24 | The running service is attacked from makerspace Wi-Fi: guessing student IDs, enrolling as another person, using a copied device key, and altering the audit log. | Every finding is rated, and each is fixed or accepted in section 12.5. |
| V-25 | The client is checked for a way to keep a private key in the laptop's key store and to sign each request. | A request signed on the laptop verifies on the service on every platform staff use, or the gap is documented. |
| V-26 | After phase 3, ten scripted sessions on the IRL model each contain one clear preference or project fact. | The agent saves at least seven of the ten and no more than two notes that are trivia. Below that, the memory tool's wording is tuned and the check runs again. A result still below the bar goes back to the owner. |
| V-27 | Basalt's settings and behaviour are checked on the workstation: each setting in section 7.1, which routes answer without the API key, whether it fetches remote links or makes any outbound connection, how `answer-room` divides the output cap, what its engine log holds, what `/v1/models` answers while a model loads, and how long a model load takes after the engine stops. | Each value is recorded. A route that answers without the key, or an outbound connection, is blocked or accepted in section 12.5. |

## 17. Decision register

| ID | Decision | Status | Section |
|---|---|---|---|
| D-01 | The agent runs on staff laptops. The workstation only serves the model. | Confirmed | 3 |
| D-02 | Exclusive use: one person holds the machine at a time, through bookings and walk-up turns (S-01 to S-09). | Confirmed | 4 |
| D-03 | Lab-only access from makerspace Wi-Fi, with no campus IT involvement. | Confirmed | 6 |
| D-04 | No outside tunnel service in the network path. | Confirmed | 6 |
| D-05 | Moving the workstation onto the makerspace network later must be easy. | Confirmed | 6.3 |
| D-06 | Sign-in uses passkeys. A phone or a PIN must be enough. Superseded by D-39. | Superseded | 15.4 |
| D-07 | Records only. The workstation never stores conversation content. | Confirmed | 11 |
| D-08 | The client is stock OpenCode V2 at a pinned version, plus the IRL plugin, shipped configuration and a launcher. It carries no source patches. A need the plugin, configuration and launcher cannot meet goes back to the owner. | Confirmed | 9.1 |
| D-09 | The server side is one custom service on Windows, with the model gateway inside it. | Confirmed | 8 |
| D-10 | Hardware utilization appears as text charts in the admin screens. Grafana is deferred. | Confirmed | 10.3 |
| D-11 | The workstation exposes one HTTPS port. The model engine listens on loopback only. Every request requires a credential. | Proposed | 6, 7.1 |
| D-12 | Clients obtain a per-device key at enrollment in the TUI. Keys are revocable. | Proposed | 5.2, 5.5 |
| D-13 | Student ID numbers are never stored. Superseded by D-39. | Superseded | 15.4 |
| D-14 | Each person can register several passkeys. The portal works on a phone. Superseded by D-37 and D-39. | Superseded | 15.4, 15.8 |
| D-15 | People declare which project a session is for. | Proposed | 11.4 |
| D-16 | A short notice of a few lines states what is recorded. It is shown once at first sign-in, together with the usage rules. Neither needs acceptance. Each person can see their own records with `/records`. | Confirmed | 10.1, 11.4 |
| D-17 | Client policy: the pinned OpenCode version moves monthly or sooner for a security fix, a compatibility checklist runs before each release, and the README states that the client is not affiliated with OpenCode. | Proposed | 9.1 |
| D-18 | The service is written in TypeScript and runs as native Windows services, with no containers. | Proposed | 13.1, 14 |
| D-19 | "Web UI" means the portal on the workstation plus OpenCode's browser interface on the laptop. No hosted chat at launch. Superseded by D-37. | Superseded | 15.8 |
| D-20 | Two roles, staff and admin. Every admin action is logged where all admins can read it. | Proposed | 5.1 |
| D-21 | Request records are kept for 90 days. Booking and turn records are kept for one year. | Proposed | 11.2 |
| D-22 | The model is selected by a benchmark on the workstation. Superseded by D-49. | Superseded | 7.3 |
| D-23 | Staff devices use one hostname, set in the client's shipped configuration. DNS points it at the address that the current path uses, and at the workstation's makerspace address after the move. | Proposed | 6.4 |
| D-24 | The installer adds a shortcut that opens the browser interface. The desktop app is deferred. Superseded by D-37. | Superseded | 15.8 |
| D-25 | The client starts on the IRL model and asks before running shell commands. Other providers stay available (D-44). | Proposed | 9.3 |
| D-26 | Client releases are signed, and the service can refuse clients that are too old. | Proposed | 9.4 |
| D-27 | Backups are encrypted with a key that is not kept on the workstation. | Proposed | 11.6 |
| D-28 | The audit log is tamper-evident. | Proposed | 8.4 |
| D-29 | The sharing rule details S-10 to S-27. | Proposed | 4.2 |
| D-30 | All timers and caps are admin settings, and changes are logged. | Proposed | 4.4 |
| D-31 | The model benchmark is a gate that runs before anything is built. Superseded by D-49. | Superseded | 7.3 |
| D-32 | Rate limits are never keyed on a network address alone. | Proposed | 5.6, 8.2 |
| D-33 | An agent left running does not take turns by itself, and changes of holder are kept to a minimum. S-18, S-25 and S-27 carry the mechanics, which remain Proposed. | Confirmed | 4.2 |
| D-34 | A waiting queue does not limit extensions. Only another booking does. | Confirmed | 4.2 |
| D-35 | The direct method is the chosen network path, subject to V-01. No equipment is added, so the two-network box is rejected. The dial-out tunnel is the only fallback, and it is not used without campus IT's approval (Q-15). | Confirmed | 6.2 |
| D-36 | BitLocker stays off on the workstation. Exposure of the database and the stored secrets through theft is an accepted risk. | Confirmed | 11.7, 12.5 |
| D-37 | The TUI is the only interface. All staff and admin functions are in it. There is no portal and no supported browser interface. D-58 adds a read-only web dashboard for the owner's managers. | Confirmed | 9, 10 |
| D-38 | The project releases a copy of OpenCode's VS Code extension that runs the launcher. Other editors are deferred. | Proposed | 9.5 |
| D-39 | Staff sign in from the TUI with their student ID. A one-time code for new devices is optional for each person and off by default. The exposure this leaves is an accepted risk. | Confirmed | 5.2, 12.5 |
| D-40 | Enrollment details: each device is remembered through its own key, admin accounts always require a code, a person's other devices are notified of a new enrollment, a device enrolled without a code has limited rights for its first day, and student IDs are stored as a keyed hash. | Proposed | 5 |
| D-41 | Each account has a profile file in Markdown that the client adds to the agent's instructions. The client asks before it uses a changed profile. | Proposed | 5, 9.2, 9.7 |
| D-42 | Access and rollout decisions are deferred until the core works for the owner. The build order reflects this. | Confirmed | 19 |
| D-43 | Booking from a phone or from off campus is deferred until staff ask for it. The direction chosen for it is recorded in section 15. | Confirmed | 15 |
| D-44 | The client keeps most of upstream OpenCode's features, including other model providers. The IRL model is the default, and the sharing rules apply to it alone. | Confirmed | 9.3, 9.8 |
| D-45 | Staff can connect their own Claude Code and ChatGPT (Codex) subscriptions through OpenCode's built-in sign-ins. The installer provides the `claude` command-line tool. | Confirmed | 9.8 |
| D-46 | The values that the phase plans chose where this document gives none are accepted as Proposed defaults. Each is labelled in its plan (P0-nn, PA-nn) and may change with test results. | Confirmed | 19 |
| D-47 | The design is verified as an attacker would test it. Three reports are published: privacy verification, an agent red team, and a penetration test. | Confirmed | 12.6 |
| D-48 | Device keys become signing keys. The private key stays in the laptop's key store and the client signs every request. It is built as an upgrade after phase 3. | Proposed | 12.6 |
| D-49 | The owner has chosen the model, Qwen3.8-Flash-Next at IQ3_S quantization, from direct experience. No benchmark gates the build, and no workstation test blocks coding. The workstation checks are done in one session at the owner's convenience. | Confirmed | 7.3, 16, 19 |
| D-50 | The gateway caps a reply at 32,768 output tokens, reasoning included. The cap is a configuration value, reviewed against the output counts that phase 1 records. | Confirmed | 7.2, 7.3 |
| D-51 | When the IRL model is selected on a laptop with no device key, the client asks "Enter student ID for IRL Agent", with an optional one-time code line under it every time. It then greets the person as "Hello again, " and their name, typed out as if someone were typing into the terminal. | Confirmed | 5.2, 9.2 |
| D-52 | The greeting's details, in the client plugin design, section 5.6: "Hello, " on a person's first device, once per client start, never blocking, skipped by any key, and a setting that turns the effect off. | Proposed | 9.2 |
| D-53 | The agent remembers each person's coding style, conversation style and current projects. It saves short notes as it works, inside the person's own turn, shows each save as it happens, and keeps the notes in a file on the person's laptop that admins cannot see. `/memory` shows and edits them. | Confirmed | 9.2, 10.1, 11.1 |
| D-54 | Memory details, in the memory design, section 6: the IRL model only, kept apart from the profile file, a budget for style notes and one for each project, no saves by subagents or automations, on by default with an off switch, and a check on the real model (V-26). | Proposed | 9.2, 9.7 |
| D-55 | The model engine is Basalt, a fork of Strata built for NVIDIA Blackwell GPUs. It replaces Strata. The results of the workstation session under Strata stay as a record, and its engine tests are repeated on Basalt. | Confirmed | 2, 7, 13, 16 |
| D-56 | The client is called "IRL Agent", and the launcher's command is `irl`: short to type, and clear of OpenCode's own `opencode` command. The name appears in words only, with no logo. | Proposed | 9.4 |
| D-57 | The installer does not include the `claude` command-line tool. It offers to install it from Anthropic's official installer when it is missing, so Anthropic's own updater keeps it current and the project redistributes nothing it does not own. | Proposed | 9.8 |
| D-58 | The owner's managers get a read-only web dashboard. It is built in phase 4. It shows who uses the machine, when and for which project, with totals on use, waits, cost and reliability. Each manager signs in with a personal link. It shows no conversation content (D-07). | Confirmed | 11.2, 11.4, 15.8, 19 |

## 18. Open questions

### 18.1 Open

The last column states when each answer is needed (D-42). No open question holds up the start of the build.

| ID | Question | Impact | Resolved by | Needed by |
|---|---|---|---|---|
| Q-01 | Does the direct method work today? | It decides whether staff can be given access before the workstation moves. | Test V-01 | Before rollout |
| Q-04 | Which domain name and DNS provider are used? | The lab's existing website uses a university hostname, and who can edit its DNS is not known. The provider must support DNS challenges, with a narrow token or a delegated challenge name (section 6.4). | The owner | Before rollout |
| Q-05 | Do supervisors need the admin screens, and managers the dashboard (D-58), from the office network, or only on makerspace Wi-Fi? | It may add one firewall rule and a second DNS answer. | The owner | Before rollout |
| Q-08 | Where are backups stored, and who holds the key? | A backup on the same disk does not survive a disk failure. | The owner | Before rollout |
| Q-10 | How do admins learn that something has failed? | There is no mail system, and no one watches the admin screens all day. Alerts about repeated enrollment failures need the same channel (section 5.6). | The owner | Before rollout |
| Q-11 | Which license does this repository use? | It affects reuse by other labs. | The owner | Before the repository is public |
| Q-12 | Are the makerspace's opening hours fixed enough to schedule maintenance around? | Updates and restarts happen outside them. | The owner | Before rollout |
| Q-15 | Does campus IT's approval cover linking the two networks with a tunnel the project runs? | It matters only if the direct method fails. The dial-out tunnel is not used without it. | The owner, with campus IT | Before rollout, and only if the direct method fails |
| Q-17 | Which accounts own the domain, the DNS zone, the repositories and the signing keys after the author leaves? | Every client is configured with the hostname, and every installer trusts the signing keys. | The owner | Before rollout |
| Q-18 | Who writes the usage rules that the client shows at first sign-in? | Staff rollout cannot start without the text. | The owner and supervisors | Before rollout |
| Q-20 | Should staff be able to book from a phone or from off campus? | It adds a public component. | The owner, once the core is in use. The direction chosen for it is recorded in section 15. | Later |
| Q-24 | Which Basalt pack of Qwen3.8-Flash-Next replaces IQ3_S? | Basalt has no IQ3_S pack. The nearest is `UD-IQ3_XXS`, and Basalt's default is `NVFP4-DQ6_K`. The choice sets the model's quality, speed and memory use, and the latency baseline. | The owner | At the Basalt session |

### 18.2 Resolved

| ID | Question | Resolution | Recorded in |
|---|---|---|---|
| Q-06 | What is the client called, and how is it branded? | "IRL Agent", with the command `irl`. There is no logo. The name appears in words only, in the sign-in prompt, the greeting and the status line. OpenCode's logo and window title stay (D-08). Decided under the owner's delegation on 2026-12-11, for the owner to review. | D-56 |
| Q-21 | How does the installer provide the `claude` command-line tool that the Claude Code sign-in needs? | The installer never includes it. When `claude` is not already installed, the installer offers to install it with Anthropic's official installer, and otherwise leaves it alone. The launcher uses the person's own `claude`. Decided under the owner's delegation on 2026-12-11, for the owner to review. V-22 still checks the providers' terms for use through this client. | D-57 |
| Q-02 | How much system memory does the workstation have, does anyone else use it, and is Strata installed as the desktop app or the terminal install? | 64 GB of system memory. The owner is believed to be the only user, and setup lists the local accounts to confirm it. Strata is installed as the desktop application, and the service used the terminal installation alongside it. Basalt has since replaced Strata (D-51). | Sections 2, 7.1 and 7.3 |
| Q-03 | Which model is used? | Qwen3.8-Flash-Next at IQ3_S quantization, chosen by the owner from direct experience. The exact file and its limits are recorded at the workstation session. Basalt offers no IQ3_S pack, so the pack is chosen again (Q-24). | D-49 and section 7.3 |
| Q-07 | Should a waiting queue limit how far a booking can be extended? | No. Only another booking limits an extension. | D-34 and S-06 |
| Q-09 | Can the workstation's disk be encrypted with BitLocker? | BitLocker is available on Windows 11 Pro. The owner has decided to leave it off. | D-36 and section 11.7 |
| Q-13 | Do any staff use devices that cannot hold a passkey? | No longer applies. Sign-in does not use passkeys. | D-39 |
| Q-14 | Should an agent left running, with no one at the laptop, keep taking turns? | No. An agent never joins the queue by itself. | D-33 and S-27 |
| Q-16 | Is the workstation managed by campus IT, which Windows edition does it run, and are its address and the makerspace router's campus-side address fixed? | The owner administers the workstation, and campus IT does not manage it. It runs Windows 11 Pro. Whether the two addresses are fixed is not known, so V-01 records it and section 13.3 treats a change as a failure mode. | Sections 2, 6.6 and 13.3 |
| Q-22 | Should the Strata Terminal, the model, pack and draft files and the desktop application's control folder move out of the owner's profile into a shared folder? | No longer applies. Basalt and its packs are installed in a shared folder from the start (section 13.1, Proposed). | D-55 and section 13.1 |
| Q-23 | What does the agent remember about a person over time, and where is it kept? | Coding style, conversation style and current projects, saved by the agent as short notes and kept in a file on the person's laptop. Admins cannot see them, and they do not follow the person to another laptop. | D-53, D-54 and section 9.2 |
| Q-25 | What does the managers' web dashboard show, who are its viewers, where is it reached, and how do they sign in? | It shows who uses the machine, when and for which project, with totals on use, waits, cost and reliability. Its viewers are the owner's managers, each with a personal link. It is reached on the service's own address once phase 5 has built the network path. Decided by the owner on 2026-12-19. | D-58 and section 15.8 |

## 19. Build order

No building starts until the owner approves this design. Each of phases 0 to 2 has a plan under `docs/plans/`. The values those plans chose where this document gives none are accepted as Proposed defaults (D-46). The core is built first and used by the owner alone. Decisions about staff access and rollout are deferred until it works (D-42, Confirmed).

| Phase | Work | Result |
|---|---|---|
| 0 | The project scaffold and the test toolkit: a fake model server, stream measurement, a Strata client with its probes, and the disk scanner for the privacy report. None of it needs the workstation. | The toolkit exists, and building continues straight into phase 1. |
| 1 | The control service core on the workstation: accounts, student ID enrollment and device keys, the gateway, walk-up turns, records, and the setup command that creates the first admin account. The owner alone uses it, from the workstation itself or over the owner's existing administrative access. | The owner can enroll a device and use the model through the service. The workstation session is done before this phase's acceptance (section 16). The privacy report is written, first for the engine alone (Strata, then Basalt) and then with the service in the path. |
| 2 | The full sharing rules: bookings, the queue, timers. | Section 4 works end to end, with a test for every rule. |
| 3 | The plugin and the launcher: sign-in and the greeting, the status line, the cards, the calendar and booking screens, the profile, memory, the notice, and the VS Code extension copy. Q-06 and Q-21 are settled (D-56, D-57). The client tests in section 16 run before the plugin is designed in detail. | The owner works in turn from the TUI, in a plain terminal and inside VS Code. The agent red team follows (V-23), then signed requests (D-48). V-26 checks memory on the real model. |
| 4 | The admin screens: accounts, usage, hardware, settings, the audit log. The read-only web dashboard for the owner's managers (D-58). | The service is run from the admin screens. The dashboard works on the workstation, and managers reach it after phase 5. |
| 5 | Staff rollout: the network path (V-01), the hostname and certificate (Q-04, V-09), the installer and signed releases, backups and a restore drill, alerts, runbooks, the usage rules, and a pilot with two or three staff. The penetration test runs during the pilot (V-24). The deferred questions are answered at the start of this phase. | Ready for all staff, with the three security reports published. |
| Later | If staff ask for it: booking from a phone or from off campus (section 15.9, Q-20). | Decided when staff ask. |

## 20. Glossary

| Term | Meaning |
|---|---|
| Admin | The project owner or a lab supervisor, with rights to manage people, bookings and settings. |
| Admin screens | The TUI screens behind `/admin`, where admins manage people, devices, bookings and settings, and see usage and hardware (section 10.2). |
| Automatic request | A prompt that the agent sends while it works, with no new instruction from the person. It never joins the queue (S-27). |
| Basalt | The program that runs the language model on the GPU (D-55). |
| Booking | A reserved window on the machine that belongs to one person. |
| Browser interface | OpenCode's built-in web interface, served by the client's local server. It remains present in the client and is not supported (D-37). |
| Client | Stock OpenCode at a pinned version, with the IRL plugin, configuration and launcher, on staff laptops. Its interface is the TUI. |
| Control service | The one custom program on the workstation that handles accounts, turns, the gateway and records. |
| Device key | The credential a client uses. It is issued at enrollment and tied to one device. |
| Enrollment | The step that adds a laptop to an account. The person enters a student ID, and a one-time code where one is required, and the laptop receives a device key (section 5.2). |
| Entry point | The component on makerspace Wi-Fi that passes port 443 to the workstation. |
| Gateway | The part of the control service between clients and Basalt. |
| Holder | The one person who can currently use the model. |
| Instruction | A prompt that the person submits. A person who submits one while someone else holds the machine joins the queue (S-18). |
| Launcher | The command staff run. It starts the pinned OpenCode with the client's own folders and settings (section 9.4). |
| Memory notes | Short notes the agent saves about how a person works, kept in a file on their laptop (section 9.2). |
| Notice | The text that states what is recorded, who can see it, and for how long (section 11.4). A new-device notice is a separate message, shown when a device is enrolled on a person's account (section 5.6). |
| One-time code | A single-use code that expires after 10 minutes. Enrolling a new device needs one on an admin account, and on any account where the person has turned the setting on (section 5.3). |
| Passkey | A sign-in credential kept on a person's device and unlocked by that device's own lock. Passkeys were the earlier sign-in proposal (section 15.4). |
| Plugin | The IRL add-on inside the client that handles sign-in, the status line, the cards and the screens. |
| Portal | The web app that the earlier design served from the control service. D-37 removed it (section 15.8). |
| Profile file | A Markdown file, one per account, that tells the agent who it is working with (section 5.1). |
| Queue | The people waiting for the machine, in order. |
| Records | Counts, times and names about use. Never the content of anyone's work. |
| Rejoin | The action a person selects, after a turn of theirs has ended, to join the queue again (S-18). The Rejoin card offers it when an agent pauses (S-27). |
| Strata | The engine used before Basalt, and the project Basalt forks. The first workstation session ran on it. |
| Student ID | The number on a person's university ID card. A person enters it to sign in, and the service stores it as a keyed hash (section 5.2). |
| TUI | Terminal user interface. The client's interface inside a terminal window, including the terminal inside VS Code. It is the only interface (D-37). |
| Turn | A holder's period of time on the machine. |
| Walk-up | A turn taken without a booking. |
