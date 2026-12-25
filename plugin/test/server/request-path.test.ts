import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { sseCompletion } from "../../../service/test/support/fake-engine";
import { removeDevice } from "../../../service/src/identity/devices";
import { call } from "../../../service/test/support/harness";
import { flush, until } from "../../../service/test/support/wait";
import { createFileStorage } from "../../src/core/file-storage";
import type { ClientState } from "../../src/core/store";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const BASE = "http://127.0.0.1:8787";
const CHAT = "/v1/chat/completions";
const BODY = { model: "irl", messages: [{ role: "user", content: "hello" }] };
const IRL: Plugin.ModelRef = { id: "irl", providerID: "irl" };
const OTHER: Plugin.ModelRef = { id: "other", providerID: "other" };
/** The headers OpenCode v2.5.1 sent on every request in the client tests (F-3), and the provider's own content type. */
const OPENCODE_HEADERS = {
  "content-type": "application/json",
  "x-opencode-client": "cli",
  "x-opencode-project": "project",
  "x-opencode-session": "ses_root",
  "x-opencode-session-id": "ses_root",
  "x-session-id": "ses_root",
  "x-session-affinity": "ses_root",
  traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
  b3: "80f198ee56343ba864fe8b2a57d3eff7-e457b5a2e4d86bd1-1",
};

/**
 * The real service with an engine that answers at once, Person A, and Person B signed in on this laptop (unless
 * `signedIn` is false), and the server setup on a fake host with a root session and a subagent's session. Every request
 * the plugin sends is recorded with its headers.
 */
async function setup(opts: { signedIn?: boolean; eventsDown?: boolean; env?: Record<string, string> } = {}) {
  const t = startTestService();
  cleanups.push(() => t.cleanup());
  const completion = (sseCompletion("hi") as { events: string[] }).events.join("");
  t.ctx.engine = { chat: async () => new Response(completion, { headers: { "content-type": "text/event-stream" } }) };
  const a = t.user("Person A");
  const b = t.user("Person B");
  const dataDir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  if (opts.signedIn !== false) await createFileStorage(dataDir, t.clock).set("device", b.key);
  const sent: Array<{ method: string; path: string; headers: Record<string, string>; init?: { timeout?: false } }> = [];
  /**
   * `chatGate`, when set, holds a model request's reply after the service has answered. `eventsDown` and `statusDown`
   * make the stream and the status requests fail as a network error, and `chatDown` the model requests, with its code.
   * `statusUnreadable` answers a status that no client can read. `chatHangs` leaves a model request without an answer, and
   * `leaveGate` holds a queue leave before the service hears of it.
   */
  const net = { chatHangs: false, leaveGate: null as Promise<void> | null, chatGate: null as Promise<void> | null, eventsDown: opts.eventsDown ?? false, statusDown: false, statusUnreadable: false, chatDown: null as string | null };
  const fetch = async (req: Request, init?: { timeout?: false }) => {
    const path = new URL(req.url).pathname;
    sent.push({ method: req.method, path, headers: Object.fromEntries(req.headers), init });
    if ((path === "/api/client/events" && net.eventsDown) || (path === "/api/client/status" && net.statusDown)) throw new TypeError("network down");
    if (path === "/api/client/status" && net.statusUnreadable) return Response.json({});
    if (path === CHAT && net.chatDown) throw Object.assign(new TypeError(`failed: ${req.url}`), { code: net.chatDown });
    if (path === CHAT && net.chatHangs) return new Promise<Response>(() => {});
    if (path === "/api/client/queue" && req.method === "DELETE" && net.leaveGate) await net.leaveGate;
    const res = await t.app.fetch(req);
    if (path === CHAT && net.chatGate) await net.chatGate;
    return res;
  };
  const host = createFakeHost({
    options: { service_url: BASE, client_version: TEST_CLIENT_VERSION },
    sessions: [{ id: "ses_root", location: { directory: "/work/project" } }, { id: "ses_child", parentID: "ses_root", location: { directory: "/work/project" } }],
  });
  const cleanup = await createServerSetup({ clock: t.clock, fetch, env: { IRL_DATA_DIR: dataDir, ...opts.env }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT })(
    host.ctx,
  );
  cleanups.push(cleanup);
  async function run(ms: number) {
    await flush();
    for (let done = 0; done < ms; done += 250) {
      t.clock.advance(250);
      await flush();
    }
  }
  const httpEvent = (model: Plugin.ModelRef, sessionID = "ses_root"): Plugin.SessionHttpRequest => ({
    sessionID,
    agent: "build",
    model,
    kind: "primary",
    request: new Request(`${BASE}${CHAT}`, { method: "POST", headers: { ...OPENCODE_HEADERS, authorization: "Bearer opencode" }, body: JSON.stringify(BODY) }),
  });
  const snapshot = () => host.rpcCall("irl", "snapshot", {}) as Promise<ClientState>;
  const chats = () => sent.filter((s) => s.path === CHAT);
  return { t, a, b, dataDir, host, sent, chats, run, httpEvent, snapshot, net, cleanup };
}

