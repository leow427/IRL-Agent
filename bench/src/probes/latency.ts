import type { Clock } from "../measure/clock";
import { deriveRates, measureChatStream } from "../measure/stream";
import type { EngineClient } from "../engine/client";
import { buildConversation, calibrateConversation, codeWords, freshNonce, withinTolerance } from "./conversation";

export interface LatencyRun {
  promptTokens: number;
  cachedTokens: number | null;
  ttftS: number | null;
  firstAnswerS: number | null;
  valid: boolean;
}

export interface LatencyResult {
  targetTokens: number;
  limitS: number;
  runs: LatencyRun[];
  worstTtftS: number | null;
  pass: boolean;
}

/** Strata's boundary allowance for cached tokens on a cold prompt (docs/BENCHMARK_PROTOCOL.md). */
export const CACHED_ALLOWANCE = 8;
const MAX_TOKENS = 4096;
const CALIBRATION_ROUNDS = 4;

const seconds = (ms: number | null) => (ms === null ? null : ms / 1000);

/** `pass`: every run valid and its first token within `limitS`, a target to optimize towards (Assumption P0-04). */
export function judgeLatency(runs: LatencyRun[], opts: { targetTokens: number; limitS: number }): LatencyResult {
  const ttfts = runs.flatMap((r) => (r.ttftS === null ? [] : [r.ttftS]));
  return {
    targetTokens: opts.targetTokens,
    limitS: opts.limitS,
    runs,
    worstTtftS: ttfts.length ? Math.max(...ttfts) : null,
    pass: runs.length > 0 && runs.every((r) => r.valid && r.ttftS !== null && r.ttftS <= opts.limitS),
  };
}

/** Calibrates, then sends `runs` cold conversations of `targetTokens` and measures their first token and first answer. */
export async function probeLatency(
  client: EngineClient,
  clock: Clock,
  opts: { targetTokens: number; runs: number; limitS: number; tolerance: number; seed: number },
): Promise<LatencyResult> {
  const { charsPerToken } = await calibrateConversation(client, { targetTokens: opts.targetTokens, tolerance: opts.tolerance, maxRounds: CALIBRATION_ROUNDS, seed: opts.seed });
  const model = await client.modelId();
  const runs: LatencyRun[] = [];
  for (let i = 0; i < opts.runs; i++) {
    const messages = buildConversation({ seed: opts.seed, nonce: freshNonce(), codeWord: codeWords(1)[0]!, approxChars: Math.round(opts.targetTokens * charsPerToken) });
    const dispatchedAt = clock.now();
    const res = await client.chat({ model, messages, max_tokens: MAX_TOKENS, stream: true, stream_options: { include_usage: true } });
    if (!res.body) throw new Error("upstream sent no body for a streamed reply");
    const m = await measureChatStream(res.body, clock, dispatchedAt);
    if (!m.usage) throw new Error("upstream sent no usage on a streamed reply with include_usage");
    const { cachedTokens } = deriveRates(m.usage, m.timings);
    const promptTokens = m.usage.prompt_tokens;
    runs.push({
      promptTokens,
      cachedTokens,
      ttftS: seconds(m.ttftMs),
      firstAnswerS: seconds(m.firstAnswerMs),
      valid: withinTolerance(promptTokens, opts.targetTokens, opts.tolerance) && (cachedTokens === null || cachedTokens <= CACHED_ALLOWANCE),
    });
  }
  return judgeLatency(runs, opts);
}
