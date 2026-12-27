import { afterEach, beforeEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { MAX_SSE_LINE_BYTES } from "../../src/gateway/meter";
import { createEngineClient } from "../../src/gateway/upstream";
import { disableUser } from "../../src/identity/users";
import type { TurnEvent } from "../../src/scheduler/types";
import { assembledCompletion, sseCompletion, startFakeEngine, type FakeBehaviour } from "../support/fake-engine";
import { call, createTestContext, seedDevice, seedUser, TEST_ENGINE_KEY } from "../support/harness";
import { until } from "../support/wait";

let t: ReturnType<typeof createTestContext>;
let fakes: Array<() => void> = [];
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => {
  for (const stop of fakes) stop();
  fakes = [];
  t.cleanup();
});

async function useFake(b: FakeBehaviour) {
  const fake = await startFakeEngine(b);
  fakes.push(fake.stop);
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
  return fake;
}

const enc = (s: string) => new TextEncoder().encode(s);

/** What a streamed client gets last when the engine failed its reply. */
const CUT_OFF = '\n\ndata: {"error":{"code":"model_unavailable","message":"The model is not available right now."}}\n\n';
/** The rest of a reply reads as that event, and then ends as a whole one does. */
async function expectToldCutOff(next: ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>, reader: ReadableStreamDefaultReader<Uint8Array>) {
  expect(new TextDecoder().decode((await next).value)).toBe(CUT_OFF);
  expect((await reader.read()).done).toBe(true);
}

/** An in-memory engine whose reply body the test writes chunk by chunk; aborting the request errors the body. */
function controlledEngine(opts: { contentType?: string; status?: number } = {}) {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let dispatched = 0;
  let lastSignal: AbortSignal | undefined;
  t.ctx.engine = {
    chat: async (_body, signal) => {
      dispatched++;
      lastSignal = signal;
      const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
      signal.addEventListener("abort", () => ctrl.error(signal.reason), { once: true });
      return new Response(body, { status: opts.status ?? 200, headers: { "content-type": opts.contentType ?? "text/event-stream", "x-engine": "1" } });
    },
  };
  return {
    send: (s: string) => ctrl.enqueue(enc(s)),
    end: () => ctrl.close(),
    fail: () => ctrl.error(new Error("connection reset")),
    dispatched: () => dispatched,
    aborted: () => lastSignal?.aborted ?? false,
  };
}

function people() {
  const alice = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const bob = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  return { alice, aliceKey: seedDevice(t.ctx, alice.id).key, bob, bobKey: seedDevice(t.ctx, bob.id).key };
}

const minimalChat = { model: "whatever", messages: [{ role: "user", content: "hello" }] };
const streamChat = { ...minimalChat, stream: true };
const chat = (key: string, body: unknown = minimalChat, signal?: AbortSignal, headers?: Record<string, string>) =>
  call(t.app, "POST", "/v1/chat/completions", { key, body, signal, headers });

interface Row {
  user_id: number;
  turn_id: number | null;
  started_at: number;
  duration_ms: number;
  ttft_ms: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  stream: number;
  outcome: string;
  error_code: string | null;
  http_status: number;
  client_version: string | null;
  project_id: number | null;
  busy_ms: number | null;
}
const rows = () => t.ctx.db.all<Row>("SELECT * FROM requests ORDER BY id");

const slotFree = async () => {
  expect(t.ctx.upstreamSlot.waiting()).toBe(0);
  const ac = new AbortController();
  const p = t.ctx.upstreamSlot.acquire(ac.signal, 0);
  // A held slot would leave this waiting.
  expect(t.ctx.upstreamSlot.waiting()).toBe(0);
  (await p)();
};