test("IRL requests carry the key and the version, and lose OpenCode's identifying headers", async () => {
  const s = await setup();
  const event = s.httpEvent(IRL);
  await s.host.fireSession("http.request", event);
  expect(event.response?.status).toBe(200);
  // PA-107: a subagent's request also carries its parent session's ID.
  const child = s.httpEvent(IRL, "ses_child");
  child.request.headers.set("x-parent-session-id", "ses_root");
  await s.host.fireSession("http.request", child);
  expect(child.response?.status).toBe(200);
  const irlHeaders = { authorization: `Bearer ${s.b.key}`, "content-type": "application/json", "x-irl-client-version": TEST_CLIENT_VERSION };
  expect(s.chats().map((c) => c.headers)).toEqual([irlHeaders, irlHeaders]);
  // The runtime's own fetch timeout is off: the attempt limit is the hold's (PA-63).
  expect(s.chats().map((c) => c.init)).toEqual([{ timeout: false }, { timeout: false }]);
});

test("other providers get no IRL header", async () => {
  const s = await setup();
  const event = s.httpEvent(OTHER);
  await s.host.fireSession("http.request", event);
  expect(event.response).toBeUndefined();
  expect(Object.fromEntries(event.request.headers)).toEqual({ ...OPENCODE_HEADERS, authorization: "Bearer opencode" });
  expect(s.chats()).toEqual([]);
});

test("PA-77: IRL sessions are titled locally and no title request is sent", async () => {
  const s = await setup();
  const title = (text: string, model = IRL): Plugin.SessionTitle => ({
    sessionID: "ses_root",
    model,
    system: [],
    messages: [
      { role: "system", content: [{ type: "text", text: "You are a title generator." }] },
      { role: "user", content: [{ type: "text", text }] },
    ],
    options: {},
  });
  // v2.5.1 frames the first prompt in a <message> block, and on regeneration after "Original request:".
  const framed = (prompt: string) =>
    `Here is the first message of the conversation:\n\n<message>\n${prompt}\n</message>\n\nReply with only the title.`;
  const regenerated = (prompt: string) =>
    `Here is the conversation so far:\n\n<conversation>\nOriginal request:\n${prompt}\n</conversation>\n\nReply with only the title.`;
  const first = title(framed("  Fix the   flaky\tlogin test\nand then look at the build"));
  await s.host.fireSession("title", first);
  expect(first.result).toBe("Fix the flaky login test");
  const again = title(regenerated("Fix the   flaky login test\nand then look at the build"));
  await s.host.fireSession("title", again);
  expect(again.result).toBe("Fix the flaky login test");
  const long = title(framed("x".repeat(80)));
  await s.host.fireSession("title", long);
  expect(long.result).toBe("x".repeat(50));
  const bare = title("Rename the config loader\nkeep the tests");
  await s.host.fireSession("title", bare);
  expect(bare.result).toBe("Rename the config loader");
  const empty = title(framed(" \n "));
  await s.host.fireSession("title", empty);
  expect(empty.result).toBe("IRL session");
  const other = title("Fix the build", OTHER);
  await s.host.fireSession("title", other);
  expect(other.result).toBeUndefined();
  expect(s.chats()).toEqual([]);
});

