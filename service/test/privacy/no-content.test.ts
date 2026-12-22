import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createEngineClient } from "../../src/gateway/upstream";
import { sseCompletion, startFakeEngine, type FakeBehaviour } from "../support/fake-engine";
import { call, createTestContext, seedDevice, seedUser, TEST_ENGINE_KEY } from "../support/harness";

// D-07: records only, never content.
const MARKER = "MARKER-d07-9c1e";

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

const chat = (key: string, opts: { body?: unknown; rawBody?: string; headers?: Record<string, string> }) => call(t.app, "POST", "/v1/chat/completions", { key, ...opts });

const markedChat = {
  messages: [
    { role: "system", content: `system ${MARKER}` },
    { role: "user", content: `user ${MARKER}` },
    { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: `{"path":"${MARKER}"}` } }] },
    { role: "tool", tool_call_id: "c1", content: `tool result ${MARKER}` },
  ],
};

test("prompt and reply text never reach the database, its WAL or the logs", async () => {
  const { id } = seedUser(t.ctx);
  const key = seedDevice(t.ctx, id).key;
  const delta = (d: unknown) => `data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`;
  await useFake({
    kind: "sse",
    events: [
      delta({ reasoning_content: `thinking ${MARKER}` }),
      delta({ content: `reply ${MARKER}` }),
      delta({ tool_calls: [{ index: 0, function: { name: "run", arguments: MARKER } }] }),
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } })}\n\n`,
      "data: [DONE]\n\n",
    ],
  });
  const streamed = await (await chat(key, { body: { ...markedChat, stream: true } })).text();
  expect(streamed).toContain(MARKER);
  // A plain request: the engine streams, and the gateway assembles content, reasoning and tool calls in memory.
  await useFake({
    kind: "sse",
    events: [
      delta({ reasoning_content: `plain thinking ${MARKER}` }),
      delta({ content: `plain reply ${MARKER}` }),
      delta({ tool_calls: [{ index: 0, id: "c9", type: "function", function: { name: "write", arguments: `{"x":"${MARKER}"}` } }] }),
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\n`,
      "data: [DONE]\n\n",
    ],
  });
  const plain = await (await chat(key, { body: markedChat })).json();
  expect(JSON.stringify(plain.choices[0].message)).toContain(`plain reply ${MARKER}`);
  // A plain 2xx that is not an event stream is relayed whole.
  await useFake({ kind: "json", body: { choices: [{ message: { role: "assistant", content: `json ${MARKER}` } }] } });
  expect(await (await chat(key, { body: markedChat })).text()).toContain(MARKER);
  expect((await chat(key, { rawBody: `{"messages": [${MARKER}` })).status).toBe(400);
  expect((await chat(key, { body: { messages: [{ role: MARKER, content: MARKER }] } })).status).toBe(400);
  await useFake({ kind: "status", status: 400, body: `{"error":{"code":"bad","message":"echo ${MARKER}"}}` });
  expect((await chat(key, { body: markedChat })).status).toBe(400);
  await useFake({ kind: "status", status: 500, body: `crash ${MARKER}` });
  expect((await chat(key, { body: markedChat })).status).toBe(503);

  expect(t.ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM requests")!.n).toBe(5);
  const dbPath = join(t.ctx.config.data_dir, "test.db");
  t.ctx.db.checkpoint();
  for (const f of [dbPath, `${dbPath}-wal`]) if (existsSync(f)) expect(readFileSync(f).includes(Buffer.from(MARKER))).toBe(false);
  expect(t.logLines.join("\n")).not.toContain(MARKER);
  for (const { name } of t.ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    expect(JSON.stringify(t.ctx.db.all(`SELECT * FROM "${name}"`))).not.toContain(MARKER);
  }
});

test("the requests table has no column that could hold content", () => {
  const cols = t.ctx.db.all<{ name: string }>("PRAGMA table_info(requests)").map((c) => c.name).sort();
  expect(cols).toEqual(["busy_ms", "client_version", "completion_tokens", "duration_ms", "error_code", "http_status", "id", "outcome", "project_id", "prompt_tokens", "started_at", "stream", "ttft_ms", "turn_id", "user_id"]);
});

test("the hardware tables hold numbers only", () => {
  for (const table of ["hardware_samples", "hardware_hourly"]) {
    const types = t.ctx.db.all<{ type: string }>(`PRAGMA table_info(${table})`).map((c) => c.type);
    expect(types.length).toBeGreaterThan(0);
    expect(types.filter((type) => type !== "INTEGER" && type !== "REAL")).toEqual([]);
  }
});

test("a client version carrying text outside the pattern is not stored", async () => {
  await useFake(sseCompletion("ok"));
  const { id } = seedUser(t.ctx);
  const key = seedDevice(t.ctx, id).key;
  expect((await chat(key, { body: markedChat, headers: { "x-irl-client-version": `${MARKER} please` } })).status).toBe(200);
  expect((await chat(key, { body: markedChat, headers: { "x-irl-client-version": "1.4.0" } })).status).toBe(200);
  expect(t.ctx.db.all("SELECT client_version FROM requests ORDER BY id")).toEqual([{ client_version: null }, { client_version: "1.4.0" }]);
});