test("streams bytes through unchanged and in order, with only two response headers", async () => {
  const events = [": keep-alive\n\n", 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n', "data: [DONE]\n\n"];
  await useFake({ kind: "sse", events, delayMs: 5 });
  const { alice, aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  expect(res.status).toBe(200);
  expect([...res.headers].sort()).toEqual([
    ["cache-control", "no-cache"],
    ["content-type", "text/event-stream"],
  ]);
  const reader = res.body!.getReader();
  const got: string[] = [];
  const dec = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got.push(dec.decode(value, { stream: true }));
  }
  expect(got.join("")).toBe(events.join(""));
  await until(() => rows().length === 1);
  expect(rows()[0]).toMatchObject({
    user_id: alice.id,
    turn_id: t.ctx.turns.current()!.id,
    stream: 1,
    outcome: "ok",
    error_code: null,
    http_status: 200,
    prompt_tokens: 12,
    completion_tokens: 3,
  });
});

test("records counts, and time to first token from the upstream dispatch, not from arrival", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const start = t.clock.now();
  // The slot is held elsewhere for a second before the request reaches the engine.
  const hold = await t.ctx.upstreamSlot.acquire(new AbortController().signal, 0);
  const p = chat(aliceKey, streamChat);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  t.clock.advance(1000);
  hold();
  const res = await p;
  const reader = res.body!.getReader();
  t.clock.advance(100);
  up.send(": keep-alive\n\n");
  await reader.read();
  t.clock.advance(150);
  up.send('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  await reader.read();
  t.clock.advance(50);
  up.send('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\ndata: [DONE]\n\n');
  await reader.read();
  up.end();
  expect((await reader.read()).done).toBe(true);
  expect(rows()).toEqual([
    expect.objectContaining({ started_at: start, duration_ms: 1300, ttft_ms: 250, prompt_tokens: 12, completion_tokens: 3, outcome: "ok", http_status: 200 }),
  ]);
  expect(t.ctx.db.get("SELECT request_count, prompt_tokens, completion_tokens, busy_ms FROM daily_totals")).toEqual({
    request_count: 1,
    prompt_tokens: 12,
    completion_tokens: 3,
    // Machine time only: the second spent waiting for the slot is not busy time.
    busy_ms: 300,
  });
});

test("busy_ms counts machine time from dispatch, never the wait for the slot", async () => {
  // A streams for 60 s while B waits; B then runs for 5 s; C waits and leaves.
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const bodies: Array<ReadableStreamDefaultController<Uint8Array>> = [];
  t.ctx.engine = {
    chat: async (_b, signal) => {
      const body = new ReadableStream<Uint8Array>({ start: (c) => void bodies.push((ctrl = c)) });
      signal.addEventListener("abort", () => ctrl.error(signal.reason), { once: true });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  };
  const { aliceKey } = people();
  const a = await chat(aliceKey, streamChat);
  const pb = chat(aliceKey, streamChat);
  const leaver = new AbortController();
  const pc = chat(aliceKey, streamChat, leaver.signal);
  await until(() => t.ctx.upstreamSlot.waiting() === 2);
  t.clock.advance(30_000);
  leaver.abort();
  expect((await pc).status).toBe(499);
  t.clock.advance(30_000);
  bodies[0]!.enqueue(enc("data: [DONE]\n\n"));
  bodies[0]!.close();
  await a.text();
  const b = await pb;
  t.clock.advance(5_000);
  bodies[1]!.enqueue(enc("data: [DONE]\n\n"));
  bodies[1]!.close();
  await b.text();
  expect(rows().map((r) => [r.outcome, r.duration_ms])).toEqual([
    ["cancelled", 30_000],
    ["ok", 60_000],
    ["ok", 65_000],
  ]);
  expect(t.ctx.db.get("SELECT request_count, busy_ms FROM daily_totals")).toEqual({ request_count: 3, busy_ms: 65_000 });
});

test("a client disconnect aborts the upstream request", async () => {
  const fake = await useFake({ kind: "sse", events: ['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'], hold: true });
  const { aliceKey } = people();
  const ac = new AbortController();
  const res = await chat(aliceKey, streamChat, ac.signal);
  const reader = res.body!.getReader();
  await reader.read();
  const turnId = t.ctx.turns.current()!.id;
  ac.abort();
  await until(() => fake.aborted() === 1);
  await until(() => rows().length === 1);
  expect(rows()[0]).toMatchObject({ outcome: "cancelled", error_code: "client_disconnected", http_status: 200, turn_id: turnId });
  expect(t.ctx.turns.inflight(turnId)).toBe(0);
  await slotFree();
});

test("a client that cancels the reply stream aborts the upstream request", async () => {
  const fake = await useFake({ kind: "sse", events: ['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'], hold: true });
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  const reader = res.body!.getReader();
  await reader.read();
  await reader.cancel();
  await until(() => fake.aborted() === 1);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "cancelled", error_code: "client_disconnected" })]);
  expect(t.ctx.turns.inflight(t.ctx.turns.current()!.id)).toBe(0);
  await slotFree();
});