test("without a key an IRL request is answered locally and the TUI is asked to sign in", async () => {
  const s = await setup({ signedIn: false });
  const event = s.httpEvent(IRL);
  await s.host.fireSession("http.request", event);
  expect(event.response?.status).toBe(401);
  expect(await event.response!.json()).toEqual({ error: { code: "account_disabled", message: "Sign in to IRL Agent to use the lab's model." } });
  expect(s.host.rpcEvents().filter((e) => e.name === "ask").map((e) => e.data)).toEqual([{ kind: "sign_in", data: {} }]);
  expect(s.sent).toEqual([]);
});

test("a typed prompt's refused request joins the queue, an agent's pauses, and the RPC rejoins or cancels", async () => {
  const s = await setup();
  await s.run(500);
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);

  // The agent's request, with no prompt before it, pauses without joining (S-27), and Rejoin joins.
  const automatic = s.httpEvent(IRL);
  const pausing = s.host.fireSession("http.request", automatic);
  // The key is read from the state file, which is real I/O.
  await until(() => s.chats().length === 1);
  await s.run(500);
  expect((await s.snapshot()).hold).toEqual({ mode: "paused", count: 1 });
  expect(s.sent.filter((r) => r.method === "POST" && r.path === "/api/client/queue")).toEqual([]);
  expect(await s.host.rpcCall("irl", "call", { op: "rejoin", input: {} })).toEqual({ ok: true, output: {} });
  await s.run(500);
  expect((await s.snapshot()).hold).toEqual({ mode: "waiting", count: 1 });
  expect(await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} })).toEqual({ ok: true, output: {} });
  await pausing;
  expect(automatic.response?.status).toBe(400);

  // A prompt the person types makes the next request an instruction, which joins the queue (S-18).
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const instruction = s.httpEvent(IRL);
  const waiting = s.host.fireSession("http.request", instruction);
  await until(() => s.chats().length === 2);
  await s.run(500);
  expect((await s.snapshot()).hold).toEqual({ mode: "waiting", count: 1 });
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await s.run(500);
  await waiting;
  expect(instruction.response?.status).toBe(200);
  expect((await s.snapshot()).hold).toBeNull();
});

test("PA-106: an interrupt of the session cancels its held request and leaves the queue", async () => {
  const s = await setup();
  await s.run(500);
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const instruction = s.httpEvent(IRL);
  const held = s.host.fireSession("http.request", instruction);
  await until(() => s.chats().length === 1);
  await s.run(500);
  expect((await s.snapshot()).hold).toEqual({ mode: "waiting", count: 1 });
  const interrupted = (sessionID: string): Plugin.SessionExecutionInterrupted => ({
    id: "evt_1",
    created: s.t.clock.now(),
    type: "session.execution.interrupted",
    durable: { aggregateID: sessionID, seq: 1, version: 1 },
    data: { sessionID, reason: "user" },
  });

  // Another session's interrupt changes nothing.
  s.host.emitEvent(interrupted("ses_child"));
  await s.run(500);
  expect(instruction.response).toBeUndefined();
  expect((await s.snapshot()).hold).toEqual({ mode: "waiting", count: 1 });

  s.host.emitEvent(interrupted("ses_root"));
  await held;
  expect(instruction.response?.status).toBe(400);
  expect(await instruction.response!.json()).toEqual({ error: { code: "invalid_request", message: "Cancelled while waiting for the machine." } });
  await until(() => s.sent.some((r) => r.method === "DELETE" && r.path === "/api/client/queue"));
  await s.run(500);
  expect(s.sent.filter((r) => r.method === "DELETE" && r.path === "/api/client/queue").length).toBe(1);
  expect((await s.snapshot()).hold).toBeNull();
  // Nothing is sent when the machine is offered later.
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await s.run(1000);
  expect(s.chats().length).toBe(1);
});

