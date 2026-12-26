# State Machine Fixes

- **Status:** built on 2026-12-26 at the request of the owner, who delegated the details, and merged into main the same day. The owner accepted every decision below on 2026-12-26, so each one is Confirmed.
- **Origin:** a review of the implicit state machines in the whole code. An implicit state machine is a set of states that the code moves through without naming them, such as "the request to join the queue got no answer, and nobody knows whether the place exists". The review looked for failures, lost messages and simultaneous actions that leave such a set in a state from which nothing leads on, or that tell a person something untrue. The findings on the installer, the installation of releases, the backups and the watchdog are in a change of its own, with its own document.

## Goal

A failed write, a lost message, a clock that moves or a second action at the same moment leaves the service, the client and the booking page in a state that is true and that leads on by itself.

## What was wrong

| Area | Problem | Decision |
|---|---|---|
| Service | A failed write as a reply was cut off ended the service process for everybody | PA-466 |
| Service | A turn that should go on after a booking could end without a successor, so the holder lost the machine while the record said that the turn went on | PA-465 |
| Service | A booking that started between two readings of the clock got a turn without an end, and was closed as missed | PA-465 |
| Service | Time in which the workstation slept counted against the people who held the machine or waited for it | PA-464 |
| Service | A reply that was already whole became an error when the engine broke off after it, and was asked for again | PA-467 |
| Service | After the clock had been wrong, the engine was not woken and the hardware charts kept gaps | PA-469 |
| Client | `/release` and the still-there card could end a booking that had started after the question was asked | PA-470 |
| Client | One network fault while joining the queue paused the prompt, and an offer that nobody used blocked the next person | PA-479, PA-480 |
| Client | After a turn that ended while the client was offline, the agent joined the queue by itself | PA-481 |
| Client | A refused key that could not be removed was checked in a loop, and a device whose key could not be stored stayed at the service | PA-482 |
| Client | A person whose client was closed never heard that somebody had cancelled their booking | PA-474, PA-484 |
| Client | A person with a paused agent did not see that the machine was offered to them | PA-471 |
| Screens | Text typed during a save was lost, and discarded text was saved | PA-472 |
| Screens | Keys acted on rows that were no longer on screen, and the sign-in dialog closed as it opened | PA-472 |
| Websites | A form stayed locked after the browser's Stop, and an old session stayed valid after a new sign-in | PA-475 |
| Settings | A setting that was put back to its default no longer followed a later default | PA-476 |

## Decisions

