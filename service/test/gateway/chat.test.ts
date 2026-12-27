import { afterEach, beforeEach, expect, test } from "bun:test";
import { connect } from "node:net";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { createEngineClient } from "../../src/gateway/upstream";
import { removeDevice } from "../../src/identity/devices";
import { disableUser } from "../../src/identity/users";
import { assembledCompletion, sseCompletion, startFakeEngine, type FakeBehaviour } from "../support/fake-engine";
import { call, createTestContext, seedDevice, seedUser, TEST_ENGINE_KEY } from "../support/harness";
import { createSharingTestContext } from "../support/sharing-harness";
import { until } from "../support/wait";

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

/** Points the context's engine client at a new fake. */
async function useFake(b: FakeBehaviour) {
  const fake = await startFakeEngine(b);
  fakes.push(fake.stop);
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
  return fake;
}

function people() {
  const alice = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const bob = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  return { alice, aliceKey: seedDevice(t.ctx, alice.id).key, bob, bobKey: seedDevice(t.ctx, bob.id).key };
}

const minimalChat = { model: "whatever", messages: [{ role: "user", content: "hello" }] };
/** The engine's answer: every upstream request streams, so a plain reply arrives as SSE and the gateway assembles it. */
const REPLY = sseCompletion("hi");
const chat = (key: string, body: unknown = minimalChat, signal?: AbortSignal) => call(t.app, "POST", "/v1/chat/completions", { key, body, signal });
const turnRows = () => t.ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM turns")!.n;

test("forwards a non-streamed request as a stream and returns the assembled reply", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  const res = await chat(aliceKey, { ...minimalChat, max_tokens: 0, foo: "dropped" });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/json");
  expect(await res.json()).toEqual(assembledCompletion("hi"));
  expect(fake.received[0]!.body).toEqual({ model: "fake-model", messages: [{ role: "user", content: "hello" }], max_tokens: 4096, stream: true });
  // The slot is free again.
  expect((await chat(aliceKey)).status).toBe(200);
});

test("the engine receives only its own key and never the device key", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  await call(t.app, "POST", "/v1/chat/completions", { key: aliceKey, body: minimalChat, headers: { "x-irl-client-version": "1.0.0", cookie: "c=1" } });
  const h = fake.received[0]!.headers;
  expect(h["authorization"]).toBe(`Bearer ${TEST_ENGINE_KEY}`);
  expect(JSON.stringify(h)).not.toContain(aliceKey);
  expect(Object.keys(h).filter((k) => k.startsWith("x-irl"))).toEqual([]);
  expect(h["cookie"]).toBeUndefined();
});

test("the engine key never reaches the client, even in a relayed error", async () => {
  await useFake({ kind: "status", status: 400, body: '{"error":{"code":"bad"}}' });
  const { aliceKey } = people();
  const res = await chat(aliceKey);
  expect(JSON.stringify([...res.headers]) + (await res.text())).not.toContain(TEST_ENGINE_KEY);
});

test("only the engine's content type is relayed, never its other headers", async () => {
  const { aliceKey } = people();
  t.ctx.engine = {
    chat: async () =>
      new Response('{"error":{"code":"bad"}}', {
        status: 400,
        headers: { "content-type": "application/json", "set-cookie": "s=1", "x-echo-key": TEST_ENGINE_KEY },
      }),
  };
  const res = await chat(aliceKey);
  expect(res.status).toBe(400);
  expect([...res.headers.keys()]).toEqual(["content-type"]);
});

test("another person's request returns machine_busy with null free_at and queue_position", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey, bobKey } = people();
  expect((await chat(aliceKey)).status).toBe(200);
  const res = await chat(bobKey);
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect((await res.json()).error).toMatchObject({ code: "machine_busy", details: { free_at: null, queue_position: null } });
  expect(fake.received.length).toBe(1);
});

test("A-2: the machine_busy body comes from machineBusyBody", async () => {
  await useFake(REPLY);
  const { aliceKey, bobKey } = people();
  await chat(aliceKey);
  expect(await (await chat(bobKey)).json()).toEqual({
    error: {
      code: "machine_busy",
      message: "The machine is in use by Person A.",
      details: { free_at: null, queue_position: null, reason: "held", free_at_may_move: false },
    },
  });
});

test("a remote image link returns invalid_request and never reaches the engine", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  const body = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] }] };
  const res = await chat(aliceKey, body);
  expect(res.status).toBe(400);
  expect((await res.json()).error.code).toBe("invalid_request");
  expect(fake.received.length).toBe(0);
  expect(turnRows()).toBe(0);
});

