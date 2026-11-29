import { expect, test } from "bun:test";
import { FakeClock, systemClock } from "../src/measure/clock";
import { deriveRates, measureChatStream } from "../src/measure/stream";

type Step = { at: number; text: string } | { at: number; error: true };

/** A stream that advances the clock to each step's time when the reader asks for it. */
function scripted(clock: FakeClock, steps: Step[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(c) {
        const s = steps[i++];
        if (!s) return c.close();
        clock.advance(s.at - clock.now());
        if ("error" in s) c.error(new Error("connection reset"));
        else c.enqueue(enc.encode(s.text));
      },
    },
    { highWaterMark: 0 },
  );
}

const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const delta = (d: Record<string, unknown>, finish: string | null = null) => ev({ choices: [{ index: 0, delta: d, finish_reason: finish }] });
const usageChunk = ev({
  choices: [],
  usage: { prompt_tokens: 1234, completion_tokens: 3 },
  timings: { prompt_n: 1234, prompt_ms: 400, predicted_n: 3, predicted_ms: 450, cache_n: 0 },
});

test("FakeClock starts where told and advances", () => {
  const c = new FakeClock(5);
  c.advance(10);
  expect(c.now()).toBe(15);
  expect(new FakeClock().now()).toBe(0);
  expect(typeof systemClock.now()).toBe("number");
});

test("ttft ignores role-only chunks and counts reasoning; first answer counts content", async () => {
  const clock = new FakeClock(0);
  const body = scripted(clock, [
    { at: 100, text: delta({ role: "assistant" }) },
    { at: 300, text: ": keep-alive\n\n" + delta({ content: "" }) },
    { at: 500, text: delta({ reasoning_content: "think" }) },
    { at: 900, text: delta({ content: "hi" }, "stop") },
    { at: 950, text: usageChunk },
    { at: 960, text: "data: [DONE]\n\n" },
  ]);
  const m = await measureChatStream(body, clock, 0);
  expect(m.ttftMs).toBe(500);
  expect(m.firstAnswerMs).toBe(900);
  expect(m.maxGapMs).toBe(400);
  expect(m.totalMs).toBe(960);
  expect(m.completed).toBe(true);
  expect(m.finishReason).toBe("stop");
  expect(m.usage?.prompt_tokens).toBe(1234);
  expect(m.timings?.prompt_ms).toBe(400);
  expect(m.answer).toBeUndefined();
});

test("a tool-call delta counts for ttft and first answer", async () => {
  const clock = new FakeClock(1000);
  const body = scripted(clock, [
    { at: 1200, text: delta({ tool_calls: [{ index: 0, function: { name: "f", arguments: "" } }] }) },
    { at: 1300, text: "data: [DONE]\n\n" },
  ]);
  const m = await measureChatStream(body, clock, 1000);
  expect(m.ttftMs).toBe(200);
  expect(m.firstAnswerMs).toBe(200);
  expect(m.maxGapMs).toBeNull();
});

test("a delta in the reasoning field counts for ttft", async () => {
  const clock = new FakeClock(0);
  const body = scripted(clock, [
    { at: 40, text: delta({ reasoning: "r" }) },
    { at: 90, text: delta({ content: "a" }) },
    { at: 95, text: "data: [DONE]\n\n" },
  ]);
  const m = await measureChatStream(body, clock, 0);
  expect(m.ttftMs).toBe(40);
  expect(m.firstAnswerMs).toBe(90);
});

test("stream ending without [DONE] gives completed false and does not throw", async () => {
  const clock = new FakeClock(0);
  const m = await measureChatStream(scripted(clock, [{ at: 50, text: delta({ content: "a" }) }, { at: 70, text: "data: {not json\n\n" }]), clock, 0);
  expect(m.completed).toBe(false);
  expect(m.ttftMs).toBe(50);
  expect(m.totalMs).toBe(70);
});

test("a stream that errors mid-reply gives completed false and does not throw", async () => {
  const clock = new FakeClock(0);
  const m = await measureChatStream(scripted(clock, [{ at: 50, text: delta({ content: "a" }) }, { at: 80, error: true }]), clock, 0);
  expect(m.completed).toBe(false);
  expect(m.ttftMs).toBe(50);
  expect(m.totalMs).toBe(80);
  expect(m.usage).toBeNull();
});

test("answer is collected only when asked", async () => {
  const steps = () => [
    { at: 10, text: delta({ reasoning_content: "r" }) },
    { at: 20, text: delta({ content: "Hel" }) + delta({ content: "lo" }) },
    { at: 30, text: "data: [DONE]\n\n" },
  ];
  const c1 = new FakeClock();
  expect((await measureChatStream(scripted(c1, steps()), c1, 0, { collectAnswer: true })).answer).toBe("Hello");
  const c2 = new FakeClock();
  expect((await measureChatStream(scripted(c2, steps()), c2, 0)).answer).toBeUndefined();
});

test("deriveRates follows the protocol formulas", () => {
  const r = deriveRates(
    { prompt_tokens: 30012, completion_tokens: 118 },
    { prompt_n: 30012, prompt_ms: 4210.5, predicted_n: 118, predicted_ms: 1503.2, cache_n: 0 },
  );
  expect(r.promptTps).toBeCloseTo(7127.9, 0);
  expect(r.decodeTps).toBeCloseTo(78.5, 0);
  expect(r.cachedTokens).toBe(0);
  expect(deriveRates(null, { prompt_n: 0, prompt_ms: 10 }).promptTps).toBeNull();
  expect(deriveRates(null, { predicted_n: 5, predicted_ms: 0 }).decodeTps).toBeNull();
  expect(deriveRates({ prompt_tokens: 1, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 7 } }, { cache_n: 3 }).cachedTokens).toBe(7);
  expect(deriveRates({ prompt_tokens: 1, completion_tokens: 1 }, { cache_n: 3 }).cachedTokens).toBe(3);
  // Cached tokens never enter the prompt-rate numerator.
  const cached = deriveRates(
    { prompt_tokens: 30012, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 30000 } },
    { prompt_n: 12, prompt_ms: 10, cache_n: 30000 },
  );
  expect(cached.promptTps).toBeCloseTo(1200, 5);
  expect(cached.cachedTokens).toBe(30000);
  expect(deriveRates(null, null)).toEqual({ promptTps: null, decodeTps: null, cachedTokens: null });
});
