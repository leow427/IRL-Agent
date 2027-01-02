# IRL Agent

A self-hosted AI coding agent for staff of the Idea Realization Lab (IRL), the makerspace at DePaul University.

**[See what it can do](https://irl-agent-showcase.vercel.app)**: things the agent made for makers, with how each result was checked.

> **Status: Phases 0 to 4 and the engineering half of Phase 5 built.** Phases 1 to 5 passed their acceptance runs on the workstation between 2026-12-11 and 2026-12-21, except for the steps that each results file lists as not run. Release 0.9.0 has run on the workstation since 2027-01-02 ([results](docs/results/release-0.9.0-install.md)). Only the owner uses it, and only over the owner's private network. The network path for staff, the pilot and the penetration test are still to come. The full design is in [ARCHITECTURE.md](ARCHITECTURE.md). "IRL Agent" is a working name.

## Why

IRL staff work on many software projects. Paid AI coding tools cost more than most student staff can afford.

The lab also has a workstation with an RTX 5090 that is mostly unused. IRL Agent puts that machine to use. It runs an open model locally, at present Muse Glimmer 1.5, and gives every staff member a coding agent at no cost.

## How it works

```mermaid
flowchart LR
  laptop["Your laptop<br/>the agent and your code"]
  wifi["Makerspace Wi-Fi"]
  svc["Control service<br/>accounts, turns, records"]
  basalt["Basalt<br/>the model on an RTX 5090"]
  laptop -->|HTTPS| wifi
  wifi --> svc
  svc --> basalt
```

- **The agent runs on your own laptop.** It reads and edits your files there. The workstation never holds your code or runs your commands.
- **One workstation runs the model.** It uses [Basalt](https://github.com/jesdga95/basalt), an inference engine built for NVIDIA Blackwell GPUs such as the RTX 5090. Basalt is a fork of [Strata](https://github.com/Niko1221/Strata), which the project used until 2026-12-08.
- **The model is shared by turns.** You can book time in advance, or start working when the machine is free. One person uses it at a time, unless the lab allows several people at once, up to four. Each person has one agent, which starts no subagents.
- **You sign in once per laptop with your student ID.** You can also require a one-time code before a new device or browser is added to your account. There are no passwords.
- **The lab's model works only on makerspace Wi-Fi.**
- **Other models stay available.** The client keeps most of what OpenCode offers, and you can connect a Codex or Claude Code subscription of your own. Turns and bookings apply to the lab's model only.

You use the agent in a terminal, including the terminal inside VS Code. Booking, the calendar, the queue, your usage records and the admin screens are in the same terminal interface. You can also book from your phone or any other browser, where you sign in with your student ID. For now, only devices in the owner's private network can reach the booking page for this. The lab's managers get a read-only web dashboard. The client is [OpenCode](https://github.com/anomalyco/opencode) at a pinned version, with an IRL plugin. It is not built by the OpenCode team.

## Sharing the machine

- Book up to 5 hours a day, up to a week ahead.
- If you have not started within 5 minutes, your booking is released.
- If the machine is free and nothing is booked, sending a prompt takes it.
- If someone is waiting, walk-up turns are 15 minutes.
- An agent left running does not rejoin the line by itself. If your turn passes to someone else, it pauses until you come back, or until the machine has been free with nobody waiting for 5 minutes. Book the time for long unattended work.
- If you send no prompt for 25 minutes during a booking, an "Are you still there?" card appears. Without an answer, the booking is released 5 minutes later.

The client always shows your current status.

```
IRL · free · nothing booked until 2:00 PM
IRL · yours, booked until 3:00 PM
IRL · yours · 1 person waiting, 14:32 left
IRL · in use until 3:00 PM · you're 1st in line
```

The full rule set is in [section 4 of the architecture](ARCHITECTURE.md#4-sharing-the-gpu).

## What is recorded

Admins and the lab's managers can see who used the machine, when, for how long, and for which project. Admins can also see the other usage records. No one can read your prompts, replies or code, because the workstation never stores them. If you switch to another model, your work goes to that provider instead and is handled under its terms.

From release 0.7.0 on, the agent can fetch web pages and search the web without asking you. Search queries go to outside search companies, or to Anthropic through your own Claude plan when Claude Agent is connected. Page addresses go to the servers of those pages. Both can contain text from your project. You can [make it ask first, or turn this off](docs/runbooks/client-settings.md#choose-whether-the-agent-uses-the-web).

| Recorded | Never recorded |
|---|---|
| Who held the machine, and when | Prompts and replies |
| Token counts and timings | File contents, names and paths |
| The project you declared for a session | Command output |
| Bookings, no-shows and queue waits | Repository names |
| Your student ID, as a keyed hash | Passwords, because none exist |
| Your profile file, which admins can read | The network address of your laptop |
| The problem reports and questions you send, which admins can read. They can also reach an admin by email through the company Formspree, without your name | |
| The load, memory, temperature and power of the graphics card | |

The profile file tells the agent who it is working with. You can view and edit it with `/profile`. The agent also keeps notes on how you work. They stay on your laptop, admins cannot see them, and you can edit them with `/memory`.

You can see exactly what the service holds about you with `/records`. See [section 11](ARCHITECTURE.md#11-data-and-privacy).

To report a problem or ask for help, type `/report`, or run `irl report` in a terminal when `irl` does not open. Both show everything that is sent before it is sent.

## What it is made of

| Component | Function | Built on |
|---|---|---|
| Client | The coding agent on your laptop, in a terminal or inside VS Code. It also carries booking, your records and the admin screens. | OpenCode, pinned, plus the IRL plugin and a launcher |
| Control service | Accounts, bookings, turns, the model gateway, records and the managers' dashboard | TypeScript and SQLite (proposed) |
| Model engine | Runs the model on the GPU | Basalt |

## Where the design stands

The architecture labels every statement as Confirmed, Proposed or Open.

**Confirmed**

- The agent runs on staff laptops.
- People hold the machine through bookings and walk-up turns: one at a time by default, and up to four at the same time when the lab allows it.
- An agent left running never joins the line by itself. It resumes only on a machine that nobody else wants.
- Access to the model is lab-only, with no campus IT changes.
- Staff reach the workstation directly through the makerspace router, with no extra equipment, if the network test passes.
- The terminal interface is the only interface for staff and admins, apart from a web page where staff can also book. Every staff and admin function is in it. The lab's managers get a read-only web dashboard, each with a personal link.
- Sign-in uses the student ID, with an optional one-time code for new devices.
- Records only. No conversation content is stored.
- The client is stock OpenCode with the IRL plugin, with no fork.
- The agent remembers how each person works, in private notes on their laptop.
- The server side is one custom service on Windows.
- The client keeps other models, and staff can connect their own Codex or Claude Code subscription.
- The design is tested as an attacker would test it, and the results are published: a privacy verification, an agent red team, and a penetration test.
- The core is built and working first. Decisions about staff access and rollout wait until then.

**Built**

Phases 0 to 4 and the engineering half of Phase 5 are built, tested offline, and checked on the workstation in acceptance runs. The corrections made after a review of the whole code on 2026-12-21 still have a few steps to run there ([docs/plans/review-fixes.md](docs/plans/review-fixes.md)).

- **Phase 1, the control service core:** accounts, student ID enrollment with rate limits, one-time codes, device keys, new-device notices, first-day limits, the client and admin account API, the gateway to the model engine, walk-up turns, request records, retention, and the setup command with the roster import.
- **Phase 2, the sharing rules:** bookings, the queue, turn and quiet timers, the still-there card, maintenance blocks and the daily cap.
- **Phase 3, the client:** the `irl` launcher and its setup script, the IRL plugin on stock OpenCode v2.5.1 (sign-in and greeting, the status line, the cards, the booking, calendar and queue screens, the profile, memory, the notice, records, and the `/admin` entry with the Projects screen), and the VS Code extension.
- **Phase 4, administration:** eleven screens under `/admin` (people, devices, bookings, projects, usage, hardware, settings, the audit log, the system summary, dashboard viewers and problem reports), readings of the graphics card from Basalt, and the managers' dashboard: a web page with a print version that shows who used the machine, when and for which project. Until the network path exists, a dashboard link can open only on the workstation itself and on a device in the owner's private network. The owner opened it there over https on 2026-12-23, and release 0.6.0 gave it a new look.
- **Phase 5, rollout engineering:** signed releases, an installer and `irl-update` for macOS, Linux and Windows, the control service as a Windows service under its own account, a watchdog that restarts the model engine, or a control service that hangs, nightly encrypted backups with a restore command, and alerts for admins. From release 0.7.0 on, the client also updates itself when `irl` starts. From release 0.9.0 on, problem reports, questions and alerts also reach an admin by email. Release 0.9.0 runs on the workstation and has not been given to staff yet. Backups have been on since 2027-01-02, with copies on two other machines ([docs/results/backup-drill-2027-01-02.md](docs/results/backup-drill-2027-01-02.md)).

The build plans, with the owner decisions made during each build, are in [docs/plans/](docs/plans/). The acceptance results are in [docs/results/](docs/results/).

**Proposed**

The details behind those decisions, such as timers, enrollment details, the profile file, the VS Code extension copy, retention periods and the technology choices. They are listed in the [decision register](ARCHITECTURE.md#17-decision-register).

**Open**

Eight questions are still open, including the hostname. None of them holds up building, and most can wait until rollout. They are listed in [section 18](ARCHITECTURE.md#18-open-questions).

## Roadmap

The core is built first and used by the owner alone. Decisions about how staff get access wait until it works.

- [x] Phase 0: the project scaffold and the test toolkit, with nothing that needs the workstation
- [x] Phase 1: control service core on the workstation (accounts, student ID enrollment, device keys, the gateway, walk-up turns). The acceptance run on the workstation passed on 2026-12-11.
- [x] Phase 2: the full sharing rules (bookings, queue, timers). The acceptance run on the workstation passed on 2026-12-11, with one finding about Basalt's reload.
- [x] Phase 3: the client (the `irl` launcher and setup, the IRL plugin with sign-in and greeting, the status line, cards, the calendar, booking and queue screens, profile, memory, notice and records, and the VS Code extension). The acceptance run on the workstation passed on 2026-12-16, except Part 10, a probe from a second laptop. The agent red team (V-23) was done on 2027-01-02 ([docs/security/agent-red-team.md](docs/security/agent-red-team.md)). Signed requests (V-25) and the memory check on the real model (V-26) are follow-ups and are not done.
- [x] Phase 4: the admin screens (accounts, usage, hardware, settings, audit log), and a read-only web dashboard for the lab's managers (D-58). The acceptance run on the workstation passed on 2026-12-21.
- [ ] Phase 5: staff rollout (network path, hostname and certificate, installer and signed releases, backups, alerts, usage rules, a pilot with two or three staff, and the penetration test). The installer, signed releases, the Windows service, the watchdog, backups and alerts are built, and passed their acceptance run on 2026-12-21, except the restart of the workstation, the parts that need a Linux or Windows laptop, and a week in use. That week started on 2026-12-21, was interrupted by the installations of releases 0.5.0, 0.6.0, 0.6.1, 0.6.2, 0.7.0, 0.7.1, 0.8.0, 0.8.1 and 0.9.0 and is to be started again. The owner decides when. Release 0.5.0, the first one signed with the release key, was installed on 2026-12-23, releases 0.6.0, 0.6.1 and 0.6.2 on 2026-12-24, release 0.7.0 on 2026-12-25, release 0.7.1 on 2026-12-26, release 0.8.0 on 2026-12-30, release 0.8.1 on 2026-12-31, and release 0.9.0 on 2027-01-02. The rest waits for open questions.
- [ ] Booking from a phone or any other browser, on a public page (D-62). It is built and tested offline. Release 0.6.0 holds the parts of it in the service and the client. The page runs on the workstation for now. Only devices in the owner's private network can open it, and no booking has been made through it yet. It has not been installed on a public server ([docs/runbooks/booking-site.md](docs/runbooks/booking-site.md)).

## Repository layout

```
IRL-Agent/
├── ARCHITECTURE.md   The design
├── README.md
├── WORKFLOW.md       How each task is built and reviewed
├── package.json      Bun workspaces and the root scripts
├── .github/          CI on Linux and Windows: typecheck, tests and dependency audit, also every Monday
├── demos/            Results of coding tasks given to the agent, with how each was checked
├── docs/
│   ├── plans/        Build plans and the Phase 1 progress record
│   ├── results/      Workstation test results and their data
│   ├── runbooks/     Acceptance runs, installation, releases, upgrades, backups, the booking page and client settings
│   ├── security/     Security reports, starting with the privacy verification
│   └── superpowers/  Design specs and plans for changes to the architecture
├── service/          The control service, with the managers' dashboard, the setup command and the watchdog (Phases 1, 2, 4 and 5)
├── shared/           Schemas and helpers used by the service, the booking page, the bench, the plugin, the client and the release build
├── bench/            Test toolkit: fake model server, probes, disk scanner (Phase 0)
├── booking-site/     The public page where staff book in a browser, for a server outside the campus network
├── client/           The irl launcher, its installer and install scripts, the shipped configuration and the VS Code extension (Phases 3 and 5)
├── plugin/           The IRL plugin for the client, with its server and TUI parts (Phases 3 and 4)
└── release/          The build of a signed release, the release keys and the pins of its tools (Phase 5)
```

Planned for later: `deploy/` (reverse proxy config and firewall rules).

## Running the tests

The project uses [Bun](https://bun.sh) at the version pinned in `package.json`. From the repository root:

```
bun install
bun test
bun run typecheck
```

The tests are offline and deterministic. They use a fake model server, a fake clock and a temporary database, and need neither the workstation nor the model engine. One more check, `bun run check:opencode`, runs the client in the real OpenCode program on macOS or Linux. It is not part of `bun test`, and is required before each release ([docs/runbooks/release.md](docs/runbooks/release.md)).

The acceptance run on the workstation, with the real engine, follows [docs/runbooks/phase-1-acceptance.md](docs/runbooks/phase-1-acceptance.md). The runbook was written for Strata, run on 2026-12-11, and revised for Basalt after the run. The Phase 2 acceptance run, for the sharing rules, follows [docs/runbooks/phase-2-acceptance.md](docs/runbooks/phase-2-acceptance.md), the Phase 3 run, for the client, follows [docs/runbooks/phase-3-acceptance.md](docs/runbooks/phase-3-acceptance.md), and the Phase 4 run, for the admin screens and the dashboard, follows [docs/runbooks/phase-4-acceptance.md](docs/runbooks/phase-4-acceptance.md). The Phase 5 run follows [docs/runbooks/phase-5-acceptance.md](docs/runbooks/phase-5-acceptance.md), and later changes of a version follow [docs/runbooks/upgrades.md](docs/runbooks/upgrades.md).

## Credits

IRL Agent builds on [OpenCode](https://github.com/anomalyco/opencode) and [Basalt](https://github.com/jesdga95/basalt), and earlier on [Strata](https://github.com/Niko1221/Strata), which Basalt forks. It is not built by any of these teams and is not affiliated with them.

## License

Not decided yet.