test("a client that disconnects from the real server aborts the upstream request", async () => {
  const fake = await useFake({ kind: "sse", events: ['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'], hold: true });
  const { aliceKey } = people();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: t.app.fetch, idleTimeout: 0, development: false });
  try {
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${aliceKey}`, "content-type": "application/json" },
      body: JSON.stringify(streamChat),
      signal: ac.signal,
    });
    await res.body!.getReader().read();
    ac.abort();
    await until(() => fake.aborted() === 1);
    await until(() => rows().length === 1);
    expect(rows()[0]).toMatchObject({ outcome: "cancelled", error_code: "client_disconnected" });
    await slotFree();
  } finally {
    server.stop(true);
  }
});

test("PA-457: the engine failing mid-stream ends the client stream with an error event", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  const reader = res.body!.getReader();
  up.send('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  await reader.read();
  const next = reader.read();
  up.fail();
  await expectToldCutOff(next, reader);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "model_unavailable", http_status: 200 })]);
  await slotFree();
});

test("a data: null line passes through and the reply ends normally", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  up.send("data: null\n\ndata: [DONE]\n\n");
  up.end();
  expect(await res.text()).toBe("data: null\n\ndata: [DONE]\n\n");
  expect(rows()).toEqual([expect.objectContaining({ outcome: "ok" })]);
  expect(t.ctx.turns.inflight(t.ctx.turns.current()!.id)).toBe(0);
  await slotFree();
});

test("a throw while relaying a chunk frees the slot and the registration at once", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  const turnId = t.ctx.turns.current()!.id;
  // The stall timer is armed at dispatch; the next arming, while relaying the first chunk, throws.
  t.clock.setTimeout = () => {
    throw new Error("boom");
  };
  const reader = res.body!.getReader();
  up.send('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  await expect(reader.read()).rejects.toBeDefined();
  expect(t.ctx.turns.inflight(turnId)).toBe(0);
  await slotFree();
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "model_unavailable", http_status: 200 })]);
});

test("a throw while reading a plain reply aborts upstream and frees the slot at once", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const p = chat(aliceKey);
  await until(() => up.dispatched() === 1);
  const turnId = t.ctx.turns.current()!.id;
  // The first-byte timer is armed at dispatch; the stall arming after the first chunk throws.
  t.clock.setTimeout = () => {
    throw new Error("boom");
  };
  up.send('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n');
  const res = await p;
  expect(res.status).toBe(503);
  expect(up.aborted()).toBe(true);
  expect(t.ctx.turns.inflight(turnId)).toBe(0);
  await slotFree();
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "model_unavailable", http_status: 503, stream: 0 })]);
});

// Strata's _chat_failed: after the SSE headers it writes an error event, then [DONE], and ends normally.
const ENGINE_ERROR = 'data: {"error":{"type":"engine_error","code":"engine_died","message":"ERRMSG-7f2a engine said: secret prompt"}}\n\n';
const errorRows = () => t.ctx.db.all("SELECT outcome, error_code FROM requests");

test("an in-stream error after some content gives a plain client model_unavailable", async () => {
  await useFake({ kind: "sse", events: ['data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n', ENGINE_ERROR, "data: [DONE]\n\n"] });
  const { aliceKey } = people();
  const res = await chat(aliceKey);
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ error: { code: "model_unavailable", message: "The model is not available right now." } });
  expect(errorRows()).toEqual([{ outcome: "error", error_code: "model_unavailable" }]);
  expect(t.ctx.db.get("SELECT error_count FROM daily_totals")).toEqual({ error_count: 1 });
  await slotFree();
});

test("an in-stream error alone, or an event: error line, gives a plain client model_unavailable", async () => {
  const { aliceKey } = people();
  for (const events of [[ENGINE_ERROR, "data: [DONE]\n\n"], ['event: error\ndata: {"choices":[{"index":0,"delta":{"content":"x"}}]}\n\n'], ["error: overloaded\n\n"]]) {
    await useFake({ kind: "sse", events });
    expect((await chat(aliceKey)).status).toBe(503);
  }
  expect(errorRows()).toEqual(Array(3).fill({ outcome: "error", error_code: "model_unavailable" }));
});

test("a stream with no choice at all gives a plain client model_unavailable", async () => {
  await useFake({ kind: "sse", events: ['data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":0}}\n\n', "data: [DONE]\n\n"] });
  const { aliceKey } = people();
  expect((await chat(aliceKey)).status).toBe(503);
  expect(t.ctx.db.get("SELECT outcome, error_code, prompt_tokens FROM requests")).toEqual({ outcome: "error", error_code: "model_unavailable", prompt_tokens: 3 });
});

test("an in-stream error is relayed byte for byte to a streamed client and recorded as an error", async () => {
  const events = ['data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n', ENGINE_ERROR, "data: [DONE]\n\n"];
  await useFake({ kind: "sse", events });
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(events.join(""));
  expect(errorRows()).toEqual([{ outcome: "error", error_code: "model_unavailable" }]);
  expect(t.ctx.db.get("SELECT error_count FROM daily_totals")).toEqual({ error_count: 1 });
});

test("the engine's error message never reaches the database or the logs", async () => {
  const { aliceKey } = people();
  await useFake({ kind: "sse", events: [ENGINE_ERROR, "data: [DONE]\n\n"] });
  await chat(aliceKey);
  await (await chat(aliceKey, streamChat)).text();
  t.ctx.db.checkpoint();
  expect(t.logLines.join("\n")).not.toContain("ERRMSG-7f2a");
  for (const { name } of t.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    expect(JSON.stringify(t.ctx.db.all(`SELECT * FROM "${name}"`))).not.toContain("ERRMSG-7f2a");
  }
});

test("an unexpected throw before dispatch frees the slot and is recorded", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const get = t.ctx.settings.get.bind(t.ctx.settings);
  t.ctx.settings.get = ((key: string) => {
    if (key === "gateway.stall_timeout_seconds") throw new Error("database is locked");
    return get(key as never);
  }) as typeof t.ctx.settings.get;
  const res = await chat(aliceKey, streamChat);
  expect(res.status).toBe(500);
  expect((await res.json()).error.code).toBe("internal_error");
  expect(up.dispatched()).toBe(0);
  expect(t.ctx.turns.inflight(t.ctx.turns.current()!.id)).toBe(0);
  await slotFree();
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "internal_error", http_status: 500 })]);
});

test("no first byte within 300 s returns model_unavailable", async () => {
  const { aliceKey } = people();
  for (const body of [streamChat, minimalChat]) {
    const fake = await useFake({ kind: "hang" });
    const p = chat(aliceKey, body);
    await until(() => fake.received.length === 1);
    t.clock.advance(299_999);
    await Bun.sleep(5);
    expect(fake.aborted()).toBe(0);
    t.clock.advance(1);
    const res = await p;
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "model_unavailable", message: "The model is not available right now." } });
    await until(() => fake.aborted() === 1);
    expect(rows().at(-1)).toMatchObject({ outcome: "error", error_code: "stalled", http_status: 503, stream: body === streamChat ? 1 : 0 });
    expect(t.ctx.turns.inflight(t.ctx.turns.current()!.id)).toBe(0);
    await slotFree();
  }
});

test("a first byte at 170 s succeeds: headers alone do not end the first-byte wait", async () => {
  for (const body of [streamChat, minimalChat]) {
    const up = controlledEngine();
    const user = seedUser(t.ctx, { studentId: body === streamChat ? "0000000" : "0000001" });
    const p = chat(seedDevice(t.ctx, user.id).key, body);
    await until(() => up.dispatched() === 1);
    // The engine's headers are in; the model takes 170 s to load before the first event.
    t.clock.advance(170_000);
    up.send('data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n');
    up.end();
    const res = await p;
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("hi");
    expect(rows().at(-1)).toMatchObject({ outcome: "ok", ttft_ms: 170_000 });
    t.ctx.turns.release(user.id);
  }
});

test("a long healthy plain reply with a chunk every 50 s is not cut off", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const p = chat(aliceKey);
  await until(() => up.dispatched() === 1);
  for (let i = 0; i < 6; i++) {
    t.clock.advance(50_000);
    up.send(`data: {"choices":[{"index":0,"delta":{"content":"${i}"}}]}\n\n`);
    await Bun.sleep(2);
  }
  up.send("data: [DONE]\n\n");
  up.end();
  const res = await p;
  expect(res.status).toBe(200);
  expect((await res.json()).choices[0].message.content).toBe("012345");
  expect(rows()).toEqual([expect.objectContaining({ outcome: "ok", stream: 0, duration_ms: 300_000, ttft_ms: 50_000 })]);
});

test("a plain request goes upstream as a stream and is answered with the assembled reply", async () => {
  const head = { id: "chatcmpl-7", object: "chat.completion.chunk", created: 1764600000, model: "engine-model" };
  const ev = (choice: Record<string, unknown>) => `data: ${JSON.stringify({ ...head, choices: [{ index: 0, ...choice }] })}\n\n`;
  const fake = await useFake({
    kind: "sse",
    delayMs: 1,
    events: [
      ": keep-alive\n\n",
      ev({ delta: { role: "assistant", content: "" } }),
      ev({ delta: { reasoning_content: "Let me " } }),
      ev({ delta: { reasoning_content: "look." } }),
      ev({ delta: { content: "Reading " } }),
      ev({ delta: { content: "it." } }),
      ev({ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: '{"path"' } }] } }),
      ev({ delta: { tool_calls: [{ index: 0, function: { arguments: ':"a.txt"}' } }] } }),
      ev({ delta: {}, finish_reason: "tool_calls" }),
      `data: ${JSON.stringify({ ...head, choices: [], usage: { prompt_tokens: 20, completion_tokens: 9, total_tokens: 29 } })}\n\n`,
      "data: [DONE]\n\n",
    ],
  });
  const { aliceKey } = people();
  const res = await chat(aliceKey);
  expect((fake.received[0]!.body as { stream?: unknown }).stream).toBe(true);
  expect(res.status).toBe(200);
  expect([...res.headers]).toEqual([["content-type", "application/json"]]);
  expect(await res.json()).toEqual({
    id: "chatcmpl-7",
    object: "chat.completion",
    created: 1764600000,
    model: "engine-model",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: "Reading it.",
          reasoning_content: "Let me look.",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }],
        },
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 9, total_tokens: 29 },
  });
  expect(rows()).toEqual([expect.objectContaining({ outcome: "ok", stream: 0, prompt_tokens: 20, completion_tokens: 9, http_status: 200 })]);
});

test("the engine failing before a plain reply completes returns model_unavailable", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const p = chat(aliceKey);
  await until(() => up.dispatched() === 1);
  up.send('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n');
  await Bun.sleep(2);
  up.fail();
  const res = await p;
  expect(res.status).toBe(503);
  expect((await res.json()).error.code).toBe("model_unavailable");
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "model_unavailable", http_status: 503, stream: 0 })]);
  await slotFree();
});

test("60 s of silence mid-reply returns model_unavailable to a plain client", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const p = chat(aliceKey);
  await until(() => up.dispatched() === 1);
  let settled = false;
  void p.then(() => (settled = true));
  up.send('data: {"choices":[{"index":0,"delta":{"content":"a"}}]}\n\n');
  await Bun.sleep(5);
  // Each chunk restarts the 60 s stall timer.
  t.clock.advance(59_000);
  up.send('data: {"choices":[{"index":0,"delta":{"content":"b"}}]}\n\n');
  await Bun.sleep(5);
  t.clock.advance(59_000);
  await Bun.sleep(5);
  expect(settled).toBe(false);
  expect(rows()).toEqual([]);
  t.clock.advance(1_000);
  const res = await p;
  expect(res.status).toBe(503);
  expect((await res.json()).error.code).toBe("model_unavailable");
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "stalled", http_status: 503, stream: 0 })]);
  await slotFree();
});

test("PA-457: 60 s of silence mid-stream ends the client stream with an error event", async () => {
  const fake = await useFake({ kind: "sse", events: ['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'], hold: true });
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  const reader = res.body!.getReader();
  await reader.read();
  const next = reader.read();
  t.clock.advance(59_999);
  await Bun.sleep(5);
  expect(rows()).toEqual([]);
  t.clock.advance(1);
  await expectToldCutOff(next, reader);
  await until(() => fake.aborted() === 1);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "stalled", http_status: 200, stream: 1 })]);
  expect(t.ctx.turns.inflight(t.ctx.turns.current()!.id)).toBe(0);
  await slotFree();
});

test("every upstream chunk restarts the stall timer, and the timeout is read from the setting", async () => {
  t.ctx.settings.set("gateway.stall_timeout_seconds", 3600, { kind: "setup" });
  t.ctx.settings.set("gateway.first_byte_timeout_seconds", 3600, { kind: "setup" });
  const up = controlledEngine();
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  const reader = res.body!.getReader();
  for (let i = 0; i < 3; i++) {
    t.clock.advance(3_599_000);
    up.send(": keep-alive\n\n");
    await reader.read();
  }
  expect(rows()).toEqual([]);
  const next = reader.read();
  t.clock.advance(3_600_000);
  await expectToldCutOff(next, reader);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "stalled" })]);
});

test("request_stream_usage adds include_usage upstream", async () => {
  t.cleanup();
  t = createTestContext({
    engine: { base_url: "http://127.0.0.1:8080", api_key_file: "<secrets-dir>/engine.key", upstream_model: "fake-model", request_stream_usage: true },
  });
  const fake = await useFake({ kind: "sse", events: ["data: [DONE]\n\n"] });
  const { aliceKey } = people();
  await (await chat(aliceKey, streamChat)).text();
  expect((fake.received[0]!.body as { stream_options: unknown }).stream_options).toEqual({ include_usage: true });
});

test("the slot and the in-flight registration last until a streamed reply ends", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const events: TurnEvent[] = [];
  t.ctx.turns.subscribe((e) => void events.push(e));
  const res = await chat(aliceKey, streamChat);
  const turnId = t.ctx.turns.current()!.id;
  const reader = res.body!.getReader();
  up.send('data: {"a":1}\n\n');
  await reader.read();
  // The handler has returned its Response; the reply is still running.
  expect(t.ctx.turns.inflight(turnId)).toBe(1);
  const second = chat(aliceKey);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  await Bun.sleep(5);
  expect(up.dispatched()).toBe(1);
  expect(events.filter((e) => e.type === "inflight_drained")).toEqual([]);
  up.send("data: [DONE]\n\n");
  await reader.read();
  up.end();
  expect((await reader.read()).done).toBe(true);
  // Drained once when the reply ended; the second request then registers under the same turn.
  expect(events.filter((e) => e.type === "inflight_drained")).toEqual([{ type: "inflight_drained", turnId, at: t.clock.now() }]);
  await until(() => up.dispatched() === 2);
  up.send('data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n');
  up.end();
  expect((await second).status).toBe(200);
});

test("an aborted stream releases the slot and the registration", async () => {
  for (const disable of [false, true]) {
    const up = controlledEngine();
    const user = seedUser(t.ctx, { studentId: disable ? "0000001" : "0000000" });
    const res = await chat(seedDevice(t.ctx, user.id).key, streamChat);
    const turnId = t.ctx.turns.current()!.id;
    const reader = res.body!.getReader();
    up.send('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
    await reader.read();
    const next = reader.read();
    if (disable) disableUser(t.ctx, user.id, { kind: "setup" });
    else expect(t.ctx.turns.abortInflight(turnId)).toBe(1);
    await expect(next).rejects.toBeDefined();
    expect(t.ctx.turns.inflight(turnId)).toBe(0);
    await slotFree();
    expect(rows().at(-1)).toMatchObject({ outcome: "cancelled", error_code: disable ? "account_disabled" : "turn_ended", http_status: 200, turn_id: turnId });
    if (!disable) t.ctx.turns.release(user.id);
  }
});

test("plain replies, relayed errors and refusals are each recorded once", async () => {
  const { alice, aliceKey, bob, bobKey } = people();
  await useFake(sseCompletion("hi"));
  const ok = await chat(aliceKey, minimalChat, undefined, { "x-irl-client-version": "1.2.3" });
  expect(await ok.json()).toEqual(assembledCompletion("hi"));
  const turnId = t.ctx.turns.current()!.id;
  expect((await chat(bobKey)).status).toBe(MACHINE_BUSY_STATUS);
  await useFake({ kind: "status", status: 400, body: '{"error":{"code":"bad"}}' });
  expect((await chat(aliceKey)).status).toBe(400);
  await useFake({ kind: "status", status: 503 });
  expect((await chat(aliceKey)).status).toBe(503);
  // Failed authentication and validation leave no row.
  expect((await chat("irld_wrong")).status).toBe(401);
  expect((await chat(aliceKey, { messages: [] })).status).toBe(400);
  expect(rows().map(({ id, started_at, duration_ms, ...r }: Row & { id?: number }) => r)).toEqual([
    { user_id: alice.id, turn_id: turnId, ttft_ms: 0, prompt_tokens: 65, completion_tokens: 87, stream: 0, outcome: "ok", error_code: null, http_status: 200, client_version: "1.2.3", project_id: null, busy_ms: 0 },
    { user_id: bob.id, turn_id: null, ttft_ms: null, prompt_tokens: null, completion_tokens: null, stream: 0, outcome: "refused", error_code: "machine_busy", http_status: MACHINE_BUSY_STATUS, client_version: null, project_id: null, busy_ms: 0 },
    { user_id: alice.id, turn_id: turnId, ttft_ms: null, prompt_tokens: null, completion_tokens: null, stream: 0, outcome: "error", error_code: "upstream_rejected", http_status: 400, client_version: null, project_id: null, busy_ms: 0 },
    { user_id: alice.id, turn_id: turnId, ttft_ms: null, prompt_tokens: null, completion_tokens: null, stream: 0, outcome: "error", error_code: "model_unavailable", http_status: 503, client_version: null, project_id: null, busy_ms: 0 },
  ]);
  expect(t.ctx.db.all("SELECT user_id, request_count, refused_count, error_count FROM daily_totals ORDER BY user_id")).toEqual([
    { user_id: alice.id, request_count: 3, refused_count: 0, error_count: 2 },
    { user_id: bob.id, request_count: 0, refused_count: 1, error_count: 0 },
  ]);
});

test("requests that never reach the engine are recorded: a client that leaves the line, and a turn that ended", async () => {
  const fake = await useFake({ kind: "hang" });
  const { alice, aliceKey } = people();
  const first = new AbortController();
  const p1 = chat(aliceKey, minimalChat, first.signal).catch(() => null);
  await until(() => fake.received.length === 1);
  const turnId = t.ctx.turns.current()!.id;
  const gone = new AbortController();
  const p2 = chat(aliceKey, minimalChat, gone.signal).catch(() => null);
  const p3 = chat(aliceKey);
  await until(() => t.ctx.upstreamSlot.waiting() === 2);
  gone.abort();
  await p2;
  t.ctx.turns.release(alice.id);
  first.abort();
  await p1;
  expect((await p3).status).toBe(MACHINE_BUSY_STATUS);
  await until(() => rows().length === 3);
  expect(rows().map((r) => [r.outcome, r.error_code, r.http_status, r.turn_id])).toEqual([
    ["cancelled", "client_disconnected", 499, turnId],
    ["cancelled", "client_disconnected", 499, turnId],
    ["refused", "turn_ended", MACHINE_BUSY_STATUS, null],
  ]);
});

const HI = 'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n';
const FINISH = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n';

test("PA-449: a reply that ends with neither a finish reason nor [DONE] is recorded as cut off, and every client is told so", async () => {
  const { aliceKey } = people();
  for (const events of [[HI], [HI, ": keep-alive\n\n"], []]) {
    await useFake({ kind: "sse", events });
    const res = await chat(aliceKey, streamChat);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(events.join("") + CUT_OFF);
    expect(rows().at(-1)).toMatchObject({ outcome: "error", error_code: "cut_off", http_status: 200, stream: 1 });
    const plain = await chat(aliceKey);
    expect(plain.status).toBe(503);
    expect((await plain.json()).error.code).toBe("model_unavailable");
    expect(rows().at(-1)).toMatchObject({ outcome: "error", error_code: "cut_off", http_status: 503, stream: 0 });
    await slotFree();
  }
});

test("PA-449: over the network a reply that was cut off ends with the error and not with a broken connection", async () => {
  await useFake({ kind: "sse", events: [HI], delayMs: 5 });
  const { aliceKey } = people();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: t.app.fetch, idleTimeout: 0, development: false });
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${aliceKey}`, "content-type": "application/json" },
      body: JSON.stringify(streamChat),
    });
    expect(await res.text()).toBe(HI + CUT_OFF);
  } finally {
    server.stop(true);
  }
});

