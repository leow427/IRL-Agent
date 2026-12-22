# Review Fixes Plan

- **Status:** Approved by the owner on 2026-12-21, with every recommendation under "Owner decisions" accepted. In progress: a task is built when its commit is on the branch.
- **Based on:** commit `96cb691` (Phases 0 to 5), reviewed on 2026-12-21 by nine independent reviewers: scheduler, gateway, data, HTTP and identity, operations, plugin core and client, terminal screens, architecture, and measurements.
- **Method:** WORKFLOW.md governs. Each task is one worker, fresh reviewers and one commit. The tasks are briefs: the worker chooses files, names and tests from the code.

## Result of the review

The core design is sound and needs no restructuring. The state machine held about 20 invariants over 300 random runs, no route lacks an authorization check, and nine full test runs showed no flaky test.

Speed needs little work. On a Mac with a fake engine, the gateway added about 0.3 ms before the first token for a small prompt and about 2 ms for a full context. Cancellation reached the engine in about 1 ms. A soak of 6,000 chats showed no leak. These figures are not from the workstation.

The weaknesses are at the edges: cards that can cost a person their turn, windows with several folders, short connection failures, releases that differ between client and service, and recovery with nobody on site.

**Evidence.** Each finding is marked:

- **C:** a reviewer reported it, and the orchestrator confirmed the cause by reading the code.
- **R:** a reviewer reproduced or traced it, and it was not checked a second time. The worker confirms it first.

## Owner decisions

All confirmed by the owner on 2026-12-21, as recommended.

| No. | Question | Decision | Task |
|---|---|---|---|
| 1 | Should a short connection failure be retried instead of ending the agent's run? This changes the Phase 3 choice of status 400. | Yes. Answer 503, which OpenCode retries for about 80 seconds. | 3 |
| 2 | Should a paused agent resume by itself when the machine is free and nobody waits? This changes S-27 and D-33. | Yes, after 5 minutes free with an empty queue. | 9 |
| 3 | Should a booked turn warn its holder before it ends? This extends S-12. | Yes, with the same 5 and 1 minute warnings, when the turn will really end. | 9 |
| 4 | Should an absent holder lose the machine at the end of a booking, without 10 more minutes? This changes S-16. | Leave as it is. The change conflicts with eight tests, most of which pin earlier owner decisions. | none |
| 5 | Should a booking lost entirely to an outage stop counting as a no-show? This changes PA-47. | Yes. | 9 |
| 6 | Should the watchdog keep trying after it gives up? This changes PA-309. | Yes, once every 2 hours, and again after a reboot. | 5 |
| 7 | Should the watchdog restart a control service that hangs? This changes PA-311. | Yes, after 5 minutes without an answer, with a limit on attempts. | 5 |
| 8 | May a backup with a broken audit chain be restored? | Yes, with an explicit flag and a clear warning. | 6 |
| 9 | Should a backup made by hand leave that morning's backup in place? This changes PA-324. | Yes, until the next day's run. | 6 |
| 10 | When should slow guessing of student IDs raise an alert? This changes PA-328. | At 20 unmatched attempts in 24 hours. | 10 |
| 11 | May an admin correct a mistyped student ID? | Yes, audited without the value. | 10 |
| 12 | May a second save replace a profile that was changed elsewhere? | Yes, after one refusal that says so. | 8 |
| 13 | Should a check on the real OpenCode program be required before each release? | Yes. | 12 |
| 14 | Should the service verify release signatures in its own code, so that upgrades work over SSH? | No. Keep `ssh-keygen` and add a timeout. | 6 |
| 15 | Should the installer offer to add `irl` to the PATH? This changes PA-317. | Yes, asked once. | 11 |

## Tasks, in order

### Task 1: Cards cannot cost a person their turn (high)

- **C:** `r` and then Enter on the "still there" card releases the booking, and `c` and then Enter on the Rejoin card cancels the request. A person who is typing a prompt when a card opens does this by accident (`plugin/src/tui/card-keys.ts`).
- **C:** On a booked turn, the "still there" card stays on screen after the holder's next request is admitted, because admission sends no event (`service/src/scheduler/turns.ts`). "I'm still here" is then refused, and Release is the only button that works.

**Done when:** no typed letter selects or presses a card button, and the card disappears as soon as a request is admitted. PA-108 is amended.

