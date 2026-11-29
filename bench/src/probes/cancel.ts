import type { ChatCompletionRequest } from "@irl/shared";
import type { Clock } from "../measure/clock";
import type { StrataClient } from "../strata/client";

export interface CancelProbeResult {
  stream: boolean;
  activeDuring: number;
  stoppedAfterS: number | null;
  limitS: number;
  pass: boolean;
}

const PROMPT = "Write the whole numbers from 1 to 5000, separated by spaces.";

/**
 * V-04: sends a long request, waits `abortAfterMs`, records the active count, aborts, then polls the active
 * count every `pollMs` until it reads 0 or `limitS` passes.
 */
export async function probeCancel(
  client: StrataClient,
  clock: Clock,
  opts: { stream: boolean; abortAfterMs: number; limitS: number; pollMs: number; sleep: (ms: number) => Promise<void> },
): Promise<CancelProbeResult> {
  const req: ChatCompletionRequest = { model: await client.modelId(), messages: [{ role: "user", content: PROMPT }], max_tokens: 8192, stream: opts.stream };
  const ac = new AbortController();
  let failure: unknown = null;
  // Drain the reply so the server keeps generating as it would for a real reader; errors after the abort are expected.
  void client
    .chat(req, ac.signal)
    .then((res) => res.body?.pipeTo(new WritableStream()))
    .catch((e) => {
      if (!ac.signal.aborted) failure = e;
    });

  try {
    await opts.sleep(opts.abortAfterMs);
    if (failure) throw failure;
    const activeDuring = await client.activeRequests();
    ac.abort();
    const abortedAt = clock.now();
    const limitMs = opts.limitS * 1000;

    let stoppedAfterS: number | null = null;
    for (;;) {
      // Each read is bounded by the time left (at least one poll interval), so a silent endpoint cannot stall the probe.
      const budgetMs = Math.max(limitMs - (clock.now() - abortedAt), opts.pollMs);
      const active = await client.activeRequests(AbortSignal.timeout(budgetMs)).catch((e) => {
        if (e instanceof DOMException && e.name === "TimeoutError") return null;
        throw e;
      });
      // Judged when the reading arrives, not when it was asked for.
      const elapsedMs = clock.now() - abortedAt;
      if (active === 0) {
        stoppedAfterS = elapsedMs / 1000;
        break;
      }
      if (active === null || elapsedMs >= limitMs) break;
      await opts.sleep(opts.pollMs);
    }
    const pass = activeDuring >= 1 && stoppedAfterS !== null && stoppedAfterS <= opts.limitS;
    return { stream: opts.stream, activeDuring, stoppedAfterS, limitS: opts.limitS, pass };
  } finally {
    // Also on a failed read, so upstream never keeps generating for the probe.
    ac.abort();
  }
}