test("PA-404: OpenCode's retry of a lost instruction joins the queue, and a later request of the agent does not", async () => {
  const s = await setup();
  await s.run(500);
  const prompt = () => s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const base = { id: "evt_1", created: s.t.clock.now(), durable: { aggregateID: "ses_root", seq: 1, version: 1 as const } };
  const error = { type: "provider.internal", message: "gone" };
  const scheduled: Plugin.SessionRetryScheduled = { ...base, type: "session.retry.scheduled", data: { sessionID: "ses_root", assistantMessageID: "msg_2", attempt: 2, at: s.t.clock.now() + 2000, error } };
  const failed: Plugin.SessionExecutionFailed = { ...base, type: "session.execution.failed", data: { sessionID: "ses_root", error } };
  const succeeded: Plugin.SessionExecutionSucceeded = { ...base, type: "session.execution.succeeded", data: { sessionID: "ses_root" } };
  const interrupted: Plugin.SessionExecutionInterrupted = { ...base, type: "session.execution.interrupted", data: { sessionID: "ses_root", reason: "user" } };
  /** Loses one request, and returns what the next one does after `events` while Person A holds the machine. */
  const afterLoss = async (...events: Plugin.OpenCodeEvent[]) => {
    s.net.chatDown = "ECONNREFUSED";
    const lost = s.httpEvent(IRL);
    await s.host.fireSession("http.request", lost);
    expect(lost.response?.status).toBe(503);
    s.net.chatDown = null;
    for (const e of events) s.host.emitEvent(e);
    await flush();
    const held = s.host.fireSession("http.request", s.httpEvent(IRL));
    const sent = s.chats().length;
    await until(() => s.chats().length > sent);
    await s.run(500);
    const { hold } = await s.snapshot();
    await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
    await held;
    return hold?.mode;
  };
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  await prompt();
  expect(await afterLoss(scheduled)).toBe("waiting");
  // Once the run has ended, nothing the agent sends later joins by itself.
  for (const ended of [failed, succeeded, interrupted]) {
    await prompt();
    expect(await afterLoss(scheduled, ended)).toBe("paused");
  }
  // A request of the agent's own is no instruction when it is retried either.
  expect(await afterLoss(scheduled)).toBe("paused");
});

test("PA-404: a reply cut by the end of the person's turn is retried as the agent's request, which joins nothing", async () => {
  const s = await setup();
  await s.run(500);
  // The engine answers a part and goes on until the service cuts the reply.
  const { engine } = s.t.ctx;
  s.t.ctx.engine = {
    chat: async (_, signal) => {
      const start = new TextEncoder().encode((sseCompletion("hi") as { events: string[] }).events[0]!);
      return new Response(new ReadableStream({ start: (c) => (c.enqueue(start), signal.addEventListener("abort", () => c.error(signal.reason))) }), { headers: { "content-type": "text/event-stream" } });
    },
  };
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const cut = s.httpEvent(IRL);
  cut.request = new Request(cut.request, { body: JSON.stringify({ ...BODY, stream: true }) });
  await s.host.fireSession("http.request", cut);
  const text = cut.response!.text();
  await call(s.t.app, "POST", "/api/client/release", { key: s.b.key });
  await s.run(60_000);
  expect(await text).toContain("Your turn ended before this reply finished.");
  s.t.ctx.engine = engine;
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  s.host.emitEvent({ id: "evt_1", created: 0, type: "session.retry.scheduled", durable: { aggregateID: "ses_root", seq: 1, version: 1 }, data: { sessionID: "ses_root", assistantMessageID: "msg_2", attempt: 2, at: 0, error: { type: "provider.internal", message: "cut" } } });
  await flush();
  const held = s.host.fireSession("http.request", s.httpEvent(IRL));
  await until(() => s.chats().length === 2);
  await s.run(500);
  expect((await s.snapshot()).hold?.mode).toBe("paused");
  expect(s.sent.some((r) => r.method === "POST" && r.path === "/api/client/queue")).toBe(false);
  await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
  await held;
});

test("PA-409: a prompt in OpenCode's queue is an instruction once it is delivered, by the hook or by the event", async () => {
  const s = await setup();
  await s.run(500);
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  const mode = async () => {
    const sent = s.chats().length;
    const held = s.host.fireSession("http.request", s.httpEvent(IRL));
    await until(() => s.chats().length > sent);
    await s.run(500);
    const { hold } = await s.snapshot();
    await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
    await held;
    return hold?.mode;
  };
  const queue = (messageID: string) => s.host.fireSession("prompt", { sessionID: "ses_root", messageID, prompt: { text: "next" }, delivery: "queue" });
  const context = (id: string) =>
    s.host.fireSession("context", { sessionID: "ses_root", agent: "build", model: IRL, system: [], messages: [{ id, role: "user", content: [] }], options: {}, tools: {} });
  await queue("msg_1");
  await context("msg_0");
  expect(await mode()).toBe("paused");
  await context("msg_1");
  expect(await mode()).toBe("waiting");
  await s.host.inbox("delivered", "ses_root", "msg_1");
  expect(await mode()).toBe("paused");
  await queue("msg_2");
  await s.host.inbox("delivered", "ses_root", "msg_2");
  expect(await mode()).toBe("waiting");
  await queue("msg_3");
  await s.host.inbox("cancelled", "ses_root", "msg_3");
  await context("msg_3");
  expect(await mode()).toBe("paused");
});

