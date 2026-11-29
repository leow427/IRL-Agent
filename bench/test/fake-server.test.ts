import { afterEach, expect, test } from "bun:test";
import { ChatCompletion, ChatCompletionChunk } from "@irl/shared";
import { approxPromptTokens, startFakeModelServer, type FakeServer, type FakeServerOptions, type IncomingChatRequest } from "../src/fake/server";

let server: FakeServer | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
});

async function start(opts: FakeServerOptions): Promise<FakeServer> {
  server = await startFakeModelServer(opts);
  return server;
}

function body(extra: Partial<IncomingChatRequest> = {}): IncomingChatRequest {
  return { model: "anything", messages: [{ role: "user", content: "Count from 1 to 3." }], ...extra };
}

function post(s: FakeServer, b: unknown, init: { key?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.key !== undefined) headers.authorization = `Bearer ${init.key}`;
  return fetch(`${s.url}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify(b), signal: init.signal });
}

/** Every `data:` payload of a complete SSE body, in order. */
async function dataLines(res: Response): Promise<string[]> {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => l.slice("data: ".length));
}

function chunks(lines: string[]): ChatCompletionChunk[] {
  return lines.filter((l) => l !== "[DONE]").map((l) => ChatCompletionChunk.parse(JSON.parse(l)));
}

async function waitFor(cond: () => boolean | Promise<boolean>, deadlineMs = 2000, pollMs = 20): Promise<void> {
  const end = performance.now() + deadlineMs;
  while (!(await cond())) {
    if (performance.now() > end) throw new Error("condition not met before the deadline");
    await Bun.sleep(pollMs);
  }
}

async function telemetryActive(s: FakeServer): Promise<number> {
  const res = await fetch(`${s.url}/v1/telemetry`);
  const json = (await res.json()) as { work: { active: number } };
  return json.work.active;
}

test("plain reply carries content, usage and timings", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "1 2 3" }) });
  const b = body();
  const res = await post(s, b);
  expect(res.status).toBe(200);
  const json = ChatCompletion.parse(await res.json());
  expect(json.choices[0]!.message.content).toBe("1 2 3");
  expect(json.choices[0]!.finish_reason).toBe("stop");
  expect(json.usage!.prompt_tokens).toBe(approxPromptTokens(b));
  expect(json.usage!.completion_tokens).toBeGreaterThan(0);
  expect(typeof json.timings!.predicted_n).toBe("number");
  expect(s.requestCount()).toBe(1);
  expect(s.requests()[0]!.messages).toEqual(b.messages);
});

test("approxPromptTokens is the ceiling of string content characters over 4", () => {
  expect(approxPromptTokens(body({ messages: [{ role: "system", content: "abcde" }, { role: "user", content: "fgh" }, { role: "user", content: [{ type: "text", text: "ignored" }] }] }))).toBe(2);
  expect(approxPromptTokens(body({ messages: [] }))).toBe(0);
});

test("promptTokens and cachedTokens set usage and timings", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "ok", promptTokens: 30000, cachedTokens: 1000, chunkCount: 2 }) });
  const json = ChatCompletion.parse(await (await post(s, body())).json());
  expect(json.usage!.prompt_tokens).toBe(30000);
  expect(json.usage!.prompt_tokens_details?.cached_tokens).toBe(1000);
  expect(json.timings!.prompt_n).toBe(29000);
  expect(json.timings!.cache_n).toBe(1000);
  expect(json.timings!.predicted_n).toBe(2);
});

test("streamed reply: reasoning before content, usage last when include_usage is set", async () => {
  const s = await start({ script: () => ({ kind: "text", reasoning: "think", content: "hello world", chunkCount: 4 }) });
  const res = await post(s, body({ stream: true, stream_options: { include_usage: true } }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const lines = await dataLines(res);
  const cs = chunks(lines);
  const deltas = cs.flatMap((c) => c.choices.map((ch) => ch.delta));
  expect(deltas.map((d) => d.reasoning_content ?? "").join("")).toBe("think");
  expect(deltas.map((d) => d.content ?? "").join("")).toBe("hello world");
  const firstReasoning = deltas.findIndex((d) => (d.reasoning_content ?? "") !== "");
  const firstContent = deltas.findIndex((d) => (d.content ?? "") !== "");
  expect(firstReasoning).toBeGreaterThanOrEqual(0);
  expect(firstReasoning).toBeLessThan(firstContent);
  expect(lines.at(-1)).toBe("[DONE]");
  const last = cs.at(-1)!;
  expect(last.choices).toEqual([]);
  expect(last.usage!.completion_tokens).toBeGreaterThan(0);
  expect(last.timings!.predicted_n).toBe(8);
  expect(cs.flatMap((c) => c.choices).some((ch) => ch.finish_reason === "stop")).toBe(true);
});

test("streamed reply omits usage without include_usage unless usageWithoutIncludeOption", async () => {
  const script = () => ({ kind: "text" as const, content: "abc" });
  let s = await start({ script });
  let cs = chunks(await dataLines(await post(s, body({ stream: true }))));
  expect(cs.some((c) => c.usage != null)).toBe(false);
  expect(cs.at(-1)!.timings).toBeDefined();
  await s.stop();

  s = await start({ script, usageWithoutIncludeOption: true });
  cs = chunks(await dataLines(await post(s, body({ stream: true }))));
  expect(cs.at(-1)!.usage!.completion_tokens).toBeGreaterThan(0);
});

test("tool call streams name and arguments and ends with finish_reason tool_calls", async () => {
  const args = JSON.stringify({ path: "README.md" });
  const s = await start({ script: () => ({ kind: "toolCall", name: "read", arguments: args }) });
  const cs = chunks(await dataLines(await post(s, body({ stream: true, tools: [{ function: { name: "read", parameters: {} } }] }))));
  type Call = { index: number; id?: string; type?: string; function?: { name?: string; arguments?: string } };
  const calls = cs.flatMap((c) => c.choices.flatMap((ch) => (ch.delta.tool_calls ?? []) as Call[]));
  expect(calls.map((c) => c.function?.name ?? "").join("")).toBe("read");
  expect(calls.map((c) => c.function?.arguments ?? "").join("")).toBe(args);
  expect(calls[0]!.id).toBeString();
  expect(calls[0]!.type).toBe("function");
  const finishes = cs.flatMap((c) => c.choices.map((ch) => ch.finish_reason)).filter((f) => f != null);
  expect(finishes).toEqual(["tool_calls"]);

  const plain = ChatCompletion.parse(await (await post(s, body())).json());
  expect(plain.choices[0]!.finish_reason).toBe("tool_calls");
  const call = plain.choices[0]!.message.tool_calls![0] as Call;
  expect(call.function).toEqual({ name: "read", arguments: args });
});

test("error reply returns the scripted status and body unchanged", async () => {
  const errBody = { error: { code: "machine_busy", message: "m" } };
  const s = await start({ script: () => ({ kind: "error", status: 429, body: errBody }) });
  const res = await post(s, body({ stream: true }));
  expect(res.status).toBe(429);
  expect(await res.json()).toEqual(errBody);
  expect(s.active()).toBe(0);
});

test("a string error body is sent as raw text", async () => {
  const s = await start({ script: () => ({ kind: "error", status: 503, body: "Loading model" }) });
  const res = await post(s, body());
  expect(res.status).toBe(503);
  expect(await res.text()).toBe("Loading model");
});

test("the script receives the request and its zero-based index", async () => {
  const seen: [string, number][] = [];
  const s = await start({
    script: (req, index) => {
      seen.push([req.model, index]);
      return { kind: "text", content: "x" };
    },
  });
  await (await post(s, body({ model: "m1" }))).text();
  await (await post(s, body({ model: "m2" }))).text();
  expect(seen).toEqual([["m1", 0], ["m2", 1]]);
  expect(s.requestCount()).toBe(2);
});

test("rejects a request without the configured bearer key with 401", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x" }), apiKey: "k1" });
  expect((await post(s, body())).status).toBe(401);
  expect((await post(s, body(), { key: "wrong" })).status).toBe(401);
  expect((await fetch(`${s.url}/v1/models`)).status).toBe(401);
  expect(s.requestCount()).toBe(0);
  expect((await post(s, body(), { key: "k1" })).status).toBe(200);
  expect(s.requestCount()).toBe(1);
});

test("a malformed request gets 400 and is not counted", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x" }) });
  const bad = await fetch(`${s.url}/v1/chat/completions`, { method: "POST", body: "{not json" });
  expect(bad.status).toBe(400);
  expect((await post(s, { messages: [] })).status).toBe(400);
  expect(s.requestCount()).toBe(0);
});

test("models, telemetry, health and unknown paths", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x" }) });
  expect(await (await fetch(`${s.url}/v1/models`)).json()).toEqual({ object: "list", data: [{ id: "fake-model", object: "model" }] });
  expect(await (await fetch(`${s.url}/v1/telemetry`)).json()).toEqual({ work: { active: 0 } });
  expect(await (await fetch(`${s.url}/health`)).json()).toEqual({ status: "ok" });
  expect((await fetch(`${s.url}/v1/other`)).status).toBe(404);
  expect(s.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
});

test("client abort stops emission and clears active", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x".repeat(4000), chunkCount: 1000, chunkDelayMs: 2 }) });
  const ac = new AbortController();
  const res = await post(s, body({ stream: true }), { signal: ac.signal });
  const reader = res.body!.getReader();
  for (let i = 0; i < 3; i++) await reader.read();
  expect(s.active()).toBe(1);
  ac.abort();
  await waitFor(() => s.active() === 0 && s.abortedCount() === 1);
  expect(s.chunksSentAfterAbort()).toBeLessThanOrEqual(1);
});

test("client abort of a non-streamed request clears active", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x".repeat(4000), chunkCount: 1000, chunkDelayMs: 2 }) });
  const ac = new AbortController();
  const pending = post(s, body(), { signal: ac.signal }).catch(() => null);
  await waitFor(() => s.active() === 1);
  ac.abort();
  await pending;
  await waitFor(() => s.active() === 0 && s.abortedCount() === 1);
});

test("telemetry reports one active request during a stall", async () => {
  const s = await start({ script: () => ({ kind: "stall", chunksBeforeStall: 1 }) });
  const ac = new AbortController();
  const res = await post(s, body({ stream: true }), { signal: ac.signal });
  await res.body!.getReader().read();
  expect(await telemetryActive(s)).toBe(1);
  ac.abort();
  await waitFor(async () => (await telemetryActive(s)) === 0);
  expect(s.abortedCount()).toBe(1);
});

test("simulateNoCancel keeps active at 1 after the client aborts", async () => {
  const s = await start({
    script: () => ({ kind: "text", content: "x".repeat(4000), chunkCount: 1000, chunkDelayMs: 2 }),
    simulateNoCancel: true,
  });
  const ac = new AbortController();
  const res = await post(s, body({ stream: true }), { signal: ac.signal });
  await res.body!.getReader().read();
  ac.abort();
  await waitFor(() => s.abortedCount() === 1);
  await waitFor(() => s.chunksSentAfterAbort() >= 10);
  expect(s.active()).toBe(1);
  expect(await telemetryActive(s)).toBe(1);
});

test("stop ends an in-flight stall", async () => {
  const s = await start({ script: () => ({ kind: "stall", chunksBeforeStall: 0 }) });
  // Bun sends the response headers with the first chunk, so the fetch stays pending until stop() closes it.
  const pending = post(s, body({ stream: true })).then(
    (res) => res.text(),
    () => null,
  );
  await waitFor(() => s.active() === 1);
  await s.stop();
  expect(s.active()).toBe(0);
  await pending;
});

test("streamed body is framed as data events separated by blank lines, ending with [DONE]", async () => {
  const s = await start({ script: () => ({ kind: "text", reasoning: "r", content: "hello world" }) });
  const raw = await (await post(s, body({ stream: true, stream_options: { include_usage: true } }))).text();
  expect(raw).toMatch(/^(data: [^\n]+\n\n)+$/);
  expect(raw.endsWith("data: [DONE]\n\n")).toBe(true);
});

test("timings follow elapsed time", async () => {
  let delay = 20;
  const s = await start({ script: () => ({ kind: "text", content: "abc", chunkCount: 3, chunkDelayMs: delay }) });
  const fast = ChatCompletion.parse(await (await post(s, body())).json()).timings!;
  expect(fast.prompt_ms!).toBeGreaterThanOrEqual(15);
  expect(fast.predicted_ms!).toBeGreaterThanOrEqual(30);
  delay = 60;
  const slow = ChatCompletion.parse(await (await post(s, body())).json()).timings!;
  expect(slow.prompt_ms!).toBeGreaterThan(fast.prompt_ms!);
  expect(slow.predicted_ms!).toBeGreaterThan(fast.predicted_ms!);
});

test("approxPromptTokens rounds up", () => {
  expect(approxPromptTokens(body({ messages: [{ role: "user", content: "123456789" }] }))).toBe(3);
});

test("finishReason length is returned in plain and streamed replies", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "abc", finishReason: "length" }) });
  const plain = ChatCompletion.parse(await (await post(s, body())).json());
  expect(plain.choices[0]!.finish_reason).toBe("length");
  const cs = chunks(await dataLines(await post(s, body({ stream: true }))));
  expect(cs.flatMap((c) => c.choices.map((ch) => ch.finish_reason)).filter((f) => f != null)).toEqual(["length"]);
});

test("stop ends an in-flight text reply even with simulateNoCancel", async () => {
  const s = await start({
    script: () => ({ kind: "text", content: "x".repeat(4000), chunkCount: 1000, chunkDelayMs: 2 }),
    simulateNoCancel: true,
  });
  const res = await post(s, body({ stream: true }));
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (let i = 0; i < 3; i++) text += decoder.decode((await reader.read()).value ?? new Uint8Array());
  const rest = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += decoder.decode(value);
      }
    } catch {
      // stop() closed the connection.
    }
  })();
  const t0 = performance.now();
  await s.stop();
  expect(performance.now() - t0).toBeLessThan(1000);
  expect(s.active()).toBe(0);
  await rest;
  expect(text).not.toContain("[DONE]");
});

test("keepRequests false counts requests but keeps none", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x" }), keepRequests: false });
  for (let i = 0; i < 3; i++) await (await post(s, body())).text();
  expect(s.requestCount()).toBe(3);
  expect(s.requests()).toEqual([]);
});

test("requests are kept by default", async () => {
  const s = await start({ script: () => ({ kind: "text", content: "x" }) });
  await (await post(s, body({ model: "a" }))).text();
  await (await post(s, body({ model: "b" }))).text();
  expect(s.requests().map((r) => r.model)).toEqual(["a", "b"]);
});
