import { expect, test } from "bun:test";
import { createSseMeter, MAX_SSE_LINE_BYTES, meterJsonBody } from "../../src/gateway/meter";

const enc = (s: string) => new TextEncoder().encode(s);

test("reads usage from any data event and the first token time from the first non-empty delta", () => {
  const m = createSseMeter();
  m.push(enc(": keep-alive\n\n"), 10);
  m.push(enc('data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n'), 15);
  m.push(enc('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'), 20);
  m.push(enc('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n'), 30);
  expect(m.result()).toEqual({ firstTokenAt: 20, promptTokens: 12, completionTokens: 3 });
});

test("handles events split across chunks, CRLF line endings and split UTF-8", () => {
  const m = createSseMeter();
  const bytes = enc('data: {"choices":[{"delta":{"content":"é"}}]}\r\n\r\ndata: {"usage":{"prompt_tokens":7,"completion_tokens":2}}\r\n\r\n');
  // "é" is two bytes; cut between them, and between "\r" and "\n".
  const cut = bytes.indexOf(0xc3) + 1;
  const cr = bytes.indexOf(0x0d) + 1;
  m.push(bytes.slice(0, 5), 1);
  m.push(bytes.slice(5, cut), 2);
  m.push(bytes.slice(cut, cr), 3);
  m.push(bytes.slice(cr, bytes.length - 3), 4);
  m.push(bytes.slice(bytes.length - 3), 5);
  // The first event ends at the "\n" in the fourth chunk.
  expect(m.result()).toEqual({ firstTokenAt: 4, promptTokens: 7, completionTokens: 2 });
});

test("no usage anywhere gives null counts", () => {
  const m = createSseMeter();
  m.push(enc('data: {"choices":[{"delta":{"content":"x"}}]}\n\ndata: not json\n\ndata: [DONE]\n\n'), 4);
  expect(m.result()).toEqual({ firstTokenAt: 4, promptTokens: null, completionTokens: null });
  expect(createSseMeter().result()).toEqual({ firstTokenAt: null, promptTokens: null, completionTokens: null });
});

test("counts that are not non-negative integers are ignored", () => {
  const m = createSseMeter();
  m.push(enc('data: {"usage":{"prompt_tokens":-1,"completion_tokens":"3"}}\n\n'), 1);
  expect(m.result()).toEqual({ firstTokenAt: null, promptTokens: null, completionTokens: null });
});

test("an over-long line is dropped without unbounded buffering", () => {
  const m = createSseMeter();
  const big = new Uint8Array(MAX_SSE_LINE_BYTES).fill(0x61);
  m.push(enc('data: {"usage":{"prompt_tokens":99,"completion_tokens":99},"x":"'), 1);
  m.push(big, 2);
  m.push(big, 3);
  m.push(enc('"}\n\ndata: {"usage":{"prompt_tokens":5,"completion_tokens":6}}\n\n'), 4);
  expect(m.result()).toEqual({ firstTokenAt: null, promptTokens: 5, completionTokens: 6 });
  // An over-long line is not read even when nothing follows it to overwrite its counts.
  const n = createSseMeter();
  n.push(enc('data: {"usage":{"prompt_tokens":5,"completion_tokens":6}}\n\n'), 1);
  n.push(enc('data: {"usage":{"prompt_tokens":99,"completion_tokens":99},"x":"'), 2);
  n.push(big, 3);
  n.push(enc('"}\ndata: {"choices":[{"delta":{"content":"a"}}]}\n\n'), 4);
  expect(n.result()).toEqual({ firstTokenAt: 4, promptTokens: 5, completionTokens: 6 });
});

test("an over-long line fails a plain reply, which would miss its text, and not a streamed one", () => {
  for (const [onEvent, failed] of [[() => {}, true], [undefined, false]] as const) {
    for (const pieces of [["x".repeat(MAX_SSE_LINE_BYTES + 1), "\n"], ["x".repeat(MAX_SSE_LINE_BYTES + 1) + "\n"]]) {
      const m = createSseMeter(onEvent);
      for (const p of [...pieces, "data: [DONE]\n\n"]) m.push(enc(p), 1);
      expect([m.failed(), m.complete()]).toEqual([failed, true]);
    }
  }
});

