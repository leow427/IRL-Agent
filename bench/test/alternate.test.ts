import { afterEach, expect, test } from "bun:test";
import type { IncomingChatRequest } from "../src/fake/server";
import { startFakeModelServer, type FakeServer } from "../src/fake/server";
import { FakeClock } from "../src/measure/clock";
import { probeAlternate, summarizeAlternate, type AlternateStep } from "../src/probes/alternate";
import { createEngineClient } from "../src/engine/client";
import { slowStreams } from "./helpers";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

const codeWordOf = (req: IncomingChatRequest) => /code word for this conversation is (\S+)\./.exec((req.messages[0] as { content: string }).content)![1]!;

test("alternation sequence and correctness against an honest fake", async () => {
  fake = await startFakeModelServer({ script: (req) => ({ kind: "text", reasoning: "think", content: `It is ${codeWordOf(req)}` }) });
  const r = await probeAlternate(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, switches: 2, seed: 1, maxTokens: 4096 });
  expect(r.steps.map((s) => s.kind)).toEqual(["first", "same", "first", "same", "switch", "same", "switch", "same"]);
  expect(r.steps.map((s) => s.conversation)).toEqual(["A", "A", "B", "B", "A", "A", "B", "B"]);
  expect(r.steps.every((s) => s.correct === true)).toBe(true);
  expect(r.allCorrect).toBe(true);
  expect(r.targetTokens).toBe(30000);
  for (const s of r.steps) expect(Math.abs(s.promptTokens - 30000)).toBeLessThanOrEqual(600);
  expect(JSON.stringify(r)).not.toMatch(/It is|-\d{4}/);

  // Each step appends its question, and the reply comes back in that conversation's history.
  const steps = fake.requests().filter((q) => q.stream === true);
  expect(steps).toHaveLength(8);
  for (const q of steps) expect((q as { max_tokens?: number }).max_tokens).toBe(4096);
  const [a1, a2] = steps as [IncomingChatRequest, IncomingChatRequest];
  const tail = (q: IncomingChatRequest, n: number) => q.messages.slice(-n);
  expect(tail(a1, 1)).toEqual([{ role: "user", content: "Step 1. Reply with this conversation's code word only." }]);
  expect(tail(a2, 3)).toEqual([
    { role: "user", content: "Step 1. Reply with this conversation's code word only." },
    { role: "assistant", content: `It is ${codeWordOf(a1)}` },
    { role: "user", content: "Step 2. Reply with this conversation's code word only." },
  ]);
  expect(a2.messages.length).toBe(a1.messages.length + 2);
  // A and B are different conversations with different code words; step 5 continues A.
  expect(codeWordOf(steps[2]!)).not.toBe(codeWordOf(a1));
  expect(codeWordOf(steps[4]!)).toBe(codeWordOf(a1));
  expect(steps[4]!.messages.length).toBe(a2.messages.length + 2);
  expect(tail(steps[4]!, 1)).toEqual([{ role: "user", content: "Step 5. Reply with this conversation's code word only." }]);
});

test("alternation detects a crossed answer", async () => {
  // A stale engine: it answers with the code word of the previous conversation it served.
  let last: string | null = null;
  fake = await startFakeModelServer({
    script: (req) => {
      const own = codeWordOf(req);
      const answer = last ?? own;
      if (req.stream) last = own;
      return { kind: "text", content: answer };
    },
  });
  const r = await probeAlternate(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, switches: 2, seed: 1, maxTokens: 4096 });
  expect(r.steps.map((s) => [s.kind, s.correct])).toEqual([
    ["first", true],
    ["same", true],
    ["first", false],
    ["same", true],
    ["switch", false],
    ["same", true],
    ["switch", false],
    ["same", true],
  ]);
  expect(r.allCorrect).toBe(false);
});

test("alternation rejects an answer that also carries the other conversation's code word", async () => {
  const seen = new Set<string>();
  fake = await startFakeModelServer({
    script: (req) => {
      if (req.stream) seen.add(codeWordOf(req));
      return { kind: "text", content: [...seen, codeWordOf(req)].join(" ") };
    },
  });
  const r = await probeAlternate(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, switches: 1, seed: 1, maxTokens: 64 });
  // Once B is seen, every answer names both code words.
  expect(r.steps.map((s) => s.correct)).toEqual([true, true, false, false, false, false]);
  expect(r.allCorrect).toBe(false);
});

test("alternation measures each step in seconds from dispatch and reports cached tokens and medians", async () => {
  // Per streamed step: the time the server holds its headers, and the cached tokens it reports.
  const delaysMs = [9000, 1000, 9000, 1200, 4000, 1100, 5000, 1000];
  const cached = [0, 29000, 0, 29500, 3, 29900, 4, 30000];
  let step = 0;
  fake = await startFakeModelServer({
    script: (req) => (req.stream ? { kind: "text", content: codeWordOf(req), cachedTokens: cached[step++]! } : { kind: "text", content: "x" }),
  });
  const clock = new FakeClock(0);
  let n = 0;
  const client = createEngineClient({ baseUrl: fake.url, apiKey: null, fetch: slowStreams(clock, () => delaysMs[n++]!) });
  const r = await probeAlternate(client, clock, { targetTokens: 30000, switches: 2, seed: 1, maxTokens: 64 });
  expect(r.steps.map((s) => s.ttftS)).toEqual([9, 1, 9, 1.2, 4, 1.1, 5, 1]);
  expect(r.steps.map((s) => s.cachedTokens)).toEqual(cached);
  expect(r.medianSameS).toBeCloseTo(1.05, 9);
  expect(r.medianSwitchS).toBeCloseTo(4.5, 9);
  expect(r.addedDelayS).toBeCloseTo(3.45, 9);
  expect(r.allCorrect).toBe(true);
});

test("alternation marks a step with no answer text as null, which is not all correct", async () => {
  let streamed = 0;
  fake = await startFakeModelServer({
    script: (req) => {
      const third = req.stream === true && ++streamed === 3;
      return { kind: "text", content: third ? "" : codeWordOf(req), reasoning: "think", finishReason: third ? "length" : "stop" };
    },
  });
  const r = await probeAlternate(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, switches: 1, seed: 1, maxTokens: 16 });
  expect(r.steps.map((s) => s.correct)).toEqual([true, true, null, true, true, true]);
  expect(r.allCorrect).toBe(false);
});

test("summarizeAlternate computes medians and added delay", () => {
  const step = (kind: AlternateStep["kind"], ttftS: number | null): AlternateStep => ({ conversation: "A", kind, promptTokens: 30000, cachedTokens: 0, ttftS, correct: true });
  const steps = [step("first", 9), step("same", 1), step("same", 1.2), step("same", 1.1), step("switch", 4), step("switch", 5), step("switch", null)];
  const r = summarizeAlternate(steps, 30000);
  expect(r.medianSameS).toBeCloseTo(1.1, 9);
  expect(r.medianSwitchS).toBeCloseTo(4.5, 9);
  expect(r.addedDelayS).toBeCloseTo(3.4, 9);
  expect(r.allCorrect).toBe(true);
  expect(r.targetTokens).toBe(30000);
  expect(r.steps).toEqual(steps);
});

test("summarizeAlternate gives null medians without measurements, and needs every answer correct", () => {
  const r = summarizeAlternate([{ conversation: "A", kind: "first", promptTokens: 1, cachedTokens: null, ttftS: 2, correct: false }], 30000);
  expect(r).toMatchObject({ medianSameS: null, medianSwitchS: null, addedDelayS: null, allCorrect: false });
  expect(summarizeAlternate([], 30000).allCorrect).toBe(false);
});
