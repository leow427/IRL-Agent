import { afterEach, expect, test } from "bun:test";
import { DEFAULT_BASE_URL, main, type CliIo } from "../src/cli";
import { DEFAULT_PORT } from "../src/commands/fake";
import { startFakeModelServer, type FakeServer } from "../src/fake/server";
import { FakeClock } from "../src/measure/clock";

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.stop();
  fake = null;
});

type TestIo = CliIo & { out: string[]; err: string[]; written: Map<string, unknown>; clock: FakeClock };

function makeIo(env: Record<string, string | undefined> = {}, sleep?: (ms: number, clock: FakeClock) => Promise<void>): TestIo {
  const clock = new FakeClock(0);
  const io: TestIo = {
    env,
    out: [],
    err: [],
    written: new Map(),
    clock,
    stdout: (l) => io.out.push(l),
    stderr: (l) => io.err.push(l),
    writeJson: async (path, value) => {
      io.written.set(path, JSON.parse(JSON.stringify(value)));
    },
    sleep: (ms) => (sleep ? sleep(ms, clock) : Promise.resolve(clock.advance(ms))),
  };
  return io;
}

const everything = (io: TestIo) => [...io.out, ...io.err, JSON.stringify([...io.written])].join("\n");

async function until(cond: () => boolean, deadlineMs = 2000): Promise<void> {
  const end = performance.now() + deadlineMs;
  while (!cond()) {
    if (performance.now() > end) throw new Error("condition not met before the deadline");
    await Bun.sleep(5);
  }
}

test("cli: usage writes JSON to --out and exits 0", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "IRLMARK-REPLY-1" }), apiKey: "IRLKEY-1" });
  const io = makeIo({ MY_KEY: "IRLKEY-1" });
  const code = await main(["usage", "--base-url", fake.url, "--api-key-env", "MY_KEY", "--out", "result.json"], io);
  expect(code).toBe(0);
  const result = io.written.get("result.json") as Record<string, { usage: boolean }>;
  expect(result.plain!.usage).toBe(true);
  expect(result.streamIncludeUsage!.usage).toBe(true);
  expect(result.streamNoOption!.usage).toBe(false);
  expect(io.err).toEqual([]);
  expect(everything(io)).not.toContain("IRLKEY");
  expect(everything(io)).not.toContain("IRLMARK");
  expect(everything(io)).not.toContain("Count from");
});

test("cli: the key comes from ENGINE_API_KEY by default", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "ok" }), apiKey: "IRLKEY-2" });
  const io = makeIo({ ENGINE_API_KEY: "IRLKEY-2" });
  expect(await main(["usage", "--base-url", fake.url], io)).toBe(0);
  expect(io.written.size).toBe(0);
  expect(everything(io)).not.toContain("IRLKEY");
});

test("cli: unknown command prints usage to stderr and exits 2", async () => {
  for (const argv of [["frobnicate"], []]) {
    const io = makeIo();
    expect(await main(argv, io)).toBe(2);
    expect(io.out).toEqual([]);
    expect(io.err.join("\n")).toContain("usage:");
  }
});

test("cli: upstream 401 exits 2 with the status in stderr", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "ok" }), apiKey: "IRLKEY-3" });
  const io = makeIo({ ENGINE_API_KEY: "wrong" });
  expect(await main(["usage", "--base-url", fake.url, "--out", "r.json"], io)).toBe(2);
  expect(io.err.join("\n")).toContain("HTTP 401");
  expect(everything(io)).not.toContain("invalid api key");
  expect(everything(io)).not.toContain("wrong");
  expect(io.written.size).toBe(0);
});

test("cli: an upstream error body never reaches the output, only the status and code", async () => {
  fake = await startFakeModelServer({
    script: (_r, i) =>
      i === 0
        ? { kind: "error", status: 503, body: { error: { code: "model_unavailable", message: "IRLMARK-BODY-3" } } }
        : { kind: "error", status: 503, body: "IRLMARK-BODY-4" },
  });
  for (const expected of ["HTTP 503 (model_unavailable)", "HTTP 503"]) {
    const io = makeIo();
    expect(await main(["usage", "--base-url", fake.url], io)).toBe(2);
    expect(io.err.join("\n")).toContain(expected);
    expect(everything(io)).not.toContain("IRLMARK");
  }
});