test("a body over gateway.max_body_bytes returns request_too_large", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  t.ctx.settings.set("gateway.max_body_bytes", 65_536, { kind: "setup" });
  const big = JSON.stringify({ messages: [{ role: "user", content: "a".repeat(70_000) }] });
  for (const headers of [{}, { "content-length": String(big.length) }] as Array<Record<string, string>>) {
    const res = await call(t.app, "POST", "/v1/chat/completions", { key: aliceKey, rawBody: big, headers: { "content-type": "application/json", ...headers } });
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("request_too_large");
  }
  expect(fake.received.length).toBe(0);
  // Read per request: raising the setting lets the same body through.
  t.ctx.settings.set("gateway.max_body_bytes", 131_072, { kind: "setup" });
  expect((await call(t.app, "POST", "/v1/chat/completions", { key: aliceKey, rawBody: big })).status).toBe(200);
});

test("malformed JSON returns invalid_request", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  const res = await call(t.app, "POST", "/v1/chat/completions", { key: aliceKey, rawBody: '{"messages": [MARKER-x' });
  expect(res.status).toBe(400);
  const text = await res.text();
  expect(JSON.parse(text).error.code).toBe("invalid_request");
  expect(text).not.toContain("MARKER");
  expect(fake.received.length).toBe(0);
});

test("a schema failure returns only issue paths and codes, never the input", async () => {
  await useFake(REPLY);
  const { aliceKey } = people();
  const res = await chat(aliceKey, { messages: [{ role: "MARKER-role", content: "MARKER-text" }] });
  expect(res.status).toBe(400);
  const text = await res.text();
  expect(text).not.toContain("MARKER");
  const { error } = JSON.parse(text);
  expect(error.code).toBe("invalid_request");
  expect(error.details.issues).toEqual([{ path: ["messages", 0, "role"], code: "invalid_value" }]);
  expect(t.logLines.join("\n")).not.toContain("MARKER");
});

test("engine down, 503 or 429 returns model_unavailable", async () => {
  const { aliceKey } = people();
  const down = await useFake(REPLY);
  down.stop();
  for (const b of [null, { kind: "status", status: 503 }, { kind: "status", status: 429, body: "queue_wait_timeout" }] as const) {
    if (b) await useFake(b);
    const res = await chat(aliceKey);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "model_unavailable", message: "The model is not available right now." } });
  }
});

test("PA-407: model_unavailable carries Retry-After while the engine is not loaded", async () => {
  const w = createSharingTestContext();
  fakes.push(() => w.cleanup());
  const { key } = w.user("Person A");
  w.ctx.engine = { chat: () => Promise.reject(new TypeError("refused")) };
  const refused = async () => {
    const res = await call(w.app, "POST", "/v1/chat/completions", { key, body: minimalChat });
    expect(res.status).toBe(503);
    return [res.headers.get("retry-after"), (await res.json()).error.details];
  };
  // Not probed yet, then loaded: a short failure recovers with OpenCode's own short waits.
  expect(await refused()).toEqual([null, undefined]);
  await w.sharing.model.probeOnce();
  expect(await refused()).toEqual([null, undefined]);
  for (const state of ["unreachable", "loading", "unloaded"] as const) {
    w.probe.setState(state);
    await w.sharing.model.probeOnce();
    expect(await refused()).toEqual(["45", { retry_after_seconds: 45 }]);
  }
});

test("an engine 401 or 403 means the service's key is wrong: model_unavailable, body not relayed, logged without the key", async () => {
  const { aliceKey } = people();
  for (const status of [401, 403]) {
    await useFake({ kind: "status", status, body: "MARKER-engine-body" });
    t.logLines.length = 0;
    const res = await chat(aliceKey);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "model_unavailable", message: "The model is not available right now." } });
    const line = t.logLines.find((l) => l.includes("engine.auth_rejected"))!;
    expect(JSON.parse(line)).toMatchObject({ event: "engine.auth_rejected", status });
    const logs = t.logLines.join("\n");
    expect(logs).not.toContain(TEST_ENGINE_KEY);
    expect(logs).not.toContain(aliceKey);
    expect(logs).not.toContain("MARKER");
  }
});