test("PA-457: a reply that ends, stalls or breaks inside an event leaves the half event out, and one of another type breaks", async () => {
  const { aliceKey } = people();
  for (const contentType of ["text/event-stream", "application/json"]) {
    for (const how of contentType === "text/event-stream" ? ["stalled", "model_unavailable", "cut_off"] : ["stalled", "model_unavailable"]) {
      const up = controlledEngine({ contentType });
      const res = await chat(aliceKey, streamChat);
      const text = res.text();
      up.send(HI + HI.slice(0, 30));
      await Bun.sleep(5);
      if (how === "stalled") t.clock.advance(60_000);
      else if (how === "cut_off") up.end();
      else up.fail();
      if (contentType === "text/event-stream") expect(await text).toBe(HI + CUT_OFF);
      else await expect(text).rejects.toBeDefined();
      expect(rows().at(-1)).toMatchObject({ outcome: "error", error_code: how, http_status: 200, stream: 1 });
      await slotFree();
    }
  }
});

test("PA-457: a reply that stalls or breaks after its turn has ended is a broken stream, by which the plugin tells that end", async () => {
  for (const stall of [true, false]) {
    const up = controlledEngine();
    const user = seedUser(t.ctx, { studentId: stall ? "0000000" : "0000001" });
    const res = await chat(seedDevice(t.ctx, user.id).key, streamChat);
    const text = res.text();
    up.send(HI);
    await Bun.sleep(5);
    t.ctx.turns.endTurn(t.ctx.turns.current()!.id, "released");
    if (stall) t.clock.advance(60_000);
    else up.fail();
    await expect(text).rejects.toBeDefined();
    expect(rows().at(-1)).toMatchObject({ outcome: "error", error_code: stall ? "stalled" : "model_unavailable" });
    await slotFree();
  }
});

