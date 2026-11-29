import { afterEach, expect, spyOn, test } from "bun:test";
import { startFakeModelServer, type FakeServer, type FakeServerOptions } from "../src/fake/server";
import { systemClock } from "../src/measure/clock";
import { startRecordingProxy, type ProxyRecord } from "../src/measure/proxy";

let fake: FakeServer | null = null;
let proxy: { url: string; stop(): Promise<void> } | null = null;

afterEach(async () => {
  await proxy?.stop();
  await fake?.stop();
  proxy = null;
  fake = null;
});

async function setup(opts: Omit<FakeServerOptions, "apiKey">): Promise<{ fake: FakeServer; url: string; records: ProxyRecord[] }> {
  fake = await startFakeModelServer({ ...opts, apiKey: "up-key" });
  const records: ProxyRecord[] = [];
  proxy = await startRecordingProxy({ upstream: fake.url, apiKey: "up-key", clock: systemClock, onRecord: (r) => records.push(r) });
  return { fake, url: proxy.url, records };
}

function post(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${url}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer anything" },
    body: JSON.stringify(body),
    signal,
  });
}

const chat = (content: string, extra: Record<string, unknown> = {}) => ({ model: "anything", messages: [{ role: "user", content }], ...extra });

async function waitFor(cond: () => boolean, deadlineMs = 2000): Promise<void> {
  const end = performance.now() + deadlineMs;
  while (!cond()) {
    if (performance.now() > end) throw new Error("condition not met before the deadline");
    await Bun.sleep(10);
  }
}

function contentOf(sse: string): string {
  let out = "";
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
    for (const c of JSON.parse(line.slice(6)).choices ?? []) out += c.delta?.content ?? "";
  }
  return out;
}

test("forwards the stream unchanged and emits one record", async () => {
  const { url, records } = await setup({ script: () => ({ kind: "text", content: "The quick brown fox.", chunkCount: 5, promptTokens: 300 }) });
  const res = await post(url, chat("hi", { stream: true }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const text = await res.text();
  expect(contentOf(text)).toBe("The quick brown fox.");
  expect(text).toContain("data: [DONE]");
  await waitFor(() => records.length > 0);
  await Bun.sleep(50);
  expect(records.length).toBe(1);
  const r = records[0]!;
  expect(r).toMatchObject({ status: 200, stream: true, completed: true, clientAborted: false, finishReason: "stop", promptTokens: 300, completionTokens: 5, cachedTokens: 0 });
  expect(r.ttftS).not.toBeNull();
  expect(r.totalS).toBeGreaterThanOrEqual(r.ttftS!);
});

test("non-stream replies are forwarded and measured from the JSON", async () => {
  const { url, records } = await setup({ script: () => ({ kind: "text", content: "plain", promptTokens: 40, cachedTokens: 10 }) });
  const res = await post(url, chat("hi"));
  expect(res.status).toBe(200);
  expect(((await res.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message.content).toBe("plain");
  await waitFor(() => records.length > 0);
  expect(records[0]).toMatchObject({ status: 200, stream: false, completed: true, ttftS: null, maxGapS: null, promptTokens: 40, cachedTokens: 10, finishReason: "stop", usageInjected: false });
});

test("injects include_usage when the client omits it and says so", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  await (await post(url, chat("hi", { stream: true }))).text();
  expect(fake.requests()[0]!.stream_options?.include_usage).toBe(true);
  await waitFor(() => records.length === 1);
  expect(records[0]!.usageInjected).toBe(true);
  expect(records[0]!.promptTokens).not.toBeNull();
});

test("keeps the client's include_usage and does not claim an injection", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  await (await post(url, chat("hi", { stream: true, stream_options: { include_usage: true } }))).text();
  expect(fake.requests()[0]!.stream_options?.include_usage).toBe(true);
  await waitFor(() => records.length === 1);
  expect(records[0]!.usageInjected).toBe(false);
});

test("replaces the client's key with the upstream key and the model with the upstream model id", async () => {
  const { fake, url } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  const res = await post(url, chat("hi"));
  expect(res.status).toBe(200);
  expect(fake.requests()[0]!.model).toBe("fake-model");
});

test("models are passed through from upstream", async () => {
  const { url } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  const res = await fetch(`${url}/v1/models`);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { data: { id: string }[] }).data[0]!.id).toBe("fake-model");
});

test("client abort aborts the upstream request", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "stall", chunksBeforeStall: 2 }) });
  const ac = new AbortController();
  const res = await post(url, chat("hi", { stream: true }), ac.signal);
  const reader = res.body!.getReader();
  let seen = "";
  while ((seen.match(/data: /g) ?? []).length < 2) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += new TextDecoder().decode(value);
  }
  ac.abort();
  await waitFor(() => fake.abortedCount() === 1);
  await waitFor(() => records.length === 1);
  expect(records[0]).toMatchObject({ clientAborted: true, completed: false, stream: true });
  await waitFor(() => fake.active() === 0);
});

test("records contain no content", async () => {
  const marker = "IRLMARK-PRIVACY-7f3a";
  const logged: unknown[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a)));
  try {
    const { url, records } = await setup({
      script: (_req, i) =>
        i === 0
          ? { kind: "text", content: `reply ${marker}`, reasoning: `thinking ${marker}`, chunkCount: 1 }
          : i === 1
            ? { kind: "text", content: `plain ${marker}` }
            : i === 2
              ? { kind: "error", status: 400, body: `bad request: ${marker}` }
              : { kind: "error", status: 500, body: { error: { message: marker, code: marker } } },
    });
    expect(await (await post(url, chat(`prompt ${marker}`, { stream: true }))).text()).toContain(marker);
    expect(await (await post(url, chat(`prompt ${marker}`))).text()).toContain(marker);
    const e1 = await post(url, chat(`prompt ${marker}`));
    expect(e1.status).toBe(400);
    expect(await e1.text()).toContain(marker);
    const e2 = await post(url, chat(`prompt ${marker}`, { stream: true }));
    expect(e2.status).toBe(500);
    expect(await e2.text()).toContain(marker);
    await waitFor(() => records.length === 4);
    expect(JSON.stringify(records)).not.toContain(marker);
    expect(JSON.stringify(logged)).not.toContain(marker);
  } finally {
    for (const s of spies) s.mockRestore();
  }
});