| ID | Decision |
|---|---|
| PA-464 | Amends PA-22. A pause of the running service of more than 15 seconds, three heartbeats, is recorded as a service outage, as a restart is. The pause is found before anything else is decided, also when a request arrives before the heartbeat. A clock that was set back leaves no outage. |
| PA-465 | A turn that goes on as another one, such as a booking that ends with nobody waiting, ends and starts in one transaction. When it fails, the holder keeps the turn and its replies, and the next pass tries again. An admission reads the clock once. |
| PA-466 | Amends PA-30 and PA-435. A failed write that follows the end of a turn or of a reply is logged as `scheduler.turn_write_failed` and repaired by a later pass. The end is still told to the clients, and its grace still runs out, also while an entry of the queue cannot be removed. For this, a handover that is due comes before the queue contact removals of PA-30. The reply counts as over from its real end. |
| PA-467 | Amends PA-449. When Basalt breaks off or goes silent after a finish reason or `[DONE]`, the reply is recorded as a success and the client gets a normal end. An error of the engine in a last line without a newline is passed on. |
| PA-468 | A request that waits for a free slot is refused when its device was removed or its account was disabled meanwhile, and is not sent when its client has gone. A reply that already runs on a removed device is finished. |
| PA-469 | Amends PA-204. The hourly row of the hardware readings is written for every completed hour that has fine readings, and is replaced only by one of more readings. A row in the future hides no fine reading. The interval between two wakes of the model starts again when the clock was set back. |
| PA-470 | Amends PA-142. The client sends the start of the turn that its question was about, as `turn_started_at`. When another turn of the person runs by then, the service answers 409 with `invalid_state` and the reason `turn_not_current`, and ends nothing. The field is optional, so a client before this version works as before. A cancellation of a running booking also ends only the turn that it checked. |
| PA-471 | Amends PA-105 for the display only. While the machine is offered to a person whose agent is paused, the offer card and the offer line show in place of the Rejoin card. The agent still does not start by itself on an offer. `Start now` on the card starts the turn, and the turn wakes the agent. |
| PA-472 | Text typed while a save is under way stays in the editor as unsaved, and the next save starts from the version just saved. Text that was discarded before it was sent is not saved, and one that was already sent is reported. The keys of a list act only while its rows are on screen. A question of a screen opens only over that screen. Dialogs of an account that has signed out close before the sign-in dialog opens. |
| PA-473 | An open `/calendar` reads again every minute, because a booking of another person that is not the next one changes no status. After midnight in the lab the cursor stays on its date. |
| PA-474 | Amends PA-463. The booking page shows a booking that an admin or a maintenance block cancelled for 24 hours after its end, with the reason, as it shows a missed one. |
| PA-475 | A sign-in on the booking page ends the session that the same browser held before. A form works again 25 seconds after it was sent, when its request is over, and the button of the dashboard after 10 seconds, because the browser's Stop tells a page nothing. The dashboard answers when the time of the visit cannot be written. |
| PA-476 | A setting that is saved with its default value has no row in the database, so it follows a new default of a later release. |
| PA-477 | An unused code that an admin issued for somebody else ends when that admin's account is disabled or loses the admin role. |
| PA-478 | A question of the booking page that a lost connection took is handed over again with the next request of the workstation, if it is `view` or `sign_out`. Booking, cancelling and signing in are never repeated by the page, because the workstation may have acted on them. |
| PA-479 | Amends PA-456. A join of the queue that got no answer, or a status of 500 or above, is sent again every 10 seconds while its request waits. A person who leaves with `/queue` ends that, also when the answer to the join is still open. |
| PA-480 | Amends PA-406. A place that was kept for OpenCode's next try is given up when the agent's run ends without that try. |
| PA-481 | Amends PA-404. When a reply breaks off and no event has told of the end of the turn, the client asks the service whether the turn has ended. A turn that has ended pauses the agent, as the event would have done. |
| PA-482 | A key that the service refuses and that cannot be removed from the state file counts as no key, so the client shows as signed out. A device whose new key cannot be stored is removed at the service again. Two windows that sign in at the same moment leave one device, whose key both use. |
| PA-483 | Amends PA-409. The memory tool follows the delivery of a prompt as the mark of a session does. A prompt that another model answered leaves no mark, and a compaction takes none. |
| PA-484 | The client tells a cancelled booking and a missed warning of S-12 once when it is in contact again. It finds them in the person's bookings and in the status, and remembers in its state file what it has told. The service needs no change for it. A client without that memory, as after the update to this version, tells only cancelled bookings that would still lie ahead. |

Smaller corrections: the notice of a new device goes away when the device was removed or the notice was confirmed in another window. A project that was made active again is declared in the same run. `irl run` writes its line again when it waits a second time at the same place. `g` pressed twice in `/devices` makes one code. A new booking above the selected one in `/book` does not take the selection.

## Limits that remain

- A process that is blocked for more than 15 seconds without a pause of the computer also counts as an outage. This favours the person who holds the machine.
- The retention deletes rows by their age. A workstation clock that is wrong by months during one nightly run would delete rows too early. A guard against it decides about the deletion of data, so it is left to the owner.
- When the answer to an enrollment is lost on the way, the service keeps a device whose key nobody has. A device cannot remove itself in its first day on purpose, because its notice to the person would vanish with it.
- When the connection from the workstation to the booking page has died and no new one comes within 10 seconds, a question still ends without an answer.
- Two windows that come back into contact at the same instant can both show the toast of one cancelled booking.
- The first booking of an account that is cancelled while the client is closed is not told by a toast when that client has never seen a booking of the account and the booking no longer lies ahead. The booking page and `/records` show it.
- The Rejoin card says `Your turn has ended` also after a lost place in the queue. Its text is approved (PA-76).

## Verification

- Each correction has a test that failed on the earlier code. For decisions that depend on the clock, the tests move the clock at each of its readings in turn.
- No migration of the database and no new dependency.
