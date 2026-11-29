import { afterEach, expect, test } from "bun:test";
import { startFakeModelServer, type FakeServer } from "../src/fake/server";
import { FakeClock } from "../src/measure/clock";
import { probeCancel } from "../src/probes/cancel";
import { createStrataClient, type StrataClient } from "../src/strata/client";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

/** Advances the fake clock and yields a little real time so the fake server can react. The first call waits until the request is in flight. */
function fakeSleep(f: FakeServer, clock: FakeClock): (ms: number) => Promise<void> {
  let first = true;
  return async (ms) => {
    if (first) {
      first = false;
      const end = performance.now() + 2000;
      while (f.active() < 1) {
        if (performance.now() > end) throw new Error("request never became active");
        await Bun.sleep(5);
      }
    }
    clock.advance(ms);
    await Bun.sleep(10);
  };
}

const longReply = () => ({ kind: "text" as const, content: "1 ".repeat(400), chunkCount: 400, chunkDelayMs: 10 });

for (const stream of [true, false]) {
  test(`cancel probe passes when the server stops (${stream ? "stream" : "non-stream"})`, async () => {
    fake = await startFakeModelServer({ script: longReply });
    const clock = new FakeClock(0);
    const r = await probeCancel(createStrataClient({ baseUrl: fake.url, apiKey: null }), clock, {
      stream,
      abortAfterMs: 3000,
      limitS: 5,
      pollMs: 100,
      sleep: fakeSleep(fake, clock),
    });
    expect(r.stream).toBe(stream);
    expect(r.activeDuring).toBe(1);
    expect(r.limitS).toBe(5);
    expect(r.stoppedAfterS).not.toBeNull();
    expect(r.stoppedAfterS!).toBeLessThanOrEqual(5);
    expect(r.pass).toBe(true);
    expect(fake.abortedCount()).toBe(1);
    const sent = fake.requests();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.messages).toEqual([{ role: "user", content: "Write the whole numbers from 1 to 5000, separated by spaces." }]);
    expect((sent[0] as { max_tokens?: number }).max_tokens).toBe(8192);
    expect(sent[0]!.model).toBe("fake-model");
    expect(sent[0]!.stream).toBe(stream);
  });
}

test("cancel probe fails when the server keeps generating", async () => {
  fake = await startFakeModelServer({ script: longReply, simulateNoCancel: true });
  const clock = new FakeClock(0);
  const r = await probeCancel(createStrataClient({ baseUrl: fake.url, apiKey: null }), clock, {
    stream: true,
    abortAfterMs: 3000,
    limitS: 5,
    pollMs: 100,
    sleep: fakeSleep(fake, clock),
  });
  expect(r.activeDuring).toBe(1);
  expect(r.stoppedAfterS).toBeNull();
  expect(r.pass).toBe(false);
  expect(clock.now()).toBeGreaterThanOrEqual(3000 + 5000);
});

test("cancel probe surfaces an upstream error instead of measuring", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "error", status: 503, body: "loading" }) });
  const clock = new FakeClock(0);
  const sleep = async (ms: number) => {
    const end = performance.now() + 2000;
    while (fake!.requestCount() < 1 && performance.now() < end) await Bun.sleep(5);
    await Bun.sleep(50); // the error reply is sent as soon as the request is counted
    clock.advance(ms);
  };
  const p = probeCancel(createStrataClient({ baseUrl: fake.url, apiKey: null }), clock, { stream: true, abortAfterMs: 3000, limitS: 5, pollMs: 100, sleep });
  expect(p).rejects.toThrow("upstream returned HTTP 503");
  await p.catch(() => {});
});

/**
 * A scripted client with no server: telemetry readings come from `readings` in order (the first is activeDuring,
 * the last repeats), and each reading after the first takes `readMs` on the fake clock.
 */
