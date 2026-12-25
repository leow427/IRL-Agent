# Demos

Results of coding tasks given to IRL Agent, run on the lab's own model. Each folder holds what the agent was given, what it produced, and how the result was checked.

| Demo | Task | Result | Date |
|---|---|---|---|
| [Motor timing bug](motor-timing-bug/README.md) | Find a CPU timing bug planted in stepper motor firmware | Found and fixed in two runs, one of them without a description of the symptoms | 2026-12-25 |

## Adding a demo

Each demo has its own folder with a `README.md`, and a row in the table above. The `README.md` records:

- **The task:** the exact prompt and the files the agent started with.
- **The setup:** the date, the model, the engine version and the client version.
- **The result:** the files as the agent left them, without later corrections by hand.
- **The conversation:** the full transcript of each run, in `conversation.md` or a file with a similar name.
- **The check:** how the result was tested, and what was not tested.
- **The number of runs:** including the runs that failed.

This repository is public. Before a demo is committed, its files, screenshots and transcript are checked for home folder paths, names, email addresses, network addresses and keys.