### Task 2: Several folders in one window (high)

- **C:** OpenCode runs the plugin's server part once per folder. The screens show the state of whichever instance spoke last, and send every button press to the launch folder's instance (`plugin/src/tui/client.ts`). With two folders open, Rejoin does nothing, or the card disappears while the agent waits.
- **C:** A ninth live connection from one laptop closes the oldest, which reconnects and closes the next, without end (`service/src/scheduler/stream-hub.ts`). Each open folder counts as one.

**Approach:** first route each call to the instance whose state is shown, and prefer the state that has a hold. Raise the connection limit to 32. One shared core per window is the better structure, but it is a separate step and is taken only if the routing proves insufficient.

**Done when:** Rejoin and Cancel work for a request held in either of two folders, checked on the real OpenCode program.

### Task 3: Lost connections (high)

- **C:** Any failed connection becomes a 400, so a Wi-Fi drop or a service restart ends the agent's run (`plugin/src/core/hold.ts`). Decision 1. A cancel and the 900-second limit keep the 400. A person's own instruction stays an instruction when it is retried.
- **C:** `model_unavailable` carries no `Retry-After`, so OpenCode gives up after about 86 seconds, when the watchdog has only just restarted Basalt. Send 45 seconds while the engine is not loaded, so that the retries outlast a watchdog restart.
- **C:** Behind a reverse proxy, a stopped service reads as "a reply the client cannot read". Treat a 502, 503 or 504 without the service's error envelope as a failed connection.
- **C:** `/release` says "You do not hold the machine" when the status is unknown.
- **C:** The plugin writes no log, and a certificate error reads as "cannot be reached". Name certificate errors, and append failures to one small file of limited size: time, operation and code, never content.
- **R:** While the lab cannot be reached, a prompt can wait without a message. Answer at once and mention the makerspace Wi-Fi.

### Task 4: Setup commands and the database (medium)

- **C:** Every `irl-setup` command, `import-roster --dry-run` included, migrates the live database. The older service then refuses to start. Refuse when the schema differs from the program's own. Only the service and `init` on a new database create or migrate.
- **C:** When `irl.db` is missing, the service starts with an empty database and says nothing. Backups of it would gradually replace the good ones. Refuse to start.
- **C:** `create-admin` refuses a person already on the roster as staff, and `issue-code` needs an account number that no setup command shows. Promote the existing account, and print the person's name.
- **C:** The migration runner cannot rebuild a table that others reference without deleting or refusing rows. Turn foreign keys off for the run and check them before each commit.

### Task 5: Watchdog (medium)

- **C:** After about 34 minutes of failures it gives up for good, and a reboot does not reset it. Decision 6.
- **C:** A hung control service is only noted. Decision 7. Act only when Windows reports the service as running with an automatic start, so that upgrades and restores are left alone.
- **C:** A refused configuration is printed where nobody sees it. Show on the System screen when the watchdog last ran, with a warning after 10 minutes.
- **C:** A wrong Basalt task name is found only after Basalt has been stopped. Check it in `install-release`, and again before anything is stopped.

### Task 6: Backups, restore and upgrades (medium)

- **C:** A broken audit chain makes every backup unrestorable while the nightly run reports success. Check the chain each night and raise an alert, but still write the backup. Decision 8.
- **C:** The signature check has no time limit, so `install-release` hangs without a message over SSH. Add one, and say to use the desktop connection.
- **R:** A backup made by hand deletes the backup made that morning. Decision 9.
- **R:** The copy made before an upgrade and `folders.json` are not flushed to disk before they are relied on.
- **R:** A migration that fails on real data is found only after the switch. Try it on a copy first.
- **R:** Security advisories are checked only on a push. Add a weekly run.

### Task 7: Clients and services of different releases (medium)

- **C:** One new card type, phase or error code makes an older client reject the whole reply, and the status line stays on "connecting". Keep the service's message for an unknown error code, drop unknown cards, and say that the versions do not match when a status cannot be read.
- Keep one set of replies per release as fixtures, and test that current schemas read them.

### Task 8: Staff screens (medium)

