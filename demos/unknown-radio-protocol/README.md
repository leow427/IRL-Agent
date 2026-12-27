# Reading an unknown wireless sensor

A wireless weather sensor without documentation. The agent received recordings of its radio signal, worked out the protocol from the data, and wrote a decoder for the computer and firmware that reads the sensor live on an Arduino Uno.

![A raw recording and what was found in it](signal.png)

*Top: one of the recordings as the agent received it. Below: the same recording with the fields that it identified.*

| Run | Date | First version | Follow-up | Result |
|---|---|---|---|---|
| 1 | 2026-12-27 | 10 min 12 s | 6 min 18 s | Reads every sensor of this model after the follow-up |
| 2 | 2026-12-27 | 10 min 6 s | 4 min 48 s | Reads every sensor of this model after the follow-up |

Conversations: [run 1](run-1/conversation.md), [run 2](run-2/conversation.md). All runs used Muse Glimmer 1.5 (30B) on Basalt 0.11.0 and the lab's RTX 5090, with IRL Agent 0.7.1 on OpenCode 2.5.1. Each run was a new session with the same prompt and start files.

## The task

[The prompt](prompt.txt) comes with [28 recordings](start/captures/) from a simulated receiver and [the values that the sensor's display showed](start/notes.csv). There is noise before and after every message, and some repeats are damaged. The agent had to find out how the bits are encoded, what each field means, and how the sensor protects its messages against errors, and to prove it with the data. The protocol was invented for this demo, so it cannot be found on the internet or in training data.

## What the agent did in run 1

1. It counted the lengths of the pulses and found the two that stand for 0 and 1, the start signal and the number of bits.
2. It compared the bits with the display values and found the temperature, the humidity, the channel and the battery bit.
3. The last 8 bits were a checksum of an unknown kind. It ruled out simple sums, then treated the problem as a system of equations over single bits. This proved that the checksum is linear and gave its generator polynomial.
4. It wrote the firmware so that it checks every bit as it arrives and never stores a whole recording, which would not fit into the memory of the Uno.

## The follow-up

In both runs, the first version worked with the two sensors in the recordings and with no other. The agent had taken a part of the sensor's identification number for a fixed marker, and rejected every message that did not contain it. The prompt had said that other sensors would be tested. [A second prompt](run-1/follow-up-prompt.txt) reported that a second sensor of the same model prints nothing.

## The check

[The check](check/grade.mjs) uses 90 recordings that the agent never saw: [60 with new sensors, damage and noise](check/hidden/), and [30 with the known sensors](check/hidden-same/). An independent decoder confirmed that they can be read.

| Recordings | First version, both runs | After the follow-up, both runs |
|---|---|---|
| 30 from the two sensors in the task | 30 correct | 30 correct |
| 40 from other sensors of the same model | **0 correct**, nothing printed | 40 correct |
| 10 with only damaged messages, must print nothing | 10 correct | 10 correct |
| 10 with only noise, must print nothing | 10 correct | 10 correct |
| Wrong readings | 0 | 0 |

The results are the same for the program on the computer and the firmware on the simulated Uno, which was tested with every recording in real time.

## Limits

- The recordings are simulated, with noise and timing errors in the size of a cheap receiver. The method is the same for a real sensor, but a real recording may contain other kinds of interference.