test("PA-408: failures go to a file with the time, the operation and the code only, and a certificate is named", async () => {
  // The plugin's own calls are written too: here the event stream.
  const s = await setup({ eventsDown: true });
  await flush();
  s.net.chatDown = "CERT_HAS_EXPIRED";
  const event = s.httpEvent(IRL);
  await s.host.fireSession("http.request", event);
  expect(event.response?.status).toBe(503);
  expect(((await event.response!.json()) as { error: { message: string } }).error.message).toContain("certificate of the lab service was not accepted (CERT_HAS_EXPIRED)");
  await s.cleanup();
  const time = new Date(s.t.clock.now()).toISOString();
  expect(readFileSync(join(s.dataDir, "failures.log"), "utf8")).toBe(`${time} GET /api/client/events Error\n${time} POST /v1/chat/completions CERT_HAS_EXPIRED\n`);
});

test("the cleanup ends the event subscription", async () => {
  const s = await setup();
  expect(s.host.subscriptions()).toBe(1);
  await cleanups.pop()!();
  await flush();
  expect(s.host.subscriptions()).toBe(0);
});

test("the cleanup answers held requests and those in flight, and a later refusal joins nothing", async () => {
  const s = await setup();
  await s.run(500);
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  const queueCalls = (method: string) => s.sent.filter((r) => r.method === method && r.path === "/api/client/queue").length;
  // One instruction is held in the queue.
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const held = s.httpEvent(IRL);
  const holding = s.host.fireSession("http.request", held);
  await until(() => s.chats().length === 1);
  await until(() => queueCalls("POST") === 1);
  await s.run(500);
  expect(queueCalls("POST")).toBe(1);
  // A second instruction's refusal is on its way when the plugin is unloaded.
  let release: () => void = () => {};
  s.net.chatGate = new Promise((resolve) => (release = resolve));
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_2", prompt: { text: "again" }, delivery: "steer" });
  const inFlight = s.httpEvent(IRL);
  const sending = s.host.fireSession("http.request", inFlight);
  await until(() => s.chats().length === 2);
  await s.cleanup();
  // OpenCode exits right after the cleanup, so the queue leave has been sent by then.
  expect(queueCalls("DELETE")).toBe(1);
  await holding;
  expect(held.response?.status).toBe(400);
  release();
  await sending;
  expect(inFlight.response?.status).toBe(400);
  expect(await inFlight.response!.json()).toEqual({ error: { code: "invalid_request", message: "Cancelled while waiting for the machine." } });
  await until(() => queueCalls("DELETE") === 1);
  await s.run(500);
  expect(queueCalls("POST")).toBe(1);
  expect(queueCalls("DELETE")).toBe(1);
});

test("PA-442: where `irl mini` runs, a paused request ends with what to do, and a waiting one stays", async () => {
  const s = await setup({ env: { IRL_NO_CARD: "1" } });
  const { event, done } = await bWaits(s);
  // Only a place that the service has given can be lost.
  while ((await s.snapshot()).status?.queue.your_position !== 1) {
    await s.run(250);
    await Bun.sleep(1);
  }
  expect(event.response).toBeUndefined();
  await call(s.t.app, "DELETE", "/api/client/queue", { key: s.b.key });
  const agent = s.httpEvent(IRL);
  while (event.response === undefined) {
    await s.run(250);
    await Bun.sleep(1);
  }
  await done;
  const body = (message: string) => ({ error: { code: "invalid_request", message } });
  expect(await event.response.json()).toEqual(body("You lost your place in line. Send a message to wait for the machine."));
  await s.host.fireSession("http.request", agent);
  expect(agent.response?.status).toBe(400);
  expect(await agent.response!.json()).toEqual(body("Your turn ended. Send a message to wait for the machine."));
});