test("cli: --api-key is rejected as an option", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "ok" }) });
  const cases: [string[], string][] = [
    [["usage", "--api-key", "IRLKEY-4"], "Unknown option '--api-key'"],
    [["usage", "--api-key=IRLKEY-4"], "Unknown option '--api-key'"],
    [["cancel", "--api-key", "IRLKEY-4"], "Unknown option '--api-key'"],
    [["usage", "IRLKEY-4"], "this command takes no positional arguments"],
  ];
  for (const [argv, reason] of cases) {
    const io = makeIo();
    expect(await main([...argv, "--base-url", fake.url], io)).toBe(2);
    expect(io.err[0]).toBe(`error: ${reason}`);
    expect(everything(io)).not.toContain("IRLKEY");
  }
  expect(fake.requestCount()).toBe(0);
});

test("cli: a plain chat reply that is not JSON exits 2 without the body text", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "error", status: 200, body: "IRLMARK-BODY-7 {" }) });
  const io = makeIo();
  expect(await main(["usage", "--base-url", fake.url, "--out", "r.json"], io)).toBe(2);
  expect(io.err).toEqual(["error: upstream sent a non-JSON plain chat reply"]);
  expect(io.written.size).toBe(0);
  expect(everything(io)).not.toContain("IRLMARK");
});

test("cli: invalid option values exit 2", async () => {
  for (const argv of [["cancel", "--runs", "0"], ["cancel", "--limit-s", "abc"], ["cancel", "--abort-after-ms", "-1"], ["fake", "--port", "99999"], ["fake", "--busy-status", "200"]]) {
    const io = makeIo();
    expect(await main(argv, io)).toBe(2);
    expect(io.err.length).toBeGreaterThan(0);
  }
});

test("cli: cancel runs the probe --runs times and exits 0 when every run passes, 1 otherwise", async () => {
  const sleep = async (ms: number, clock: FakeClock) => {
    // The abort wait: hold it until the request is in flight, so activeDuring is observed.
    if (ms === 3000) await until(() => fake!.active() >= 1);
    clock.advance(ms);
    await Bun.sleep(10);
  };
  const longReply = () => ({ kind: "text" as const, content: "1 ".repeat(400), chunkCount: 400, chunkDelayMs: 10 });

  fake = await startFakeModelServer({ script: longReply });
  let io = makeIo({}, sleep);
  expect(await main(["cancel", "--base-url", fake.url, "--runs", "2", "--out", "c.json"], io)).toBe(0);
  const result = io.written.get("c.json") as { pass: boolean; runs: { pass: boolean; stream: boolean; limitS: number }[] };
  expect(result.pass).toBe(true);
  expect(result.runs.map((r) => [r.pass, r.stream, r.limitS])).toEqual([
    [true, true, 5],
    [true, true, 5],
  ]);
  expect(fake.requestCount()).toBe(2);
  await fake.stop();

  fake = await startFakeModelServer({ script: longReply, simulateNoCancel: true });
  io = makeIo({}, sleep);
  expect(await main(["cancel", "--base-url", fake.url, "--runs", "1", "--non-stream", "--limit-s", "2"], io)).toBe(1);
  expect(fake.requests()[0]!.stream).toBe(false);
});

test("cli: fake --busy-status answers with the section 7.2 example and prints one line per request", async () => {
  const interrupt = new AbortController();
  const io = { ...makeIo(), interrupt: interrupt.signal };
  const running = main(["fake", "--port", "0", "--busy-status", "503"], io);
  await until(() => io.out.length > 0);
  const url = /http:\/\/127\.0\.0\.1:\d+/.exec(io.out[0]!)?.[0];
  expect(url).toBeDefined();
  const post = () =>
    fetch(`${url}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "IRLMARK-PROMPT" }] }) });
  for (let i = 0; i < 2; i++) {
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: {
        code: "machine_busy",
        message: "The machine is in use until 3:00 PM. You are 1st in line.",
        details: { free_at: "2026-12-01T21:00:00Z", queue_position: 1 },
      },
    });
  }
  expect(io.out.slice(1)).toEqual(["request 1 -> 503", "request 2 -> 503"]);
  interrupt.abort();
  expect(await running).toBe(0);
  expect(everything(io)).not.toContain("IRLMARK");
});

test("cli: fake without --busy-status replies with the fake reply", async () => {
  const interrupt = new AbortController();
  const io = { ...makeIo(), interrupt: interrupt.signal };
  const running = main(["fake", "--port", "0"], io);
  await until(() => io.out.length > 0);
  const url = /http:\/\/127\.0\.0\.1:\d+/.exec(io.out[0]!)?.[0];
  const res = await fetch(`${url}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] }) });
  expect(res.status).toBe(200);
  expect((await res.json()).choices[0].message.content).toBe("fake reply");
  expect(io.out.slice(1)).toEqual(["request 1 -> 200"]);
  interrupt.abort();
  expect(await running).toBe(0);
});

