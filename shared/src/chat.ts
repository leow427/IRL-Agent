import { z } from "zod";

/** The chat completion fields the gateway accepts (PA-13). z.object drops unknown keys; unknown part types are refused. */
export const ContentPart = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image_url"), image_url: z.object({ url: z.string(), detail: z.enum(["auto", "low", "high"]).optional() }) }),
]);
export type ContentPart = z.infer<typeof ContentPart>;

const ToolCall = z.object({ id: z.string(), type: z.literal("function"), function: z.object({ name: z.string(), arguments: z.string() }) });

export const ChatMessage = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.array(ContentPart)]).nullable().optional(),
  name: z.string().optional(),
  tool_calls: z.array(ToolCall).optional(),
  tool_call_id: z.string().optional(),
  reasoning_content: z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

const FunctionTool = z.object({
  type: z.literal("function"),
  function: z.object({ name: z.string(), description: z.string().optional(), parameters: z.record(z.string(), z.unknown()).optional() }),
});

export const ChatCompletionRequest = z.object({
  model: z.string().optional(),
  messages: z.array(ChatMessage).min(1),
  stream: z.boolean().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  // Any integer: the gateway turns values the engine reads as "no cap" into the configured cap.
  max_tokens: z.number().int().optional(),
  max_completion_tokens: z.number().int().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  presence_penalty: z.number().optional(),
  frequency_penalty: z.number().optional(),
  seed: z.number().int().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
  tools: z.array(FunctionTool).optional(),
  tool_choice: z.union([z.enum(["none", "auto", "required"]), z.object({ type: z.literal("function"), function: z.object({ name: z.string() }) })]).optional(),
  parallel_tool_calls: z.boolean().optional(),
  response_format: z
    .union([z.object({ type: z.enum(["text", "json_object"]) }), z.object({ type: z.literal("json_schema"), json_schema: z.record(z.string(), z.unknown()) })])
    .optional(),
  reasoning_effort: z.enum(["none", "low", "medium", "high"]).optional(),
});
export type ChatCompletionRequest = z.infer<typeof ChatCompletionRequest>;

/** Section 7.2: images must be inline. Any link that is not a data URL is remote. */
export const hasRemoteImage = (req: ChatCompletionRequest): boolean =>
  req.messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url" && !p.image_url.url.startsWith("data:")));