/** Has A take the machine and B's typed prompt refused, and returns once B waits in the queue. */
async function bWaits(s: Awaited<ReturnType<typeof setup>>) {
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const event = s.httpEvent(IRL);
  const done = s.host.fireSession("http.request", event);
  await until(() => s.chats().length === 1);
  await s.run(500);
  expect((await s.snapshot()).hold).toEqual({ mode: "waiting", count: 1 });
  return { event, done };
}

test("with the stream down, a polled offer sends the held request", async () => {
  const s = await setup({ eventsDown: true });
  await s.run(500);
  const { event, done } = await bWaits(s);
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await s.run(5000);
  await until(() => s.chats().length === 2);
  await done;
  expect(event.response?.status).toBe(200);
});

test("with status requests failing, the offer event alone sends the held request", async () => {
  const s = await setup();
  await s.run(500);
  s.net.statusDown = true;
  const { event, done } = await bWaits(s);
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await until(() => s.chats().length === 2);
  await done;
  expect(event.response?.status).toBe(200);
});

test("a device removed while a request is held ends it with account_disabled", async () => {
  const s = await setup();
  await s.run(500);
  const { event, done } = await bWaits(s);
  removeDevice(s.t.ctx, s.b.device.id, { kind: "setup" });
  s.t.sharing.hub.tick();
  for (let i = 0; i < 200 && event.response === undefined; i++) {
    s.t.clock.advance(250);
    await flush();
    await Bun.sleep(1);
  }
  await done;
  expect(event.response?.status).toBe(401);
  expect((await event.response!.json()).error.code).toBe("account_disabled");
  expect((await s.snapshot()).hold).toBeNull();
});

test("`irl run` writes one line to its terminal when the request starts to wait, and one when the place changes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-tty-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tty = join(dir, "tty");
  writeFileSync(tty, "");
  const s = await setup({ env: { IRL_RUN_TTY: tty } });
  const c = s.t.user("Person C");
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  await call(s.t.app, "POST", "/api/client/queue", { key: c.key });
  await s.run(500);
  const event = s.httpEvent(IRL);
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const done = s.host.fireSession("http.request", event);
  const places = () => readFileSync(tty, "utf8").split("\n").slice(0, -1).map((l) => /^IRL · in use by Person A.* · (you're .* in line)$/.exec(l)?.[1]);
  await until(() => places().length === 1);
  await s.run(30_000);
  expect(places()).toEqual(["you're 2nd in line"]);
  await call(s.t.app, "DELETE", "/api/client/queue", { key: c.key });
  await s.run(500);
  await until(() => places().length === 2);
  expect(places()).toEqual(["you're 2nd in line", "you're 1st in line"]);
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await s.run(500);
  await done;
  expect(event.response?.status).toBe(200);
  expect(places()).toHaveLength(2);
});

test("PA-423: `irl run` says once on its terminal that the versions do not match, while its request waits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-tty-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tty = join(dir, "tty");
  writeFileSync(tty, "");
  const s = await setup({ env: { IRL_RUN_TTY: tty }, eventsDown: true });
  s.net.statusUnreadable = true;
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  const { event, done } = await bWaits(s);
  const written = () => readFileSync(tty, "utf8");
  await until(() => written() !== "");
  await s.run(60_000);
  expect(written()).toBe("IRL · client and service versions do not match · run irl-update\n");
});

