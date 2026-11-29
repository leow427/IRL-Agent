import { afterEach, expect, test } from "bun:test";
import { main, type CliIo } from "../src/cli";
import { startFakeModelServer, type FakeReply, type FakeServer } from "../src/fake/server";
import { FakeClock } from "../src/measure/clock";
import { markerFor, markerPatterns, seedCheck, sendMarkers } from "../src/markers/markers";
import { createStrataClient } from "../src/strata/client";

const SEED = "seed-0123456789ab";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

/** Advances the fake clock, yielding briefly so the fake server keeps running. */
const fakeSleep = (clock: FakeClock) => async (ms: number) => {
  clock.advance(ms);
  await Bun.sleep(1);
};

function makeIo(env: Record<string, string | undefined>) {
  const clock = new FakeClock(0);
  const out: string[] = [];
  const written = new Map<string, unknown>();
  const io: CliIo = {
    env,
    stdout: (l) => out.push(l),
    stderr: (l) => out.push(l),
    writeJson: async (path, value) => void written.set(path, JSON.parse(JSON.stringify(value))),
    clock,
    sleep: fakeSleep(clock),
  };
  return { io, out, written, everything: () => [...out, JSON.stringify([...written])].join("\n") };
}

const slowText = () => ({ kind: "text" as const, content: "fake reply", chunkCount: 4, chunkDelayMs: 20 });
const stall = { kind: "stall" as const, chunksBeforeStall: 0 };
/** Generation at these request indices runs until the client aborts, so plain-aborted always sees it active. */
const stallAt =
  (...indices: number[]) =>
  (_r: unknown, i: number) =>
    indices.includes(i) ? stall : slowText();

test("markers are deterministic, distinct and seed-dependent", () => {
  expect(markerFor(SEED, 0)).toBe(markerFor(SEED, 0));
  expect(markerFor(SEED, 0)).not.toBe(markerFor(SEED, 1));
  expect(markerFor(SEED, 0)).not.toBe(markerFor("seed-other-6789ab", 0));
  expect(markerFor(SEED, 0)).toMatch(/^IRLMK[0-9A-F]{20}$/);
});

test("markers match known answers for HMAC-SHA256(seed, index)", () => {
  expect(markerFor(SEED, 0)).toBe("IRLMK3F4900C6346FA5572339");
  expect(markerFor(SEED, 1)).toBe("IRLMKD4C276BFE50D070C2806");
});

/** HMAC-SHA256("seed-0123456789ab", "seed-check"), first 8 hex characters, computed with openssl. */
const CHECK_LINE = "seed check: d42832db";

test("seedCheck matches its known answer and is no marker's hex", () => {
  expect(seedCheck(SEED)).toBe("d42832db");
  expect(seedCheck("seed-other-6789ab")).not.toBe("d42832db");
  for (let i = 0; i < 100; i++) expect(markerFor(SEED, i).toLowerCase()).not.toContain(seedCheck(SEED));
});

test("cli: markers prints the seed check once, before any request, and refuses a bad seed without one", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const t = makeIo({ MY_SEED: SEED });
  let requestsAtCheck = -1;
  const stderr = t.io.stderr;
  t.io.stderr = (l) => {
    if (l.startsWith("seed check:")) requestsAtCheck = fake!.requestCount();
    stderr(l);
  };
  expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake.url], t.io)).toBe(0);
  expect(t.out.filter((l) => l === CHECK_LINE)).toHaveLength(1);
  expect(requestsAtCheck).toBe(0);
  expect(t.everything()).not.toContain(SEED);
  for (let i = 0; i < 5; i++) expect(t.everything()).not.toContain(markerFor(SEED, i));
  for (const env of [{ MY_SEED: "0123456789abcde" }, {}]) {
    const bad = makeIo(env);
    expect(await main(["markers", "--seed-env", "MY_SEED", "--base-url", fake.url], bad.io)).toBe(2);
    expect(bad.everything()).not.toContain("seed check");
  }
});

test("utf16le pattern interleaves zero bytes", () => {
  expect([...markerPatterns("AB").utf16le]).toEqual([0x41, 0, 0x42, 0]);
  expect([...markerPatterns("AB").utf8]).toEqual([0x41, 0x42]);
});

