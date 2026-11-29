import { afterEach, expect, test } from "bun:test";
import { startFakeModelServer, type FakeServer } from "../src/fake/server";
import { probeUsage } from "../src/probes/usage";
import { createStrataClient, type StrataClient } from "../src/strata/client";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

test("usage probe reports usage only where the server sends it", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "1 2 3", reasoning: "count", promptTokens: 40, chunkDelayMs: 5 }) });
  const r = await probeUsage(createStrataClient({ baseUrl: fake.url, apiKey: null }));
  const counts = { usage: true, timings: true, promptTokens: 40, completionTokens: 8 };
  expect(r.plain).toMatchObject(counts);
  expect(r.streamIncludeUsage).toMatchObject(counts);
  expect(r.streamNoOption).toMatchObject({ usage: false, timings: true, promptTokens: null, completionTokens: null });
  for (const p of [r.plain, r.streamIncludeUsage, r.streamNoOption]) expect(p.decodeTps).toBeGreaterThan(0);
  expect(r.reasoningField).toBe("reasoning_content");

  const sent = fake.requests();
  expect(sent.map((q) => [q.stream ?? false, q.stream_options?.include_usage ?? null])).toEqual([
    [false, null],
    [true, true],
    [true, null],
  ]);
  expect(sent.every((q) => q.model === "fake-model")).toBe(true);
  for (const q of sent) {
    expect(q.messages).toEqual([{ role: "user", content: "Count from 1 to 20, separated by spaces." }]);
    expect((q as { max_tokens?: number }).max_tokens).toBe(256);
  }
});

test("usage probe reports usage on the plain stream when the server sends it unasked, and no reasoning field", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "1 2 3" }), usageWithoutIncludeOption: true });
  const r = await probeUsage(createStrataClient({ baseUrl: fake.url, apiKey: null }));
  expect(r.streamNoOption.usage).toBe(true);
  expect(r.reasoningField).toBeNull();
});

test("usage probe throws without the body text when the plain reply is not JSON", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "error", status: 200, body: "IRLMARK-BODY-5 {" }) });
  let err: unknown = null;
  await probeUsage(createStrataClient({ baseUrl: fake.url, apiKey: null })).catch((e) => (err = e));
  expect(err).toBeInstanceOf(Error);
  const e = err as Error;
  expect(e.message).toBe("upstream sent a non-JSON plain chat reply");
  expect(`${e.message} ${e.stack} ${JSON.stringify(e)}`).not.toContain("IRLMARK");
});

test("usage probe gives no decode rate when the server sends no timings", async () => {
  const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  const usage = { prompt_tokens: 12, completion_tokens: 3 };
  const client: StrataClient = {
    baseUrl: "http://scripted",
    modelId: async () => "m",
    activeRequests: async () => 0,
    health: async () => true,
    chat: async (req) =>
      req.stream
        ? new Response(sse({ choices: [{ index: 0, delta: { content: "1 2 3" }, finish_reason: "stop" }] }, { choices: [], usage }))
        : Response.json({ choices: [{ index: 0, message: { role: "assistant", content: "1 2 3" }, finish_reason: "stop" }], usage }),
  };
  const r = await probeUsage(client);
  for (const p of [r.plain, r.streamIncludeUsage, r.streamNoOption]) {
    expect(p).toEqual({ usage: true, timings: false, promptTokens: 12, completionTokens: 3, decodeTps: null });
  }
});

/** A scripted client whose plain reply carries `message` and whose streams carry `timings`. */
function scriptedUsage(message: Record<string, unknown>, timings?: Record<string, number>): StrataClient {
  const usage = { prompt_tokens: 12, completion_tokens: 3 };
  const sse = (...events: unknown[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
  return {
    baseUrl: "http://scripted",
    modelId: async () => "m",
    activeRequests: async () => 0,
    health: async () => true,
    chat: async (req) =>
      req.stream
        ? new Response(sse({ choices: [{ index: 0, delta: { content: "1 2 3" }, finish_reason: "stop" }] }, { choices: [], usage, timings }))
        : Response.json({ choices: [{ index: 0, message: { role: "assistant", content: "1 2 3", ...message }, finish_reason: "stop" }], usage, timings }),
  };
}

test("usage probe computes the decode rate from predicted_n and predicted_ms", async () => {
  const r = await probeUsage(scriptedUsage({}, { prompt_n: 12, prompt_ms: 100, predicted_n: 30, predicted_ms: 1500 }));
  for (const p of [r.plain, r.streamIncludeUsage, r.streamNoOption]) expect(p.decodeTps).toBe(20);
});

test("usage probe names the reasoning field the plain reply uses", async () => {
  expect((await probeUsage(scriptedUsage({ reasoning: "think" }))).reasoningField).toBe("reasoning");
  expect((await probeUsage(scriptedUsage({ reasoning: "think", reasoning_content: "think" }))).reasoningField).toBe("reasoning_content");
  expect((await probeUsage(scriptedUsage({ reasoning: "" }))).reasoningField).toBeNull();
});
