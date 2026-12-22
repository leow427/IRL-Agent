import { afterEach, expect, test } from "bun:test";
import { removeDevice } from "../../../service/src/identity/devices";
import { flush } from "../../../service/test/support/wait";
import { createIrlApi } from "../../src/core/api";
import { createLiveStatus } from "../../src/core/live-status";
import type { StatusResponse, StreamEvent } from "../../src/core/replies";
import { createStore } from "../../src/core/store";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";

const EVENTS = "/api/client/events";
const STATUS = "/api/client/status";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** A body that stays open and never sends a byte, as a half-open connection does. */
const silentStream = () => new Response(new ReadableStream<Uint8Array>(), { headers: { "content-type": "text/event-stream" } });

/**
 * The real service app and a live status on it for Person A. `failEvents` makes the next stream requests fail as a
 * network error, and `eventsAnswer`, when set, answers stream requests in place of the service. `failStatus` makes the
 * next status requests fail as a network error, and `statusGate`, when set, holds status requests until it settles.
 */
function harness(opts: { settings?: Parameters<typeof startTestService>[0] } = {}) {
  const t = startTestService(opts.settings);
  const a = t.user("Person A");
  const requests: Array<{ path: string; at: number }> = [];
  const net = { failEvents: 0, eventsAnswer: null as null | (() => Response), failStatus: 0, statusGate: null as null | Promise<void> };
  const api = createIrlApi({
    baseUrl: new URL("http://127.0.0.1:8787"),
    clientVersion: TEST_CLIENT_VERSION,
    clock: t.clock,
    key: async () => a.key,
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      requests.push({ path, at: t.clock.now() });
      if (path === EVENTS && net.failEvents > 0) {
        net.failEvents--;
        throw new TypeError("network down");
      }
      if (path === EVENTS && net.eventsAnswer) return net.eventsAnswer();
      if (path === STATUS && net.failStatus > 0) {
        net.failStatus--;
        throw new TypeError("network down");
      }
      if (path === STATUS && net.statusGate) await net.statusGate;
      return t.app.fetch(req);
    },
  });
  const seen = { events: [] as StreamEvent[], statuses: [] as Array<{ status: StatusResponse | null; reachable: boolean }>, refused: [] as string[] };
  const live = createLiveStatus({
    api,
    clock: t.clock,
    onEvent: (e) => void seen.events.push(e),
    onStatus: (status, reachable) => void seen.statuses.push({ status, reachable }),
    onRefused: (code) => void seen.refused.push(code),
  });
  cleanups.push(() => t.cleanup(), () => live.stop());
  const start = t.clock.now();
  /** Times, relative to the start, of the requests to `path`. */
  const times = (path: string) => requests.filter((r) => r.path === path).map((r) => r.at - start);
  /** Advances the clock in small steps, letting the stream and the polls run between them. */
  async function run(ms: number, stepMs = 250) {
    await flush();
    for (let done = 0; done < ms; done += stepMs) {
      t.clock.advance(Math.min(stepMs, ms - done));
      await flush();
    }
  }
  return { t, a, api, net, live, seen, times, run };
}

test("8.3: the stream reconnects with backoff and polls while it is down", async () => {
  const h = harness();
  h.net.failEvents = 3;
  h.live.start();
  await h.run(10_000);
  // Delays of 1, 2 and 5 seconds after each failure, and the fourth attempt opens.
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000, 8000]);
  // A poll as soon as the stream is down, then every 5 seconds until it returns.
  expect(h.times(STATUS)).toEqual([0, 5000]);
  expect(h.t.sharing.hub.count()).toBe(1);
  expect(h.seen.statuses.every((s) => s.reachable)).toBe(true);
});

test("a status snapshot from the stream replaces the store's status", async () => {
  const h = harness();
  const store = createStore();
  const live = createLiveStatus({
    api: h.api,
    clock: h.t.clock,
    onEvent: () => {},
    onStatus: (status) => store.update({ status }),
    onRefused: () => {},
  });
  cleanups.push(() => live.stop());
  live.start();
  await h.run(500);
  expect(store.get().status?.machine.phase).toBe("free");
  expect(store.get().status?.machine.held_by_you).toBe(false);

  // Another person takes the machine, and the stream's next snapshot replaces the first.
  const b = h.t.user("Person B");
  h.t.setKey(b.key);
  await h.t.api.joinQueue();
  await h.t.api.here();
  await h.run(500);
  expect(store.get().status?.machine.phase).toBe("walk_up");
  expect(store.get().status?.machine.holder?.display_name).toBe("Person B");
  expect(h.times(STATUS)).toEqual([]);
});

test("Review Focus 1: a stream silent for 40 seconds is dropped and polling starts", async () => {
  const h = harness();
  h.net.eventsAnswer = silentStream;
  h.live.start();
  await h.run(39_000);
  expect(h.times(STATUS)).toEqual([]);
  await h.run(1000);
  expect(h.times(STATUS)).toEqual([40_000]);
  // The stream is opened again after the first delay.
  await h.run(1000);
  expect(h.times(EVENTS)).toEqual([0, 41_000]);
});

test("pings keep a quiet stream alive", async () => {
  const h = harness();
  h.live.start();
  await h.run(120_000, 1000);
  expect(h.t.sharing.hub.count()).toBe(1);
  expect(h.times(EVENTS)).toEqual([0]);
  expect(h.times(STATUS)).toEqual([]);
});