test("sendMarkers covers every path, honours firstIndex, and its result holds no marker", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const client = createStrataClient({ baseUrl: fake.url, apiKey: null });
  const outcomes: [number, string][] = [];
  const result = await sendMarkers(client, { seed: SEED, perPath: 1, firstIndex: 10, onPlainAborted: (i, o) => outcomes.push([i, o]) });
  expect(result.sent).toEqual([
    { index: 10, path: "plain", status: 200 },
    { index: 11, path: "stream", status: 200 },
    { index: 12, path: "stream-aborted", status: 200 },
    { index: 13, path: "plain-aborted", status: null },
    { index: 14, path: "long", status: 200 },
  ]);
  const requests = fake.requests();
  expect(requests).toHaveLength(5);
  requests.forEach((r, i) => expect(JSON.stringify(r.messages)).toContain(markerFor(SEED, 10 + i)));
  expect(requests.map((r) => r.stream === true)).toEqual([false, true, true, false, true]);
  const longChars = (requests[4]!.messages as { content: string }[]).reduce((n, m) => n + m.content.length, 0);
  expect(longChars).toBeGreaterThanOrEqual(80_000);
  // Both aborted paths cancel generation that is still running.
  expect(fake.abortedCount()).toBe(2);
  expect(outcomes).toEqual([[13, "clean"]]);
  const json = JSON.stringify(result);
  for (let i = 0; i < 20; i++) expect(json).not.toContain(markerFor(SEED, i));
  expect(json).not.toContain(SEED);
});

test("sendMarkers numbers markers in path order and records an upstream error status", async () => {
  fake = await startFakeModelServer({ script: (_r, i) => (i === 1 ? { kind: "error", status: 503, body: { error: { message: "busy" } } } : stallAt(6, 7)(_r, i)) });
  const client = createStrataClient({ baseUrl: fake.url, apiKey: null });
  const result = await sendMarkers(client, { seed: SEED, perPath: 2 });
  expect(result.sent.map((s) => `${s.index}:${s.path}`)).toEqual([
    "0:plain", "1:plain", "2:stream", "3:stream", "4:stream-aborted", "5:stream-aborted", "6:plain-aborted", "7:plain-aborted", "8:long", "9:long",
  ]);
  expect(result.sent.map((s) => s.status)).toEqual([200, 503, 200, 200, 200, 200, null, null, 200, 200]);
});

test("sendMarkers records null when upstream cannot be reached", async () => {
  // A fetch that always fails, so no real connection is attempted (polling a closed port floods the OS).
  const refused = Object.assign(async () => Promise.reject(new TypeError("connection refused")), { preconnect: fetch.preconnect });
  const client = createStrataClient({ baseUrl: "http://127.0.0.1:9", apiKey: null, fetch: refused });
  const outcomes: [number, string][] = [];
  const clock = new FakeClock(0);
  const result = await sendMarkers({ ...client, modelId: async () => "m" }, { seed: SEED, perPath: 1, onPlainAborted: (i, o) => outcomes.push([i, o]), clock, sleep: fakeSleep(clock) });
  expect(result.sent.map((s) => s.status)).toEqual([null, null, null, null, null]);
  expect(outcomes).toEqual([[3, "not sent: upstream never idle"]]);
});

test("cli: markers writes --out, exits 0, and never shows the seed or a marker", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const t = makeIo({ MY_SEED: SEED });
  expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--first-index", "3", "--base-url", fake.url, "--out", "sent.json"], t.io)).toBe(0);
  expect((t.written.get("sent.json") as { sent: unknown[] }).sent).toHaveLength(5);
  expect(t.everything()).not.toContain(SEED);
  for (let i = 0; i < 10; i++) expect(t.everything()).not.toContain(markerFor(SEED, i));
});

test("cli: markers exits 1 when a request did not get HTTP 200", async () => {
  fake = await startFakeModelServer({ script: (_r, i) => (i === 0 ? { kind: "error", status: 503, body: { error: { message: "busy" } } } : stallAt(3)(_r, i)) });
  const t = makeIo({ MY_SEED: SEED });
  expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake.url, "--out", "sent.json"], t.io)).toBe(1);
});

test("plain-aborted records the real status when the reply arrives before any activity is seen", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "fast" }) });
  const client = createStrataClient({ baseUrl: fake.url, apiKey: null });
  const outcomes: [number, string][] = [];
  // Telemetry that never reports activity, so the reply wins the race.
  const result = await sendMarkers({ ...client, activeRequests: async () => 0 }, { seed: SEED, perPath: 1, onPlainAborted: (i, o) => outcomes.push([i, o]) });
  expect(result.sent[3]).toEqual({ index: 3, path: "plain-aborted", status: 200 });
  expect(outcomes).toEqual([[3, "reply completed before the abort"]]);
});

