import { expect, test } from "bun:test";
import { ChatCompletionChunk, ChatCompletionRequest, Usage } from "../src/openai";
import * as Index from "../src/index";

test("parses Strata's final streamed chunk with usage and timings", () => {
  const c = ChatCompletionChunk.parse({ id: "x", object: "chat.completion.chunk", choices: [],
    usage: { prompt_tokens: 30012, completion_tokens: 118, total_tokens: 30130, prompt_tokens_details: { cached_tokens: 0 } },
    timings: { prompt_n: 30012, prompt_ms: 4210.5, predicted_n: 118, predicted_ms: 1503.2, predicted_per_second: 78.5, cache_n: 0 } });
  expect(c.usage?.prompt_tokens).toBe(30012);
  expect(c.timings?.predicted_n).toBe(118);
});
test("accepts reasoning under either field name", () => {
  expect(ChatCompletionChunk.parse({ choices: [{ index: 0, delta: { reasoning_content: "a" } }] }).choices[0]!.delta.reasoning_content).toBe("a");
  expect(ChatCompletionChunk.parse({ choices: [{ index: 0, delta: { reasoning: "b" } }] }).choices[0]!.delta.reasoning).toBe("b");
});
test("rejects a non-numeric token count", () => {
  expect(() => Usage.parse({ prompt_tokens: "12", completion_tokens: 1 })).toThrow();
});
test("request requires at least one message and a model", () => {
  expect(() => ChatCompletionRequest.parse({ model: "m", messages: [] })).toThrow();
  expect(() => ChatCompletionRequest.parse({ model: "", messages: [{ role: "user", content: "x" }] })).toThrow();
});

// Response nullability and optional fields.
test("parses a mid-stream chunk with null finish_reason, content and usage", () => {
  const c = Index.ChatCompletionChunk.parse({ choices: [{ index: 0, delta: { content: null }, finish_reason: null }], usage: null });
  expect(c.choices[0]!.delta.content).toBeNull();
  expect(c.choices[0]!.finish_reason).toBeNull();
  expect(c.usage).toBeNull();
});
test("parses a tool-call completion with null content and no usage", () => {
  const c = Index.ChatCompletion.parse({ choices: [{ index: 0, finish_reason: "tool_calls",
    message: { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "f", arguments: "{}" } }] } }] });
  expect(c.choices[0]!.message.content).toBeNull();
  expect(c.choices[0]!.message.tool_calls).toHaveLength(1);
  expect(c.choices[0]!.finish_reason).toBe("tool_calls");
  expect(c.usage).toBeUndefined();
});
test("rejects a completion choice without finish_reason", () => {
  expect(() => Index.ChatCompletion.parse({ choices: [{ index: 0, message: { role: "assistant", content: "x" } }] })).toThrow();
});
test("Usage requires completion_tokens; total_tokens is optional", () => {
  expect(() => Usage.parse({ prompt_tokens: 1 })).toThrow();
  expect(Usage.parse({ prompt_tokens: 1, completion_tokens: 2 }).total_tokens).toBeUndefined();
});
test("Timings fields are optional", () => {
  expect(Index.Timings.parse({ prompt_n: 1 }).cache_n).toBeUndefined();
});

// Request bounds, roles and unknown keys.
const msg = [{ role: "user", content: "x" }];
test("max_tokens must be a positive integer", () => {
  for (const max_tokens of [0, -1, 1.5]) expect(() => ChatCompletionRequest.parse({ model: "m", messages: msg, max_tokens })).toThrow();
  expect(ChatCompletionRequest.parse({ model: "m", messages: msg, max_tokens: 1 }).max_tokens).toBe(1);
});
test("temperature is bounded to 0..2", () => {
  for (const temperature of [-0.1, 2.1]) expect(() => ChatCompletionRequest.parse({ model: "m", messages: msg, temperature })).toThrow();
  for (const temperature of [0, 2]) expect(ChatCompletionRequest.parse({ model: "m", messages: msg, temperature }).temperature).toBe(temperature);
});
test("rejects the tool role and an empty stream_options", () => {
  expect(() => ChatCompletionRequest.parse({ model: "m", messages: [{ role: "tool", content: "x" }] })).toThrow();
  expect(() => ChatCompletionRequest.parse({ model: "m", messages: msg, stream_options: {} })).toThrow();
});
test("drops unknown request keys", () => {
  const r = Index.ChatCompletionRequest.parse({ model: "m", messages: msg, tools: [{ type: "function" }] });
  expect("tools" in r).toBe(false);
});