function scripted(clock: FakeClock, readings: number[], readMs = 0) {
  let i = 0;
  let aborted = false;
  const client: StrataClient = {
    baseUrl: "http://scripted",
    chat: (_req, signal) =>
      new Promise((_ok, fail) =>
        signal?.addEventListener("abort", () => {
          aborted = true;
          fail(new Error("aborted"));
        }),
      ),
    modelId: async () => "m",
    activeRequests: async () => {
      if (i > 0) clock.advance(readMs);
      return readings[Math.min(i++, readings.length - 1)]!;
    },
    health: async () => true,
  };
  return { client, aborted: () => aborted, reads: () => i };
}

const runScripted = (clock: FakeClock, client: StrataClient, limitS = 5) =>
  probeCancel(client, clock, { stream: true, abortAfterMs: 3000, limitS, pollMs: 100, sleep: async (ms) => clock.advance(ms) });

/** activeDuring 1, then `busyPolls` readings of 1 after the abort, then 0. */
const stopsAfter = (busyPolls: number) => [1, ...Array<number>(busyPolls).fill(1), 0];

test("cancel timing: stoppedAfterS is the time of the poll that first read 0", async () => {
  const clock = new FakeClock(0);
  const s = scripted(clock, stopsAfter(3));
  const r = await runScripted(clock, s.client);
  expect(r).toEqual({ stream: true, activeDuring: 1, stoppedAfterS: 0.3, limitS: 5, pass: true });
  expect(s.reads()).toBe(5);
  expect(s.aborted()).toBe(true);
  expect(clock.now()).toBe(3300);
});

test("cancel timing: a stop read exactly at the limit passes, one poll later fails with null", async () => {
  let clock = new FakeClock(0);
  const atLimit = await runScripted(clock, scripted(clock, stopsAfter(50)).client);
  expect(atLimit.stoppedAfterS).toBe(5);
  expect(atLimit.pass).toBe(true);

  clock = new FakeClock(0);
  const s = scripted(clock, stopsAfter(51));
  const late = await runScripted(clock, s.client);
  expect(late.stoppedAfterS).toBeNull();
  expect(late.pass).toBe(false);
  expect(s.reads()).toBe(52); // activeDuring plus polls at 0, 0.1, ..., 5.0 s; the zero at 5.1 s is never read
});

test("cancel timing: nothing active before the abort fails even if it reads 0 at once", async () => {
  const clock = new FakeClock(0);
  const r = await runScripted(clock, scripted(clock, [0, 0]).client);
  expect(r.activeDuring).toBe(0);
  expect(r.stoppedAfterS).toBe(0);
  expect(r.pass).toBe(false);
});

test("cancel timing: a telemetry reply that arrives late cannot pass", async () => {
  const clock = new FakeClock(0);
  const r = await runScripted(clock, scripted(clock, [1, 0], 6000).client);
  expect(r.stoppedAfterS).toBe(6);
  expect(r.pass).toBe(false);
});

test("cancel timing: a telemetry read that never answers is cut off at the limit", async () => {
  const clock = new FakeClock(0);
  const s = scripted(clock, [1]);
  let reads = 0;
  s.client.activeRequests = (signal) => {
    if (reads++ === 0) return Promise.resolve(1);
    return new Promise((_ok, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
  };
  const started = performance.now();
  const r = await runScripted(clock, s.client, 0.2);
  expect(performance.now() - started).toBeLessThan(2000);
  expect(r.stoppedAfterS).toBeNull();
  expect(r.pass).toBe(false);
  expect(reads).toBe(2); // a read that times out ends the probe; it is not retried
  expect(s.aborted()).toBe(true);
});

test("cancel timing: the request is aborted when the first telemetry read fails", async () => {
  const clock = new FakeClock(0);
  const s = scripted(clock, [1]);
  s.client.activeRequests = async () => {
    throw new Error("upstream returned HTTP 404");
  };
  let err: unknown = null;
  await runScripted(clock, s.client).catch((e) => (err = e));
  expect((err as Error).message).toBe("upstream returned HTTP 404");
  expect(s.aborted()).toBe(true);
});