test("`irl run` ends with an error when its turn has ended or its place is lost, and never rejoins", async () => {
  const ended = "Your turn ended. Run the command again to wait for the machine.";
  const lost = "You lost your place in line. Run the command again to wait for the machine.";
  for (const [kind, message] of [["automatic", ended], ["instruction", lost]] as const) {
    // No terminal.
    const s = await setup({ env: { IRL_RUN_TTY: "" } });
    expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
    await s.run(500);
    const event = s.httpEvent(IRL);
    if (kind === "instruction") await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
    const done = s.host.fireSession("http.request", event);
    if (kind === "instruction") {
      // The store shows the place once the plugin has joined and read the status after it.
      while ((await s.snapshot()).status?.queue.your_position !== 1) {
        await s.run(250);
        await Bun.sleep(1);
      }
      expect(event.response).toBeUndefined();
      await call(s.t.app, "DELETE", "/api/client/queue", { key: s.b.key });
    }
    // The service announces a lost place on its next status, so the clock moves until the answer comes.
    while (event.response === undefined) {
      await s.run(250);
      await Bun.sleep(1);
    }
    await done;
    expect(event.response?.status).toBe(400);
    expect(await event.response!.json()).toEqual({ error: { code: "invalid_request", message } });
    expect((await s.snapshot()).hold).toBeNull();
    expect(s.sent.filter((r) => r.path === "/api/client/queue" && r.method === "POST")).toHaveLength(kind === "instruction" ? 1 : 0);
  }
});

const RUN_ENDED = { created: 0, durable: { aggregateID: "ses_root", seq: 1, version: 1 } } as const;
const interrupted: Plugin.SessionExecutionInterrupted = { ...RUN_ENDED, id: "evt_1", type: "session.execution.interrupted", data: { sessionID: "ses_root", reason: "user" } };
const queueCalls = (s: Awaited<ReturnType<typeof setup>>, method: string) => s.sent.filter((r) => r.method === method && r.path === "/api/client/queue").length;

test("an offer whose request failed is given back when the person stops the run before OpenCode sends it again", async () => {
  for (const tries of [1, 2]) {
    const s = await setup();
    await s.run(500);
    const { event, done } = await bWaits(s);
    s.net.chatDown = "ECONNREFUSED";
    await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
    await s.run(500);
    await done;
    expect(event.response?.status).toBe(503);
    if (tries === 2) {
      s.host.emitEvent({ ...RUN_ENDED, id: "evt_2", type: "session.retry.scheduled", data: { sessionID: "ses_root", assistantMessageID: "msg_2", attempt: 2, at: 0, error: { type: "provider.internal", message: "gone" } } });
      await flush();
      const again = s.httpEvent(IRL);
      await s.host.fireSession("http.request", again);
      expect(again.response?.status).toBe(503);
    }
    // The place stays for the retry until then.
    expect(queueCalls(s, "DELETE")).toBe(0);
    expect(s.t.sharing.scheduler.phase()).toBe("offered");
    s.host.emitEvent(interrupted);
    await until(() => queueCalls(s, "DELETE") === 1);
    await flush();
    expect(s.t.sharing.scheduler.phase()).toBe("free");
  }
});

test("the end of a run sends no leave when its request was answered, or when it failed without a place", async () => {
  const s = await setup();
  await s.run(500);
  const { event, done } = await bWaits(s);
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await s.run(500);
  await done;
  expect(event.response?.status).toBe(200);
  s.host.emitEvent(interrupted);
  await s.run(500);
  s.net.chatDown = "ECONNREFUSED";
  await s.host.fireSession("http.request", s.httpEvent(IRL));
  s.host.emitEvent(interrupted);
  await s.run(500);
  expect(queueCalls(s, "DELETE")).toBe(0);
});

test("the cleanup waits for the queue leave of a request that an offer has just sent", async () => {
  const s = await setup();
  await s.run(500);
  const { event, done } = await bWaits(s);
  s.net.chatHangs = true;
  await call(s.t.app, "POST", "/api/client/release", { key: s.a.key });
  await s.run(500);
  expect(s.chats().length).toBe(2);
  await s.cleanup();
  expect(queueCalls(s, "DELETE")).toBe(1);
  await done;
  expect(event.response?.status).toBe(400);
});

test("PA-456: a join waits for a leave from `/queue` too", async () => {
  const s = await setup();
  await s.run(500);
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  const op = (name: string) => s.host.rpcCall("irl", "call", { op: name, input: { user_id: s.b.user.id } });
  while ((await s.snapshot()).account === null) await s.run(250);
  expect(await op("join_queue")).toMatchObject({ ok: true });
  let open: () => void = () => {};
  s.net.leaveGate = new Promise((resolve) => (open = resolve));
  const leaving = op("leave_queue");
  await until(() => queueCalls(s, "DELETE") === 1);
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const held = s.host.fireSession("http.request", s.httpEvent(IRL));
  await until(() => s.chats().length === 1);
  await s.run(500);
  open();
  expect(await leaving).toEqual({ ok: true, output: { left: true } });
  // The join reads the key from the state file, which is real I/O.
  await until(() => queueCalls(s, "POST") === 2);
  await s.run(1000);
  expect((await s.snapshot()).hold?.mode).toBe("waiting");
  expect((await s.snapshot()).status?.queue.your_position).toBe(1);
  await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
  await held;
});

