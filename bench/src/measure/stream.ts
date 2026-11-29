import { ChatCompletionChunk, type Timings, type Usage } from "@irl/shared";
import type { Clock } from "./clock";
import { parseSse } from "./sse";

export interface StreamMeasurement {
  ttftMs: number | null;
  firstAnswerMs: number | null;
  totalMs: number;
  maxGapMs: number | null;
  usage: Usage | null;
  timings: Timings | null;
  finishReason: string | null;
  completed: boolean;
  answer?: string;
}

const nonEmpty = (s: string | null | undefined) => typeof s === "string" && s !== "";

/**
 * Measures a streamed chat reply per Strata's BENCHMARK_PROTOCOL: TTFT is the first nonempty reasoning,
 * answer or tool-call delta; first answer is the first nonempty content or tool-call delta; the max gap is
 * the longest wait between two such deltas. Never throws: a broken or truncated stream gives `completed: false`.
 */
export async function measureChatStream(
  body: ReadableStream<Uint8Array>,
  clock: Clock,
  dispatchedAtMs: number,
  opts: { collectAnswer?: boolean } = {},
): Promise<StreamMeasurement> {
  let ttftMs: number | null = null;
  let firstAnswerMs: number | null = null;
  let maxGapMs: number | null = null;
  let lastTokenAt: number | null = null;
  let usage: Usage | null = null;
  let timings: Timings | null = null;
  let finishReason: string | null = null;
  let completed = false;
  let answer = "";
  try {
    for await (const { data } of parseSse(body)) {
      const at = clock.now() - dispatchedAtMs;
      if (data === "[DONE]") {
        completed = true;
        break;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(data);
      } catch {
        continue;
      }
      const parsed = ChatCompletionChunk.safeParse(raw);
      if (!parsed.success) continue;
      const chunk = parsed.data;
      if (chunk.usage) usage = chunk.usage;
      if (chunk.timings) timings = chunk.timings;
      for (const c of chunk.choices) {
        if (c.finish_reason) finishReason = c.finish_reason;
        const d = c.delta;
        const isAnswer = nonEmpty(d.content) || (d.tool_calls?.length ?? 0) > 0;
        if (!isAnswer && !nonEmpty(d.reasoning_content) && !nonEmpty(d.reasoning)) continue;
        ttftMs ??= at;
        if (isAnswer) firstAnswerMs ??= at;
        if (lastTokenAt !== null) maxGapMs = Math.max(maxGapMs ?? 0, at - lastTokenAt);
        lastTokenAt = at;
        if (opts.collectAnswer) answer += d.content ?? "";
      }
    }
  } catch {
    // A reset or aborted stream is a measurement result (completed: false), not an error.
  }
  const m: StreamMeasurement = { ttftMs, firstAnswerMs, totalMs: clock.now() - dispatchedAtMs, maxGapMs, usage, timings, finishReason, completed };
  if (opts.collectAnswer) m.answer = answer;
  return m;
}

function rate(n: number | undefined, ms: number | undefined): number | null {
  return n && ms ? n / (ms / 1000) : null;
}

export function deriveRates(usage: Usage | null, timings: Timings | null): { promptTps: number | null; decodeTps: number | null; cachedTokens: number | null } {
  return {
    promptTps: rate(timings?.prompt_n, timings?.prompt_ms),
    decodeTps: rate(timings?.predicted_n, timings?.predicted_ms),
    cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? timings?.cache_n ?? null,
  };
}