test("tool_calls and reasoning_content deltas count as the first token", () => {
  const reasoning = createSseMeter();
  reasoning.push(enc('data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n'), 8);
  expect(reasoning.result().firstTokenAt).toBe(8);
  const tools = createSseMeter();
  tools.push(enc('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{"}}]}}]}\n\n'), 9);
  expect(tools.result().firstTokenAt).toBe(9);
  const empty = createSseMeter();
  empty.push(enc('data: {"choices":[{"delta":{"tool_calls":[],"reasoning_content":""}}]}\n\n'), 9);
  expect(empty.result().firstTokenAt).toBeNull();
});

test("meterJsonBody reads usage from a plain reply", () => {
  expect(meterJsonBody({ usage: { prompt_tokens: 65, completion_tokens: 87 }, timings: {} })).toEqual({ promptTokens: 65, completionTokens: 87 });
  for (const b of [null, "x", {}, { usage: null }, { usage: { prompt_tokens: 1.5 } }]) {
    expect(meterJsonBody(b)).toEqual({ promptTokens: null, completionTokens: null });
  }
});

test("events that are not objects are ignored and never throw", () => {
  const m = createSseMeter();
  m.push(enc('data: null\n\ndata: 5\n\ndata: "x"\n\ndata: {"choices":[null,{"delta":null}]}\n\ndata: {"usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n'), 1);
  expect(m.result()).toEqual({ firstTokenAt: null, promptTokens: 2, completionTokens: 1 });
});

test("each parsed event object is handed to the optional callback", () => {
  const seen: unknown[] = [];
  const m = createSseMeter((e) => seen.push(e));
  m.push(enc(': keep-alive\n\ndata: {"a":1}\n\ndata: null\n\ndata: [DONE]\n\ndata: {"b"'), 1);
  m.push(enc(":2}\n\n"), 2);
  expect(seen).toEqual([{ a: 1 }, { b: 2 }]);
});

test("failed() reports an in-stream error event, an event: error line or an error: line, keeping no message", () => {
  const ok = createSseMeter();
  ok.push(enc('data: {"choices":[{"delta":{"content":"x"}}]}\n\ndata: {"error":null}\n\ndata: [DONE]\n\n'), 1);
  expect(ok.failed()).toBe(false);
  for (const s of ['data: {"error":{"type":"engine_error","message":"m"}}\n\n', "event: error\ndata: {}\n\n", "error: overloaded\n\n", 'data: {"error":"busy"}\n\n']) {
    const m = createSseMeter();
    m.push(enc(s), 1);
    expect(m.failed()).toBe(true);
  }
});

test("complete() needs a finish reason or [DONE], also on a last line without a newline", () => {
  const complete = (...chunks: string[]) => {
    const m = createSseMeter();
    for (const c of chunks) m.push(enc(c), 1);
    m.end(2);
    return m.complete();
  };
  const content = 'data: {"choices":[{"delta":{"content":"[DONE]"},"finish_reason":null}]}\n\n';
  const finish = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}';
  for (const end of ["data: [DONE]\n\n", "data: [DONE]\r\n\r\n", "data:[DONE]\n", "data: [DONE]", "data: [DONE] ", `${finish}\n\n`, finish]) expect([end, complete(content, end)]).toEqual([end, true]);
  expect(complete(content, "data: [DO", "NE]")).toBe(true);
  for (const end of ["", ": keep-alive\n\n", "data: [DON", 'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n', 'data: {"choices":[{"delta":{},"finish_reason":""}]}\n\n', finish.slice(0, -4)])
    expect([end, complete(content, end)]).toEqual([end, false]);
});

test("end() reads the counts of a last line without a newline, once", () => {
  const seen: unknown[] = [];
  const m = createSseMeter((e) => seen.push(e));
  m.push(enc('data: {"usage":{"prompt_tokens":7,"completion_tokens":2}}'), 1);
  m.end(2);
  m.end(3);
  expect(m.result()).toMatchObject({ promptTokens: 7, completionTokens: 2 });
  expect(seen).toHaveLength(1);
});
