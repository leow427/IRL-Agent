import { afterEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { removeDevice } from "../../../service/src/identity/devices";
import { sseCompletion } from "../../../service/test/support/fake-engine";
import { call } from "../../../service/test/support/harness";
import { seedBooking } from "../../../service/test/support/sharing-harness";
import { flush } from "../../../service/test/support/wait";
import { createIrlApi } from "../../src/core/api";
import { ATTEMPT_TIMEOUT_MS, createHoldController, type HoldDeps } from "../../src/core/hold";
import type { RequestClass } from "../../src/core/classify";
import { createLiveStatus } from "../../src/core/live-status";
import type { StatusResponse } from "../../src/core/replies";
import { parseSse } from "../../src/core/sse";
import { createStore } from "../../src/core/store";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";

// OpenCode gives each folder its own copy of the plugin's modules, so another folder's hold comes from a second copy.
const second = (await import("../../src/core/hold.ts?second" as string)) as typeof import("../../src/core/hold");

const BASE = "http://127.0.0.1:8787";
const CHAT = "/v1/chat/completions";
const EVENTS = "/api/client/events";
const STATUS = "/api/client/status";
const QUEUE = "/api/client/queue";
const BODY = { model: "irl", messages: [{ role: "user", content: "hello" }] };

const MIN = 60_000;
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** The service's refusal envelope, for replies the test scripts in place of the service. */
const refusal = (code: "machine_busy" | "turn_ended") =>
  Response.json({ error: { code, message: code === "turn_ended" ? "Your turn ended before this request started." : "The machine is in use by Person A." } }, { status: MACHINE_BUSY_STATUS });

/**
 * The real service app with Person A and Person B, an engine that answers at once, and Person B's plugin: a live status
 * and a hold controller wired as the server setup wires them. Every request B's plugin makes to the service is logged.
 * `net` cuts the stream, the status polls or both, gates B's join before or after the service handles it and B's leave before it, and gates
 * the reply to a status request after the service has built it.
 * `scripted` answers B's next model requests in place of the service.
 */
function harness(opts?: Parameters<typeof startTestService>[0]) {
  const t = startTestService(opts);
  const a = t.user("Person A");
  const b = t.user("Person B");
  const completion = (sseCompletion("hi") as { events: string[] }).events.join("");
  t.ctx.engine = { chat: async () => new Response(completion, { headers: { "content-type": "text/event-stream" } }) };

  const log: Array<{ method: string; path: string; at: number }> = [];
  const net = {
    eventsDown: false,
    statusDown: false,
    joinGate: null as Promise<void> | null,
    joinReplyGate: null as Promise<void> | null,
    leaveGate: null as Promise<void> | null,
    /** Loses every join: before the service hears of it, or with this status from it. */
    joinFails: null as "network" | number | null,
    statusReplyGate: null as Promise<void> | null,
    /** Replaces these fields of the machine in the replies to status requests, as a service of a later release may. */
    machine: null as object | null,
    /** Further ones, in the next such reply only. */
    once: null as object | null,
  };
  const cuts: Array<() => void> = [];
  /** A stream body the test can cut as a dropped connection does, which also closes it on the service's side. */
  const cuttable = (res: Response) => {
    const reader = res.body!.getReader();
    let ctl!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => void (ctl = c),
      pull: async (c) => {
        const r = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (r.done) c.close();
        else c.enqueue(r.value);
      },
      cancel: () => reader.cancel(),
    });
    cuts.push(() => {
      try {
        ctl.error(new TypeError("network down"));
      } catch {}
      void reader.cancel().catch(() => {});
    });
    return new Response(body, { headers: res.headers });
  };
  const fetch = async (req: Request) => {
    const path = new URL(req.url).pathname;
    log.push({ method: req.method, path, at: t.clock.now() });
    if ((path === EVENTS && net.eventsDown) || (path === STATUS && net.statusDown)) throw new TypeError("network down");
    const join = path === QUEUE && req.method === "POST";
    if (join && net.joinGate) await net.joinGate;
    if (join && net.joinFails === "network") throw new TypeError("network down");
    if (join && net.joinFails !== null) return envelope(net.joinFails as number, "internal_error", "Broken.");
    if (path === QUEUE && req.method === "DELETE" && net.leaveGate) await net.leaveGate;
    const res = await t.app.fetch(req);
    if (join && net.joinReplyGate) await net.joinReplyGate;
    if (path === STATUS && net.statusReplyGate) await net.statusReplyGate;
    if (path === STATUS && net.machine !== null) {
      const status = (await res.json()) as StatusResponse;
      const machine = { ...status.machine, ...net.once, ...net.machine };
      net.once = null;
      return Response.json({ ...status, machine });
    }
    return path === EVENTS && res.status === 200 ? cuttable(res) : res;
  };
  const api = createIrlApi({ baseUrl: new URL(BASE), clientVersion: TEST_CLIENT_VERSION, clock: t.clock, key: async () => b.key, fetch });
  const store = createStore();
  const sends: number[] = [];
  const failed: string[] = [];
  const scripted: Array<(req: Request) => Promise<Response> | Response> = [];
  const holdDeps: HoldDeps = {
    api,
    clock: t.clock,
    store,
    key: async () => b.key,
    send: async (req) => {
      sends.push(t.clock.now());
      log.push({ method: req.method, path: CHAT, at: t.clock.now() });
      const next = scripted.shift();
      return next ? next(req) : t.app.fetch(req);
    },
    attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
    failed: (code) => void failed.push(code),
    folder: "/work/one",
  };
  const hold = createHoldController(holdDeps);
  /** The hold of another folder in the same process, with its own state and, if given, another account's key. */
  const folder = (key = b.key, directory = `/work/other-${crypto.randomUUID()}`) => {
    const store = createStore();
    const api = createIrlApi({ baseUrl: new URL(BASE), clientVersion: TEST_CLIENT_VERSION, clock: t.clock, key: async () => key, fetch });
    const hold = second.createHoldController({ ...holdDeps, api, store, key: async () => key, folder: directory });
    cleanups.push(() => hold.dispose());
    return { store, hold, send: (signal = new AbortController().signal, kind: RequestClass = "instruction") => hold.send(request(key), kind, signal, () => {}, "ses_other") };
  };
  const live = createLiveStatus({
    api,
    clock: t.clock,
    onEvent: (e) => hold.onEvent(e),
    onStatus: (status) => {
      if (!status) return;
      store.update({ status });
      hold.onEvent({ type: "status", status });
    },
    onRefused: () => {},
  });
  cleanups.push(() => t.cleanup(), () => live.stop(), () => hold.dispose());

  const request = (key = b.key) =>
    new Request(`${BASE}${CHAT}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-irl-client-version": TEST_CLIENT_VERSION },
      body: JSON.stringify(BODY),
    });
  /** Sends one request of B's through the hold. `result.res` is set once it is answered. */
  function send(kind: "instruction" | "automatic", signal = new AbortController().signal) {
    const result = { res: null as Response | null, retryAs: null as RequestClass | null };
    const promise = hold.send(request(), kind, signal, (as) => void (result.retryAs = as), "ses_1").then((res) => (result.res = res));
    return Object.assign(result, { promise });
  }
  const chatAs = (key: string) => call(t.app, "POST", CHAT, { key, body: BODY });
  async function aTakes() {
    expect((await chatAs(a.key)).status).toBe(200);
  }
  const aReleases = () => call(t.app, "POST", "/api/client/release", { key: a.key });
  /** B's status as the service sees it now, read outside the plugin so it is not logged. */
  async function statusOfB(): Promise<StatusResponse> {
    t.setKey(b.key);
    return t.api.status();
  }
  async function run(ms: number, stepMs = 250) {
    await flush();
    for (let done = 0; done < ms; done += stepMs) {
      t.clock.advance(Math.min(stepMs, ms - done));
      await flush();
    }
  }
  const count = (method: string, path: string) => log.filter((r) => r.method === method && r.path === path).length;
  const cut = () => cuts.splice(0).forEach((c) => c());
  return { t, a, b, net, log, store, sends, failed, scripted, hold, folder, live, send, chatAs, aTakes, aReleases, statusOfB, run, count, cut };
}

type Harness = ReturnType<typeof harness>;

/** Starts B's live status, has A take the machine, and returns once B's stream is open. */
async function aHolds(h: Harness) {
  h.live.start();
  await h.aTakes();
  await h.run(500);
}

/** A gate the test opens later. */
function gate() {
  let open: () => void = () => {};
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const envelope = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

async function body(res: Response | null) {
  return (await res!.json()) as { error: { code: string; message: string } };
}

test("S-18: a refused instruction joins the queue and is sent again when the turn is granted", async () => {
  const h = harness();
  await aHolds(h);
  const r = h.send("instruction");
  await h.run(500);
  expect(r.res).toBeNull();
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  expect(h.count("POST", QUEUE)).toBe(1);
  expect((await h.statusOfB()).queue.your_position).toBe(1);

  await h.aReleases();
  await h.run(500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  expect(h.store.get().hold).toBeNull();
  expect((await h.statusOfB()).your_turn?.kind).toBe("walk_up");
});

test("S-27: a refused automatic request pauses without joining and resumes only after Rejoin", async () => {
  const h = harness();
  await aHolds(h);
  const r = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  expect(h.count("POST", QUEUE)).toBe(0);

  // The machine turns free, and the agent still does not take it by itself.
  await h.aReleases();
  await h.run(10_000);
  expect(h.sends.length).toBe(1);
  expect(r.res).toBeNull();
  expect((await h.statusOfB()).machine.phase).toBe("free");

  // With no stream and no status, the join's reply alone (offered: true) sends the request.
  h.net.eventsDown = true;
  h.net.statusDown = true;
  h.cut();
  await h.hold.rejoin();
  await h.run(500);
  expect(h.count("POST", QUEUE)).toBe(1);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  expect(h.store.get().hold).toBeNull();
});

/** B's agent and one of A's are paused behind a third person, who then lets the machine go. */
async function twoPaused(h: Harness) {
  const c = h.t.user("Person C");
  h.live.start();
  expect((await h.chatAs(c.key)).status).toBe(200);
  await h.run(500);
  const other = h.folder(h.a.key);
  const live = createLiveStatus({
    api: createIrlApi({ baseUrl: new URL(BASE), clientVersion: TEST_CLIENT_VERSION, clock: h.t.clock, key: async () => h.a.key, fetch: async (req) => h.t.app.fetch(req) }),
    clock: h.t.clock,
    onEvent: (e) => other.hold.onEvent(e),
    onStatus: (status) => void (status && other.hold.onEvent({ type: "status", status })),
    onRefused: () => {},
  });
  cleanups.push(() => live.stop());
  live.start();
  const [mine, theirs] = [h.send("automatic"), other.send(undefined, "automatic")];
  await h.run(500);
  expect([h.store.get().hold?.mode, other.store.get().hold?.mode]).toEqual(["paused", "paused"]);
  await call(h.t.app, "POST", "/api/client/release", { key: c.key });
  return { other, mine, theirs };
}

test("PA-431: a paused agent goes on by itself once the machine has been free for 5 minutes", async () => {
  const h = harness();
  await aHolds(h);
  const [r, again] = [h.send("automatic"), h.send("automatic")];
  await h.run(500);
  await h.aReleases();
  await h.run(5 * MIN - 1000);
  expect([r.res, h.sends.length]).toEqual([null, 2]);
  await h.run(1500);
  // Every request held in the window, and nobody joined a queue.
  expect([r.res?.status, again.res?.status, h.sends.length]).toEqual([200, 200, 4]);
  expect([h.store.get().hold, h.count("POST", QUEUE)]).toEqual([null, 0]);
  expect((await h.statusOfB()).your_turn?.kind).toBe("walk_up");
});

test("PA-431: of two paused agents one goes on and the other stays paused, without trying in a loop", async () => {
  const h = harness();
  const { other, mine } = await twoPaused(h);
  await h.run(5 * MIN + 1000);
  const answered = mine.res !== null;
  expect([h.store.get().hold, other.store.get().hold].filter((x) => x === null)).toHaveLength(1);
  expect((answered ? other : h).store.get().hold).toEqual({ mode: "paused", count: 1 });
  // Two refused first requests, then one attempt each.
  expect(h.sends.length).toBe(4);
  // The turn that began goes quiet after 10 minutes, and 5 free minutes later the second agent has the machine.
  await h.run(9 * MIN, 1000);
  expect(h.sends.length).toBe(4);
  await h.run(7 * MIN, 1000);
  expect([h.sends.length, h.store.get().hold, other.store.get().hold]).toEqual([5, null, null]);
});

test("PA-431: a request the person let go is not sent when the machine has been free", async () => {
  const h = harness();
  await aHolds(h);
  const ac = new AbortController();
  const [stopped, letGo] = [h.send("automatic", ac.signal), h.send("automatic")];
  await h.run(500);
  ac.abort();
  await h.hold.cancel();
  await h.aReleases();
  await h.run(6 * MIN, 1000);
  expect([stopped.res?.status, letGo.res?.status, h.sends.length]).toEqual([400, 400, 2]);
});

test("PA-431: a client asleep through the 5 minutes, or whose status fetch failed at their end, resumes when it can read again", async () => {
  for (const asleep of [true, false]) {
    const h = harness();
    await aHolds(h);
    const r = h.send("automatic");
    await h.run(500);
    await h.aReleases();
    await h.run(MIN);
    h.net.statusDown = true;
    if (asleep) {
      h.net.eventsDown = true;
      h.cut();
    }
    await h.run(5 * MIN, 1000);
    expect([r.res, h.store.get().hold?.mode]).toEqual([null, "paused"]);
    h.net.statusDown = h.net.eventsDown = false;
    await h.run(MIN, 1000);
    expect([r.res?.status, h.sends.length]).toEqual([200, 2]);
  }
});

test("PA-431: one check every 10 seconds while the status fails, and none after a good one", async () => {
  const h = harness();
  await aHolds(h);
  h.send("automatic");
  await h.run(500);
  h.net.statusDown = true;
  // Checks that events ask for meanwhile do not add timers of their own.
  for (let i = 0; i < 5; i++) {
    h.hold.check();
    await h.run(1000);
  }
  let n = h.count("GET", STATUS);
  await h.run(MIN, 500);
  expect(h.count("GET", STATUS) - n).toBe(6);
  h.net.statusDown = false;
  await h.run(10_000, 500);
  n = h.count("GET", STATUS);
  await h.run(MIN, 500);
  expect(h.count("GET", STATUS) - n).toBe(0);
});

test("PA-431: with a service from before the rule, or in a phase of a later release, a paused agent stays paused", async () => {
  for (const machine of [{ agents_may_resume: undefined }, { agents_may_resume: true, phase: "cleaning" }]) {
    const h = harness();
    await aHolds(h);
    const r = h.send("automatic");
    await h.run(500);
    h.net.machine = machine;
    await h.aReleases();
    await h.run(6 * MIN, 1000);
    expect([r.res, h.sends.length, h.store.get().hold?.mode]).toEqual([null, 1, "paused"]);
  }
});

test("S-27: an offer from a join in another window does not wake a paused automatic request", async () => {
  const h = harness();
  await aHolds(h);
  // No status can be fetched, so the hold's first mode alone decides: paused at once, and never waiting.
  h.net.statusDown = true;
  const r = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  // Another window of B's joins the queue, and the machine is offered to B.
  await call(h.t.app, "POST", QUEUE, { key: h.b.key });
  await h.aReleases();
  await h.run(1000);
  expect((await h.statusOfB()).machine.offer?.to_you).toBe(true);
  expect(r.res).toBeNull();
  expect(h.sends.length).toBe(1);
  expect(h.store.get().hold?.mode).toBe("paused");
});

test("queue_removed turns a waiting instruction hold into paused", async () => {
  const h = harness();
  await aHolds(h);
  h.send("instruction");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("waiting");
  // The status cannot be fetched, so only the event can pause the hold.
  h.net.statusDown = true;
  h.hold.onEvent({ type: "queue_removed", reason: "contact_timeout" });
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
});

test("4.7: a held request starts the person's own booking when it begins", async () => {
  const h = harness();
  await aHolds(h);
  const start = h.t.clock.now() + 60_000;
  seedBooking(h.t, h.b.user.id, start, start + 3_600_000);
  // No status can be fetched, so only the booking_ready event can wake the request.
  h.net.statusDown = true;
  const r = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("paused");
  await h.run(60_000, 1000);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  expect((await h.statusOfB()).your_turn?.kind).toBe("booked");
});

test("S-25: cancelling leaves the queue and fails the held request with the client's message", async () => {
  const h = harness();
  await aHolds(h);
  const r = h.send("instruction");
  await h.run(500);
  expect((await h.statusOfB()).queue.your_position).toBe(1);
  await h.hold.cancel();
  await h.run(500);
  expect(r.res?.status).toBe(400);
  expect((await body(r.res)).error).toEqual({ code: "invalid_request", message: "Cancelled while waiting for the machine." });
  expect(h.count("DELETE", QUEUE)).toBe(1);
  expect((await h.statusOfB()).queue.your_position).toBeNull();
  expect(h.store.get().hold).toBeNull();

  // The request's own signal cancels it the same way.
  const ac = new AbortController();
  const second = h.send("instruction", ac.signal);
  await h.run(500);
  expect((await h.statusOfB()).queue.your_position).toBe(1);
  ac.abort();
  await h.run(500);
  expect(second.res?.status).toBe(400);
  expect(h.count("DELETE", QUEUE)).toBe(2);
  expect((await h.statusOfB()).queue.your_position).toBeNull();
  expect(h.sends.length).toBe(2);
});

test("Review Focus 1: a hold survives a stream drop, resends from a polled offer, and sends once", async () => {
  const h = harness();
  await aHolds(h);
  const r = h.send("instruction");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("waiting");

  // The stream drops and cannot reconnect, and the polls go on.
  h.net.eventsDown = true;
  h.cut();
  await h.run(1000);
  expect(h.t.sharing.hub.count()).toBe(0);
  await h.aReleases();
  expect((await h.statusOfB()).machine.offer?.to_you).toBe(true);
  // The offer event is lost with the stream, and the next poll shows the offer.
  await h.run(5000);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);

  // The stream returns with a status snapshot: nothing is sent again.
  h.net.eventsDown = false;
  await h.run(15_000, 500);
  expect(h.t.sharing.hub.count()).toBe(1);
  expect(h.sends.length).toBe(2);
});

test("a held request resends when a poll shows the person's own booking reserved", async () => {
  const h = harness();
  h.net.eventsDown = true;
  h.live.start();
  await h.aTakes();
  const start = h.t.clock.now() + 60_000;
  seedBooking(h.t, h.b.user.id, start, start + 3_600_000);
  const r = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("paused");
  await h.run(59_000, 500);
  expect(r.res).toBeNull();
  // The window opens at the booking's start, and the next poll shows it reserved for B: the only wake while the
  // stream is down.
  await h.run(6000, 500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  expect(h.count("POST", QUEUE)).toBe(0);
  expect((await h.statusOfB()).your_turn?.kind).toBe("booked");
});

test("Blocker case: the offer event arrives before the join reply, and the request is still sent", async () => {
  const h = harness();
  await aHolds(h);
  // The refusal raced A's turn, which ends before B joins: the machine is free and nobody waits.
  h.scripted.push(async (req) => {
    const res = await h.t.app.fetch(req);
    await h.aReleases();
    return res;
  });
  let release: () => void = () => {};
  h.net.joinReplyGate = new Promise((resolve) => (release = resolve));
  const r = h.send("instruction");
  await h.run(500);
  // The service has handled the join and sent the offer, whose event arrives before the join's reply.
  expect(h.count("POST", QUEUE)).toBe(1);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  release();
  await h.run(500);
  expect(h.sends.length).toBe(2);
  expect(h.store.get().hold).toBeNull();
});

test("a join refused because the person already holds the machine sends the request at once", async () => {
  const h = harness();
  h.live.start();
  await h.run(500);
  // No status can be fetched, so the join's reply alone sends the request.
  h.net.statusDown = true;
  // Another window's request takes the turn while this one is refused.
  h.scripted.push(async () => {
    expect((await h.chatAs(h.b.key)).status).toBe(200);
    return refusal("machine_busy");
  });
  const r = h.send("instruction");
  await h.run(500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  expect(h.count("POST", QUEUE)).toBe(1);
});

test("a snapshot built before the join, showing no queue place, leaves the hold waiting", async () => {
  const h = harness();
  await aHolds(h);
  let release: () => void = () => {};
  h.net.joinGate = new Promise((resolve) => (release = resolve));
  const r = h.send("instruction");
  await h.run(500);
  const before = await h.statusOfB();
  expect(before.queue.your_position).toBeNull();
  h.hold.onEvent({ type: "status", status: before });
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("waiting");
  // No status is fetched while the join has no reply.
  expect(h.count("GET", STATUS)).toBe(0);
  release();
  await h.run(500);
  const joinedAt = h.log.findIndex((e) => e.method === "POST" && e.path === QUEUE);
  const fetchedAt = h.log.findIndex((e) => e.method === "GET" && e.path === STATUS);
  expect(fetchedAt).toBeGreaterThan(joinedAt);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  expect((await h.statusOfB()).queue.your_position).toBe(1);
  expect(r.res).toBeNull();
});

test("a stale your_turn at the start of a turn_ended hold causes no resend", async () => {
  const h = harness();
  h.live.start();
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  const stale = await h.statusOfB();
  expect(stale.your_turn).not.toBeNull();
  // B's turn ends and A takes the machine, while the plugin still has the old status.
  await call(h.t.app, "POST", "/api/client/release", { key: h.b.key });
  await h.aTakes();
  h.store.update({ status: stale });
  h.scripted.push(() => refusal("turn_ended"));
  const r = h.send("instruction");
  await flush();
  expect(h.store.get().hold?.mode).toBe("waiting");
  h.hold.onEvent({ type: "status", status: stale });
  await h.run(1000);
  h.hold.onEvent({ type: "status", status: stale });
  await h.run(1000);
  expect(h.sends.length).toBe(1);
  expect(r.res).toBeNull();
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
});

test("a 3-minute outage removes the person from the queue and the reconnect snapshot turns the hold into paused", async () => {
  const h = harness();
  await aHolds(h);
  const r = h.send("instruction");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("waiting");
  h.net.eventsDown = true;
  h.net.statusDown = true;
  h.cut();
  await h.run(180_000, 1000);
  expect(h.t.events(h.b.user.id).some((e) => e.type === "queue_removed")).toBe(true);
  expect(h.store.get().hold?.mode).toBe("waiting");
  h.net.eventsDown = false;
  h.net.statusDown = false;
  await h.run(15_000, 500);
  expect(h.t.sharing.hub.count()).toBe(1);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  expect(h.sends.length).toBe(1);
  expect(r.res).toBeNull();
});

test("an attempt that times out is a 400, and a removed device the service's 401, never a throw", async () => {
  const h = harness();
  h.live.start();
  await h.run(500);
  // An attempt with no reply headers after 3,600 seconds.
  h.scripted.push(() => new Promise<Response>(() => {}));
  const hung = h.send("instruction");
  // In steps shorter than the status check that runs meanwhile, whose own time would otherwise pass in one step.
  await h.run(ATTEMPT_TIMEOUT_MS - 1000, 5000);
  expect(hung.res).toBeNull();
  await h.run(1000);
  expect(hung.res?.status).toBe(400);
  expect((await body(hung.res)).error).toEqual({ code: "model_unavailable", message: "The lab service did not answer. Try again." });
  expect(h.failed).toEqual(["timeout"]);

  // A removed device ends the hold with the service's own reply.
  await h.aTakes();
  const held = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("paused");
  removeDevice(h.t.ctx, h.b.device.id, { kind: "setup" });
  h.hold.onEvent({ type: "status", status: h.store.get().status! });
  await h.run(500);
  expect(held.res?.status).toBe(401);
  expect((await body(held.res)).error.code).toBe("account_disabled");
  expect(h.store.get().hold).toBeNull();
});

test("turn_ended is held like machine_busy", async () => {
  const h = harness();
  await aHolds(h);
  h.scripted.push(() => refusal("turn_ended"));
  const r = h.send("instruction");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  expect(h.count("POST", QUEUE)).toBe(1);
  await h.aReleases();
  await h.run(500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
});

test("a non-refusal reply passes through untouched, including 503 model_unavailable", async () => {
  const h = harness();
  h.live.start();
  await h.run(500);
  const unavailable = Response.json({ error: { code: "model_unavailable", message: "The model is not available." } }, { status: 503 });
  h.scripted.push(() => unavailable);
  const r = h.send("instruction");
  await h.run(500);
  expect(r.res).toBe(unavailable);
  const ok = h.send("instruction");
  await h.run(500);
  expect(ok.res?.status).toBe(200);
  expect(h.store.get().hold).toBeNull();
  expect(h.count("POST", QUEUE)).toBe(0);
});

test("two held requests resend together on one wake", async () => {
  const h = harness();
  await aHolds(h);
  const first = h.send("instruction");
  const second = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 2 });
  await h.aReleases();
  await h.run(500);
  expect(first.res?.status).toBe(200);
  expect(second.res?.status).toBe(200);
  expect(h.sends.length).toBe(4);
  expect(h.store.get().hold).toBeNull();
});

test("a status fetched before a refusal and a join, answered after them, does not pause the person", async () => {
  const h = harness();
  await h.aTakes();
  const paused = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("paused");
  // A check starts and the service builds its reply, which shows no queue place, before B's instruction is refused.
  const g = gate();
  h.net.statusReplyGate = g.promise;
  h.hold.onEvent({ type: "status", status: await h.statusOfB() });
  await h.run(500);
  expect(h.count("GET", STATUS)).toBe(2);
  const r = h.send("instruction");
  await h.run(500);
  expect((await h.statusOfB()).queue.your_position).toBe(1);
  h.net.statusReplyGate = null;
  g.open();
  await h.run(500);
  // The old reply is not used, and a status fetched after the join decides.
  expect(h.count("GET", STATUS)).toBe(3);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 2 });
  expect(paused.res).toBeNull();
  expect(r.res).toBeNull();
});

test("a resend refused again keeps its mode, does not join again, and fetches a fresh status", async () => {
  const h = harness();
  await h.aTakes();
  const r = h.send("instruction");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  const fetches = h.count("GET", STATUS);
  // A wake while A still holds the machine: the resend is refused.
  h.hold.onEvent({ type: "offer", expires_at: null });
  await h.run(500);
  expect(h.sends.length).toBe(2);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  expect(h.count("POST", QUEUE)).toBe(1);
  expect(h.count("GET", STATUS)).toBe(fetches + 1);
  expect(h.log.findLastIndex((e) => e.path === STATUS)).toBeGreaterThan(h.log.findLastIndex((e) => e.path === CHAT));
  expect(r.res).toBeNull();
});

test("a paused request is sent once when a poll shows that another window took the turn", async () => {
  const h = harness();
  h.net.eventsDown = true;
  h.live.start();
  await h.aTakes();
  const r = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("paused");
  await h.aReleases();
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  await h.run(20_000, 500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
  expect(h.count("POST", QUEUE)).toBe(0);
});

test("aborting one of two waiting requests, or cancelling paused ones, does not leave the queue", async () => {
  const h = harness();
  await h.aTakes();
  const ac = new AbortController();
  const first = h.send("instruction", ac.signal);
  h.send("instruction");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 2 });
  ac.abort();
  await h.run(500);
  expect(first.res?.status).toBe(400);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  expect(h.count("DELETE", QUEUE)).toBe(0);
  expect((await h.statusOfB()).queue.your_position).toBe(1);

  const other = harness();
  await other.aTakes();
  const paused = other.send("automatic");
  await other.run(500);
  await other.hold.cancel();
  await flush();
  expect(paused.res?.status).toBe(400);
  expect(other.count("DELETE", QUEUE)).toBe(0);
});

test("PA-402: a cancel in one folder keeps the queue place while a request in another folder waits, and the last one leaves", async () => {
  const h = harness();
  await aHolds(h);
  h.send("instruction");
  const two = h.folder();
  const ac = new AbortController();
  void two.send(ac.signal);
  await h.run(500);
  expect(two.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  ac.abort();
  await h.run(500);
  expect(two.store.get().hold).toBeNull();
  expect(h.count("DELETE", QUEUE)).toBe(0);
  expect((await h.statusOfB()).queue.your_position).toBe(1);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  await h.hold.cancel();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(1);
  expect((await h.statusOfB()).queue.your_position).toBeNull();
});

test("PA-402: a paused request in another folder, or one of another account, keeps no queue place", async () => {
  const h = harness();
  await aHolds(h);
  const c = h.t.user("Person C");
  void h.folder(c.key).send();
  h.send("automatic");
  const two = h.folder();
  void two.send();
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  await two.hold.cancel();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(1);
  const s = await h.statusOfB();
  expect([s.queue.your_position, s.queue.entries.map((e) => e.display_name)]).toEqual([null, ["Person C"]]);
});

test("client_too_old to a model request, or account_disabled to the join, ends every held request", async () => {
  const h = harness();
  await h.aTakes();
  const held = h.send("automatic");
  await h.run(500);
  const tooOld = envelope(426, "client_too_old", "This client is too old.");
  h.scripted.push(() => tooOld);
  const r = h.send("automatic");
  await h.run(500);
  expect(r.res).toBe(tooOld);
  expect(held.res?.status).toBe(426);
  expect((await body(held.res)).error.code).toBe("client_too_old");
  expect(h.store.get().hold).toBeNull();

  // The status cannot be fetched, so only the join's reply can end the holds.
  const other = harness();
  await other.aTakes();
  const paused = other.send("automatic");
  await other.run(500);
  other.net.statusDown = true;
  removeDevice(other.t.ctx, other.b.device.id, { kind: "setup" });
  other.scripted.push(() => refusal("machine_busy"));
  const joining = other.send("instruction");
  await other.run(500);
  expect(other.count("POST", QUEUE)).toBe(1);
  expect(paused.res?.status).toBe(401);
  expect((await body(paused.res)).error.code).toBe("account_disabled");
  expect(joining.res?.status).toBe(401);
  expect(other.store.get().hold).toBeNull();
});

test("a snapshot that arrives while a check waits for its reply runs one more check", async () => {
  const h = harness();
  await h.aTakes();
  const r = h.send("automatic");
  await h.run(500);
  const g = gate();
  h.net.statusReplyGate = g.promise;
  h.hold.onEvent({ type: "status", status: await h.statusOfB() });
  await h.run(500);
  // B's other window takes the turn after the service built the old reply, and a snapshot shows it.
  await h.aReleases();
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  h.hold.onEvent({ type: "status", status: await h.statusOfB() });
  h.net.statusReplyGate = null;
  g.open();
  await h.run(500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
});

test("a status built before a refusal, showing a stale your_turn, causes no resend", async () => {
  const h = harness();
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  // A first automatic request is held, and its check's reply, built while B still holds the turn, is held back.
  const g = gate();
  h.net.statusReplyGate = g.promise;
  h.scripted.push(() => refusal("turn_ended"));
  h.send("automatic");
  await h.run(500);
  expect(h.count("GET", STATUS)).toBe(1);
  // B's turn ends and A takes the machine, then a second request is refused with turn_ended.
  await call(h.t.app, "POST", "/api/client/release", { key: h.b.key });
  await h.aTakes();
  h.scripted.push(() => refusal("turn_ended"));
  h.send("automatic");
  await h.run(500);
  h.net.statusReplyGate = null;
  g.open();
  await h.run(1000);
  // The old reply is not used: the status fetched after the second refusal shows no turn.
  expect(h.count("GET", STATUS)).toBe(2);
  expect(h.sends.length).toBe(2);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 2 });
});

test("a status built before Rejoin's join, answered while the join waits, does not pause the rejoined hold", async () => {
  const h = harness();
  await h.aTakes();
  h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("paused");
  // A check's reply, built with no queue place, is held back, and Rejoin's join waits before the service sees it.
  const reply = gate();
  h.net.statusReplyGate = reply.promise;
  h.hold.onEvent({ type: "status", status: await h.statusOfB() });
  await h.run(500);
  const join = gate();
  h.net.joinGate = join.promise;
  const rejoining = h.hold.rejoin();
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("waiting");
  h.net.statusReplyGate = null;
  reply.open();
  await h.run(500);
  expect(h.store.get().hold?.mode).toBe("waiting");
  join.open();
  await rejoining;
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  expect((await h.statusOfB()).queue.your_position).toBe(1);
});

test("with status requests failing, turn_started alone sends a paused request", async () => {
  const h = harness();
  await aHolds(h);
  h.net.statusDown = true;
  const r = h.send("automatic");
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  await h.aReleases();
  await h.run(500);
  expect(h.sends.length).toBe(1);
  // B's other window starts a turn, and the stream's turn_started event wakes this request.
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  await h.run(500);
  expect(r.res?.status).toBe(200);
  expect(h.sends.length).toBe(2);
});

/** A streamed reply the test feeds and then breaks as a dropped connection does. `cancelled` runs when its reader leaves. */
function brokenReply(cancelled = () => {}) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c), cancel: cancelled });
  return {
    res: new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    push: (text: string) => ctl.enqueue(new TextEncoder().encode(text)),
    break: () => ctl.error(Object.assign(new TypeError("ECONNRESET"), { code: "ECONNRESET" })),
    close: () => ctl.close(),
  };
}
/** Reads a reply to its end: the text that arrived, and the error it failed with. */
async function readAll(res: Response) {
  const decoder = new TextDecoder();
  let text = "";
  try {
    for await (const chunk of res.body!) text += decoder.decode(chunk, { stream: true });
    return { text, error: null };
  } catch (e) {
    return { text, error: (e as Error).message };
  }
}
const TURN_ENDED = { type: "turn_ended", turn_id: 1, reason: "limit", grace_until: "2026-12-14T19:46:00.000Z" } as const;

test("S-13: a reply cut after the turn ended keeps what arrived and ends with a plain error", async () => {
  const h = harness();
  const reply = brokenReply();
  h.scripted.push(() => reply.res);
  const r = h.send("instruction");
  await flush();
  const read = readAll(r.res!);
  // An unfinished line is dropped, so the error after it can be read.
  reply.push('data: {"n":1}\r\n\r\nda');
  reply.push('ta: {"n":2}\n\ndata: {"n":');
  await flush();
  h.hold.onEvent(TURN_ENDED);
  reply.break();
  const { text, error } = await read;
  expect(error).toBeNull();
  const frames: string[] = [];
  for await (const f of parseSse(new Response(text).body!, () => {})) frames.push(f.data);
  expect(frames.slice(0, 2)).toEqual(['{"n":1}', '{"n":2}']);
  expect(frames.slice(2).map((f) => JSON.parse(f))).toEqual([{ error: { message: "Your turn ended before this reply finished.", code: "turn_ended" } }]);
  // The hold sends nothing itself.
  expect(h.sends.length).toBe(1);
});

test("a reply that breaks in the person's own turn fails as before, also when an earlier turn had ended", async () => {
  const h = harness();
  h.hold.onEvent(TURN_ENDED);
  const reply = brokenReply();
  h.scripted.push(() => reply.res);
  const r = h.send("instruction");
  await flush();
  const read = readAll(r.res!);
  reply.push('data: {"n":1}\n\n');
  // A booking that ends while the person keeps the machine cuts nothing, and the service names no grace.
  h.hold.onEvent({ ...TURN_ENDED, reason: "booking_ended_continued", grace_until: null });
  h.hold.onEvent({ type: "status", status: await h.statusOfB() });
  await flush();
  reply.break();
  expect(await read).toEqual({ text: 'data: {"n":1}\n\n', error: "ECONNRESET" });
});

test("a reply that finishes after the turn ended arrives unchanged", async () => {
  const h = harness();
  const reply = brokenReply();
  h.scripted.push(() => reply.res);
  const r = h.send("instruction");
  await flush();
  const read = readAll(r.res!);
  h.hold.onEvent(TURN_ENDED);
  reply.push("data: [DO");
  reply.push("NE]");
  reply.close();
  expect(await read).toEqual({ text: "data: [DONE]", error: null });
});

test("a reader that leaves a streamed reply closes it at the service", async () => {
  const h = harness();
  let cancelled = 0;
  h.scripted.push(() => brokenReply(() => void cancelled++).res);
  const r = h.send("instruction");
  await flush();
  await r.res!.body!.cancel();
  expect(cancelled).toBe(1);
});

test("PA-408: a reply that OpenCode closes is no failure, at its end or half way", async () => {
  for (const text of ['data: {"n":1}\n\ndata: [DONE]\n\n', 'data: {"n":1}\n\n']) {
    const h = harness();
    const reply = brokenReply();
    h.scripted.push(() => reply.res);
    const r = h.send("instruction");
    await flush();
    const reader = r.res!.body!.getReader();
    reply.push(text);
    let read = "";
    while (read.length < text.length) read += new TextDecoder().decode((await reader.read()).value);
    // As OpenCode does: the next read waits while the reply is closed.
    const next = reader.read();
    await flush();
    await reader.cancel();
    await next;
    await flush();
    expect([read, r.retryAs, h.failed]).toEqual([text, null, []]);
  }
});

test("PA-408: a reply that breaks is a failure of any request, unless it was complete, the person stopped it or the turn had ended", async () => {
  const part = 'data: {"n":1}\n\n';
  const fail = async (kind: RequestClass, text: string, before: (h: Harness, ac: AbortController) => void) => {
    const h = harness();
    const reply = brokenReply();
    h.scripted.push(() => reply.res);
    const ac = new AbortController();
    const r = h.send(kind, ac.signal);
    await flush();
    const read = readAll(r.res!);
    reply.push(text);
    await flush();
    before(h, ac);
    reply.break();
    await read;
    return h.failed;
  };
  expect(await fail("instruction", part, () => {})).toEqual(["ECONNRESET"]);
  expect(await fail("automatic", part, () => {})).toEqual(["ECONNRESET"]);
  expect(await fail("automatic", `${part}data: [DONE]\n\n`, () => {})).toEqual([]);
  expect(await fail("automatic", part, (_, ac) => ac.abort())).toEqual([]);
  expect(await fail("automatic", part, (h) => h.hold.onEvent(TURN_ENDED))).toEqual([]);
});

const WIFI = "The lab service cannot be reached. Check that this laptop is on the makerspace Wi-Fi.";
/** Answers nothing, and fails as a fetch does when the request is aborted. */
const untilAborted = (req: Request) => new Promise<Response>((_, reject) => req.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
const refusedConnection = () => Promise.reject(Object.assign(new TypeError("refused"), { code: "ECONNREFUSED" }));

test("PA-404: a failed connection is a 503, which OpenCode retries, and a cancel stays a 400", async () => {
  const h = harness();
  h.scripted.push(refusedConnection);
  const lost = h.send("automatic");
  await h.run(500);
  expect(lost.res?.status).toBe(503);
  expect((await body(lost.res)).error).toEqual({ code: "model_unavailable", message: WIFI });

  h.scripted.push(() => Promise.reject(Object.assign(new TypeError("expired"), { code: "CERT_HAS_EXPIRED" })));
  const certificate = h.send("automatic");
  await h.run(500);
  expect(certificate.res?.status).toBe(503);
  expect((await body(certificate.res)).error.message).toStartWith("The certificate of the lab service was not accepted (CERT_HAS_EXPIRED).");

  // A reverse proxy's own reply, and a 503 of the service, which passes through.
  h.scripted.push(() => new Response("<html>", { status: 502 }));
  const proxy = h.send("automatic");
  await h.run(500);
  expect([proxy.res?.status, (await body(proxy.res)).error.message]).toEqual([503, WIFI]);
  h.scripted.push(() => envelope(503, "model_unavailable", "No model."));
  const model = h.send("automatic");
  await h.run(500);
  expect((await body(model.res)).error.message).toBe("No model.");
  h.scripted.push(() => envelope(500, "internal", "Broken."));
  const internal = h.send("automatic");
  await h.run(500);
  expect(internal.res?.status).toBe(500);
  expect(h.failed).toEqual(["ECONNREFUSED", "CERT_HAS_EXPIRED", "http_502", "http_503", "http_500"]);

  const ac = new AbortController();
  h.scripted.push(untilAborted);
  const cancelled = h.send("instruction", ac.signal);
  await h.run(500);
  ac.abort();
  await h.run(500);
  expect(cancelled.res?.status).toBe(400);
  expect(h.failed.length).toBe(5);
});

test("PA-404: a retry counts as an instruction once the person rejoined the request", async () => {
  const h = harness();
  h.scripted.push(refusedConnection);
  const lost = h.send("automatic");
  await h.run(500);
  expect([lost.res?.status, lost.retryAs]).toEqual([503, null]);

  await h.aTakes();
  const rejoined = h.send("automatic");
  await h.run(500);
  void h.hold.rejoin();
  await h.run(500);
  h.scripted.push(refusedConnection);
  h.hold.onEvent({ type: "turn_started" } as never);
  await h.run(500);
  expect([rejoined.res?.status, rejoined.retryAs]).toEqual([503, "instruction"]);
});

test("PA-404: a retry counts as automatic once the person's turn ended during the reply, however the reply ends", async () => {
  for (const end of ["break", "close", "cancel"] as const)
    for (const ended of [true, false]) {
      const h = harness();
      const reply = brokenReply();
      h.scripted.push(() => reply.res);
      const r = h.send("instruction");
      await flush();
      reply.push('data: {"n":1}\n\n');
      if (ended) h.hold.onEvent(TURN_ENDED);
      if (end === "cancel") await r.res!.body!.cancel();
      else {
        reply[end]();
        await readAll(r.res!);
      }
      expect(r.retryAs).toBe(ended ? "automatic" : null);
    }
});

test("PA-405: while the service is known to be away, a request is answered at once and not sent", async () => {
  const h = harness();
  for (const service of ["unreachable", "certificate", "connecting"] as const) {
    h.store.update({ service });
    h.net.statusDown = true;
    const r = h.send("instruction");
    await flush();
    expect(r.res?.status).toBe(503);
    expect((await body(r.res)).error.message).toBe(WIFI);
  }
  // A service that accepts the connection and never answers costs a second.
  h.net.statusDown = false;
  h.net.statusReplyGate = new Promise(() => {});
  const hung = h.send("instruction");
  await h.run(750);
  expect(hung.res).toBeNull();
  await h.run(250);
  expect(hung.res?.status).toBe(503);
  expect(h.sends.length).toBe(0);
  // Back again, before the live status has noticed.
  h.net.statusReplyGate = null;
  const back = h.send("instruction");
  await h.run(500);
  expect(back.res?.status).toBe(200);
});

test("PA-405: a request with no reply asks for the status, and ends when that cannot be read either", async () => {
  const h = harness();
  let signal!: AbortSignal;
  h.scripted.push((req) => ((signal = req.signal), new Promise<Response>(() => {})));
  const r = h.send("instruction");
  await h.run(60_000);
  expect(r.res).toBeNull();
  expect(signal.aborted).toBe(false);
  h.net.statusDown = true;
  await h.run(10_000);
  expect(r.res?.status).toBe(503);
  // OpenCode sends the request again, so the one that was given up must not run as well.
  expect(signal.aborted).toBe(true);
});

test("PA-63: a request waits behind another reply of the full length, while the service answers status checks", async () => {
  const h = harness();
  const reply = gate();
  h.scripted.push(async () => (await reply.promise, new Response("fine")));
  const r = h.send("instruction");
  await h.run(2_300_000, 5000);
  reply.open();
  await flush();
  expect(r.res?.status).toBe(200);
  expect(await r.res!.text()).toBe("fine");
  expect(h.count("GET", STATUS)).toBeGreaterThan(100);
  expect(h.failed).toEqual([]);
});

test("PA-405: a check that ends after the reply began does not cut the reply", async () => {
  const h = harness();
  const reply = gate();
  const status = gate();
  let signal!: AbortSignal;
  h.scripted.push(async (req) => ((signal = req.signal), await reply.promise, new Response("fine")));
  const r = h.send("instruction");
  h.net.statusReplyGate = status.promise;
  await h.run(10_000);
  reply.open();
  await h.run(20_000);
  expect(r.res?.status).toBe(200);
  expect(signal.aborted).toBe(false);
});

test("PA-406: Escape while the join is on its way leaves the queue after it", async () => {
  const h = harness();
  await aHolds(h);
  const g = gate();
  h.net.joinGate = g.promise;
  const ac = new AbortController();
  const r = h.send("instruction", ac.signal);
  await h.run(500);
  expect(h.count("POST", QUEUE)).toBe(1);
  ac.abort();
  await h.run(500);
  expect(r.res?.status).toBe(400);
  g.open();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(1);
  expect((await h.statusOfB()).queue.your_position).toBeNull();
});

test("PA-406: a cancel waits for every join on its way, not only for the latest", async () => {
  const h = harness();
  await aHolds(h);
  const g = gate();
  h.net.joinGate = g.promise;
  const ac = new AbortController();
  h.send("instruction", ac.signal);
  await h.run(500);
  // The second join overtakes the first.
  h.net.joinGate = null;
  h.send("instruction", ac.signal);
  await h.run(500);
  expect(h.count("POST", QUEUE)).toBe(2);
  ac.abort();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(0);
  g.open();
  await h.run(500);
  expect((await h.statusOfB()).queue.your_position).toBeNull();
});

test("PA-406: Escape while a request woken by an offer is on its way gives the offer up, unless another request uses it", async () => {
  for (const others of [0, 1]) {
    const h = harness();
    await aHolds(h);
    const ac = new AbortController();
    h.send("instruction", ac.signal);
    if (others) h.send("instruction");
    await h.run(500);
    for (let i = 0; i <= others; i++) h.scripted.push(untilAborted);
    await h.aReleases();
    await h.run(500);
    expect(h.store.get().hold).toBeNull();
    expect((await h.statusOfB()).machine.offer?.to_you).toBe(true);
    ac.abort();
    await h.run(500);
    expect(h.count("DELETE", QUEUE)).toBe(others ? 0 : 1);
    if (!others) expect((await h.statusOfB()).machine.phase).toBe("free");
  }
});

/** B waits in the queue and presses Escape. The leave stays on its way until `open`. */
async function leaveOnItsWay(h: Harness) {
  await aHolds(h);
  const ac = new AbortController();
  h.send("instruction", ac.signal);
  await h.run(500);
  const g = gate();
  h.net.leaveGate = g.promise;
  // The tests share a process, where a leave that never ends would hold up the joins of the later ones.
  cleanups.push(g.open);
  ac.abort();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(1);
  return g.open;
}

test("PA-456: a join waits for a leave that is still on its way, also one of another folder", async () => {
  for (const other of [false, true]) {
    const h = harness();
    const open = await leaveOnItsWay(h);
    const next = other ? h.folder() : h;
    void (other ? (next as ReturnType<Harness["folder"]>).send() : h.send("instruction"));
    await h.run(500);
    expect(h.count("POST", QUEUE)).toBe(1);
    open();
    await h.run(500);
    expect(next.store.get().hold).toEqual({ mode: "waiting", count: 1 });
    expect((await h.statusOfB()).queue.your_position).toBe(1);
  }
});

test("PA-456: a leave without an answer holds up the next join for 15 seconds at most", async () => {
  const h = harness();
  await leaveOnItsWay(h);
  h.send("instruction");
  await h.run(14_000);
  expect(h.count("POST", QUEUE)).toBe(1);
  await h.run(1000);
  expect(h.count("POST", QUEUE)).toBe(2);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
});

test("PA-456: a leave that itself waits for a join holds up no other join, and is not sent when that one needs the place", async () => {
  const h = harness();
  await aHolds(h);
  const g = gate();
  h.net.joinReplyGate = g.promise;
  const ac = new AbortController();
  h.send("instruction", ac.signal);
  await h.run(500);
  ac.abort();
  h.send("instruction");
  await h.run(500);
  expect(h.count("POST", QUEUE)).toBe(2);
  g.open();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(0);
  expect((await h.statusOfB()).queue.your_position).toBe(1);
});

test("PA-456: a place that was lost while the next join is on its way does not pause the request", async () => {
  const h = harness();
  const open = await leaveOnItsWay(h);
  h.send("instruction");
  await h.run(500);
  h.hold.onEvent({ type: "queue_removed", reason: "offer_lapsed" });
  open();
  await h.run(500);
  expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
});

test("PA-456: a place that a cancelled request left to a woken one is given up when that one is answered, unless OpenCode sends it again", async () => {
  for (const status of [200, 503]) {
    const h = harness();
    await aHolds(h);
    h.send("instruction");
    await h.run(500);
    // The engine is busy, so the request that the offer wakes has no reply yet when the turn ends.
    const g = gate();
    const engine = h.t.ctx.engine!;
    h.t.ctx.engine = { chat: async (...args) => (await g.promise, status === 200 ? engine.chat(...args) : new Response(null, { status })) };
    await h.aReleases();
    await h.run(500);
    h.t.sharing.scheduler.adminEndTurn(h.t.sharing.scheduler.view().turn!.id, { kind: "setup" });
    const ac = new AbortController();
    h.send("instruction", ac.signal);
    await h.run(500);
    ac.abort();
    await h.run(500);
    expect((await h.statusOfB()).queue.your_position).toBe(1);
    g.open();
    await h.run(500);
    expect((await h.statusOfB()).queue.your_position).toBe(status === 200 ? null : 1);
  }
});

test("PA-456: a turn that starts from the queue sends no leave, which could take the place of another window", async () => {
  // Also when a cancelled prompt left the place to the one that waits.
  for (const cancelled of [false, true]) {
    const h = harness();
    await aHolds(h);
    const r = h.send("instruction");
    const ac = new AbortController();
    if (cancelled) h.send("instruction", ac.signal);
    await h.run(500);
    ac.abort();
    await h.run(500);
    await h.aReleases();
    await h.run(500);
    expect(r.res?.status).toBe(200);
    expect(h.count("DELETE", QUEUE)).toBe(0);
  }
});

test("PA-443: the newest instance of a folder takes over a paused request, and Rejoin there reaches it", async () => {
  const h = harness();
  await aHolds(h);
  const r = h.send("automatic");
  await h.run(500);
  const next = h.folder(h.b.key, "/work/one");
  expect([h.store.get().hold, next.store.get().hold]).toEqual([null, { mode: "paused", count: 1 }]);
  // The old instance still runs, and has nothing to send or to cancel.
  await h.hold.cancel();
  await next.hold.rejoin();
  await h.run(500);
  expect(next.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  await h.aReleases();
  // Only the new instance's own status fetch tells it here.
  next.hold.check();
  await h.run(500);
  expect(r.res?.status).toBe(200);
  expect(h.sends).toHaveLength(2);
});

test("PA-443: a waiting request keeps its place when it is taken over, also while its join is on its way", async () => {
  for (const early of [false, true]) {
    const h = harness();
    await aHolds(h);
    const g = gate();
    if (early) h.net.joinGate = g.promise;
    const ac = new AbortController();
    const r = h.send("instruction", ac.signal);
    await h.run(500);
    const next = h.folder(h.b.key, "/work/one");
    await h.run(500);
    g.open();
    await h.run(500);
    expect(next.store.get().hold).toEqual({ mode: "waiting", count: 1 });
    expect([h.count("POST", QUEUE), h.count("DELETE", QUEUE)]).toEqual([1, 0]);
    // Escape reaches the request through its own signal.
    ac.abort();
    await h.run(500);
    expect(r.res?.status).toBe(400);
    expect([next.store.get().hold, h.count("DELETE", QUEUE)]).toEqual([null, 1]);
  }
});

test("PA-443: a request on its way during the change is held by the newest instance when it is refused, and ends with it", async () => {
  const h = harness();
  await aHolds(h);
  const g = gate();
  h.scripted.push(async () => (await g.promise, refusal("machine_busy")));
  const r = h.send("instruction");
  await h.run(500);
  const next = h.folder(h.b.key, "/work/one");
  // Another folder's instance takes nothing.
  const other = h.folder();
  g.open();
  await h.run(500);
  expect([h.store.get().hold, next.store.get().hold, other.store.get().hold]).toEqual([null, { mode: "waiting", count: 1 }, null]);
  // The end of the old instance changes nothing, and that of the new one answers the request.
  h.hold.dispose();
  expect(next.store.get().hold).not.toBeNull();
  next.hold.dispose();
  await next.hold.leaving();
  await r.promise;
  expect(r.res?.status).toBe(400);
  expect(h.count("DELETE", QUEUE)).toBe(1);
});

test("PA-443: a second reload ends the newest instance first, and the request and its place stay", async () => {
  for (const [kind, mode] of [["instruction", "waiting"], ["automatic", "paused"]] as const) {
    const h = harness();
    await aHolds(h);
    const r = h.send(kind);
    await h.run(500);
    const second = h.folder(h.b.key, "/work/one");
    await h.run(500);
    second.hold.dispose();
    await h.run(500);
    expect([h.store.get().hold, second.store.get().hold]).toEqual([{ mode, count: 1 }, null]);
    const third = h.folder(h.b.key, "/work/one");
    await h.run(500);
    expect([h.store.get().hold, third.store.get().hold]).toEqual([null, { mode, count: 1 }]);
    expect([r.res, h.count("DELETE", QUEUE)]).toEqual([null, 0]);
    // An exit ends all of them.
    h.hold.dispose();
    third.hold.dispose();
    await third.hold.leaving();
    await r.promise;
    expect(r.res?.status).toBe(400);
    expect(h.count("DELETE", QUEUE)).toBe(kind === "instruction" ? 1 : 0);
  }
});

test("PA-443: a takeover waits for the join of the earlier instance, and then takes an offer made meanwhile", async () => {
  for (const offered of [false, true]) {
    const h = harness();
    await aHolds(h);
    const g = gate();
    h.net.joinGate = g.promise;
    const r = h.send("instruction");
    await h.run(500);
    const next = h.folder(h.b.key, "/work/one");
    if (offered) await h.aReleases();
    else {
      // A status from before the join shows no place, which must not pause the request.
      next.hold.check();
      await h.run(500);
      expect(next.store.get().hold).toEqual({ mode: "waiting", count: 1 });
    }
    g.open();
    await h.run(500);
    if (offered) expect(r.res?.status).toBe(200);
    else expect(next.store.get().hold).toEqual({ mode: "waiting", count: 1 });
  }
});

test("PA-443: Escape after a takeover leaves the queue only once the join of the earlier instance has its answer", async () => {
  const h = harness();
  await aHolds(h);
  const g = gate();
  h.net.joinGate = g.promise;
  const ac = new AbortController();
  h.send("instruction", ac.signal);
  await h.run(500);
  h.folder(h.b.key, "/work/one");
  ac.abort();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(0);
  g.open();
  await h.run(500);
  expect(h.count("DELETE", QUEUE)).toBe(1);
  expect((await h.statusOfB()).queue.your_position).toBeNull();
});

/** What a service of a later release may answer in place of the machine's phase or state. */
const LATER = [{ phase: "of_a_later_release" }, { state: "of_a_later_release" }];

test("PA-423: a status in a phase or state of a later release neither sends nor pauses a held request, and the offer still sends it", async () => {
  for (const later of LATER) {
    const h = harness();
    h.net.machine = later;
    await aHolds(h);
    const r = h.send("instruction");
    await h.run(500);
    // What an offer or a booking means there is not known.
    for (const more of [
      { offer: { display_name: "Person B", to_you: true, expires_at: null } },
      { reserved: { booking_id: 1, owner: { display_name: "Person B" }, yours: true, no_show_at: null, end_at: new Date(h.t.clock.now() + 3_600_000).toISOString() } },
    ]) {
      h.net.once = more;
      h.hold.onEvent({ type: "status", status: await h.statusOfB() });
      await h.run(500);
      expect(h.net.once).toBeNull();
    }
    await h.run(10_000);
    expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
    expect(h.sends).toHaveLength(1);
    await h.aReleases();
    await h.run(500);
    expect(r.res?.status).toBe(200);
    expect(h.sends).toHaveLength(2);
  }
});

test("PA-423: a place lost while the client was away pauses the held request, in a phase of a later release too", async () => {
  const h = harness();
  h.net.machine = LATER[0]!;
  await aHolds(h);
  h.send("instruction");
  await h.run(500);
  h.net.eventsDown = h.net.statusDown = true;
  h.cut();
  await h.run(180_000, 1000);
  // Only the polls answer, so no event tells of the lost place.
  h.net.statusDown = false;
  await h.run(15_000, 500);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  expect(h.sends).toHaveLength(1);
});

/** B's request waits, and B's other window takes the turn while no event reaches this one. The polls then answer again. */
async function otherWindowTakes(h: Harness) {
  await aHolds(h);
  const r = h.send("instruction");
  await h.run(500);
  h.net.eventsDown = h.net.statusDown = true;
  h.cut();
  await h.aReleases();
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  h.net.statusDown = false;
  return r;
}

test("PA-423: the person's own turn sends a held request in a phase or state of a later release", async () => {
  for (const later of LATER) {
    const h = harness();
    h.net.machine = later;
    const r = await otherWindowTakes(h);
    await h.run(15_000, 500);
    expect(r.res?.status).toBe(200);
    expect(h.sends).toHaveLength(2);
  }
});

test("PA-423: a phase of a later release that refuses its own holder is tried once in each turn, and the request then waits for Rejoin", async () => {
  const h = harness();
  h.net.machine = LATER[0]!;
  // More refusals than the test asks for. One without them would end a loop with an answer.
  for (let i = 0; i < 20; i++) h.scripted.push(() => refusal("machine_busy"));
  h.scripted.unshift(() => refusal("machine_busy"));
  const r = await otherWindowTakes(h);
  await h.run(60_000, 500);
  expect(h.sends).toHaveLength(2);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  await call(h.t.app, "POST", "/api/client/release", { key: h.b.key });
  await h.run(1000);
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  await h.run(60_000, 500);
  expect(h.sends).toHaveLength(3);
  expect(r.res).toBeNull();
});

test("a join that is lost is sent again until the service answers, and the request keeps waiting", async () => {
  for (const fails of ["network", 500] as const) {
    const h = harness();
    await aHolds(h);
    h.net.joinFails = fails;
    const r = h.send("instruction");
    await h.run(25_000);
    // One try every 10 seconds, whatever the statuses in between say.
    expect(h.count("POST", QUEUE)).toBe(3);
    expect(h.store.get().hold).toEqual({ mode: "waiting", count: 1 });
    h.hold.onEvent({ type: "queue_removed", reason: "contact_timeout" });
    expect(h.store.get().hold?.mode).toBe("waiting");
    h.net.joinFails = null;
    await h.run(10_000);
    expect((await h.statusOfB()).queue.your_position).toBe(1);
    // The place is there now, so nothing joins any more, and losing it pauses the request as before.
    await h.run(30_000);
    expect(h.count("POST", QUEUE)).toBe(4);
    await call(h.t.app, "DELETE", QUEUE, { key: h.b.key });
    await h.run(500);
    expect([r.res, h.store.get().hold?.mode]).toEqual([null, "paused"]);
    await h.hold.cancel();
  }
});

test("a lost join is not sent again once the service refuses it, or the person stops waiting", async () => {
  const refused = harness();
  await aHolds(refused);
  refused.net.joinFails = 500;
  refused.send("instruction");
  await refused.run(500);
  refused.net.joinFails = 409;
  await refused.run(30_000);
  expect([refused.count("POST", QUEUE), refused.store.get().hold?.mode]).toEqual([2, "paused"]);
  await refused.hold.cancel();

  const stopped = harness();
  await aHolds(stopped);
  stopped.net.joinFails = "network";
  const ac = new AbortController();
  stopped.send("instruction", ac.signal);
  await stopped.run(500);
  ac.abort();
  stopped.net.joinFails = null;
  await stopped.run(30_000);
  expect([stopped.count("POST", QUEUE), (await stopped.statusOfB()).queue.your_position]).toEqual([1, null]);
});

test("a lost join is not sent again after /queue left, also while no status comes", async () => {
  const h = harness();
  await aHolds(h);
  h.net.joinFails = "network";
  h.send("instruction");
  await h.run(500);
  h.net.joinFails = null;
  h.net.statusDown = true;
  await h.hold.leaveQueue();
  await h.run(30_000);
  expect(h.count("POST", QUEUE)).toBe(1);
  await h.hold.cancel();
});

test("a join whose answer is lost after /queue left is not sent again", async () => {
  const h = harness();
  await aHolds(h);
  const g = gate();
  h.net.joinGate = g.promise;
  h.net.joinFails = "network";
  h.send("instruction");
  await h.run(500);
  await h.hold.leaveQueue();
  h.net.joinFails = "network";
  g.open();
  await h.run(500);
  h.net.joinFails = null;
  await h.run(30_000);
  expect(h.count("POST", QUEUE)).toBe(1);
  expect((await h.statusOfB()).queue.your_position).toBe(null);
  expect(h.store.get().hold).toEqual({ mode: "paused", count: 1 });
  await h.hold.cancel();
});

test("PA-443: the newest instance of a folder joins again for a request whose join the earlier one lost", async () => {
  for (const lostBefore of [true, false]) {
    const h = harness();
    await aHolds(h);
    const g = gate();
    if (!lostBefore) h.net.joinGate = g.promise;
    h.net.joinFails = "network";
    h.send("instruction");
    await h.run(500);
    const next = h.folder(h.b.key, "/work/one");
    g.open();
    await h.run(500);
    h.net.joinFails = null;
    await h.run(20_000);
    expect(next.store.get().hold).toEqual({ mode: "waiting", count: 1 });
    expect((await h.statusOfB()).queue.your_position).toBe(1);
    await next.hold.cancel();
    next.hold.dispose();
  }
});

/** B holds the machine, and a reply to B's instruction is running. Nothing tells the plugin of the turn's end: it has no stream. */
async function runningReply() {
  const h = harness();
  expect((await h.chatAs(h.b.key)).status).toBe(200);
  await h.run(1000);
  const reply = brokenReply();
  h.scripted.push(() => reply.res);
  const r = h.send("instruction");
  await flush();
  reply.push('data: {"n":1}\n\n');
  await h.run(1000);
  const release = () => call(h.t.app, "POST", "/api/client/release", { key: h.b.key });
  return { h, r, reply, release, read: readAll(r.res!) };
}

test("PA-404: a reply cut after a turn's end that no event told counts as cut, from the status alone", async () => {
  const { h, r, reply, release, read } = await runningReply();
  await release();
  await h.run(1000);
  reply.break();
  expect((await read).text).toContain("Your turn ended before this reply finished.");
  expect([r.retryAs, h.failed]).toEqual(["automatic", []]);
});

test("PA-404: with no status at the cut either, the retry finds out, and only a turn that ended before the cut makes it automatic", async () => {
  for (const endedBefore of [true, false]) {
    const { h, r, reply, release, read } = await runningReply();
    h.net.statusDown = true;
    if (endedBefore) await release();
    await h.run(1000);
    reply.break();
    expect((await read).error).toBe("ECONNRESET");
    await h.run(1000);
    if (!endedBefore) await release();
    expect(r.retryAs).toBeNull();
    await h.aTakes();
    h.net.statusDown = false;
    const retry = h.send("instruction");
    await h.run(500);
    expect(retry.retryAs).toBe(endedBefore ? "automatic" : null);
    expect([h.store.get().hold?.mode, h.count("POST", QUEUE)]).toEqual(endedBefore ? ["paused", 0] : ["waiting", 1]);
    await h.hold.cancel();
  }
});