test("PA-457: a reply that stalls or breaks after its turn went on as another of the same person ends with the event", async () => {
  const { alice, aliceKey } = people();
  for (const stall of [true, false]) {
    const up = controlledEngine();
    const text = (await chat(aliceKey, streamChat)).text();
    up.send(HI);
    await Bun.sleep(5);
    const { id } = t.ctx.turns.current()!;
    // As at the end of a booking that nothing follows (S-16).
    t.ctx.turns.endTurn(id, "booking_ended_continued");
    expect(t.ctx.turns.admit(alice.id).ok).toBe(true);
    expect(t.ctx.turns.current()!.id).not.toBe(id);
    if (stall) t.clock.advance(60_000);
    else up.fail();
    expect(await text).toBe(HI + CUT_OFF);
    await slotFree();
  }
});

test("PA-457: an event that arrives in pieces reaches the client whole, and a very long line in parts", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const reader = (await chat(aliceKey, streamChat)).body!.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  up.send(HI + HI.slice(0, 30));
  expect(await read()).toBe(HI);
  const next = read();
  up.send(HI.slice(30, 40));
  await Bun.sleep(5);
  up.send(HI.slice(40, 45));
  await Bun.sleep(5);
  up.send(HI.slice(45));
  expect(await next).toBe(HI);
  const long = "x".repeat(MAX_SSE_LINE_BYTES + 1);
  up.send(long);
  expect(await read()).toBe(long);
});