test("a 2xx reply that is not an event stream is relayed as it is, with its usage recorded", async () => {
  const body = { id: "x", object: "chat.completion", choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } };
  await useFake({ kind: "json", body });
  const { aliceKey } = people();
  const res = await chat(aliceKey);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual(body);
  expect(t.ctx.db.get("SELECT outcome, prompt_tokens, completion_tokens FROM requests")).toEqual({ outcome: "ok", prompt_tokens: 3, completion_tokens: 2 });
});

test("an engine 400 is relayed with its status and body", async () => {
  await useFake({ kind: "json", status: 400, body: { error: { code: "context_length_exceeded", message: "too long" } } });
  const { aliceKey } = people();
  const res = await chat(aliceKey);
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: { code: "context_length_exceeded", message: "too long" } });
});

test("a waiting request whose client disconnects never reaches the engine", async () => {
  const fake = await useFake({ kind: "hang" });
  const { aliceKey } = people();
  const first = new AbortController();
  const p1 = chat(aliceKey, minimalChat, first.signal).catch(() => null);
  await until(() => fake.received.length === 1);
  const second = new AbortController();
  const p2 = chat(aliceKey, minimalChat, second.signal).catch(() => null);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  second.abort();
  await p2;
  expect(t.ctx.upstreamSlot.waiting()).toBe(0);
  first.abort();
  await p1;
  await until(() => fake.aborted() === 1);
  expect(fake.received.length).toBe(1);
});

test("S-21: with two seats two people's requests run at once, and a person's second waits for their first", async () => {
  const fake = await useFake({ kind: "hang" });
  const { aliceKey, bobKey } = people();
  t.ctx.settings.set("machine.capacity", 2, { kind: "setup" });
  const gone = new AbortController();
  const asked = [chat(aliceKey, minimalChat, gone.signal)];
  await until(() => fake.received.length === 1);
  asked.push(chat(aliceKey));
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  asked.push(chat(bobKey));
  await until(() => fake.received.length === 2);
  // Person B's is there although it came last, and person A's second is not.
  expect(t.ctx.upstreamSlot.waiting()).toBe(1);
  expect(t.ctx.turns.open().map((x) => t.ctx.turns.inflight(x.id))).toEqual([1, 1]);
  gone.abort();
  await until(() => fake.received.length === 3);
  expect(t.ctx.upstreamSlot.waiting()).toBe(0);
  for (const turn of t.ctx.turns.open()) t.ctx.turns.abortInflight(turn.id);
  await Promise.allSettled(asked);
});

test("a client that leaves in the tick its slot is granted never reaches the engine", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  const hold = await t.ctx.upstreamSlot.acquire(new AbortController().signal, 0);
  const ac = new AbortController();
  const p = chat(aliceKey, minimalChat, ac.signal).catch(() => null);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  hold();
  ac.abort();
  await p;
  expect(fake.received.length).toBe(0);
});

const lastRow = () => t.ctx.db.get("SELECT turn_id, outcome, error_code, http_status FROM requests ORDER BY id DESC LIMIT 1");

test("a client that has gone before admission starts no turn", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  const gone = new AbortController();
  gone.abort();
  expect((await chat(aliceKey, minimalChat, gone.signal)).status).toBe(499);
  expect([turnRows(), fake.received.length]).toEqual([0, 0]);
  expect(lastRow()).toEqual({ turn_id: null, outcome: "cancelled", error_code: "client_disconnected", http_status: 499 });
});

