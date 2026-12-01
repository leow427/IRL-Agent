import { z } from "zod";

export const Usage = z.object({
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
  total_tokens: z.number().optional(),
  prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).optional(),
});
export type Usage = z.infer<typeof Usage>;

/** Strata's llama.cpp timing fields. */
export const Timings = z.object({
  prompt_n: z.number().optional(),
  prompt_ms: z.number().optional(),
  predicted_n: z.number().optional(),
  predicted_ms: z.number().optional(),
  predicted_per_second: z.number().optional(),
  cache_n: z.number().optional(),
});
export type Timings = z.infer<typeof Timings>;

export const BenchChatMessage = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});
export type BenchChatMessage = z.infer<typeof BenchChatMessage>;

export const BenchChatRequest = z.object({
  model: z.string().min(1),
  messages: z.array(BenchChatMessage).min(1),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean() }).optional(),
  max_tokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
});
export type BenchChatRequest = z.infer<typeof BenchChatRequest>;

export const ChatCompletionChunk = z.object({
  id: z.string().optional(),
  choices: z.array(
    z.object({
      index: z.number(),
      delta: z.object({
        role: z.string().optional(),
        content: z.string().nullable().optional(),
        reasoning_content: z.string().nullable().optional(),
        reasoning: z.string().nullable().optional(),
        tool_calls: z.array(z.unknown()).optional(),
      }),
      finish_reason: z.string().nullable().optional(),
    }),
  ),
  usage: Usage.nullable().optional(),
  timings: Timings.optional(),
});
export type ChatCompletionChunk = z.infer<typeof ChatCompletionChunk>;

export const ChatCompletion = z.object({
  choices: z.array(
    z.object({
      index: z.number(),
      message: z.object({
        role: z.string(),
        content: z.string().nullable(),
        reasoning_content: z.string().nullable().optional(),
        reasoning: z.string().nullable().optional(),
        tool_calls: z.array(z.unknown()).optional(),
      }),
      finish_reason: z.string().nullable(),
    }),
  ),
  usage: Usage.optional(),
  timings: Timings.optional(),
});
export type ChatCompletion = z.infer<typeof ChatCompletion>;
