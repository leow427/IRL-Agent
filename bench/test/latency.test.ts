import { afterEach, expect, test } from "bun:test";
import { startFakeModelServer, type FakeServer } from "../src/fake/server";
import { FakeClock } from "../src/measure/clock";
import { judgeLatency, probeLatency } from "../src/probes/latency";
import { createEngineClient } from "../src/engine/client";
import { scriptedFetch, slowStreams } from "./helpers";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

test("judgeLatency passes only when every run is valid and under the limit", () => {
  const ok = { promptTokens: 30100, cachedTokens: 0, ttftS: 6.2, firstAnswerS: 9, valid: true };
  expect(judgeLatency([ok, ok, ok], { targetTokens: 30000, limitS: 10 }).pass).toBe(true);
  expect(judgeLatency([ok, { ...ok, ttftS: 12.4 }, ok], { targetTokens: 30000, limitS: 10 }).pass).toBe(false);
  expect(judgeLatency([ok, { ...ok, valid: false }, ok], { targetTokens: 30000, limitS: 10 }).pass).toBe(false);
  expect(judgeLatency([ok, ok, ok], { targetTokens: 30000, limitS: 10 }).worstTtftS).toBe(6.2);  expect(judgeLatency([ok, { ...ok, ttftS: 8.1 }, { ...ok, ttftS: 7.0 }], { targetTokens: 30000, limitS: 10 }).worstTtftS).toBe(8.1);
});

test("judgeLatency: a run without a first token fails, the worst ignores it, and no runs never pass", () => {
  const ok = { promptTokens: 30100, cachedTokens: 0, ttftS: 6.2, firstAnswerS: 9, valid: true };
  const r = judgeLatency([ok, { ...ok, ttftS: null, firstAnswerS: null }], { targetTokens: 30000, limitS: 10 });
  expect(r).toEqual({ targetTokens: 30000, limitS: 10, runs: [ok, { ...ok, ttftS: null, firstAnswerS: null }], worstTtftS: 6.2, pass: false });
  expect(judgeLatency([ok, { ...ok, ttftS: 10 }], { targetTokens: 30000, limitS: 10 }).pass).toBe(true);
  expect(judgeLatency([], { targetTokens: 30000, limitS: 10 })).toMatchObject({ worstTtftS: null, pass: false });
});

/** Advances 100 ms on every reading, so each event gets a distinct time. */
class TickingClock extends FakeClock {
  override now(): number {
    this.advance(100);
    return super.now();
  }
}

test("probeLatency measures cold runs at the target size", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", reasoning: "think", content: "IRLMARK-REPLY" }) });
  const r = await probeLatency(createEngineClient({ baseUrl: fake.url, apiKey: null }), new TickingClock(0), { targetTokens: 30000, runs: 3, limitS: 10, tolerance: 0.02, seed: 1 });
  expect(r.targetTokens).toBe(30000);
  expect(r.limitS).toBe(10);
  expect(r.runs).toHaveLength(3);
  for (const run of r.runs) {
    expect(Math.abs(run.promptTokens - 30000)).toBeLessThanOrEqual(600);
    expect(run.cachedTokens).toBe(0);
    expect(run.ttftS).toBeGreaterThan(0);
    expect(run.firstAnswerS!).toBeGreaterThan(run.ttftS!);
    expect(run.valid).toBe(true);
  }
  expect(r.pass).toBe(true);
  expect(r.worstTtftS).toBe(Math.max(...r.runs.map((x) => x.ttftS!)));
  expect(JSON.stringify(r)).not.toContain("IRLMARK");
  // Calibration, then three streamed runs, each with its own nonce so none can reuse a cached prefix.
  const runs = fake.requests().filter((q) => q.stream === true);
  expect(runs).toHaveLength(3);
  for (const q of runs) expect(q.stream_options?.include_usage).toBe(true);
  const sessions = runs.map((q) => (q.messages[0] as { content: string }).content.split(".")[0]);
  expect(new Set(sessions).size).toBe(3);
});

test("probeLatency marks a run invalid when the server reports cached tokens", async () => {
  fake = await startFakeModelServer({ script: (req) => ({ kind: "text", content: "ok", cachedTokens: req.stream ? 5000 : 0 }) });
  const r = await probeLatency(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, runs: 2, limitS: 10, tolerance: 0.02, seed: 1 });
  for (const run of r.runs) {
    expect(run.cachedTokens).toBe(5000);
    expect(run.valid).toBe(false);
  }
  expect(r.pass).toBe(false);
});

test("probeLatency allows up to 8 cached tokens (the boundary allowance)", async () => {
  for (const [cached, valid] of [[8, true], [9, false]] as const) {
    fake = await startFakeModelServer({ script: (req) => ({ kind: "text", content: "ok", cachedTokens: req.stream ? cached : 0 }) });
    const r = await probeLatency(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, runs: 1, limitS: 10, tolerance: 0.02, seed: 1 });
    expect(r.runs[0]!.valid).toBe(valid);
    await fake.stop();
    fake = null;
  }
});

test("probeLatency marks a run invalid when its prompt drifts out of tolerance", async () => {
  // Calibration (plain) sees 4 chars per token; the measured runs (streamed) are counted 10% higher.
  fake = await startFakeModelServer({
    script: (req) => {
      const chars = (req.messages as { content: string }[]).reduce((n, m) => n + m.content.length, 0);
      return { kind: "text", content: "ok", promptTokens: Math.ceil((chars / 4) * (req.stream ? 1.1 : 1)) };
    },
  });
  const r = await probeLatency(createEngineClient({ baseUrl: fake.url, apiKey: null }), new FakeClock(0), { targetTokens: 30000, runs: 1, limitS: 10, tolerance: 0.02, seed: 1 });
  expect(r.runs[0]!.valid).toBe(false);
  expect(r.pass).toBe(false);
});

test("probeLatency times from dispatch, so a server that holds headers until the first token is still measured", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "ok" }) });
  const clock = new FakeClock(0);
  const client = createEngineClient({ baseUrl: fake.url, apiKey: null, fetch: slowStreams(clock, () => 5000) });
  const r = await probeLatency(client, clock, { targetTokens: 30000, runs: 2, limitS: 10, tolerance: 0.02, seed: 1 });
  for (const run of r.runs) {
    expect(run.ttftS).toBe(5);
    expect(run.firstAnswerS).toBe(5);
  }
  expect(r.worstTtftS).toBe(5);
});

test("probeLatency counts a run valid when the server reports no cache fields at all", async () => {
  const usage = { prompt_tokens: 30000, completion_tokens: 1 };
  const r = await probeLatency(createEngineClient({ baseUrl: "http://scripted", apiKey: null, fetch: scriptedFetch(usage, "ok") }), new FakeClock(0), {
    targetTokens: 30000,
    runs: 1,
    limitS: 10,
    tolerance: 0.02,
    seed: 1,
  });
  expect(r.runs[0]).toMatchObject({ promptTokens: 30000, cachedTokens: null, valid: true });
  expect(r.pass).toBe(true);
});