test("PA-449: an error that the engine reported is not a cut-off, and goes through unchanged without a second one", async () => {
  await useFake({ kind: "sse", events: [HI, ENGINE_ERROR] });
  const { aliceKey } = people();
  expect(await (await chat(aliceKey, streamChat)).text()).toBe(HI + ENGINE_ERROR);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "model_unavailable" })]);
});

test("PA-449: either sign makes a reply complete, and it goes through unchanged", async () => {
  const { aliceKey } = people();
  for (const events of [[HI, FINISH], [HI, "data: [DONE]\n\n"], [HI, "data: [DONE]"], [HI, FINISH.trimEnd()], [HI, FINISH, "data: [DONE]\n\n"]]) {
    await useFake({ kind: "sse", events });
    expect(await (await chat(aliceKey, streamChat)).text()).toBe(events.join(""));
    expect((await (await chat(aliceKey)).json()).choices[0].message.content).toBe("hi");
  }
  // An engine that answers a streamed request with one JSON object, or without a type, has no such sign to miss.
  await useFake({ kind: "json", body: { choices: [{ message: { content: "hi" } }] } });
  expect(await (await chat(aliceKey, streamChat)).json()).toEqual({ choices: [{ message: { content: "hi" } }] });
  expect(new Set(rows().map((r) => r.outcome))).toEqual(new Set(["ok"]));
});

