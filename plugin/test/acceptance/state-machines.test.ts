import { afterEach, expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { sseCompletion } from "../../../service/test/support/fake-engine";
import { call } from "../../../service/test/support/harness";
import { flush, until } from "../../../service/test/support/wait";
import { activeCard } from "../../src/view/cards";
import { statusLine } from "../../src/view/status-line";
import { BASE, CHAT, IRL, pluginService, type PluginService, pluginWindow } from "../support/plugin";

const MIN = 60_000;
const EVENTS = "/api/client/events";
const STATUS = "/api/client/status";
const QUEUE = "/api/client/queue";
const BODY = { model: "irl", messages: [{ role: "user", content: "hello" }] };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

type Window = Awaited<ReturnType<typeof pluginWindow>>;

async function start() {
  const s = await pluginService(cleanups);
  const a = s.t.user("Person A");
  const run = async (ms: number) => {
    await flush();
    for (let done = 0; done < ms; done += 250) {
      s.t.clock.advance(250);
      await flush();
    }
  };
  return { s, a, run };
}
const toasts = (w: Window) => w.host.rpcEvents().filter((e) => e.name === "toast").map((e) => (e.data as { message: string }).message);
const signedIn = (w: Window, run: (ms: number) => Promise<void>) => async () => {
  for (let i = 0; i < 200 && (await w.snapshot()).status === null; i++) await run(250);
};
/** The network of this laptop is gone: the open stream ends and none can be opened. */
function goOffline(s: PluginService) {
  s.net.down.add(EVENTS).add(STATUS);
  s.t.sharing.hub.closeAll();
}
const goOnline = (s: PluginService) => (s.net.down.delete(EVENTS), s.net.down.delete(STATUS));
const chatEvent = (stream = false): Plugin.SessionHttpRequest => ({
  sessionID: "ses_root",
  agent: "build",
  model: IRL,
  kind: "primary",
  request: new Request(`${BASE}${CHAT}`, { method: "POST", body: JSON.stringify(stream ? { ...BODY, stream } : BODY) }),
});
const chatAs = (s: PluginService, key: string) => call(s.t.app, "POST", CHAT, { key, body: BODY });
const slot = (s: PluginService, minutes: number) => new Date(Math.ceil((s.t.clock.now() + minutes * MIN) / (15 * MIN)) * 15 * MIN).toISOString();
async function book(s: PluginService, key: string, from: number, to: number) {
  const res = await call(s.t.app, "POST", "/api/client/bookings", { key, body: { start_at: slot(s, from), end_at: slot(s, to) } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { booking: { id: number; start_at: string } }).booking;
}

test("a booking cancelled while the client is closed is told when the client opens, and only once", async () => {
  const { s, a, run } = await start();
  const booking = await book(s, s.b.key, 120, 180);
  s.t.sharing.scheduler.cancelBooking(booking.id, { kind: "admin", userId: a.user.id }, { kind: "setup" });

  const first = await pluginWindow(s, cleanups);
  await signedIn(first, run)();
  await run(2000);
  expect(toasts(first).filter((m) => m.includes("cancelled by an admin"))).toHaveLength(1);
  await first.cleanup();

  const second = await pluginWindow(s, cleanups);
  await signedIn(second, run)();
  await run(2000);
  expect(toasts(second).filter((m) => m.includes("cancelled"))).toEqual([]);
}, 60_000);

test("a warning that falls due while the client is offline is told once it is back", async () => {
  const { s, a, run } = await start();
  const w = await pluginWindow(s, cleanups);
  await signedIn(w, run)();
  const theirs = await book(s, a.key, 30, 60);
  expect((await chatAs(s, s.b.key)).status).toBe(200);
  const warning = Date.parse(theirs.start_at) - 5 * MIN;
  while (s.t.clock.now() < warning - 2000) {
    await run(Math.min(MIN, warning - 2000 - s.t.clock.now()));
    await chatAs(s, s.b.key);
  }
  goOffline(s);
  await run(5000);
  goOnline(s);
  await run(65_000);
  expect(toasts(w).filter((m) => m.includes("Your turn ends in"))).toHaveLength(1);
}, 60_000);

test("an offer shows although the person's agent is paused", async () => {
  const { s, a, run } = await start();
  const w = await pluginWindow(s, cleanups);
  await signedIn(w, run)();
  expect((await chatAs(s, a.key)).status).toBe(200);
  const held = w.host.fireSession("http.request", chatEvent());
  await until(() => s.sent.filter((r) => r.path === CHAT).length === 1);
  await run(500);
  expect((await w.snapshot()).hold?.mode).toBe("paused");
  expect((await w.call("join_queue", { user_id: s.b.user.id })).ok).toBe(true);
  await call(s.t.app, "POST", "/api/client/release", { key: a.key });
  await run(1000);
  const state = await w.snapshot();
  expect(state.status?.machine.offer?.to_you).toBe(true);
  expect(activeCard(state)?.type).toBe("offer");
  expect(statusLine(state, { modelIsIrl: true, modelLabel: "" }, s.t.clock.now())).toContain("yours to start");
  await w.call("cancel_hold", {});
  await held;
}, 60_000);

test("an agent whose turn ended while the client was offline pauses, and does not join the queue", async () => {
  const { s, a, run } = await start();
  const w = await pluginWindow(s, cleanups);
  await signedIn(w, run)();
  const { engine } = s.t.ctx;
  // The engine answers a part and goes on until the service cuts the reply.
  s.t.ctx.engine = {
    chat: async (_, signal) => {
      const part = new TextEncoder().encode((sseCompletion("hi") as { events: string[] }).events[0]!);
      return new Response(new ReadableStream({ start: (c) => (c.enqueue(part), signal.addEventListener("abort", () => c.error(signal.reason))) }), { headers: { "content-type": "text/event-stream" } });
    },
  };
  await w.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const cut = chatEvent(true);
  await w.host.fireSession("http.request", cut);
  const read = cut.response!.text().catch(() => {});
  goOffline(s);
  await run(500);
  await call(s.t.app, "POST", "/api/client/release", { key: s.b.key });
  await run(MIN);
  goOnline(s);
  await run(65_000);
  await read;

  s.t.ctx.engine = engine;
  expect((await chatAs(s, a.key)).status).toBe(200);
  w.host.emitEvent({ id: "evt_1", created: 0, type: "session.retry.scheduled", durable: { aggregateID: "ses_root", seq: 1, version: 1 }, data: { sessionID: "ses_root", assistantMessageID: "msg_2", attempt: 2, at: 0, error: { type: "provider.internal", message: "cut" } } });
  await flush();
  const held = w.host.fireSession("http.request", chatEvent());
  await until(() => s.sent.filter((r) => r.path === CHAT).length === 2);
  await run(500);
  expect((await w.snapshot()).hold?.mode).toBe("paused");
  expect(s.sent.filter((r) => r.method === "POST" && r.path === QUEUE)).toEqual([]);
  await w.call("cancel_hold", {});
  await held;
}, 60_000);

test("a prompt keeps waiting when the first try to join the queue is lost", async () => {
  const { s, a, run } = await start();
  const w = await pluginWindow(s, cleanups);
  await signedIn(w, run)();
  expect((await chatAs(s, a.key)).status).toBe(200);
  s.net.down.add(QUEUE);
  await w.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const held = w.host.fireSession("http.request", chatEvent());
  await until(() => s.sent.some((r) => r.path === QUEUE));
  s.net.down.delete(QUEUE);
  await run(15_000);
  const state = await w.snapshot();
  expect(state.hold?.mode).toBe("waiting");
  expect(state.status?.queue.your_position).toBe(1);
  await w.call("cancel_hold", {});
  await held;
}, 60_000);
