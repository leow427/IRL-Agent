import { expect, test } from "bun:test";
import { ChatCompletionRequest, hasRemoteImage } from "../src/index";

const user = (content: unknown) => ({ role: "user", content });

test("unknown top-level and message fields are stripped", () => {
  const r = ChatCompletionRequest.parse({ messages: [{ ...user("hi"), foo: 1 }], foo: 1, n: 3, logprobs: true });
  expect(r).toEqual({ messages: [{ role: "user", content: "hi" }] });
});

test("the allowlisted fields are kept", () => {
  const full = {
    model: "anything",
    messages: [
      { role: "system", content: "s" },
      { role: "developer", content: "d" },
      user([{ type: "text", text: "t" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA", detail: "low" } }]),
      { role: "assistant", content: null, reasoning_content: "r", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
      { role: "tool", content: "out", tool_call_id: "c1", name: "f" },
    ],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: -1,
    max_completion_tokens: 0,
    temperature: 0.5,
    top_p: 0.9,
    presence_penalty: 0.1,
    frequency_penalty: 0.2,
    seed: 7,
    stop: ["a", "b"],
    tools: [{ type: "function", function: { name: "f", description: "x", parameters: { type: "object" } } }],
    tool_choice: { type: "function", function: { name: "f" } },
    parallel_tool_calls: false,
    response_format: { type: "json_schema", json_schema: { name: "s" } },
    reasoning_effort: "low",
  };
  expect(ChatCompletionRequest.parse(full) as unknown).toEqual(full);
});

test("messages must not be empty, and unknown roles and content part types are refused", () => {
  expect(ChatCompletionRequest.safeParse({ messages: [] }).success).toBe(false);
  expect(ChatCompletionRequest.safeParse({ messages: [{ role: "function", content: "x" }] }).success).toBe(false);
  expect(ChatCompletionRequest.safeParse({ messages: [user([{ type: "input_audio", input_audio: {} }])] }).success).toBe(false);
});

test("hasRemoteImage flags https and http links and allows data URLs", () => {
  const img = (url: string) => ChatCompletionRequest.parse({ messages: [user("a"), user([{ type: "text", text: "b" }, { type: "image_url", image_url: { url } }])] });
  expect(hasRemoteImage(img("https://example.com/a.png"))).toBe(true);
  expect(hasRemoteImage(img("http://example.com/a.png"))).toBe(true);
  expect(hasRemoteImage(img("file:///etc/passwd"))).toBe(true);
  expect(hasRemoteImage(img("data:image/png;base64,AAAA"))).toBe(false);
  expect(hasRemoteImage(ChatCompletionRequest.parse({ messages: [user("text only")] }))).toBe(false);
});