test("cli: markers without --out prints the result and writes no file", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const t = makeIo({ MY_SEED: SEED });
  expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake.url], t.io)).toBe(0);
  expect(t.written.size).toBe(0);
  expect((JSON.parse(t.out[t.out.length - 1]!) as { sent: unknown[] }).sent).toHaveLength(5);
  expect(t.everything()).not.toContain(SEED);
  for (let i = 0; i < 5; i++) expect(t.everything()).not.toContain(markerFor(SEED, i));
});

test("cli: markers exits 1 when the plain-aborted request cannot reach upstream", async () => {
  fake = await startFakeModelServer({ script: slowText });
  const realFetch = globalThis.fetch;
  let chats = 0;
  // The fourth chat (plain-aborted at --per-path 1) fails as an unreachable upstream does; everything else is served.
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/v1/chat/completions") && ++chats === 4) throw new TypeError("connection refused");
      return realFetch(input, init);
    },
    { preconnect: realFetch.preconnect },
  );
  try {
    const t = makeIo({ MY_SEED: SEED });
    expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake.url], t.io)).toBe(1);
    expect((JSON.parse(t.out[t.out.length - 1]!) as { sent: { status: number | null }[] }).sent.map((s) => s.status)).toEqual([200, 200, 200, null, 200]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("cli: markers refuses a short or missing seed", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const cases: [string[], Record<string, string>][] = [
    [["--seed-env", "MY_SEED", "--out", "s.json"], { MY_SEED: "short-seed-123" }],
    [["--seed-env", "MY_SEED", "--out", "s.json"], {}],
    [["--out", "s.json"], { MY_SEED: SEED }],
  ];
  for (const [argv, env] of cases) {
    const t = makeIo(env);
    expect(await main(["markers", ...argv, "--base-url", fake.url], t.io)).toBe(2);
    expect(t.everything()).not.toContain("short-seed-123");
    expect(t.everything()).not.toContain(SEED);
    expect(t.written.size).toBe(0);
  }
  expect(fake.requestCount()).toBe(0);
});

test("cli: markers accepts a 16-character seed and refuses 15", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  for (const [seed, code] of [["0123456789abcdef", 0], ["0123456789abcde", 2]] as const) {
    const t = makeIo({ MY_SEED: seed });
    expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake.url, "--out", "s.json"], t.io)).toBe(code);
    expect(t.everything()).not.toContain(seed);
  }
});

test("cli: a marker echoed in replies, error bodies and error codes never reaches the result or the console", async () => {
  const markerIn = (r: { messages: unknown[] }) => /IRLMK[0-9A-F]{20}/.exec(JSON.stringify(r.messages))![0];
  fake = await startFakeModelServer({
    script: (r, i) =>
      i === 6
        ? stall
        : i % 2 === 0
        ? { kind: "text", content: `${markerIn(r)} ${markerIn(r)}`, chunkCount: 4, chunkDelayMs: 5 }
        : { kind: "error", status: 503, body: { error: { code: markerIn(r), message: markerIn(r) } } },
  });
  const t = makeIo({ MY_SEED: SEED });
  expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "2", "--base-url", fake.url, "--out", "sent.json"], t.io)).toBe(1);
  expect((t.written.get("sent.json") as { sent: { status: number | null }[] }).sent.map((s) => s.status)).toEqual([200, 503, 200, 503, 200, 503, null, 503, 200, 503]);
  expect(t.everything()).not.toContain("IRLMK");
});

/** Replaces fetch for the test: telemetry reads answer with `telemetry()`, everything else goes to the fake server. */
async function withTelemetry(telemetry: () => Response, body: () => Promise<void>): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith("/v1/telemetry") ? telemetry() : realFetch(input, init)),
    { preconnect: realFetch.preconnect },
  );
  try {
    await body();
  } finally {
    globalThis.fetch = realFetch;
  }
}

test("cli: markers exits 1 when telemetry is missing, so plain-aborted cannot abort", async () => {
  fake = await startFakeModelServer({ script: slowText });
  // slowText, not a stall: plain-aborted is never sent, so request 3 is the long one.
  await withTelemetry(
    () => Response.json({ error: { message: "not found" } }, { status: 404 }),
    async () => {
      const t = makeIo({ MY_SEED: SEED });
      expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake!.url], t.io)).toBe(1);
      expect((JSON.parse(t.out[t.out.length - 1]!) as { sent: { status: number | null }[] }).sent[3]!.status).toBeNull();
    },
  );
  // Idle was never seen, so the plain-aborted request was never sent.
  expect(fake.requestCount()).toBe(4);
});