test("S-27: a prompt that another model answered leaves no instruction for a later IRL request", async () => {
  const s = await setup();
  await s.run(500);
  expect((await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY })).status).toBe(200);
  const context = (model: Plugin.ModelRef, id: string) =>
    s.host.fireSession("context", { sessionID: "ses_root", agent: "build", model, system: [], messages: [{ id, role: "user", content: [] }], options: {}, tools: {} });
  const mode = async () => {
    const sent = s.chats().length;
    const held = s.host.fireSession("http.request", s.httpEvent(IRL));
    await until(() => s.chats().length > sent);
    await s.run(500);
    const { hold } = await s.snapshot();
    await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
    await held;
    return hold?.mode;
  };
  const prompt = (messageID: string, delivery: "steer" | "queue") => s.host.fireSession("prompt", { sessionID: "ses_root", messageID, prompt: { text: "hello" }, delivery });
  for (const [id, delivery] of [["msg_1", "steer"], ["msg_2", "queue"]] as const) {
    await prompt(id, delivery);
    await context(OTHER, id);
    // The event can come after the hook.
    await s.host.inbox("delivered", "ses_root", id);
    expect(await mode()).toBe("paused");
  }
  // A prompt that still waits while the other model works keeps its mark for its own request.
  await prompt("msg_3", "queue");
  await context(OTHER, "msg_2");
  await context(IRL, "msg_3");
  expect(await mode()).toBe("waiting");
});

test("`irl run` writes its line again when it waits a second time at the same place", async () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-tty-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const tty = join(dir, "tty");
  writeFileSync(tty, "");
  const s = await setup({ env: { IRL_RUN_TTY: tty } });
  await s.run(500);
  const lines = () => readFileSync(tty, "utf8").split("\n").length - 1;
  const { done } = await bWaits(s);
  await until(() => lines() === 1);
  await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
  await done;
  await s.run(500);
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_2", prompt: { text: "hello" }, delivery: "steer" });
  const again = s.host.fireSession("http.request", s.httpEvent(IRL));
  await until(() => s.chats().length === 2);
  await s.run(500);
  await until(() => lines() === 2);
  await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
  await again;
});

test("a compaction whose reply was cut by the end of the turn takes nothing from the person's next prompt", async () => {
  const s = await setup({ eventsDown: true });
  await s.run(500);
  s.t.ctx.engine = {
    chat: async (_, signal) => {
      const start = new TextEncoder().encode((sseCompletion("hi") as { events: string[] }).events[0]!);
      return new Response(new ReadableStream({ start: (c) => (c.enqueue(start), signal.addEventListener("abort", () => c.error(signal.reason))) }), { headers: { "content-type": "text/event-stream" } });
    },
  };
  const cut = { ...s.httpEvent(IRL), kind: "compaction" as const };
  cut.request = new Request(cut.request, { body: JSON.stringify({ ...BODY, stream: true }) });
  await s.host.fireSession("http.request", cut);
  const read = cut.response!.text().catch(() => {});
  s.net.statusDown = true;
  await call(s.t.app, "POST", "/api/client/release", { key: s.b.key });
  await s.run(60_000);
  await read;
  s.net.statusDown = false;
  s.t.ctx.engine = { chat: async () => Response.json(sseCompletion("hi")) };
  await call(s.t.app, "POST", CHAT, { key: s.a.key, body: BODY });
  await s.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const held = s.host.fireSession("http.request", s.httpEvent(IRL));
  await until(() => s.chats().length === 2);
  await s.run(500);
  expect((await s.snapshot()).hold?.mode).toBe("waiting");
  await s.host.rpcCall("irl", "call", { op: "cancel_hold", input: {} });
  await held;
});
