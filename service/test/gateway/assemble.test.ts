import { expect, test } from "bun:test";
import { createCompletionAssembler } from "../../src/gateway/assemble";

const head = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1764600000, model: "strata-model" };

test("assembles content, reasoning, tool calls split across chunks, finish_reason and usage", () => {
  const a = createCompletionAssembler();
  const events = [
    { ...head, choices: [{ index: 0, delta: { role: "assistant", content: "" } }] },
    { ...head, choices: [{ index: 0, delta: { reasoning_content: "Think" } }] },
    { ...head, choices: [{ index: 0, delta: { reasoning_content: "ing." } }] },
    { ...head, choices: [{ index: 0, delta: { content: "Hel" } }] },
    { ...head, choices: [{ index: 0, delta: { content: "lo" } }] },
    { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "read", arguments: "" } }] } }] },
    { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"p":' } }] } }] },
    { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "list", arguments: "{}" } }] } }] },
    { ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] },
    { ...head, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    { ...head, choices: [], usage: { prompt_tokens: 12, completion_tokens: 30, total_tokens: 42 } },
  ];
  for (const e of events) a.push(e);
  expect(a.result()).toEqual({
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1764600000,
    model: "strata-model",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: "Hello",
          reasoning_content: "Thinking.",
          tool_calls: [
            { id: "call_a", type: "function", function: { name: "read", arguments: '{"p":"x"}' } },
            { id: "call_b", type: "function", function: { name: "list", arguments: "{}" } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 12, completion_tokens: 30, total_tokens: 42 },
  });
});

test("a plain text reply has no reasoning_content, tool_calls or usage keys", () => {
  const a = createCompletionAssembler();
  a.push({ ...head, choices: [{ index: 0, delta: { content: "hi" } }] });
  a.push({ ...head, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  expect(a.result()).toEqual({
    id: "chatcmpl-1",
    object: "chat.completion",
    created: 1764600000,
    model: "strata-model",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hi" } }],
  });
});

test("malformed chunks are skipped without throwing", () => {
  const a = createCompletionAssembler();
  for (const e of [{ choices: "x" }, { choices: [null, { delta: null }, { index: 0, delta: { content: 5, tool_calls: [null] } }] }]) a.push(e);
  expect(a.result().choices).toEqual([{ index: 0, finish_reason: null, message: { role: "assistant", content: "" } }]);
});

test("a tool call cut off by the output cap is dropped, as Strata's own plain collector does", () => {
  const a = createCompletionAssembler();
  a.push({ ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "read", arguments: "{}" } }] } }] });
  a.push({ ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_b", type: "function", function: { name: "write", arguments: '{"text":"unfinis' } }] } }] });
  a.push({ ...head, choices: [{ index: 0, delta: {}, finish_reason: "length" }] });
  // Content is null when calls remain and no text arrived.
  expect(a.result().choices[0]!.message).toEqual({ role: "assistant", content: null, tool_calls: [{ id: "call_a", type: "function", function: { name: "read", arguments: "{}" } }] });
});

test("with finish_reason tool_calls every call is kept, and empty content stays empty when no call remains", () => {
  const a = createCompletionAssembler();
  a.push({ ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c", type: "function", function: { name: "f", arguments: "{bad" } }] } }] });
  a.push({ ...head, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
  expect(a.result().choices[0]!.message.tool_calls).toEqual([{ id: "c", type: "function", function: { name: "f", arguments: "{bad" } }]);
  const b = createCompletionAssembler();
  b.push({ ...head, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "f", arguments: "{" } }] } }] });
  b.push({ ...head, choices: [{ index: 0, delta: {}, finish_reason: "length" }] });
  expect(b.result().choices[0]!.message).toEqual({ role: "assistant", content: "" });
});
