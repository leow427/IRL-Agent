# Latency baseline

- **Date run:** 2026-11-30
- **Engine change:** Measured on Strata v0.2.23 with Qwen3.8-Flash-Next at IQ3_S. Basalt replaced Strata on 2026-12-08 (ARCHITECTURE.md D-55), and Muse Glimmer 1.5 replaced the model on 2026-12-23 (D-49). On 2026-12-24 the workstation runs Basalt 0.11.0, and no baseline has been taken on Basalt yet. These figures therefore do not describe the present engine or model. Later changes are compared against the new baseline once it exists.
- **Procedure:** docs/plans/phase-0-benchmark-and-core-tests.md, Task 8, Step 15b
- **Data:** [`data/latency-baseline.json`](data/latency-baseline.json) (30,000-token target), [`data/latency-baseline-10k.json`](data/latency-baseline-10k.json) (10,000-token target)

This file is a baseline for later optimization work. It is not a pass or fail result, and it gates nothing (section 7.3, D-49). The 10-second target is a reference point only (Task 5). Each run sends one fresh long conversation, so no prompt tokens are served from the conversation cache (`cachedTokens` 0 in every run). The figures therefore measure a full read of the prompt.

At the session close-out (Task 18, 2026-11-30), the owner approved stating this baseline in section 7.3 of ARCHITECTURE.md, in place of the "for scale only" figure taken from Strata's release notes.

## Settings the numbers depend on

| Setting | Value | Source |
|---|---|---|
| Model file | `Qwen3.8-Flash-Next-GSQ-RCO-IQ3_S` (two GGUF shards), Strata ID `qwen3.8-flash-next-iq3_s` | `strata models inspect`; `/v1/models` |
| Context | 262,144 tokens | Engine arguments `--max-context 262144` |
| Conversation cache | 1,536 MiB of RAM for up to 4 parked conversations; no disk tier | Engine startup log |
| K/V cache | `--kv int8`, `--kv-resident 32768`: 32,768 of 262,144 cells per QSA layer in VRAM, the rest in 3.09 GiB of pinned RAM | Engine arguments and startup log |
| Expert cache | `--expert-cache auto`: 11,366 slots, 21.58 GiB of VRAM; the remaining experts read unbuffered from the model files | Engine startup log |
| Prompt chunk | 16,384 tokens (`--prefill auto`) | Engine startup log |
| Drafting | DFlash2 (`qwen3.8-flash-next-dflash2.q4_0-selq4.pack`), `--spec 8`, `--draft-conf 0.5` | Engine startup log |
| `parallel` | 1 | Strata's default; neither the task's command nor its run config sets it |
| How Strata ran | Scheduled task, dedicated standard account, session 0, no other load | Part C |
| NVIDIA driver | 621.40 | `nvidia-smi` |
| PCIe link under load | Gen 3 x16 (Gen 1 when idle) | `nvidia-smi --query-gpu=pcie.link.gen.current,pcie.link.width.current`, sampled every 5 s during Part E |

## 30,000-token target

| Run | Prompt tokens | First token (s) | First answer token (s) | Derived prompt rate (tokens/s) |
|---|---|---|---|---|
| 1 | 30,003 | 6.29 | 6.68 | 4,772 |
| 2 | 30,003 | 6.22 | 6.45 | 4,826 |
| 3 | 30,007 | 6.23 | 6.40 | 4,814 |

- **Worst first token:** 6.29 s
- **10-second reference met:** yes

## 10,000-token target

| Run | Prompt tokens | First token (s) | First answer token (s) | Derived prompt rate (tokens/s) |
|---|---|---|---|---|
| 1 | 10,005 | 3.13 | 3.64 | 3,192 |
| 2 | 10,005 | 3.18 | 3.78 | 3,150 |
| 3 | 10,003 | 3.12 | 3.34 | 3,210 |

- **Worst first token:** 3.18 s
- **10-second reference met:** yes

The derived prompt rate is the prompt tokens divided by the time to first token. It is labelled as derived because it is computed from the client's timing, not reported by the engine. The engine's own figures for the long marker conversations in Part E are lower than the derived rates at 30,000 tokens, and this measurement does not explain the gap. The first was 33,217 tokens read in 8,354 ms (3,976 tokens per second). A second one, read after the engine restarted, was 33,213 tokens in 8,252 ms (4,025 tokens per second).

## Generation rate

| Source | Decode rate (tokens/s) |
|---|---|
| The owner's own measurement (section 7.3) | About 100 to 120 |
| `bench usage`, V-03, short replies of 87 to 94 tokens with drafting | 186.3 (plain), 217.0 (streamed with `include_usage`), 228.0 (streamed without it) |
| `bench usage`, V-02, first request after the engine started | 44.2 (plain), 98.4 and 209.5 (streamed) |
| `strata monitor` and the engine log during V-04 and V-15 | 65 to 164 |

The short replies in V-03 benefit from drafting and are not comparable with long agent replies. The owner's figure remains the reference for generation.

## Observations for tuning

- **The PCIe link ran at Gen 3 x16 under full load.** The RTX 5090 supports Gen 5, but the owner reports that the workstation's motherboard is an older model limited to Gen 3, so this is the platform's ceiling, not a fault. Expert data and K/V held in RAM cross this link, so the link speed may limit prompt reading. Only a motherboard replacement would raise it.
- **The conversation cache's capacity is small for long conversations.** One parked conversation of 33,313 tokens took 827,903,272 bytes, about 25 KB per token, so the 1,536 MiB budget holds roughly 64,000 tokens of parked conversation in all. The engine log states that the cache exists "so an agent's next turn reuses its prompt". Two things were not measured:
  - whether a conversation larger than the budget is still reused on its next turn;
  - whether such a conversation is read again in full, which at the rates above would take about 21 to 25 s for 100,000 tokens.

  The disk tier, which would hold such conversations, is inactive for privacy (section 7.1). This is the first thing to measure in the latency work, together with the effect of the client's helper requests and of `--conversation-cache-min-tokens`.
- **System memory is tight.** `strata monitor` showed 56.7 of 64 GB in use with the model loaded. The engine's memory guard reported 58.7 GiB available before loading.
- **The time to first token on a repeated conversation was not measured,** because each run used a fresh conversation. The conversation cache (1,536 MiB, four conversations) is what serves an agent's next turn, and its effect should be measured when the latency work starts.
