import { Timings, Usage, type ChatCompletionRequest } from "@irl/shared";
import { systemClock } from "../measure/clock";
import { deriveRates, measureChatStream } from "../measure/stream";
import type { StrataClient } from "../strata/client";

export type FieldPresence = { usage: boolean; timings: boolean; promptTokens: number | null; completionTokens: number | null; decodeTps: number | null };

export interface UsageProbeResult {
  plain: FieldPresence;
  streamIncludeUsage: FieldPresence;
  streamNoOption: FieldPresence;
  reasoningField: "reasoning_content" | "reasoning" | null;
}

const PROMPT = "Count from 1 to 20, separated by spaces.";

function presence(usage: Usage | null, timings: Timings | null): FieldPresence {
  return {
    usage: usage !== null,
    timings: timings !== null,
    promptTokens: usage?.prompt_tokens ?? null,
    completionTokens: usage?.completion_tokens ?? null,
    decodeTps: deriveRates(usage, timings).decodeTps,
  };
}

/** V-03: are token counts and timings present on a plain reply, a stream with `include_usage`, and a stream without it? */
export async function probeUsage(client: StrataClient): Promise<UsageProbeResult> {
  const base: ChatCompletionRequest = { model: await client.modelId(), messages: [{ role: "user", content: PROMPT }], max_tokens: 256 };

  // Parsed field by field, so that one malformed field does not hide the others.
  const plainRes = await client.chat({ ...base, stream: false });
  const raw = (await plainRes.json().catch(() => {
    throw new Error("upstream sent a non-JSON plain chat reply");
  })) as Record<string, unknown> | null;
  const usage = Usage.safeParse(raw?.usage);
  const timings = Timings.safeParse(raw?.timings);
  const message = (raw?.choices as { message?: Record<string, unknown> }[] | undefined)?.[0]?.message;
  const has = (k: string) => typeof message?.[k] === "string" && message[k] !== "";
  const reasoningField = has("reasoning_content") ? "reasoning_content" : has("reasoning") ? "reasoning" : null;

  const streamed = async (req: ChatCompletionRequest): Promise<FieldPresence> => {
    const res = await client.chat(req);
    if (!res.body) return presence(null, null);
    const m = await measureChatStream(res.body, systemClock, systemClock.now());
    return presence(m.usage, m.timings);
  };

  return {
    plain: presence(usage.success ? usage.data : null, timings.success ? timings.data : null),
    streamIncludeUsage: await streamed({ ...base, stream: true, stream_options: { include_usage: true } }),
    streamNoOption: await streamed({ ...base, stream: true }),
    reasoningField,
  };
}
