import { expect, test } from "bun:test";
import { ChatCompletionRequest } from "@irl/shared";
import { buildUpstreamBody } from "../../src/gateway/sanitize";

const opts = { upstreamModel: "fake-upstream", maxOutputTokens: 4096, requestStreamUsage: false };
const req = (extra: Record<string, unknown> = {}) => ChatCompletionRequest.parse({ messages: [{ role: "user", content: "hi" }], ...extra });

// Review Focus 3: Strata reads -1, 0 and absent as no cap.
test.each([undefined, -1, 0])("max_tokens %p becomes the cap", (v) => {
  expect(buildUpstreamBody(req({ max_tokens: v }), opts).max_tokens).toBe(opts.maxOutputTokens);
});

test("max_completion_tokens is folded into max_tokens and removed", () => {
  for (const v of [-1, 0]) {
    const b = buildUpstreamBody(req({ max_completion_tokens: v }), opts);
    expect(b.max_tokens).toBe(opts.maxOutputTokens);
    expect("max_completion_tokens" in b).toBe(false);
  }
  expect(buildUpstreamBody(req({ max_completion_tokens: 100 }), opts).max_tokens).toBe(100);
  expect(buildUpstreamBody(req({ max_completion_tokens: 99_999 }), opts).max_tokens).toBe(opts.maxOutputTokens);
  // Both given: the smaller positive value, never a no-cap value.
  expect(buildUpstreamBody(req({ max_tokens: 0, max_completion_tokens: 50 }), opts).max_tokens).toBe(50);
  expect(buildUpstreamBody(req({ max_tokens: 70, max_completion_tokens: 50 }), opts).max_tokens).toBe(50);
});

test("a value above the cap is lowered and a value below is kept", () => {
  expect(buildUpstreamBody(req({ max_tokens: 5000 }), opts).max_tokens).toBe(4096);
  expect(buildUpstreamBody(req({ max_tokens: 4096 }), opts).max_tokens).toBe(4096);
  expect(buildUpstreamBody(req({ max_tokens: 1 }), opts).max_tokens).toBe(1);
});

test("the model is always the configured upstream model", () => {
  expect(buildUpstreamBody(req({ model: "something-else" }), opts).model).toBe("fake-upstream");
  expect(buildUpstreamBody(req(), opts).model).toBe("fake-upstream");
});

test("only parsed fields are copied", () => {
  const b = buildUpstreamBody(req({ temperature: 0.3, foo: 1, n: 4 }), opts);
  expect(b).toEqual({ model: "fake-upstream", messages: [{ role: "user", content: "hi" }], temperature: 0.3, max_tokens: 4096, stream: true });
});

test("the engine always receives a streamed request, whatever the client asked for", () => {
  for (const stream of [undefined, false, true]) expect(buildUpstreamBody(req({ stream }), opts).stream).toBe(true);
});

test("request_stream_usage adds include_usage to every request, since every upstream request streams", () => {
  const on = { ...opts, requestStreamUsage: true };
  for (const stream of [undefined, false, true]) expect(buildUpstreamBody(req({ stream }), on).stream_options).toEqual({ include_usage: true });
  expect(buildUpstreamBody(req({ stream: true, stream_options: { include_usage: false } }), on).stream_options).toEqual({ include_usage: true });
  expect("stream_options" in buildUpstreamBody(req({ stream: true }), opts)).toBe(false);
});
