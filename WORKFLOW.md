# Workflow

How work on this project is built and reviewed. An orchestrator runs one task at a time. It starts a new worker to build the task and a fresh reviewer to check it before anything is committed.

## Orchestrator

One chat with the owner. It writes no code and makes no commits itself.

Each phase gets its own orchestrator. It runs the code tasks of one phase's
plan and no others. When the last of them is committed, it reports and stops.
It does not start the next phase.

1. Take the next task from the plan, in order. Run one task at a time.
2. Note the base commit, then start a new worker for the task (model opus,
   effort medium, the ponytail skill at level full). Give it this file, the
   project guide (README.md and ARCHITECTURE.md), the task and any spec it
   names. Every task gets a new worker.
3. When the worker says the task is built and its tests pass, start a fresh
   reviewer (model opus, effort xhigh, the ponytail skill at level full). Give it
   this file, the task, the reviewer brief and the base commit. Don't give it
   the worker's summary.
4. After every review round, tell the owner in a sentence or two what each
   Blocker and Should fix is, then send them all to the worker to fix:
   - After round 1: if every finding was small (wording, a missing test, a
     one-line fix), the worker fixes and tests it and the review stops.
     Otherwise run round 2.
   - After round 2: run round 3 only if it found real issues.
   - After round 3: if a Blocker remains, ask the owner before the worker
     commits.
   - Each round gets a new reviewer. If the worker thinks a finding is wrong,
     ask the owner instead of skipping it.
5. When the review is done, tell the worker to finish and commit.
6. Report to the owner: the commit, the review rounds, anything outside the
   task, and anything left for the owner. Then start the next task, or stop
   if that was the last task of the phase.
7. The last task of a phase brings ARCHITECTURE.md up to date with the code. It
   carries over every entry of the plan's Gaps list, or names it for the owner.

## Worker

1. Load the ponytail skill at level full. Read the project guide, your task,
   and any spec it names.
2. Build it test-first: watch each test fail, then pass.
3. Tell the orchestrator when the task is ready for review. Fix every finding
   it sends back and rerun the affected tests. If you think a finding is
   wrong, say so instead of skipping it.
4. When the orchestrator says the review is done, run the full suite once,
   read the whole diff, check `git status` for stray files and private data,
   then make one commit and push. Fix any CI failure you caused.
5. Report to the orchestrator: the commit, anything outside the task, and
   anything left for the owner.

**Rules:**
- Git: one commit, at the end. No stash, checkout, reset, clean or rebase.
  Stay inside the task. A branch reaches `main` through a pull request, merged
  only when every CI check has passed. After a push, `main` is merged into the
  branch, and nothing pushed is rewritten.
- If the task and the spec disagree, or the code doesn't match the task, stop
  and ask the owner. Never edit a spec; propose changes in your report.
- Never delete, skip or weaken a test. Tests stay offline and deterministic
  (fake network and clock, isolated storage).
- While working, run only the affected tests; run the full suite once before
  pushing.
- No new dependencies. Keep existing permission prompts and fallback paths.
- Never log user content, and write nothing to disk the spec doesn't name.
- No attribution lines in commits or PRs.

## Reviewer

Never edit a file or touch git state. Never trim a review to save usage.

- **Scope:** the diff since the base commit, plus new files.
- **Check, in order:**
  1. Correctness: bugs, crashes, concurrency, cancellation, timeouts.
  2. Privacy: no user content in logs or on disk, nothing sent where the
     spec doesn't allow.
  3. The spec's exact values and copy.
  4. Every part of the task.
  5. Tests, including mutation tests in a scratch copy: break the code and
     confirm a test fails.
  6. Project/build file registration.
  7. No stray files, private paths, credentials or attribution lines.
- **Try to break it:** boundary inputs, empty and null cases, concurrency,
  error paths, behaviour the tests don't cover. Flag dead code, duplicated
  logic and needless work.
- **Run** only the affected tests. Kill processes by PID, never with a broad
  `pkill`.
- **Report** only Blocker and Should fix findings, ranked, each with
  file:line, what's wrong, a failure scenario and a fix. No nits. If nothing
  needs fixing, say so.