test("a client that leaves before the engine answers is recorded at once, as at a stop of the service", async () => {
  const fake = await useFake({ kind: "hang" });
  const { aliceKey } = people();
  const ac = new AbortController();
  const p = chat(aliceKey, minimalChat, ac.signal).catch(() => null);
  await until(() => fake.received.length === 1);
  ac.abort();
  // With no await between.
  expect(lastRow()).toMatchObject({ outcome: "cancelled", error_code: "client_disconnected", http_status: 499 });
  await p;
  expect(t.ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM requests")!.n).toBe(1);
});

test("a waiting request whose device was removed or account disabled is refused as signed out", async () => {
  for (const how of ["device", "account"]) {
    const fake = await useFake(REPLY);
    const user = seedUser(t.ctx, { studentId: how === "device" ? "0000000" : "0000001" });
    const { key, device } = seedDevice(t.ctx, user.id);
    const release = await t.ctx.upstreamSlot.acquire(new AbortController().signal, 0);
    const p = chat(key);
    await until(() => t.ctx.upstreamSlot.waiting() === 1);
    if (how === "device") removeDevice(t.ctx, device.id, { kind: "setup" });
    else disableUser(t.ctx, user.id, { kind: "setup" });
    release();
    const res = await p;
    expect([res.status, (await res.json()).error.code]).toEqual([401, "account_disabled"]);
    expect(fake.received.length).toBe(0);
    expect(lastRow()).toEqual({ turn_id: null, outcome: "refused", error_code: "account_disabled", http_status: 401 });
    t.ctx.turns.release(user.id);
  }
});

test("a waiting request whose turn ended receives turn_ended", async () => {
  const fake = await useFake({ kind: "hang" });
  const { aliceKey } = people();
  const first = new AbortController();
  const p1 = chat(aliceKey, minimalChat, first.signal).catch(() => null);
  await until(() => fake.received.length === 1);
  const p2 = chat(aliceKey);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  expect((await call(t.app, "POST", "/api/client/release", { key: aliceKey })).status).toBe(200);
  first.abort();
  await p1;
  const res = await p2;
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect(await res.json()).toEqual({ error: { code: "turn_ended", message: "Your turn ended before this request started." } });
  expect(fake.received.length).toBe(1);
});

test("a waiting request whose sender no longer holds the machine gets turn_ended, and the new holder's request goes next", async () => {
  const fake = await useFake({ kind: "hang" });
  const { alice, aliceKey, bobKey } = people();
  const first = new AbortController();
  const p1 = chat(aliceKey, minimalChat, first.signal).catch(() => null);
  await until(() => fake.received.length === 1);
  const p2 = chat(aliceKey);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  t.ctx.turns.release(alice.id);
  // S-13 (Phase 2): the handover admits nobody, and its end at the grace cuts the reply in flight.
  t.clock.advance(60_000);
  await p1;
  const bob = new AbortController();
  const p3 = chat(bobKey, minimalChat, bob.signal).catch(() => null);
  const res = await p2;
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect((await res.json()).error.code).toBe("turn_ended");
  await until(() => fake.received.length === 2);
  expect(fake.received[1]!.headers.authorization).toBe(`Bearer ${TEST_ENGINE_KEY}`);
  expect(t.ctx.turns.inflight(t.ctx.turns.current()!.id)).toBe(1);
  bob.abort();
  await p3;
});

test("the slot and the in-flight registration last until the reply body has been read", async () => {
  const events = ['data: {"a":1}\n\n', 'data: {"a":2}\n\n', "data: [DONE]\n\n"];
  const fake = await useFake({ kind: "sse", events, delayMs: 30 });
  const { aliceKey } = people();
  const p1 = chat(aliceKey, { ...minimalChat, stream: true });
  await until(() => fake.received.length === 1);
  const turnId = t.ctx.turns.current()!.id;
  const p2 = chat(aliceKey);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  await Bun.sleep(40); // partway through the body
  expect(t.ctx.turns.inflight(turnId)).toBe(1);
  expect(t.ctx.upstreamSlot.waiting()).toBe(1);
  expect(fake.received.length).toBe(1);
  const res = await p1;
  expect(await res.text()).toBe(events.join(""));
  await until(() => fake.received.length === 2);
  await p2;
  expect(t.ctx.turns.inflight(turnId)).toBe(0);
});

test("A-3: a waiting request is served under the new turn when its sender holds the machine again", async () => {
  const fake = await useFake({ kind: "hang" });
  const { alice, aliceKey } = people();
  const first = new AbortController();
  const p1 = chat(aliceKey, minimalChat, first.signal).catch(() => null);
  await until(() => fake.received.length === 1);
  const turn1 = t.ctx.turns.current()!;
  const second = new AbortController();
  const p2 = chat(aliceKey, minimalChat, second.signal).catch(() => null);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  // The turn row ends with no handover while the same person keeps the machine, as in a PA-32 conversion (Phase 2).
  t.ctx.turns.endTurn(turn1.id, "booking_started_own");
  const third = new AbortController();
  const p3 = chat(aliceKey, minimalChat, third.signal).catch(() => null);
  await until(() => t.ctx.upstreamSlot.waiting() === 2);
  const turn2 = t.ctx.turns.current()!;
  expect(turn2.id).not.toBe(turn1.id);
  expect(turn2.holderUserId).toBe(alice.id);
  first.abort();
  await p1;
  // The second request reaches the engine and is tracked under turn 2, not the turn it was admitted under.
  await until(() => fake.received.length === 2);
  expect(t.ctx.turns.inflight(turn2.id)).toBe(1);
  expect(t.ctx.turns.inflight(turn1.id)).toBe(0);
  second.abort();
  await p2;
  // Recorded under the turn each request was served in: the second under turn 2, not the turn it was admitted under.
  expect(t.ctx.db.all("SELECT turn_id FROM requests ORDER BY id")).toEqual([{ turn_id: turn1.id }, { turn_id: turn2.id }]);
  await until(() => fake.received.length === 3);
  third.abort();
  await p3;
});

test("disabling the account aborts its reply in progress", async () => {
  const fake = await useFake({ kind: "hang" });
  const { alice, aliceKey } = people();
  const p = chat(aliceKey);
  await until(() => fake.received.length === 1);
  disableUser(t.ctx, alice.id, { kind: "setup" });
  const res = await p;
  expect(res.status).toBe(401);
  expect((await res.json()).error.code).toBe("account_disabled");
  await until(() => fake.aborted() === 1);
  expect(t.ctx.upstreamSlot.waiting()).toBe(0);
  expect(t.ctx.turns.inflight(t.ctx.db.get<{ id: number }>("SELECT id FROM turns")!.id)).toBe(0);
});

test("a reply cut off for an active account returns turn_ended, not account_disabled", async () => {
  const fake = await useFake({ kind: "hang" });
  const { aliceKey } = people();
  const p = chat(aliceKey);
  await until(() => fake.received.length === 1);
  expect(t.ctx.turns.abortInflight(t.ctx.turns.current()!.id)).toBe(1);
  const res = await p;
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect(await res.json()).toEqual({ error: { code: "turn_ended", message: "Your turn ended before this reply finished." } });
  await until(() => fake.aborted() === 1);
});

test("GET /v1/models returns one stable name with limits and requires a key", async () => {
  const { aliceKey } = people();
  const res = await call(t.app, "GET", "/v1/models", { key: aliceKey });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    object: "list",
    data: [{ id: "irl", object: "model", created: 0, owned_by: "irl", limits: { context: 32768, output: 4096 } }],
  });
  expect((await call(t.app, "GET", "/v1/models")).status).toBe(401);
});