test("cli: defaults are the engine's address and the fake's port", () => {
  expect(DEFAULT_BASE_URL).toBe("http://127.0.0.1:8080");
  expect(DEFAULT_PORT).toBe(8090);
});

test("cli: an empty key variable means no key is sent", async () => {
  const auth: (string | null)[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      auth.push(req.headers.get("authorization"));
      return new Response("down", { status: 503 });
    },
  });
  try {
    const io = makeIo({ ENGINE_API_KEY: "" });
    expect(await main(["usage", "--base-url", `http://127.0.0.1:${server.port}`], io)).toBe(2);
    expect(auth).toEqual([null]);
  } finally {
    await server.stop(true);
  }
});

test("cli: cancel sends nothing while the engine works on another request", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "1 ".repeat(400), chunkCount: 400, chunkDelayMs: 10 }) });
  const other = new AbortController();
  void fetch(`${fake.url}/v1/chat/completions`, { method: "POST", signal: other.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "fake-model", messages: [{ role: "user", content: "x" }], stream: true }) }).catch(() => {});
  await until(() => fake!.active() >= 1);
  const io = makeIo({}, async (ms, clock) => void clock.advance(ms));
  expect(await main(["cancel", "--base-url", fake.url, "--runs", "1"], io)).toBe(2);
  expect(fake.requestCount()).toBe(1);
  other.abort();
});

test("cli: cancel defaults to 5 runs, each aborted after 3000 ms", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number, clock: FakeClock) => {
    if (ms !== 100) {
      waits.push(ms);
      await until(() => fake!.active() >= 1);
    }
    clock.advance(ms);
    await Bun.sleep(5);
  };
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "1 ".repeat(400), chunkCount: 400, chunkDelayMs: 10 }) });
  const io = makeIo({}, sleep);
  expect(await main(["cancel", "--base-url", fake.url, "--out", "c.json"], io)).toBe(0);
  expect(waits).toEqual([3000, 3000, 3000, 3000, 3000]);
  expect((io.written.get("c.json") as { runs: unknown[] }).runs).toHaveLength(5);
  expect(fake.requestCount()).toBe(5);
});

const codeWordIn = (req: { messages: unknown[] }) => /code word for this conversation is (\S+)\./.exec((req.messages[0] as { content: string }).content)![1]!;

test("cli: latency writes the result to --out and exits 0 when the target is met, 1 otherwise", async () => {
  fake = await startFakeModelServer({ script: (req) => ({ kind: "text", content: `IRLMARK ${codeWordIn(req)}` }) });
  let io = makeIo();
  expect(await main(["latency", "--base-url", fake.url, "--target-tokens", "2000", "--runs", "2", "--out", "l.json"], io)).toBe(0);
  const result = io.written.get("l.json") as { targetTokens: number; limitS: number; runs: unknown[]; pass: boolean };
  expect(Object.keys(result).sort()).toEqual(["limitS", "pass", "runs", "targetTokens", "worstTtftS"]);
  expect(result).toMatchObject({ targetTokens: 2000, limitS: 10, pass: true });
  expect(result.runs).toHaveLength(2);
  expect(JSON.parse(io.out[0]!)).toEqual(result);
  expect(io.err).toEqual([]);
  expect(everything(io)).not.toMatch(/IRLMARK|Session|code word|const /);
  await fake.stop();

  fake = await startFakeModelServer({ script: (req) => ({ kind: "text", content: "ok", cachedTokens: req.stream ? 100 : 0 }) });
  io = makeIo();
  expect(await main(["latency", "--base-url", fake.url, "--target-tokens", "2000", "--runs", "1"], io)).toBe(1);
  expect(fake.requests().filter((q) => q.stream)).toHaveLength(1);
});

