# Problem Reports

- **Status:** built on 2027-01-01 and released with 0.9.0, which was installed on the workstation on 2027-01-02 (`docs/results/release-0.9.0-install.md`). The owner chose the scope: a `/report` screen, a fallback for when `irl` does not start, and messages that reach the owner. On 2027-01-02 the owner chose Formspree for the messages, and that questions reach the owner too. The details below are Proposed.
- **Why:** until now nobody could report a problem from the client. The messages said "tell an admin" without naming one, and the "Copy report" button on OpenCode's crash screen leads to OpenCode's own public issue tracker.

## Goal

A person reports a problem in one step and sees everything that is sent. An admin who is not looking at the client or the workstation learns of it. A question for help takes the same way.

## Design

1. **Report.** A report holds what the person writes, and technical details that the client collects: the versions of IRL Agent and OpenCode, the operating system, the terminal, the client's state, and the last 20 lines of the list of failed contacts (PA-408). The client shows the details as the exact text that it sends. They never include OpenCode's log, which can hold prompts, and no path, name, key or address.
2. **`/report`.** It opens a text area. `Ctrl+S` shows the report as it will be sent, and `s` sends it. Nothing is sent before that. A text that could not be sent stays on the screen.
3. **`irl report`.** It runs in the terminal without OpenCode, so it also works when OpenCode or the plugin does not start. It takes a pasted error message of several lines, which a line with only a dot ends, and it reads everything typed until it ends, because the rest of a pasted text would otherwise run in the shell. It adds whether the installation is complete and whether OpenCode starts. When the service cannot be reached or the laptop is not signed in, it prints the report for the person to pass on, with the contact.
4. **Service.** It stores reports in a table of their own, accepts them from clients that are too old for everything else, and takes at most 20 per person in 24 hours. They are deleted after 90 days (a setting). `/records` shows people their own reports.
5. **`/admin`, Problem reports (key `p`).** Admins read reports, mark them done and delete them. The audit log records who did it, never the text.
6. **Messages.** An open report raises an alert of the new kind `report`. All alerts and all open reports also go to one address outside the lab when the configuration names one (`notify_url`), a form of the company Formspree, which sends them on as emails. A report arrives whole with its number and without the person's name. It is tried again until it arrives, and an alert for a day. The service also sends one when it starts, which shows that the address works and that the workstation restarted.
7. **Contact.** The setting `support.contact` says whom to ask. The client shows it when a report cannot be sent, and a refused sign-in names it. The lab sets it to the mailbox that receives the reports.

## Decisions

| ID | Decision |
|---|---|
| D-66 | Problem reports are stored on the workstation. This is the second exception to D-07 that holds a text a person writes, beside the profile. The notice says so. Proposed. |
| PA-514 | The report's details are built by one function that the plugin and `irl report` share, as text that is shown and sent unchanged. Lines of the list of failed contacts that do not have its form are left out. |
| PA-515 | The route for a new report does not check the client's version, because a client that cannot update is a reason to report. It needs a device key. Without one, `irl report` prints the report. |
| PA-516 | One alert of the kind `report` is open while a report is open. A new report replaces it, so an alert that was marked read comes back. The outside address receives the report itself and not this alert (PA-519). |
| PA-517 | Answers Q-10 for one channel: `notify_url` in the configuration, not in the settings (D-30), because it decides where the service sends data. Whoever knows the address can send false messages, so it is not logged and not published. |
| PA-518 | The default notice names `/report` and `irl report`, so every person who still sees the default text confirms it again once (PA-238). |
| PA-519 | Each open report is sent once to the outside address, whole, because the owner wants to answer questions from the mailbox. The name stays on the workstation, because Formspree keeps a copy of what it receives. The screens that send a report, and the notice, say so. The database records that a report was sent, so a restart neither loses nor repeats one. |

## Out of scope

- An outside check that notices when the workstation itself is off. The service cannot report its own absence.
- OpenCode's crash screen. It cannot be changed without a fork (D-08).
- Answers to a report inside the client.
- A release, and any change on the workstation.