- **C:** In a short terminal, `/calendar` drops rows, booked ones included. `/queue` and the admin menu use the same plain box.
- **C:** A late reply can overwrite a newer one on `/calendar`, `/book`, `/devices`, `/profile` and `/memory`. Use one shared guarded reader, which also gives every screen a loading line and a refresh key.
- **C:** After one "changed elsewhere" refusal, a profile can never be saved. Decision 12.
- **C:** `/book` shows nothing between End and Project, and can end without booking.
- **R:** The first sign-in notice cannot scroll, so OK can be off the screen with longer usage rules.
- **R:** A device notice replaces an open dialog and loses its input. Let it wait.
- **R:** Smaller: the sign-in hint does not work after Escape, countdowns trust the laptop's clock, `/book` reads twice, a late sign-in closes the wrong dialog, and `/memory` text wraps badly.

### Task 9: Sharing rules (medium and low)

- Decisions 2, 3 and 5.
- **C:** "In use until" is too early when the holder's own booking follows.
- **C:** If the second write at the end of a turn fails, the booking stays active until a restart. Repair it on each pass.
- **C:** Remove `cancelScheduledBooking`, whose tests assert a rule the product does not have. **R:** Remove the other unused parts of the scheduler.
- **R:** Say in the confirmation that ending a turn does not stop an unattended agent when nobody waits.
- Keep the reviewer's random test of the scheduler as a regression test.

### Task 10: Sign-in and accounts (medium)

- **C:** Guessing student IDs just under the limit never raises an alert. Decision 10.
- **C:** A mistyped student ID cannot be corrected, and a mistyped second admin cannot be removed. Decision 11.
- **R:** A `HEAD` request to the event stream leaves a connection open.

### Task 11: Client start and installation (medium and low)

- **C:** Every start away from the lab waits 3 seconds, even for another model. Keep the last known limits and wait only when there are none.
- **C:** The plugin's file writes do not retry on Windows, although the installer's do. The effect on Windows is inferred.
- **R:** `irl-update` cancels a waiting request in an open window, and `irl mini` waits silently when a turn ends.
- Decision 15.

### Task 12: Service internals and code structure (low)

- **C:** Year-long statistics pages delay a streaming reply. Skip outages outside the range. The fix cut the longest delay from 119 to 43 ms in a test.
- **C:** Each authenticated request writes `last_used_at`. Write it at most once a minute, and do not fail the request if that write fails.
- **C:** Shortening "Booking records kept" inflates held hours after a restart, because outages are deleted before the turns that need them.
- **C:** A reply that ends without a finish reason is recorded as complete. Engine failures are not in the service log. **R:** A client that stops reading is recorded as an engine stall, and a clock change can store a negative duration.
- **R:** Add two indexes with the next migration, and refresh only the 1-hour and 24-hour hardware windows by themselves.
- **C:** Type the screens' operations against their handlers, move shared helpers out of the plugin and the client into `shared`, and send only known headers.
- Add the check on the real OpenCode program. Decision 13.

### Task 13: Documentation (medium)

- **C:** ARCHITECTURE.md still says that Phases 4 and 5 are not built, and its module list, data model and several rows of section 13 no longer match the code. README.md needs the same check.
- **R:** The upgrade runbook excludes a rollback over SSH that should work. Try it once on the workstation, then correct the text. Add the deletion of copied releases.
- State that cancelled replies count no tokens.
- Add a step to WORKFLOW.md that carries each plan's Gaps back into ARCHITECTURE.md at the end of a phase.

## Needs evidence from the workstation first

- **A Basalt that lists its model but cannot generate** is not detected, because the health check reads only the model list. Nobody has seen this happen.
- **Keep-alive comments** restart the 60-second limit for a stalled reply. Whether Basalt sends them is not known.

Record the raw stream of one long prompt and of one large file write on the workstation before changing either limit.

## Not planned

- An index or cache for the status broadcast beyond Task 12, and any other speed work.
- Recording prompt-cache hits, a repeatable enrollment (it belongs with signed requests, D-48), and separate context types for setup and service.

## Not covered by the review

Real Windows behaviour, the real Basalt, a reverse proxy, a real laptop sleep or Wi-Fi change, and a soak lasting days.

## Plan assumptions

Each task records here the behaviour it settles, numbered from PA-401. A row that replaces an earlier assumption names it, and the earlier row gains only the words "Amended by PA-4xx". Task 13 carries the results into ARCHITECTURE.md.