test("cli: latency exits 2 when calibration never converges", async () => {
  fake = await startFakeModelServer({ script: (_r, i) => ({ kind: "text", content: "ok", promptTokens: i % 2 ? 100 : 9000 }) });
  const io = makeIo();
  expect(await main(["latency", "--base-url", fake.url, "--target-tokens", "2000", "--out", "l.json"], io)).toBe(2);
  expect(io.err).toEqual(["error: calibration did not reach 2000 ± 2% prompt tokens in 4 rounds"]);
  expect(io.written.size).toBe(0);
});

test("cli: alternate writes the result to --out and exits 0 when every answer is correct, 1 otherwise", async () => {
  fake = await startFakeModelServer({ script: (req) => ({ kind: "text", content: codeWordIn(req) }) });
  let io = makeIo();
  expect(await main(["alternate", "--base-url", fake.url, "--target-tokens", "2000", "--switches", "1", "--max-tokens", "64", "--out", "a.json"], io)).toBe(0);
  const result = io.written.get("a.json") as { steps: unknown[]; allCorrect: boolean };
  expect(Object.keys(result).sort()).toEqual(["addedDelayS", "allCorrect", "medianSameS", "medianSwitchS", "steps", "targetTokens"]);
  expect(result.steps).toHaveLength(6);
  expect(result.allCorrect).toBe(true);
  const streamed = fake.requests().filter((q) => q.stream);
  expect(streamed.every((q) => (q as { max_tokens?: number }).max_tokens === 64)).toBe(true);
  expect(everything(io)).not.toMatch(/Session|code word|const |-\d{4}\b/);
  await fake.stop();

  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "IRLMARK-WRONG" }) });
  io = makeIo();
  expect(await main(["alternate", "--base-url", fake.url, "--target-tokens", "2000", "--switches", "1"], io)).toBe(1);
  expect(fake.requests().filter((q) => q.stream).map((q) => (q as { max_tokens?: number }).max_tokens)).toEqual(Array(6).fill(4096));
  expect(everything(io)).not.toContain("IRLMARK");
});

test("cli: latency and alternate reject invalid values", async () => {
  for (const argv of [
    ["latency", "--runs", "0"],
    ["latency", "--target-tokens", "abc"],
    ["latency", "--limit-s", "0"],
    ["latency", "--limit-s", "x"],
    ["alternate", "--switches", "0"],
    ["alternate", "--max-tokens", "0"],
    ["alternate", "--target-tokens=-5"],
  ]) {
    const io = makeIo();
    expect(await main(argv, io)).toBe(2);
    expect(io.err[0]).toStartWith("error: --");
  }
});

test("cli: latency defaults to 30,000 tokens, 3 runs and a 10 s target", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "text", content: "ok" }) });
  const io = makeIo();
  expect(await main(["latency", "--base-url", fake.url, "--out", "l.json"], io)).toBe(0);
  const result = io.written.get("l.json") as { targetTokens: number; limitS: number; runs: { promptTokens: number }[] };
  expect(result.targetTokens).toBe(30000);
  expect(result.limitS).toBe(10);
  expect(result.runs).toHaveLength(3);
  for (const r of result.runs) expect(Math.abs(r.promptTokens - 30000)).toBeLessThanOrEqual(600);
});

test("cli: alternate defaults to 30,000 tokens, 6 switches and 4096 max tokens", async () => {
  fake = await startFakeModelServer({ script: (req) => ({ kind: "text", content: codeWordIn(req) }) });
  const io = makeIo();
  expect(await main(["alternate", "--base-url", fake.url, "--out", "a.json"], io)).toBe(0);
  const result = io.written.get("a.json") as { targetTokens: number; steps: { kind: string }[] };
  expect(result.targetTokens).toBe(30000);
  expect(result.steps).toHaveLength(16);
  expect(result.steps.filter((s) => s.kind === "switch")).toHaveLength(6);
  expect(fake.requests().filter((q) => q.stream).every((q) => (q as { max_tokens?: number }).max_tokens === 4096)).toBe(true);
});

test("cli: a calibration reply that is not JSON exits 2 without the body text", async () => {
  fake = await startFakeModelServer({ script: () => ({ kind: "error", status: 200, body: "IRLMARK-BODY not json" }) });
  const io = makeIo();
  expect(await main(["latency", "--base-url", fake.url, "--out", "l.json"], io)).toBe(2);
  expect(io.err).toEqual(["error: upstream reported no usage.prompt_tokens"]);
  expect(io.written.size).toBe(0);
  expect(everything(io)).not.toContain("IRLMARK");
});
