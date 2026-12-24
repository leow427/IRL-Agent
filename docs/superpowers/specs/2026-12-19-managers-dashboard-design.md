# Managers' Web Dashboard: Design

- **Status:** Approved by the owner on 2026-12-19. Items marked Confirmed were decided by the owner. Everything else is Proposed: it may be built, and the owner may change it later. Built in phase 4. The look described here is in use since release 0.6.0, installed on 2026-12-24.
- **Last updated:** 2026-12-24
- **Phase:** 4 (it was phase 6, see D-58 in `ARCHITECTURE.md`)

## Intent

The owner's managers fund and supervise the makerspace. They do not install the terminal client. They need a page that answers these questions without help (Confirmed):

1. Is the machine being used?
2. Who uses it, when, and for what?
3. Is one machine enough?
4. Is it worth the money?
5. Does it work reliably?

## Goals

- One read-only web page, served by the IRL service.
- Plain words and few numbers, readable in one minute.
- A version that prints cleanly for a report.

## Non-goals

- Admin actions. These stay in the terminal interface (D-37).
- A page for staff. Staff keep `/records` and the calendar.
- Live hardware graphs. Admins have the Hardware screen.
- More measures at first. The owner expects to add some later (Confirmed).

## Anti-goals

- The page never shows a prompt, a reply, code, a file name or a repository name. The service does not store them (D-07).
- The page never shows a student ID, a device, a profile file or a security event.
- No one is shown to the managers without having been told. The notice names the managers before the page is used.

## Contents

A period control at the top offers this month, last month, the last 90 days and the last year. Times are in the lab's time zone (S-23). All names and figures below are invented.

```text
IRL Agent
[This month]  Last month  Last 90 days  Last year          Print

9 people used the machine for 64 hours this month,         Now
up from 41 in the 19 days before.                          Person A
                                                           since 1:10 PM
| Is it being used?                                        Robot arm
  Hours and active people for each week
                                                           Next
| Who, when and for what?                                  Person B
  Mon, Dec 14  10:05 AM - 12:40 PM  Person A  Robot arm    3:00 PM
               1:00 PM - 2:15 PM    Person B  Laser guide  Laser guide
  Tue, Dec 15  9:30 AM - 11:00 AM   Person C  No project given
  Hours by person         Machine time by project

| Is one machine enough?
  Typical wait, longest wait, busiest hours, no-shows

| Is it worth it?
  The same work on a paid service, about $X
  Electricity of the graphics card, about $Y

| Does it work?
  Share of requests that failed, and time offline          Signed in as ...
```

The look follows OpenCode's default theme, in dark and in light: its colors, a monospaced system font, and its message layout. Each question looks like a person's message, with the answer below it. The current turn, the next booking and the viewer's name are in a panel. The panel is fixed at the right of a wide screen, and stands under the opening sentence on a smaller one and in print. A browser that is not signed in sees a centered start screen, with the button of a link or the refusal.

The weeks of the period that have records stand in a table, with a bar for the hours of each week. Weeks from before the records began do not count. With more than 14 weeks, two bar charts, of hours and of people, take the place of the table, which is then folded below them.

| Section | Definition |
|---|---|
| Use | Held hours and the number of people with a turn, for each week of the period. The sentence at the top compares with the period of equal length before it. |
| Who, when and for what | Every turn in the period: the person, the start, the end and the projects. The list shows one week at a time. The current turn and the next booking are in the panel, outside this section. Totals by person and by project follow (Confirmed: names, times and purpose are shown). |
| Enough | The queue waits, busiest hours and no-shows that the Phase 4 plan defines (PA-206). |
| Worth | Tokens of the period multiplied by a price per million that an admin sets, and the graphics card's energy from the power readings multiplied by a price per kilowatt-hour that an admin sets. Each is labeled as an estimate. A figure whose price is not set is left out. |
| Reliability | Requests with outcome `error` as a share of all requests that were not refused, and the total length of the recorded outages. Request records are kept for 90 days, so the failed share of a longer period covers its last 90 days, and the page says so. |

### The purpose of a turn

"For what" is the declared project (D-15), which each person chooses once per working folder. It is the only purpose the service knows.

- A request record already names its turn and its project, but it is deleted after 90 days. The service therefore also keeps the projects of each turn, with their machine time, for as long as it keeps the turn (one year).
- The project question opens after the first reply in a new folder, so a turn can hold requests with and without a project. The list shows the projects that were declared. It shows `No project given` only when the turn has none.
- A turn in which the model was never used shows `Not used`.

## Access

Confirmed: each manager gets a personal link, with no password.

- An admin adds a viewer by name on a new Viewers screen in `/admin`. The screen shows a link once.
- The link works once and expires after 7 days. The person who opens it sees one button, `Open the dashboard`. Pressing it signs in that browser. A mail scanner that only fetches the link does not use it up.
- The browser stays signed in for 180 days after its last visit, through a cookie that scripts cannot read and that is sent only to the dashboard.
- The Viewers screen lists each viewer and the last visit, issues a new link for another browser, and removes a viewer. Removal signs out every browser of that viewer at once.
- A viewer is not an account. It has no student ID, no device key and no access to the model or to any other route of the service.
- The service stores only hashes of links and cookies. Adding a viewer, issuing a link, its use and the removal are in the audit log.

### Where the page is reached

The service listens on the workstation only. The owner opens the page at an https address in the owner's private network. Managers cannot reach it until the network path is built (section 6 of `ARCHITECTURE.md`), and links are sent to them after that. Whether managers can open the page from the office network, and not only on makerspace Wi-Fi, is Q-05.

## What staff are told

The default notice said that admins can see the records. Since phase 4 it says that admins and the lab's managers can see when a person uses the model, for how long and for which project. `ARCHITECTURE.md` sections 11.2 and 11.4 say the same.

## Approaches

| Approach | Trade-off |
|---|---|
| A page that the IRL service renders, with a personal link (chosen by the owner) | No password and no new service. It needs a small browser session and a Viewers screen. |
| The same page, with a student ID and a one-time code | It reuses the enrollment rules, but every manager needs an account and an ID, and a sign-in form has to be built. |
| The same page with no sign-in | The least work. It breaks N-07, because presence on the network would grant access, and the page now shows names. |

The page is plain HTML and CSS rendered by the service, with no browser framework, no outside font or script, and no new dependency. Charts are drawn as SVG by the service. A strict content security policy allows no script from elsewhere.

## Constraints

- The statistics come from the modules of Phase 4 Tasks 1 to 3, so the terminal screens and the page never disagree.
- The page works on a phone, with the keyboard alone, and without relying on color.
- The security review covers the new threats: a leaked link, a stolen cookie, a page on another site that embeds or calls the dashboard, and a name that contains markup.

## Left to the builder

- The details of the visual design within the sketch and the look described above.
- The table and route names, and the exact text of each label.
- How the turn list pages through a long period.