| No. | Assumption |
|---|---|
| PA-401 | Replaces the letter keys of PA-108. No letter selects or presses a button on a card: Tab and the arrow keys move between the buttons, and Enter presses the selected one. The harmless button is still selected when a card opens, so an Enter meant for a prompt keeps the booking or rejoins the queue, and never releases a turn or cancels a request. A request admitted while the "still there" card shows clears the card and sends one new status to every open window. A request admitted with no such card sends nothing by itself. |
| PA-402 | Amends PA-67 and PA-88. OpenCode runs the plugin's server part once per folder open in a window, so a window has one instance, one event stream and one set of held requests per folder. The window shows the state of one instance and sends every button and command to it: the one with a paused request, else the one with a waiting request, else the launch folder's, which is the folder the client started in, whatever session is on screen. While two are held alike, the one on screen stays until it is answered. Each folder's Rejoin card is a card of its own, so the next one opens when the first is answered. The answer about a folder's project goes to that folder's instance. A cancelled request leaves the queue only when no request in any folder of the window still waits with the same device key. `/queue` still leaves at once. Separate windows still act as the Phase 3 plan states: a cancel in one gives up the place of both. A profile change is asked about once per window, whichever folder's instance reports it. Each instance numbers its states and toasts, with a larger number for one built later, and the states of an instance that OpenCode has since built again are ignored. A toast that tells of an event of the service names the event, and one that another instance already showed within 60 seconds is dropped. The greeting ends with the first IRL request in any folder. After a sign-in in the window, the other folders' instances take the new key from the state file within 5 seconds, or at their next model request. Amended by PA-406. |
| PA-403 | Replaces the 8 streams of PA-67. The service keeps up to 32 streams per device, because each folder open in each window has one. The 33rd still closes the oldest, which clears streams that died without closing. |
| PA-404 | Amends PA-66, and replaces the status 400 that the Phase 3 plan (Task 6) gave a request that could not connect. A failed connection to the service, and a 502, 503 or 504 without the service's error envelope, is answered with 503 and `model_unavailable`. OpenCode 2.5.1 retries it 10 times over 82 to 89 seconds and shows the message from the first failure on. A cancel and the 900-second limit keep the 400. OpenCode's retry of a request counts as that request did: a person's instruction stays an instruction, also when the engine failed inside the reply, and an agent's request stays automatic, also when the person sends a prompt meanwhile. The prompt's own request, after the retry, is the instruction. A request that the person rejoined counts as an instruction, and one whose reply was running when the turn ended counts as automatic. The plugin knows a retry by OpenCode's event `session.retry.scheduled`, which comes at least 1.6 seconds before it, and forgets it when OpenCode reports that the run ended, in whatever way. |
| PA-405 | Amends PA-63. A person's first prompt away from the lab gets the same 503 as an agent's request, because OpenCode shows its message at once and continues by itself when the lab is back. While the service is known to be away, the plugin first asks for the status, for at most 1 second, and answers 503 without sending the request when there is no answer. A request without reply headers asks for the status every 10 seconds, and is answered 503 when the status cannot be read either within 10 seconds. The message is "The lab service cannot be reached. Check that this laptop is on the makerspace Wi-Fi.", also in the dialogs and screens that show the plugin's own message. |
| PA-406 | Amends PA-402. A cancelled request gives up the queue place only after every join on its way has its answer, and a request that an offer woke gives the place up when it is cancelled before its reply. In both cases the place stays while another request of the same account still waits, or was woken and has no reply yet. |
| PA-407 | `model_unavailable` carries `Retry-After: 45`, and `details.retry_after_seconds`, while the last probe did not find the model loaded. Before the first probe, and while the model is loaded, it carries neither. OpenCode waits the longer of this time and its own delay before each of its 10 retries. The purpose is to outlast a watchdog restart of Basalt: 85 to 114 seconds until the restart and about 220 seconds for the load, so about 305 to 334 seconds. Ten retries 45 seconds apart last 450 seconds (measured), and about 366 seconds when the first two leave before a probe has noticed the failure (calculated). At 30 seconds they last 300 and about 246 seconds, which is too short. The cost is a wait of up to 45 seconds after the model is back. |
| PA-408 | Amends PA-65. Failures are appended to `$IRL_DATA_DIR/failures.log`, mode `0600`: the time, the operation (the method and the route, without numbers and query) and a code. The failures are requests without an answer, unreadable replies, replies of status 500 and above, and model replies that break before they are complete, unless the person stopped them or the turn had ended. The same failure of an operation is written once in 10 minutes per folder and window. At 64 KB the older half is dropped. A line that cannot be written is lost. A certificate that is not accepted has its own error code, `certificate`, its own state of the client, and the status line "IRL · the lab's certificate was not accepted · retrying". |
| PA-409 | Amends PA-66. A prompt marks its session when OpenCode delivers it to the agent, not when the person sends it. A prompt that waits in OpenCode's own queue (`delivery: "queue"`) is delivered only after the agent's run, so the agent's requests until then stay automatic. The plugin remembers the prompt's message ID. It counts as delivered when a message with this ID is among the messages of the `context` hook, which OpenCode runs before every primary request, or at the event `session.inbox.delivered`, whichever comes first. The hook makes the order certain; the event serves a prompt that a compaction has folded into its summary. Prompts delivered together have one request and one mark. A prompt taken back (`session.inbox.cancelled`) is forgotten. |
| PA-410 | Of the programs, only the service migrates an existing database, when it starts. `irl-setup init` creates a database where there is none, and finishes one that an earlier `init` left without a table. It writes both key files first and the database last, so that the start of the service can finish one that was cut short between two migrations. On an existing database `init`, `create-admin`, `issue-code` and `import-roster`, also with `--dry-run`, refuse any schema but their own, say whether the database is newer or older than the program, and change nothing. `restore`, `verify-backup` and `install-release` take an older schema as before, and do not migrate it. |
| PA-411 | The service does not start when `irl.db` is missing, empty or without a schema, and creates nothing. Every failed start writes `service.start_failed` with the reason to the service's log. The restarts of PA-302 stay as they are: after the third, Windows tries once a minute, which costs a line in the log and lets the service come up by itself once the database is back. The watchdog treats it as a service that does not answer. `install-release` refuses such a database before it changes the installed release. `init` refuses while an `irl.db-wal` with content lies in the folder without its `irl.db`, because SQLite would delete it. |
| PA-412 | `create-admin` with the student ID of an active staff account makes that account an admin, with the audit entry `user.updated` and the loss of devices and codes of OQ-8, and issues a one-time code. It first prints the account's number and name and what changes. There is no question to answer, because the student ID can come from a pipe. Instead `--name` must be the name of the account, apart from case and accents. Otherwise the command changes nothing and prints the name to use. For an account that is already an admin it refuses and names `issue-code`. `issue-code` without `--user` reads the student ID from standard input, and always prints the account's name and role. |
| PA-413 | Migrations run with foreign keys off, so that one can rebuild a table that others reference. Before each commit `PRAGMA foreign_key_check` must find nothing, or that migration is undone. Foreign keys are on again afterwards, also after a failure. |
| PA-414 | Amends PA-309. After 3 restarts that did not bring the model back, the watchdog tries once more each time 2 hours have passed since its last restart, without end. The usual rules decide when, so a load in progress keeps its 15 minutes. Event 301 announces this once. The later attempts are written to the watchdog's log only, two lines each, and the changes between `unloaded`, `loading` and `unreachable` are not logged meanwhile. A restart of Windows is recognised by an uptime that is smaller than at the run before, which setting the clock cannot imitate. It clears every count of the watchdog. The `model_down` alert is not touched: it stays open, with its first time, until a probe finds the model loaded. A shutdown with Fast Startup keeps the uptime, so it does not count as a restart, whereas the Restart command does. |
| PA-415 | Amends PA-308 and replaces PA-311. The watchdog restarts the control service when all of this holds: neither of its two listeners returned a single reply, an error included, for 5 minutes at every run (each run waits 15 seconds for both); one and the same process listened on the health port the whole time; a second look 10 seconds later finds the same; the service has answered this watchdog before; Windows has been up for 10 minutes; and Windows reports status 4 (running) and start type 2 (automatic). The service opens its listeners last, after its migrations, so a service that migrates, refuses to start or is stopped has no listener and is never touched. A run more than 150 seconds after the one before starts the 5 minutes again, and all times are Windows' uptime. The restart is `sc.exe stop`, a wait for the status 1, and `sc.exe start`. Before the stop, the watchdog notes that a start is due, so the next run finishes a restart that was cut short, unless the start type is no longer automatic. After 3 restarts it tries once every 2 hours, and writes event 305 once. The quick attempts come back after a restart of Windows, or when the service answers an hour or more after its last restart. A service that hangs before it listens is not detected, and neither is one whose WinSW process hangs. |
| PA-416 | The watchdog names itself with the header `x-irl-watchdog` when it reads the detailed health check, which it does only once its configuration is accepted and its state file could be written. The service keeps the time in memory and shows it to admins. Information flows only from the watchdog to the service: the watchdog reads nothing new. The System screen warns when the last run, or the start of the service when there was none, is 10 minutes ago or more. Any program on the workstation can send the header, and could so hide a stopped watchdog, but nothing else depends on it. `GET /api/admin/system` carries it as the optional field `watchdog`: an older client ignores it, and a newer client shows no line for an older service. |
| PA-417 | Amends PA-310. Before Basalt is stopped, `schtasks /Query /TN <task> /XML` must find the task, and its settings must not disable it or forbid a start on demand. Otherwise nothing is stopped, event 302 says so, and the attempt counts. `install-release` makes the same check before it stops the service. Every command of the watchdog has a limit of 30 seconds. |
| PA-418 | Amends PA-325, PA-328 and PA-329. The service checks the audit chain at each start and once a day after 3:00 AM, whether or not backups are set up. A broken chain raises an alert of the new kind `audit_chain`, with the events 140 and 141. The backup is written as usual. The alert names the first broken entry and the number of the others. It stays open until a check finds the chain whole. A check that finds a break at an entry that the open alert did not know raises it again, also when the first one was marked read. Breaks that retention takes away raise nothing. Entries deleted directly before an entry that is already known stay silent, because the break is at the same entry. Migration `0011` adds the kind. The clients of the present release read an alert's kind as any text and show the sentence that the service wrote, so they need no change. `verify-backup` answers a readable copy with a broken chain with its usual line, `audit chain BROKEN at entry <n>`, and the exit status 3, while a copy that cannot be used keeps `Backup check failed` and the status 1. `restore` refuses such a copy unless `--allow-broken-chain` is given, and then warns. The entry `database.restored` records the flag as `allowed_broken_chain_at`, only when it was needed. It follows the last entry of the copy, so the entries from there on are a whole chain. The old break is not hidden: the Audit log, the alert and later backups still name it until the entry grows old and is deleted. Entries removed at the end of the log leave no gap, so no check finds them. |
| PA-419 | The signature check of `install-release` ends after 30 seconds and says to use the desktop. The other short commands of `install-release` and `restore` end after 2 minutes, which is more than the watchdog's 30 seconds because the machine may still be scanning a new release: the queries of the service and of folders, the change of the start type and the account, the stop, and the entry in the Event Log. The installation of the watchdog's task and the query of Basalt's keep their 30 seconds. No limit applies to the change of a folder's permissions, which reaches every file in it, to WinSW's installation and to the start of the service, because a virus scanner can hold a new program and Windows limits the start itself. |
| PA-420 | Amends PA-324. Only the nightly run rotates. A backup made by hand deletes nothing, also shortly after midnight, so that morning's backup stays until the next night's run, which applies PA-324's rule to all of them. |
| PA-421 | Amends PA-327. The copy made before an upgrade and `folders.json` are flushed to the disk before they get their final names, and on macOS and Linux the folder is flushed after that. When the release brings a newer schema, `install-release` then runs its migrations on that copy in memory. Nothing more is written to the disk, and no other account can read it. This happens after the service was stopped and before the release is switched. If it fails, the copy is deleted, the database and the installed release are unchanged, and the message names the commands that start the installed release again. A database near 1 GiB does not fit, as for a restore. `install-release` refuses a release whose schema is not that of the setup program itself, before the service is stopped, because only the release's own program holds its migrations. The watchdog also deletes a half-written copy after 30 days. |
| PA-422 | CI also runs every Monday, so `bun audit` finds advisories that appear while nothing is pushed. GitHub reports a failed scheduled run by its normal notification to the person who last changed the schedule. It runs only from the default branch. |
| PA-423 | Amends PA-76. The service checks requests and replies against the shared schemas as before. The client reads every reply and stream event with a tolerant form of the same schema: a value outside a closed list reads as `unknown`, a card or event of an unknown type is dropped, and new fields are ignored. An unknown error code keeps the service's message and status. A phase or state that the client does not know offers no action and is never called free: the status line names the holder, or says `IRL · client and service versions do not match · run irl-update`. The line says the same when a status cannot be read at all, and the screens add a sentence to the same effect. In such a phase or state no card offers the machine, and an offer or a booking in the status does not send a held request. The service's event sends it, and so does the person's own turn, once for each turn. It still pauses when its place in the queue is lost. An account, booking or setting whose role, status, state or kind is unknown is shown and cannot be changed. `unknown` is never stored or sent, and the file saved from `/records` holds the reply as the service sent it. New reply fields are optional, so a newer client works with an older service after a rollback. Each release keeps the replies of its service in `plugin/test/fixtures/replies/`, and a test reads every set with the current client, also with an unknown value in every place. The set `96cb691` is the state before these fixes. The minimum client version is unchanged. |
| PA-424 | Every screen keeps its keys at the bottom at any terminal height, and the rest of its text scrolls. `/calendar` also keeps its title and the days in place. The arrow keys keep the selected row or hour in view, and past the first or last one they scroll the text. Page Up and Page Down scroll it as well. Below 16 rows a screen gives up its blank lines, and `/calendar` its title. An admin list below 24 rows also scrolls its title and header with the rows, and shows the detail of the selected row directly under that row. The first sign-in notice scrolls inside its dialog when it does not fit, so `OK` stays on screen, and it then says that Up and Down scroll. |
| PA-425 | Amends PA-128. The screens for all staff that read from the service, the admin lists and Projects share one reader. Only the newest read counts: an older one that answers later is dropped. Until the first answer a screen says `Loading…`, and `r` reads again. `/queue` has no such key, because it draws the live status. On a screen narrower than 60 columns the counts of `/memory` end at its edge. |
| PA-426 | Amends PA-81 and PA-221. A save over a profile that was changed elsewhere is refused. The editor keeps the text, and the message says who changed the profile and when. The next save replaces that change. If the profile changed once more in between, it is refused again. A second press of Ctrl+S within a second of any refusal is ignored, so that a habitual double save does not replace a change before its message can be read. The same holds for `/profile` and for a person's profile on the People screen. If the newer profile cannot be read, the service's refusal is shown and the next save is refused as well. |
| PA-427 | `/book` reads the calendar, the person's bookings and the projects once when it opens, and asks from that read, so no question waits for another read. A read that takes longer than half a second is said in a toast. A booking or extension that ends because another dialog took its place, because one is still under way, or because the account is not known yet says so in a toast. Escape and `Not now` say nothing, and neither does a change of account. If the person leaves the screen before the first question, none opens. |
| PA-428 | Amends PA-111. A new-device notice waits while any dialog is open, and shows once it has closed. The other cards keep their priority and replace an open dialog, with what was typed in it. The composer and a profile being edited keep their text under a card. |
| PA-429 | Amends PA-76. The signed-out line reads `IRL · not signed in · send a message to sign in`, because a message opens the sign-in dialog, also after Escape. A sign-in that answers after its dialog was closed leaves whatever dialog is open then. |
| PA-430 | Countdowns, `/book` and `/calendar` use the service's clock: the laptop's clock corrected by the difference to `status.now` when a status arrives. A correction of the laptop's clock while the client runs shows only at the next status, because the stream's pings carry no time. |
| PA-431 | Owner decision 2, amends S-27, D-33 and PA-105. A paused agent goes on by itself once the machine has been free, with nobody waiting, for 5 minutes without a break. The service counts them, once for every person, window and folder, and says in the status when they are over (`agents_may_resume`). A client could not count them, because it misses what happens while it sleeps or is disconnected. A turn, a reply still running after one, a place in the queue, an offer, a reserved booking, maintenance and an outage each start the count again, and so does a restart of the service. Every paused request is then sent once, under the rules for any request: the first person's starts a turn, and another person's is refused and stays paused until the next 5 minutes. A booking that starts soon does not stop it, as with any walk-up turn. The 5 minutes are fixed, not a setting. Rejoin works at once as before, and a request that the person cancelled is not sent. `irl run` still ends when its agent would pause. With a service or a client from before this rule, the agent stays paused. |
| PA-432 | Owner decision 3, extends S-12, amends PA-60. The holder of a booked turn gets the same warnings before the booking ends, when the turn really ends then: another person's booking or maintenance follows, or somebody waits. There is none when the holder's own booking follows directly, or when the turn goes on as a walk-up turn (S-16). The warning is judged when it is due, so an extension moves it, and a person who joins the queue in the last 5 minutes brings it at once. Each time of an end is announced once per lead, whatever ends the turn. When several leads are due at once, only the shortest is sent. The new kind `queue` goes out as an event only and not in the status, because a client from before PA-423 cannot read a status with an unknown kind. That client shows no such warning. A later one without the new text says `Other use of the machine starts at <time>.` |
| PA-433 | Owner decision 5, amends PA-33 and PA-47. A booking that nobody started is lost to an outage when the time from its start to its end, without the outages of the service or the model, is shorter than the no-show time, or than the booking if that is shorter. It is then cancelled with the reason `outage` as of its start. It is charged nothing and counts neither as a no-show nor in the booked hours. In every other case the owner had the whole no-show time, and the booking is a no-show as before, also when an outage took a part of it. The owner gets no message. |
| PA-434 | Amends PA-45. While the machine is held, `free_at` follows the holder's own bookings that start at or before that time and continue without a gap, and may then move. For a reserved booking it is still the end of that booking. |
| PA-435 | The startup repair of the rows that a turn's start or end writes in a second transaction also runs in every pass of the scheduler that finds such rows, at the latest at the next heartbeat. It closes an active booking only when no open turn belongs to it, as the end of its turn says. |
| PA-436 | Owner decision 10, amends PA-328. 20 sign-in attempts within 24 hours whose student ID matched no active account also raise `enroll_failures`. Malformed IDs count, because they match nobody either. A wrong or missing one-time code does not count: its student ID matched, people make this mistake in ordinary use, and the limit of 5 attempts per ID soon pauses a run of them, which raises the alert as before. The text names what happened: `Sign-ins were paused after repeated failures, most recently at <time>.`, `<n> sign-in attempts within 24 hours used a student ID that no account has, most recently at <time>.`, or both. The alert stays open until 24 hours after the last pause and after the last attempt that made 20, so a steady rate near 20 a day does not raise it again and again. An open alert, also one marked read, is replaced by a new one when the 20 are reached for the first time, or when a pause of every sign-in joins it. One marked read also comes back after 20 more unmatched attempts within 24 hours, or when sign-ins are still paused 24 hours after it was read. The alert holds counts and times only. |
| PA-437 | Owner decision 11. `PATCH /api/admin/users/:id` takes an optional `student_id`, with the normalisation, the check and the refusals of adding a person, and `i` on the People screen sends it. No reply holds it, and the screen says that the stored one cannot be shown. The devices, bookings, profile and history of the account stay. Unused one-time codes are deleted, because the holder of the wrong ID could have received one. An enrollment is one transaction, so it matches either the old ID or the new one, never a mix. Attempts made with the right ID before the correction still count toward its limit for 15 minutes. The audit entry is `user.student_id_changed` with the number of deleted codes, a separate action so that an older client shows it by its name. The same ID again changes nothing and is recorded as a save without a change. An older service refuses the field with its general message, which the client replaces with a sentence that says so. |
| PA-438 | Amends PA-57. The roster import refuses a file, also with `--dry-run`, when a row's student ID belongs to no active account but its name is that of one, apart from case, accents and the number of spaces. The reason is `name_in_use`, and the report says not to change the name. After a correction (PA-437), a file with the old ID would otherwise create a second account that the holder of the wrong ID could use. A row with the new ID counts as already present. A new person who shares a name with an active account is added on the People screen. An account that was renamed since is not recognised by its old name, so the file is corrected too. |
| PA-439 | A `HEAD` request to the event stream gets the headers of a stream and opens none. It is the only route whose `GET` holds a connection open: the chat route takes `POST` only, and the files of `/install/` end by themselves. |
