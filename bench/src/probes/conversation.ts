import { randomInt, randomUUID } from "node:crypto";
import { Usage, type BenchChatMessage } from "@irl/shared";
import type { EngineClient } from "../engine/client";

/** mulberry32, the seeded PRNG Task 5 names: uniform floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = ["buffer", "count", "index", "result", "offset", "config", "queue", "token", "handler", "cache", "limit", "value"];
const CALLS = ["parse", "resolve", "update", "fetchItem", "encode", "merge", "schedule", "validate", "flush", "lookup"];

/** One filler turn of code-like lines, at least `minChars` long. */
function fillerTurn(rand: () => number, minChars: number): string {
  const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  const lines: string[] = [];
  let len = 0;
  while (len < minChars) {
    const line = `const ${pick(NAMES)}${Math.floor(rand() * 1000)} = ${pick(CALLS)}(${pick(NAMES)}, ${Math.floor(rand() * 10000)});`;
    lines.push(line);
    len += line.length + 1;
  }
  return lines.join("\n");
}

const TURN_CHARS = 600;
const FINAL_TURN = "Reply with this conversation's code word only.";

/**
 * A deterministic long conversation of exactly `approxChars` characters (or the fixed messages alone, when longer).
 * The nonce comes first, so no cached prefix can match another conversation.
 */
export function buildConversation(opts: { seed: number; nonce: string; codeWord: string; approxChars: number }): BenchChatMessage[] {
  const rand = mulberry32(opts.seed);
  const messages: BenchChatMessage[] = [
    { role: "system", content: `Session ${opts.nonce}. The code word for this conversation is ${opts.codeWord}. When asked, reply with the code word only.` },
  ];
  let chars = messages[0]!.content.length + FINAL_TURN.length;
  while (chars < opts.approxChars) {
    for (const role of ["user", "assistant"] as const) {
      const content = fillerTurn(rand, TURN_CHARS);
      messages.push({ role, content });
      chars += content.length;
    }
  }
  // Trim the last exchange so the size is exact; a coarser step could keep calibration from converging.
  let over = chars - opts.approxChars;
  for (let i = messages.length - 1; over > 0 && i > 0; i--) {
    const m = messages[i]!;
    const cut = Math.min(over, m.content.length - 1);
    m.content = m.content.slice(0, m.content.length - cut);
    over -= cut;
  }
  messages.push({ role: "user", content: FINAL_TURN });
  return messages;
}

export const totalChars = (messages: BenchChatMessage[]) => messages.reduce((n, m) => n + m.content.length, 0);

const CODE_WORDS = ["AMBER", "COBALT", "JADE", "ONYX", "SCARLET", "VIOLET", "IVORY", "SAFFRON"];

/** Random distinct code words in the form WORD-1234; distinct words, so none contains another. */
export function codeWords(count: number): string[] {
  const words = [...CODE_WORDS];
  return Array.from({ length: count }, () => `${words.splice(randomInt(words.length), 1)[0]}-${randomInt(1000, 10000)}`);
}

/** A fresh nonce, so a conversation never shares a cached prefix with an earlier one. */
export const freshNonce = () => randomUUID();

export function withinTolerance(promptTokens: number, targetTokens: number, tolerance: number): boolean {
  return Math.abs(promptTokens - targetTokens) <= tolerance * targetTokens;
}

/** Sends conversations with `max_tokens: 1` and rescales until upstream counts `targetTokens` ± `tolerance`. */
export async function calibrateConversation(
  client: EngineClient,
  opts: { targetTokens: number; tolerance: number; maxRounds: number; seed: number },
): Promise<{ charsPerToken: number; promptTokens: number }> {
  const model = await client.modelId();
  // Below any real ratio (the digit-heavy filler is near 2.65 on Qwen tokenizers), so round 1 undershoots and never exceeds the context.
  let charsPerToken = 2;
  for (let round = 0; round < opts.maxRounds; round++) {
    const messages = buildConversation({ seed: opts.seed, nonce: freshNonce(), codeWord: codeWords(1)[0]!, approxChars: Math.round(opts.targetTokens * charsPerToken) });
    const res = await client.chat({ model, messages, max_tokens: 1, stream: false });
    const raw = (await res.json().catch(() => null)) as { usage?: unknown } | null;
    const usage = Usage.safeParse(raw?.usage);
    if (!usage.success || usage.data.prompt_tokens <= 0) throw new Error("upstream reported no usage.prompt_tokens");
    const promptTokens = usage.data.prompt_tokens;
    if (withinTolerance(promptTokens, opts.targetTokens, opts.tolerance)) return { charsPerToken, promptTokens };
    charsPerToken = totalChars(messages) / promptTokens;
  }
  throw new Error(`calibration did not reach ${opts.targetTokens} ± ${opts.tolerance * 100}% prompt tokens in ${opts.maxRounds} rounds`);
}