test("PA-449: a reply that is already whole stays a success when the engine then breaks off or goes silent", async () => {
  const { aliceKey } = people();
  // The end of a reply, and what of it the client gets.
  const ends: Array<[string, string]> = [
    [FINISH, FINISH],
    [`${FINISH}data: [DONE]\n\n`, `${FINISH}data: [DONE]\n\n`],
    ["data: [DONE]", "data: [DONE]"],
    [FINISH + HI.slice(0, 30), FINISH],
  ];
  for (const [sent, got] of ends) {
    for (const stall of [true, false]) {
      for (const body of [streamChat, minimalChat]) {
        const up = controlledEngine();
        const reply = Promise.resolve(chat(aliceKey, body)).then((r) => r.text());
        await until(() => up.dispatched() === 1);
        up.send(HI + sent);
        await Bun.sleep(5);
        if (stall) t.clock.advance(60_000);
        else up.fail();
        if (body === streamChat) expect(await reply).toBe(HI + got);
        else expect(JSON.parse(await reply).choices[0].message.content).toBe("hi");
        expect(rows().at(-1)).toMatchObject({ outcome: "ok", error_code: null, http_status: 200 });
        await slotFree();
      }
    }
  }
  expect(failureLines()).toEqual([]);
});

test("PA-449: an error of the engine is the only one the client gets, also when the engine then breaks off or goes silent", async () => {
  const { aliceKey } = people();
  for (const stall of [true, false]) {
    const up = controlledEngine();
    const text = (await chat(aliceKey, streamChat)).text();
    up.send(HI + ENGINE_ERROR);
    await Bun.sleep(5);
    if (stall) t.clock.advance(60_000);
    else up.fail();
    expect((await text).trimEnd()).toBe((HI + ENGINE_ERROR).trimEnd());
    expect(rows().at(-1)).toMatchObject({ outcome: "error", error_code: stall ? "stalled" : "model_unavailable" });
    await slotFree();
  }
});

test("PA-449: an error of the engine reaches the client when the engine breaks off or goes silent within its last line", async () => {
  const { aliceKey } = people();
  for (const stall of [true, false]) {
    const up = controlledEngine();
    const text = (await chat(aliceKey, streamChat)).text();
    up.send(HI + ENGINE_ERROR.trimEnd());
    await Bun.sleep(5);
    if (stall) t.clock.advance(60_000);
    else up.fail();
    expect(await text).toBe(HI + ENGINE_ERROR);
    await slotFree();
  }
});

test("an error while a reply is stopped leaves no timer or abort, and the slot is freed", async () => {
  const { aliceKey } = people();
  const failing = (event: string) => t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event === event).map((l) => l.error_name);
  const start = async () => {
    const up = controlledEngine();
    const reader = (await chat(aliceKey, streamChat)).body!.getReader();
    up.send(HI);
    await reader.read();
    return reader.read();
  };
  // A listener of the end of the reply fails.
  const unsubscribe = t.ctx.turns.subscribe((e) => {
    if (e.type === "inflight_drained") throw new TypeError("listener failed");
  });
  const stalled = start();
  await Bun.sleep(5);
  expect(() => t.clock.advance(60_000)).not.toThrow();
  expect((await stalled).value).toBeDefined();
  unsubscribe();
  expect(failing("requests.cleanup_failed")).toEqual(["TypeError"]);
  await slotFree();
  // The account cannot be read when its reply is cut off.
  const cut = start();
  cut.catch(() => {});
  await Bun.sleep(5);
  const { get } = t.ctx.db;
  t.ctx.db.get = () => {
    throw new TypeError("disk failed");
  };
  try {
    expect(() => t.ctx.turns.abortInflight(t.ctx.turns.current()!.id)).not.toThrow();
  } finally {
    t.ctx.db.get = get;
  }
  await expect(cut).rejects.toBeDefined();
  expect(failing("requests.stop_failed")).toEqual(["TypeError"]);
  await slotFree();
});

