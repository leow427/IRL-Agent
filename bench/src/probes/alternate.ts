import type { Clock } from "../measure/clock";
import { deriveRates, measureChatStream } from "../measure/stream";
import type { EngineClient } from "../engine/client";
import { buildConversation, calibrateConversation, codeWords, freshNonce } from "./conversation";

export interface AlternateStep {
  conversation: "A" | "B";
  kind: "first" | "same" | "switch";
  promptTokens: number;
  cachedTokens: number | null;
  ttftS: number | null;
  correct: boolean | null;
}

export interface AlternateResult {
  targetTokens: number;
  steps: AlternateStep[];
  medianSameS: number | null;
  medianSwitchS: number | null;
  addedDelayS: number | null;
  allCorrect: boolean;
}

const TOLERANCE = 0.02;
const CALIBRATION_ROUNDS = 4;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

const ttftsOf = (steps: AlternateStep[], kind: AlternateStep["kind"]) => steps.flatMap((s) => (s.kind === kind && s.ttftS !== null ? [s.ttftS] : []));

export function summarizeAlternate(steps: AlternateStep[], targetTokens: number): AlternateResult {
  const medianSameS = median(ttftsOf(steps, "same"));
  const medianSwitchS = median(ttftsOf(steps, "switch"));
  return {
    targetTokens,
    steps,
    medianSameS,
    medianSwitchS,
    addedDelayS: medianSameS === null || medianSwitchS === null ? null : medianSwitchS - medianSameS,
    allCorrect: steps.length > 0 && steps.every((s) => s.correct === true),
  };
}

/**
 * V-18: alternates two long conversations (A first, A same, B first, B same, then `switches` rounds of switch and
 * same) and checks that every answer carries its own conversation's code word. Conversations stay in memory.
 */
export async function probeAlternate(
  client: EngineClient,
  clock: Clock,
  opts: { targetTokens: number; switches: number; seed: number; maxTokens: number },
): Promise<AlternateResult> {
  const { charsPerToken } = await calibrateConversation(client, { targetTokens: opts.targetTokens, tolerance: TOLERANCE, maxRounds: CALIBRATION_ROUNDS, seed: opts.seed });
  const model = await client.modelId();
  const approxChars = Math.round(opts.targetTokens * charsPerToken);
  const [wordA, wordB] = codeWords(2) as [string, string];
  const convs = {
    A: { word: wordA, other: wordB, history: buildConversation({ seed: opts.seed, nonce: freshNonce(), codeWord: wordA, approxChars }) },
    B: { word: wordB, other: wordA, history: buildConversation({ seed: opts.seed + 1, nonce: freshNonce(), codeWord: wordB, approxChars }) },
  };

  const plan: [AlternateStep["conversation"], AlternateStep["kind"]][] = [["A", "first"], ["A", "same"], ["B", "first"], ["B", "same"]];
  let current: "A" | "B" = "B";
  for (let i = 0; i < opts.switches; i++) {
    current = current === "A" ? "B" : "A";
    plan.push([current, "switch"], [current, "same"]);
  }

  const steps: AlternateStep[] = [];
  for (const [k, [name, kind]] of plan.entries()) {
    const conv = convs[name];
    conv.history.push({ role: "user", content: `Step ${k + 1}. Reply with this conversation's code word only.` });
    const dispatchedAt = clock.now();
    const res = await client.chat({ model, messages: conv.history, max_tokens: opts.maxTokens, stream: true, stream_options: { include_usage: true } });
    if (!res.body) throw new Error("upstream sent no body for a streamed reply");
    const m = await measureChatStream(res.body, clock, dispatchedAt, { collectAnswer: true });
    if (!m.usage) throw new Error("upstream sent no usage on a streamed reply with include_usage");
    const answer = m.answer ?? "";
    conv.history.push({ role: "assistant", content: answer });
    steps.push({
      conversation: name,
      kind,
      promptTokens: m.usage.prompt_tokens,
      cachedTokens: deriveRates(m.usage, m.timings).cachedTokens,
      ttftS: m.ttftMs === null ? null : m.ttftMs / 1000,
      correct: answer === "" ? null : answer.includes(conv.word) && !answer.includes(conv.other),
    });
  }
  return summarizeAlternate(steps, opts.targetTokens);
}