test("cli: markers exits 1 when an earlier request stays active, and never counts that activity as ours", async () => {
  fake = await startFakeModelServer({ script: slowText });
  // slowText, not a stall: plain-aborted is never sent, so request 3 is the long one.
  await withTelemetry(
    () => Response.json({ work: { active: 1 } }),
    async () => {
      const t = makeIo({ MY_SEED: SEED });
      expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake!.url], t.io)).toBe(1);
    },
  );
  expect(fake.requestCount()).toBe(4);
});

test("plain-aborted keeps polling through failed telemetry reads", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const client = createStrataClient({ baseUrl: fake.url, apiKey: null });
  let reads = 0;
  // Every other read fails, the idle read and the activity read included.
  const flaky = { ...client, activeRequests: async () => (++reads % 2 === 1 ? Promise.reject(new Error("telemetry down")) : client.activeRequests()) };
  const outcomes: [number, string][] = [];
  const clock = new FakeClock(0);
  const result = await sendMarkers(flaky, { seed: SEED, perPath: 1, onPlainAborted: (i, o) => outcomes.push([i, o]), clock, sleep: fakeSleep(clock) });
  expect(result.sent[3]).toEqual({ index: 3, path: "plain-aborted", status: null });
  expect(outcomes).toEqual([[3, "clean"]]);
});

test("cli: markers exits 1 when plain-aborted gets a full reply instead of being aborted", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "fast" }) });
  // Telemetry stays idle, so the reply arrives before any activity is seen and is recorded as 200.
  await withTelemetry(
    () => Response.json({ work: { active: 0 } }),
    async () => {
      const t = makeIo({ MY_SEED: SEED });
      expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake!.url], t.io)).toBe(1);
      expect((JSON.parse(t.out[t.out.length - 1]!) as { sent: { status: number | null }[] }).sent.map((s) => s.status)).toEqual([200, 200, 200, 200, 200]);
    },
  );
});

/** Runs `markers --per-path 1` with telemetry answered by `telemetry()`, and returns its exit code and stderr lines. */
async function markersWithTelemetry(telemetry: () => Response): Promise<{ code: number; err: string[]; all: string }> {
  let res: { code: number; err: string[]; all: string } | null = null;
  await withTelemetry(telemetry, async () => {
    const t = makeIo({ MY_SEED: SEED });
    const code = await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake!.url], t.io);
    res = { code, err: t.out.filter((l) => !l.startsWith("{")), all: t.everything() };
  });
  return res!;
}

const SUMMARY = "error: markers failed: 1 of 5 requests did not get HTTP 200 or, for plain-aborted, a clean abort";

test("cli: markers explains each plain-aborted marker that was not cleanly aborted, without the marker", async () => {
  const cases: [() => FakeReply, () => Response, string][] = [
    [slowText, () => Response.json({ error: { message: "not found" } }, { status: 404 }), "not sent: upstream never idle"],
    // Idle but never active, while the fake keeps generating: the wait runs out.
    [() => stall, () => Response.json({ work: { active: 0 } }), "no activity seen"],
    [() => ({ kind: "text", content: "fast" }), () => Response.json({ work: { active: 0 } }), "reply completed before the abort"],
    [() => ({ kind: "error", status: 503, body: { error: { message: "busy" } } }), () => Response.json({ work: { active: 0 } }), "request failed before any activity"],
  ];
  for (const [reply, telemetry, reason] of cases) {
    // Only the plain-aborted request (non-streamed, with the long max_tokens) gets the case's reply.
    fake = await startFakeModelServer({ script: (r) => ((r as { max_tokens?: number }).max_tokens === 2048 ? reply() : slowText()) });
    const { code, err, all } = await markersWithTelemetry(telemetry);
    expect(code).toBe(1);
    expect(err).toEqual([CHECK_LINE, `plain-aborted marker 3: ${reason}`, SUMMARY]);
    expect(all).not.toContain("IRLMK");
    expect(all).not.toContain(SEED);
    await fake.stop();
    fake = null;
  }
});

test("cli: markers prints no reason or summary when every marker passes", async () => {
  fake = await startFakeModelServer({ script: stallAt(3) });
  const t = makeIo({ MY_SEED: SEED });
  expect(await main(["markers", "--seed-env", "MY_SEED", "--per-path", "1", "--base-url", fake.url], t.io)).toBe(0);
  expect(t.out.filter((l) => !l.startsWith("{"))).toEqual([CHECK_LINE]);
});