test("PA-451: a client that stops reading is recorded as the client's doing, and frees the slot after the same time", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const res = await chat(aliceKey, streamChat);
  up.send(HI);
  up.send(HI);
  await Bun.sleep(5);
  t.clock.advance(59_999);
  expect(rows()).toEqual([]);
  t.clock.advance(1);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "cancelled", error_code: "client_disconnected", http_status: 200 })]);
  expect(up.aborted()).toBe(true);
  await expect(res.text()).rejects.toBeDefined();
  await slotFree();
  expect(failureLines()).toEqual([]);
});

test("PA-451: the time a slow client takes is not counted against the engine", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const reader = (await chat(aliceKey, streamChat)).body!.getReader();
  up.send(HI);
  await Bun.sleep(5);
  t.clock.advance(50_000);
  await reader.read();
  await Bun.sleep(5);
  // The engine has been asked for the next chunk only now.
  t.clock.advance(59_999);
  expect(rows()).toEqual([]);
  const next = reader.read();
  t.clock.advance(1);
  await expectToldCutOff(next, reader);
  expect(rows()).toEqual([expect.objectContaining({ outcome: "error", error_code: "stalled" })]);
});

test("PA-452: a clock that is set back during a reply stores no negative time", async () => {
  const up = controlledEngine();
  const { aliceKey } = people();
  const reader = (await chat(aliceKey, streamChat)).body!.getReader();
  t.clock.jump(-3_600_000);
  up.send(HI + FINISH);
  await reader.read();
  up.end();
  await reader.read();
  expect(rows()).toEqual([expect.objectContaining({ outcome: "ok", duration_ms: 0, busy_ms: 0, ttft_ms: 0 })]);
  expect(t.ctx.db.get("SELECT busy_ms FROM daily_totals")).toEqual({ busy_ms: 0 });
});

const failureLines = () => t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event.startsWith("engine."));

test("PA-450: every failure of the engine is one line in the log, with codes and numbers only", async () => {
  const { alice, aliceKey } = people();
  const failing: Array<[FakeBehaviour, string, number]> = [
    [{ kind: "status", status: 500, body: "SECRET-1" }, "model_unavailable", 500],
    [{ kind: "sse", events: [HI] }, "cut_off", 200],
    [{ kind: "sse", events: [HI, ENGINE_ERROR, "data: [DONE]\n\n"] }, "model_unavailable", 200],
  ];
  for (const [behaviour, error_code, status] of failing) {
    await useFake(behaviour);
    t.logLines.length = 0;
    await (await chat(aliceKey, streamChat)).text().catch(() => {});
    expect(failureLines()).toEqual([{ ts: expect.any(String), level: "warn", event: "engine.request_failed", error_code, status, duration_ms: expect.any(Number) }]);
    expect(t.logLines.join()).not.toMatch(/SECRET|ERRMSG|Person|hi/);
  }
  // No answer at all has no status, and a stall names itself.
  t.logLines.length = 0;
  t.ctx.engine = { chat: () => Promise.reject(new Error("connect ECONNREFUSED")) };
  await chat(aliceKey);
  const up = controlledEngine();
  const reader = (await chat(aliceKey, streamChat)).body!.getReader();
  up.send(HI);
  await reader.read();
  const next = reader.read();
  t.clock.advance(60_000);
  await expectToldCutOff(next, reader);
  expect(failureLines().map((l) => [l.error_code, l.status, l.duration_ms])).toEqual([["model_unavailable", null, 0], ["stalled", 200, 60_000]]);
  // What the client did, a request that the engine refused and a reply that worked are not failures of the engine.
  t.logLines.length = 0;
  await useFake({ kind: "status", status: 400 });
  await chat(aliceKey);
  await useFake(sseCompletion("hi"));
  await chat(aliceKey);
  controlledEngine();
  await (await chat(aliceKey, streamChat)).body!.cancel();
  t.ctx.turns.release(alice.id);
  expect(failureLines()).toEqual([]);
});

test("PA-450: while the model is down only the first failure is logged, and again in the next outage without a request between", async () => {
  const { aliceKey } = people();
  t.ctx.engine = { chat: () => Promise.reject(new Error("connect ECONNREFUSED")) };
  const model = t.ctx.sharing!.model;
  for (const outage of [1, 2]) {
    t.probe.setUp(false);
    await model.probeOnce();
    await model.probeOnce();
    t.logLines.length = 0;
    for (let i = 0; i < 5; i++) expect((await chat(aliceKey)).status).toBe(503);
    expect([outage, failureLines().length]).toEqual([outage, 1]);
    t.probe.setUp(true);
    await model.probeOnce();
    t.clock.advance(60_000);
  }
  // Up again, every failure is a line.
  t.logLines.length = 0;
  for (let i = 0; i < 2; i++) await chat(aliceKey);
  expect(failureLines()).toHaveLength(2);
});

test("PA-450: a refused key is logged each time, also after another failure in the same outage", async () => {
  const { aliceKey } = people();
  t.probe.setUp(false);
  await t.ctx.sharing!.model.probeOnce();
  await t.ctx.sharing!.model.probeOnce();
  t.logLines.length = 0;
  for (const status of [500, 401, 403, 500, 401]) {
    await useFake({ kind: "status", status });
    await chat(aliceKey);
  }
  expect(failureLines().map((l) => [l.event, l.status])).toEqual([
    ["engine.request_failed", 500],
    ["engine.auth_rejected", 401],
    ["engine.auth_rejected", 403],
    ["engine.auth_rejected", 401],
  ]);
});