test("a refused stream or poll stops the live status and reports account_disabled or client_too_old", async () => {
  // A raised minimum version refuses the stream.
  const old = harness({ settings: { settings: { "client.min_version": "9.0.0" } } });
  old.live.start();
  await old.run(30_000);
  expect(old.seen.refused).toEqual(["client_too_old"]);
  expect(old.times(EVENTS)).toEqual([0]);
  expect(old.times(STATUS)).toEqual([]);
  expect(old.t.sharing.hub.count()).toBe(0);

  // A removed device refuses the poll while the stream is down.
  const h = harness();
  h.net.failEvents = 100;
  h.live.start();
  await h.run(6000);
  expect(h.times(STATUS)).toEqual([0, 5000]);
  removeDevice(h.t.ctx, h.a.device.id, { kind: "setup" });
  await h.run(30_000);
  expect(h.seen.refused).toEqual(["account_disabled"]);
  expect(h.times(STATUS)).toEqual([0, 5000, 10_000]);
  expect(h.times(EVENTS).filter((at) => at > 10_000)).toEqual([]);
});

test("a stream closed right after opening backs off instead of reconnecting every second", async () => {
  const h = harness();
  h.net.eventsAnswer = () => new Response(": closing\n\n", { headers: { "content-type": "text/event-stream" } });
  h.live.start();
  await h.run(40_000);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000, 8000, 18_000, 28_000, 38_000]);
});

test("a stream that returns does not double the polling", async () => {
  const h = harness();
  h.net.failEvents = 2;
  h.live.start();
  await h.run(4000);
  expect(h.t.sharing.hub.count()).toBe(1);
  const polls = h.times(STATUS).length;
  // The watchdog is the live status's only timer once the stream is back.
  expect(h.t.clock.timerDelays().filter((d) => d === 5000 || d === 40_000)).toEqual([40_000]);
  await h.run(60_000, 1000);
  expect(h.times(STATUS).length).toBe(polls);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000]);
});

test("stop cancels every timer and the open stream", async () => {
  const h = harness();
  h.net.failEvents = 1;
  h.live.start();
  h.live.start();
  await h.run(2000);
  expect(h.times(EVENTS)).toEqual([0, 1000]);
  expect(h.t.sharing.hub.count()).toBe(1);
  h.live.stop();
  await h.run(1000);
  expect(h.t.sharing.hub.count()).toBe(0);
  expect(h.t.clock.timerDelays().filter((d) => [1000, 2000, 5000, 10_000, 40_000].includes(d))).toEqual([]);
});

/** Stream answers that stay open until the test closes them, sending nothing. */
function closableStreams() {
  const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
  const answer = () =>
    new Response(new ReadableStream<Uint8Array>({ start: (c) => void controllers.push(c) }), { headers: { "content-type": "text/event-stream" } });
  return { answer, closeLast: () => controllers.at(-1)!.close() };
}

test("a poll that fails once the stream is back leaves the service reachable and the status as it was", async () => {
  const h = harness();
  let fail: (e: Error) => void = () => {};
  h.net.statusGate = new Promise<void>((_, reject) => (fail = reject));
  h.net.failEvents = 1;
  h.live.start();
  await h.run(1500);
  expect([h.times(STATUS), h.t.sharing.hub.count()]).toEqual([[0], 1]);
  const before = h.seen.statuses.length;
  expect(h.seen.statuses.at(-1)?.reachable).toBe(true);
  fail(new TypeError("network down"));
  await h.run(500);
  expect(h.seen.statuses.length).toBe(before);
  expect(h.t.sharing.hub.count()).toBe(1);
});

test("the delays start again after a stream stayed open for 30 seconds", async () => {
  const h = harness();
  const streams = closableStreams();
  h.net.failEvents = 2;
  h.net.eventsAnswer = streams.answer;
  h.live.start();
  await h.run(3000);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000]);
  // Open 31 seconds, less than the watchdog's 40, then closed by the service.
  await h.run(31_000);
  streams.closeLast();
  await h.run(1000);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000, 35_000]);
});

test("a restart starts the delays again", async () => {
  const h = harness();
  h.net.failEvents = 100;
  h.live.start();
  await h.run(4000);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000]);
  h.live.stop();
  h.live.start();
  await h.run(1000);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000, 4000, 5000]);
});

test("a poll waiting for its answer is not sent again, and its answer is dropped once the stream is back", async () => {
  const h = harness();
  let release: () => void = () => {};
  h.net.statusGate = new Promise<void>((resolve) => (release = resolve));
  h.net.failEvents = 3;
  h.live.start();
  await h.run(7000);
  // The first poll has no answer yet, so the timer's poll at 5 seconds was not sent.
  expect(h.times(STATUS)).toEqual([0]);
  await h.run(1000);
  expect(h.times(EVENTS)).toEqual([0, 1000, 3000, 8000]);
  expect(h.t.sharing.hub.count()).toBe(1);
  const fromStream = h.seen.statuses.length;
  expect(fromStream).toBeGreaterThan(0);
  release();
  await h.run(500);
  expect(h.seen.statuses.length).toBe(fromStream);
});

test("PA-423: an event other than a status that cannot be read is skipped, and is no mismatch", async () => {
  const h = harness();
  const frame = (data: unknown) => `event: x\ndata: ${JSON.stringify(data)}\n\n`;
  const text = frame({ type: "queue_removed" }) + frame({ type: "queue_removed", reason: "contact_timeout" });
  h.net.eventsAnswer = () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(text)) }), { headers: { "content-type": "text/event-stream" } });
  h.live.start();
  await h.run(500);
  expect(h.seen.events).toEqual([{ type: "queue_removed", reason: "contact_timeout" }]);
  expect(h.seen.statuses.filter((s) => s.status === null)).toEqual([]);
});
