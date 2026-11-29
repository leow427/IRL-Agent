import { afterEach, expect, test } from "bun:test";
import { startFakeModelServer, type FakeServer } from "../src/fake/server";
import { buildConversation, calibrateConversation } from "../src/probes/conversation";
import { createStrataClient } from "../src/strata/client";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

test("buildConversation is deterministic and starts with the nonce", () => {
  const a = buildConversation({ seed: 7, nonce: "N1", codeWord: "AMBER-4821", approxChars: 120000 });
  expect(buildConversation({ seed: 7, nonce: "N1", codeWord: "AMBER-4821", approxChars: 120000 })).toEqual(a);
  expect(a[0]!.content.startsWith("Session N1.")).toBe(true);
  const chars = a.reduce((n, m) => n + m.content.length, 0);
  expect(chars).toBeGreaterThanOrEqual(120000);
  expect(chars).toBeLessThanOrEqual(122000);
});

test("buildConversation hits the size exactly, so calibration can converge on small targets", () => {
  for (const approxChars of [8000, 40000, 40001, 40500]) {
    const m = buildConversation({ seed: 3, nonce: "N2", codeWord: "JADE-1234", approxChars });
    expect(m.reduce((n, x) => n + x.content.length, 0)).toBe(approxChars);
    expect(m.every((x) => x.content.length > 0)).toBe(true);
  }
});

test("buildConversation has the system message, alternating filler turns and a final user turn", () => {
  const a = buildConversation({ seed: 7, nonce: "N1", codeWord: "AMBER-4821", approxChars: 20000 });
  expect(a[0]).toEqual({ role: "system", content: "Session N1. The code word for this conversation is AMBER-4821. When asked, reply with the code word only." });
  const turns = a.slice(1);
  expect(turns.length).toBeGreaterThanOrEqual(3);
  turns.forEach((m, i) => expect(m.role).toBe(i % 2 === 0 ? "user" : "assistant"));
  expect(a.at(-1)!.role).toBe("user");
  // The code word appears only in the system message.
  expect(turns.some((m) => m.content.includes("AMBER-4821"))).toBe(false);
  // Another seed gives other filler.
  const b = buildConversation({ seed: 8, nonce: "N1", codeWord: "AMBER-4821", approxChars: 20000 });
  expect(b[1]!.content).not.toBe(a[1]!.content);
});

test("calibration converges within tolerance against the fake (4 chars per token)", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "x" }) });
  const r = await calibrateConversation(createStrataClient({ baseUrl: fake.url, apiKey: null }), { targetTokens: 30000, tolerance: 0.02, maxRounds: 4, seed: 1 });
  expect(Math.abs(r.promptTokens - 30000)).toBeLessThanOrEqual(600);
  expect(r.charsPerToken).toBeGreaterThan(0);
  expect(fake.requestCount()).toBeLessThanOrEqual(3);
  const sent = fake.requests();
  for (const q of sent) {
    expect((q as { max_tokens?: number }).max_tokens).toBe(1);
    expect(q.model).toBe("fake-model");
  }
});

test("calibration rescales when the server counts tokens differently, with a fresh nonce each round", async () => {
  // A server at 3 characters per token: the first round (4 chars per token) overshoots by a third.
  fake = await startFakeModelServer({
    script: (req) => {
      const chars = (req.messages as { content: string }[]).reduce((n, m) => n + m.content.length, 0);
      return { kind: "text", content: "x", promptTokens: Math.ceil(chars / 3) };
    },
  });
  const r = await calibrateConversation(createStrataClient({ baseUrl: fake.url, apiKey: null }), { targetTokens: 30000, tolerance: 0.02, maxRounds: 4, seed: 1 });
  expect(Math.abs(r.promptTokens - 30000)).toBeLessThanOrEqual(600);
  expect(r.charsPerToken).toBeCloseTo(3, 1);
  const sent = fake.requests();
  expect(sent.length).toBe(2);
  const systems = sent.map((q) => (q.messages[0] as { content: string }).content.split(".")[0]);
  expect(new Set(systems).size).toBe(sent.length);
});

test("calibration never sends a prompt far above the target, so a context just above it is enough", async () => {
  // A context of 31,000 tokens: anything larger is refused with 400, as Strata does.
  for (const charsPerToken of [2.65, 3, 4]) {
    fake = await startFakeModelServer({
      script: (req) => {
        const chars = (req.messages as { content: string }[]).reduce((n, m) => n + m.content.length, 0);
        const promptTokens = Math.ceil(chars / charsPerToken);
        return promptTokens > 31000 ? { kind: "error", status: 400, body: { error: { code: "context_exceeded" } } } : { kind: "text", content: "x", promptTokens };
      },
    });
    const r = await calibrateConversation(createStrataClient({ baseUrl: fake.url, apiKey: null }), { targetTokens: 30000, tolerance: 0.02, maxRounds: 4, seed: 1 });
    expect(Math.abs(r.promptTokens - 30000)).toBeLessThanOrEqual(600);
    await fake.stop();
    fake = null;
  }
});

test("calibration throws without content when it never converges", async () => {
  // Token counts that jump around on every request never settle within 2%.
  fake = await startFakeModelServer({ script: (_r, i) => ({ kind: "text", content: "IRLMARK-REPLY", promptTokens: i % 2 === 0 ? 10000 : 90000 }) });
  let err: unknown = null;
  await calibrateConversation(createStrataClient({ baseUrl: fake.url, apiKey: null }), { targetTokens: 30000, tolerance: 0.02, maxRounds: 4, seed: 1 }).catch((e) => (err = e));
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message).toBe("calibration did not reach 30000 ± 2% prompt tokens in 4 rounds");
  expect(fake.requestCount()).toBe(4);
});

test("calibration throws when the server reports no prompt tokens", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "error", status: 200, body: { choices: [] } }) });
  let err: unknown = null;
  await calibrateConversation(createStrataClient({ baseUrl: fake.url, apiKey: null }), { targetTokens: 30000, tolerance: 0.02, maxRounds: 4, seed: 1 }).catch((e) => (err = e));
  expect((err as Error).message).toBe("upstream reported no usage.prompt_tokens");
});