test("the engine's other paths are not served", async () => {
  const fake = await useFake(REPLY);
  const { aliceKey } = people();
  for (const p of ["/v1/load", "/v1/unload", "/metrics", "/health", "/slots", "/status", "/v1/telemetry", "/api-monitor"]) {
    expect((await call(t.app, "GET", p, { key: aliceKey })).status).toBe(404);
    expect((await call(t.app, "POST", p, { key: aliceKey, body: {} })).status).toBe(404);
  }
  expect(fake.received.length).toBe(0);
});

/**
 * Sends a chat request over a real loopback socket with its last body byte held back, runs change() while the
 * body is held open, then sends the last byte and returns the status.
 */
async function heldChatStatus(key: string, change: () => void): Promise<number> {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: t.app.fetch, idleTimeout: 0 });
  try {
    const socket = connect(server.port!, "127.0.0.1");
    let text = "";
    const reply = new Promise<string>((resolve, reject) => {
      socket.on("data", (b) => (text += b.toString()));
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
    });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    const body = JSON.stringify(minimalChat);
    socket.write(
      `POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${key}\r\nContent-Type: application/json\r\n` +
        `Content-Length: ${body.length}\r\nConnection: close\r\n\r\n${body.slice(0, -1)}`,
    );
    while (server.pendingRequests === 0 && text === "") await Bun.sleep(1);
    await Bun.sleep(20);
    change();
    socket.write(body.slice(-1));
    return Number((await reply).split(" ")[1]);
  } finally {
    server.stop(true);
  }
}

test("the key is checked again after a slow body, right before admission", async () => {
  const fake = await useFake(REPLY);
  const { alice, aliceKey, bob } = people();
  // Removing the device while the body arrives.
  const { key: bobKey, device: bobDevice } = seedDevice(t.ctx, bob.id);
  expect(await heldChatStatus(bobKey, () => removeDevice(t.ctx, bobDevice.id, { kind: "setup" }))).toBe(401);
  // Disabling the account while the body arrives.
  expect(await heldChatStatus(aliceKey, () => disableUser(t.ctx, alice.id, { kind: "setup" }))).toBe(401);
  expect(turnRows()).toBe(0);
  expect(fake.received.length).toBe(0);
  // The same held request with no change goes through.
  const { key: other } = seedDevice(t.ctx, bob.id);
  expect(await heldChatStatus(other, () => {})).toBe(200);
  expect(fake.received.length).toBe(1);
});