test("upstream 503 is forwarded with its body and recorded", async () => {
  const body = { error: { message: "Loading model", code: "model_loading" } };
  const { url, records } = await setup({ script: () => ({ kind: "error", status: 503, body }) });
  const res = await post(url, chat("hi", { stream: true }));
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual(body);
  await waitFor(() => records.length === 1);
  expect(records[0]).toMatchObject({ status: 503, stream: true, completed: false, clientAborted: false, ttftS: null, promptTokens: null, finishReason: null });
});

test("paths other than chat completions and models return 404 without an upstream call", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  for (const [method, path] of [["GET", "/v1/telemetry"], ["POST", "/v1/completions"], ["GET", "/health"], ["GET", "/v1/chat/completions"]] as const) {
    const res = await fetch(`${url}${path}`, { method });
    expect(res.status).toBe(404);
  }
  expect(fake.requestCount()).toBe(0);
  expect(records.length).toBe(0);
});

test("a body that is not a JSON object is refused without an upstream call", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  const res = await fetch(`${url}/v1/chat/completions`, { method: "POST", body: "not json" });
  expect(res.status).toBe(400);
  expect(fake.requestCount()).toBe(0);
  expect(records.length).toBe(0);
});

test("start fails naming only the status when the upstream refuses the key", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "ok" }), apiKey: "up-key" });
  const err = await startRecordingProxy({ upstream: fake.url, apiKey: "wrong", clock: systemClock, onRecord: () => {} }).catch((e: Error) => e);
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toContain("401");
  expect((err as Error).message).not.toContain("invalid api key");
});

test("stop waits for the record of a request still waiting for upstream headers", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "stall", chunksBeforeStall: 0 }) });
  const pending = post(url, chat("hi")).catch(() => null);
  await waitFor(() => fake.active() === 1);
  await proxy!.stop();
  proxy = null;
  expect(records.length).toBe(1);
  expect(records[0]).toMatchObject({ status: 499, clientAborted: true, completed: false, stream: false });
  await waitFor(() => fake.abortedCount() === 1);
  await pending;
});

test("sends no authorization header upstream when apiKey is null", async () => {
  const seen: (string | null)[] = [];
  const capture = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      seen.push(req.headers.get("authorization"));
      if (new URL(req.url).pathname === "/v1/models") return Response.json({ data: [{ id: "m" }] });
      return Response.json({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
    },
  });
  try {
    const records: ProxyRecord[] = [];
    proxy = await startRecordingProxy({ upstream: `http://127.0.0.1:${capture.port}`, apiKey: null, clock: systemClock, onRecord: (r) => records.push(r) });
    expect((await post(proxy.url, chat("hi"))).status).toBe(200);
    await waitFor(() => records.length === 1);
    expect(seen.length).toBe(2);
    expect(seen).toEqual([null, null]);
  } finally {
    await proxy?.stop();
    proxy = null;
    await capture.stop(true);
  }
});

test("an upstream that fails before headers gives 502 and one record", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  await fake.stop();
  const res = await post(url, chat("hi", { stream: true }));
  expect(res.status).toBe(502);
  await waitFor(() => records.length > 0);
  await Bun.sleep(20);
  expect(records.length).toBe(1);
  expect(records[0]).toMatchObject({ status: 502, completed: false, clientAborted: false });
});

test("a plain 200 that is not a chat completion is forwarded and recorded as not completed", async () => {
  const capture = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/v1/models") return Response.json({ data: [{ id: "m" }] });
      return new Response("not json", { headers: { "content-type": "text/plain" } });
    },
  });
  try {
    const records: ProxyRecord[] = [];
    proxy = await startRecordingProxy({ upstream: `http://127.0.0.1:${capture.port}`, apiKey: null, clock: systemClock, onRecord: (r) => records.push(r) });
    const res = await post(proxy.url, chat("hi"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("not json");
    await waitFor(() => records.length === 1);
    expect(records[0]).toMatchObject({ status: 200, completed: false, promptTokens: null });
  } finally {
    await proxy?.stop();
    proxy = null;
    await capture.stop(true);
  }
});

test("keeps the client's include_usage false and its other stream_options keys", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  await (await post(url, chat("hi", { stream: true, stream_options: { include_usage: false, extra_key: 7 } }))).text();
  expect(fake.requests()[0]!.stream_options).toEqual({ include_usage: false, extra_key: 7 } as never);
  await waitFor(() => records.length === 1);
  expect(records[0]!.usageInjected).toBe(false);
});

test("adds include_usage beside the client's other stream_options keys", async () => {
  const { fake, url, records } = await setup({ script: () => ({ kind: "text", content: "ok" }) });
  await (await post(url, chat("hi", { stream: true, stream_options: { extra_key: 7 } }))).text();
  expect(fake.requests()[0]!.stream_options).toEqual({ extra_key: 7, include_usage: true } as never);
  await waitFor(() => records.length === 1);
  expect(records[0]!.usageInjected).toBe(true);
});
