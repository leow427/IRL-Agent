import { afterEach, beforeEach, expect, test } from "bun:test";
import type { StreamEvent } from "@irl/shared";
import { removeDevice } from "../../src/identity/devices";
import { disableUser } from "../../src/identity/users";
import { listQueue } from "../../src/scheduler/queue";
import { MAX_UNREAD_FRAMES } from "../../src/http/routes/events";
import type { AuditActor } from "../../src/records/audit";
import { MAX_STREAMS_PER_DEVICE, STREAM_PING_MS, type StreamMessage } from "../../src/scheduler/stream-hub";
import { call } from "../support/harness";
import { HEARTBEAT_INTERVAL_MS } from "../../src/scheduler/heartbeat";
import { createSharingTestContext, openStream, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { flush } from "../support/wait";

const MIN = 60_000;
const HEARTBEAT_MS = 5_000;

type Person = ReturnType<SharingTestContext["user"]>;
type Stream = Awaited<ReturnType<typeof openStream>>;

let t: SharingTestContext;
let a: Person;
let b: Person;
let c: Person;
beforeEach(() => {
  t = createSharingTestContext();
  [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
});
afterEach(() => t.cleanup());

const s = () => t.sharing.scheduler;
const hub = () => t.sharing.hub;
const join = (who: Person) => call(t.app, "POST", "/api/client/queue", { key: who.key });
const listed = (who: Person) => listQueue(t.ctx.db).some((q) => q.user_id === who.user.id);
const contactAt = (who: Person) => listQueue(t.ctx.db).find((q) => q.user_id === who.user.id)?.last_contact_at;
const as = <T extends StreamEvent["type"]>(e: StreamEvent, type: T) => {
  if (e.type !== type) throw new Error(`expected ${type}, got ${e.type}`);
  return e as Extract<StreamEvent, { type: T }>;
};

/** Advances in heartbeat steps, ticking the hub at each, as the heartbeat does. */
function heartbeats(ms: number) {
  for (let done = 0; done < ms; done += HEARTBEAT_MS) {
    t.clock.advance(HEARTBEAT_MS);
    hub().tick();
  }
}

/** A stream registered on the hub directly, collecting what it is sent, so a missing frame fails at once. */
function collect(who: Person) {
  const got: StreamMessage[] = [];
  hub().open(who.user.id, who.device.id, (e) => void got.push(e), () => {});
  const events = () => got.filter((e): e is StreamEvent => !("ping" in e));
  const statuses = () => events().flatMap((e) => (e.type === "status" ? [e.status] : []));
  return { events, statuses, last: () => statuses().at(-1)! };
}

/** Resolves once the server has closed the stream, after any events still queued. */
async function closed(stream: Stream) {
  try {
    for (;;) await stream.next();
  } catch (e) {
    return (e as Error).message;
  }
}

test("8.3: the stream sends a status snapshot on connect and after each change", async () => {
  const sa = await openStream(t, a.key);
  const first = as(await sa.next(), "status");
  expect(first.status.machine).toMatchObject({ phase: "free", held_by_you: false });

  t.engine.admit(a.user.id);
  const second = as(await sa.next("status"), "status");
  expect(second.status.machine).toMatchObject({ phase: "walk_up", held_by_you: true });
  expect(second.status.your_turn?.kind).toBe("walk_up");
  sa.close();
});

test("a HEAD request opens no stream and keeps nobody in the queue", async () => {
  for (let i = 0; i < 3; i++) {
    const res = await call(t.app, "HEAD", "/api/client/events", { key: a.key });
    expect([res.status, res.headers.get("content-type"), await res.text()]).toEqual([200, "text/event-stream", ""]);
  }
  expect(hub().count()).toBe(0);
  expect((await call(t.app, "HEAD", "/api/client/events")).status).toBe(401);
});

test("8.3: turn granted, offer, card, queue position and turn end arrive as events", async () => {
  t.engine.admit(a.user.id);
  const sa = await openStream(t, a.key);
  const sb = await openStream(t, b.key);
  await sb.next("status");
  await join(b);
  expect(as(await sb.next("status"), "status").status.queue.your_position).toBe(1);

  // A request at 8 minutes keeps A's turn from a quiet lapse (S-11), so the queue limit ends it.
  t.clock.advance(8 * MIN);
  t.engine.admit(a.user.id);
  t.clock.advance(7 * MIN);
  expect(await sa.next("turn_ended")).toMatchObject({ reason: "queue_turn_over", grace_until: null });
  expect(as(await sb.next("offer"), "offer").expires_at).toBe(new Date(t.clock.now() + 2 * MIN).toISOString());
  t.engine.admit(b.user.id);
  expect(await sb.next("turn_started")).toMatchObject({ kind: "walk_up" });

  // S-12: a booking of C's 10 minutes away; the 5-minute warning is a card on B's stream.
  const start = t.clock.now() + 10 * MIN;
  seedBooking(t, c.user.id, start, start + 60 * MIN);
  t.clock.advance(5 * MIN);
  expect(as(await sb.next("card"), "card").card).toEqual({ type: "booking_warning", starts_at: new Date(start).toISOString(), minutes_before: 5, kind: "booking" });
  sa.close();
  sb.close();
});

test("8.3 and S-18: an open stream keeps its person listed past the contact timeout", async () => {
  // A booked turn, which the queue does not end (S-03).
  seedBooking(t, a.user.id, t.clock.now(), t.clock.now() + 60 * MIN);
  t.engine.admit(a.user.id);
  const sb = await openStream(t, b.key);
  await join(b);
  for (let i = 0; i < 20; i++) {
    heartbeats(30_000);
    t.engine.admit(a.user.id);
  }
  expect(listed(b)).toBe(true);
  // PA-39: contact is written at every heartbeat, so a restart does not find it stale.
  expect(contactAt(b)).toBe(t.clock.now());
  sb.close();
}, { timeout: 10_000 });

test("PA-39: a person's streaming ends with their last stream, not with any one", async () => {
  t.engine.admit(a.user.id);
  const first = await openStream(t, b.key);
  const second = await openStream(t, b.key);
  await join(b);
  first.close();
  await flush();
  expect(hub().count()).toBe(1);
  expect(s().streamingUsers()).toEqual([b.user.id]);
  // Listed on the open stream alone, with no heartbeat writing contact.
  t.clock.advance(3 * MIN);
  expect(listed(b)).toBe(true);
  heartbeats(MIN);
  t.engine.admit(a.user.id);
  expect(listed(b)).toBe(true);
  expect(contactAt(b)).toBe(t.clock.now());

  second.close();
  await flush();
  t.clock.advance(2 * MIN - 1);
  expect(listed(b)).toBe(true);
  t.clock.advance(1);
  expect(listed(b)).toBe(false);
});

test("8.3: closing the stream starts the 2-minute contact timeout", async () => {
  t.engine.admit(a.user.id);
  const sb = await openStream(t, b.key);
  await join(b);
  t.clock.advance(5 * MIN);
  t.engine.admit(a.user.id);
  expect(listed(b)).toBe(true);
  sb.close();
  await flush();
  expect(hub().count()).toBe(0);
  t.clock.advance(2 * MIN - 1);
  expect(listed(b)).toBe(true);
  t.clock.advance(1);
  expect(listed(b)).toBe(false);
  expect(t.events(b.user.id).at(-1)).toEqual({ type: "queue_removed", reason: "contact_timeout" });
});

test("8.3: a new-device notice arrives on the other devices' streams", async () => {
  const sa = await openStream(t, a.key);
  await sa.next("status");
  t.clock.advance(1_000);
  const second = t.secondDevice(a.user.id);
  hub().tick();
  const notice = as(await sa.next("device_notice"), "device_notice");
  expect(notice.device).toMatchObject({ id: second.device.id, name: "Second laptop" });
  expect(JSON.stringify(notice)).not.toContain(second.key);

  // Sent once per connection: the next notice on this stream is a later device's.
  hub().tick();
  t.clock.advance(1_000);
  const third = t.secondDevice(a.user.id);
  hub().tick();
  expect(as(await sa.next("device_notice"), "device_notice").device.id).toBe(third.device.id);
  sa.close();
});

test("a removed device's stream is closed within one tick", async () => {
  const sa = await openStream(t, a.key);
  const sb = await openStream(t, b.key);
  await sa.next("status");
  removeDevice(t.ctx, a.device.id, { kind: "setup" });
  hub().tick();
  expect(await closed(sa)).toBe("stream closed");
  expect(hub().count()).toBe(1);
  expect(s().streamingUsers()).toEqual([b.user.id]);
  sb.close();
});

test("a disabled account's streams are closed within one tick", async () => {
  const second = t.secondDevice(a.user.id);
  const sa1 = await openStream(t, a.key);
  const sa2 = await openStream(t, second.key);
  disableUser(t.ctx, a.user.id, { kind: "setup" });
  hub().tick();
  expect(await closed(sa1)).toBe("stream closed");
  expect(await closed(sa2)).toBe("stream closed");
  expect(hub().count()).toBe(0);
  expect(s().streamingUsers()).toEqual([]);
});

test("pings every 15 seconds and at most 32 streams per device (PA-403)", async () => {
  expect(STREAM_PING_MS).toBe(15_000);
  expect(MAX_STREAMS_PER_DEVICE).toBe(32);
  const timersBefore = t.clock.pendingTimers();
  const first = await openStream(t, a.key);
  t.clock.advance(STREAM_PING_MS);
  await first.ping();
  t.clock.advance(STREAM_PING_MS);
  await first.ping();

  const others: Stream[] = [];
  for (let i = 0; i < 31; i++) others.push(await openStream(t, a.key));
  expect(hub().count()).toBe(32);
  // Another device of the same person does not count against this device.
  const other = await openStream(t, t.secondDevice(a.user.id).key);
  expect(hub().count()).toBe(33);
  // The 33rd stream of this device closes its oldest.
  others.push(await openStream(t, a.key));
  expect(await closed(first)).toBe("stream closed");
  expect(hub().count()).toBe(33);
  for (const x of [...others, other]) x.close();
  await flush();
  expect(hub().count()).toBe(0);
  // Every closed stream's ping timer is cleared.
  expect(t.clock.pendingTimers()).toBe(timersBefore);
});

test("GET /api/client/status touches queue contact", async () => {
  t.engine.admit(a.user.id);
  await join(b);
  t.clock.advance(MIN + 30_000);
  t.engine.admit(a.user.id);
  const res = await call(t.app, "GET", "/api/client/status", { key: b.key });
  expect(res.status).toBe(200);
  expect(contactAt(b)).toBe(t.clock.now());
  t.clock.advance(MIN + 30_000);
  expect(listed(b)).toBe(true);
});

test("a stream whose send fails is closed and nothing else is affected", async () => {
  const sb = await openStream(t, b.key);
  await sb.next("status");
  let closedByHub = false;
  hub().open(a.user.id, a.device.id, (e) => {
    if (!("ping" in e) && e.type !== "status") throw new Error("send failed");
  }, () => void (closedByHub = true));
  expect(hub().count()).toBe(2);

  const r = t.engine.admit(a.user.id);
  expect(r.ok).toBe(true);
  expect(closedByHub).toBe(true);
  expect(hub().count()).toBe(1);
  expect(as(await sb.next("status"), "status").status.machine.holder).toEqual({ display_name: "Person A" });
  sb.close();
});

test("server stop closes every stream and its ping timer", async () => {
  const sa = await openStream(t, a.key);
  await sa.next("status");
  const before = t.clock.pendingTimers();
  t.sharing.stop();
  expect(await closed(sa)).toBe("stream closed");
  expect(hub().count()).toBe(0);
  expect(t.clock.pendingTimers()).toBeLessThan(before);
});

test("8.3: a booking's start pushes the reserved status to every open stream", () => {
  const start = t.clock.now() + 30 * MIN;
  seedBooking(t, c.user.id, start, start + 60 * MIN);
  const [ca, cb] = [collect(a), collect(b)];
  t.clock.advance(30 * MIN);
  expect(ca.last().machine.phase).toBe("reserved");
  expect(cb.last().machine).toMatchObject({ phase: "reserved", reserved: { owner: { display_name: "Person C" }, yours: false } });
});

test("8.3: a block's start and end push maintenance, then free", () => {
  const admin: AuditActor = { kind: "user", userId: c.user.id, deviceId: null };
  const now = t.clock.now();
  s().addBlock({ startAt: now + 10 * MIN, endAt: now + 20 * MIN }, admin);
  const ca = collect(a);
  t.clock.advance(10 * MIN);
  expect(ca.last().machine.phase).toBe("maintenance");
  t.clock.advance(10 * MIN);
  expect(ca.last().machine.phase).toBe("free");
});

test("8.3: when the still-there card falls due a status lists it", () => {
  const now = t.clock.now();
  seedBooking(t, a.user.id, now, now + 120 * MIN);
  t.engine.admit(a.user.id);
  const ca = collect(a);
  t.clock.advance(25 * MIN);
  expect(ca.events().some((e) => e.type === "card")).toBe(true);
  expect(ca.last().cards).toEqual([{ type: "still_there", release_at: new Date(now + 30 * MIN).toISOString() }]);
});

test("PA-401: a request admitted while the still-there card shows clears it in every window with one status", () => {
  const start = t.clock.now();
  seedBooking(t, a.user.id, start, start + 120 * MIN);
  t.engine.admit(a.user.id);
  const windows = [collect(a), collect(a)];
  const other = collect(b);
  t.clock.advance(25 * MIN);
  for (const w of windows) expect(w.last().cards.map((c) => c.type)).toEqual(["still_there"]);
  const before = [...windows, other].map((w) => w.statuses().length);

  t.engine.admit(a.user.id);
  for (const w of windows) {
    expect(w.last().cards).toEqual([]);
    expect(w.last().your_turn?.quiet_release_at).toBe(new Date(t.clock.now() + 30 * MIN).toISOString());
  }
  expect([...windows, other].map((w) => w.statuses().length)).toEqual(before.map((n) => n + 1));

  // A request with no card to clear changes nothing visible and announces nothing.
  t.clock.advance(MIN);
  t.engine.admit(a.user.id);
  expect([...windows, other].map((w) => w.statuses().length)).toEqual(before.map((n) => n + 1));
  // The card comes back after the next 25 quiet minutes.
  t.clock.advance(25 * MIN);
  expect(windows[0]!.last().cards.map((c) => c.type)).toEqual(["still_there"]);
});

test("PA-401: a request admitted while the timers are paused clears the still-there card too", () => {
  const start = t.clock.now();
  seedBooking(t, a.user.id, start, start + 120 * MIN);
  t.engine.admit(a.user.id);
  const w = collect(a);
  t.clock.advance(25 * MIN);
  t.sharing.ledger.open("model", t.clock.now());
  s().reconcile({ changed: true });
  expect(w.last()).toMatchObject({ timers_paused: true, cards: [{ type: "still_there" }] });
  const before = w.statuses().length;
  t.engine.admit(a.user.id);
  expect(w.last().cards).toEqual([]);
  expect(w.statuses()).toHaveLength(before + 1);
});

test("a person's stream never carries another person's notifications", () => {
  const now = t.clock.now();
  const booking = seedBooking(t, a.user.id, now, now + 120 * MIN);
  t.engine.admit(a.user.id);
  const [ca, cb] = [collect(a), collect(b)];
  t.clock.advance(25 * MIN);
  s().cancelBooking(booking.id, { kind: "admin", userId: c.user.id }, { kind: "user", userId: c.user.id, deviceId: null });
  expect(ca.events().map((e) => e.type)).toEqual(expect.arrayContaining(["card", "booking_cancelled", "turn_ended"]));
  expect(cb.events().filter((e) => e.type !== "status")).toEqual([]);
});

test("a stream left unread past the frame limit is closed and its contact timeout starts", async () => {
  t.engine.admit(a.user.id);
  const sb = await openStream(t, b.key);
  await join(b);
  for (let i = 0; i < MAX_UNREAD_FRAMES + 10; i++) s().reconcile({ changed: true });
  expect(hub().count()).toBe(0);
  expect(s().streamingUsers()).toEqual([]);
  t.clock.advance(2 * MIN - 1);
  expect(listed(b)).toBe(true);
  t.clock.advance(1);
  expect(listed(b)).toBe(false);
  sb.close();
});

test("GET /api/client/status applies a contact timeout already due before touching", async () => {
  t.engine.admit(a.user.id);
  await join(b);
  // The wake timer has not fired yet: the poll arrives in that gap.
  t.clock.jump(2 * MIN);
  const res = await call(t.app, "GET", "/api/client/status", { key: b.key });
  expect((await res.json()).queue.your_position).toBeNull();
  expect(listed(b)).toBe(false);
});

test("8.3: a deadline crossed by another reconcile before the wake fires still pushes a status", () => {
  const start = t.clock.now() + 30 * MIN;
  seedBooking(t, c.user.id, start, start + 60 * MIN);
  const ca = collect(a);
  // The wake timer fires late; a heartbeat reconcile runs in the gap.
  t.clock.jump(30 * MIN + 2);
  s().reconcile();
  t.clock.advance(1);
  expect(ca.last().machine.phase).toBe("reserved");
});

test("8.3: a block's end crossed by a status poll before the wake fires still pushes free", async () => {
  const now = t.clock.now();
  s().addBlock({ startAt: now + 10 * MIN, endAt: now + 20 * MIN }, { kind: "user", userId: c.user.id, deviceId: null });
  t.clock.advance(10 * MIN);
  const ca = collect(a);
  expect(ca.last().machine.phase).toBe("maintenance");
  t.clock.jump(10 * MIN + 2);
  expect((await call(t.app, "GET", "/api/client/status", { key: b.key })).status).toBe(200);
  t.clock.advance(1);
  expect(ca.last().machine.phase).toBe("free");
});

test("opening a stream does not renew a queue contact that has already timed out", async () => {
  t.engine.admit(a.user.id);
  await join(b);
  // The wake timer has not fired yet: the stream opens in that gap.
  t.clock.jump(2 * MIN);
  const sb = await openStream(t, b.key);
  expect(as(await sb.next(), "status").status.queue.your_position).toBeNull();
  expect(listed(b)).toBe(false);
  sb.close();
});

test("joining the queue does not renew a queue contact that has already timed out", async () => {
  t.engine.admit(a.user.id);
  await join(b);
  t.clock.advance(MIN);
  s().setStreaming(c.user.id, true);
  await join(c);
  t.clock.jump(2 * MIN);
  expect(await (await join(b)).json()).toMatchObject({ position: 2 });
});

test("a stream whose first status or pass fails is closed or goes on, and leaves nobody listed as connected", () => {
  let closes = 0;
  const open = () => hub().open(b.user.id, b.device.id, () => {}, () => void closes++);
  const { all } = t.ctx.db;
  // Every read of the queue fails from the nth on: the pass before the opening may end the request, the others may not.
  let reads = 0;
  t.ctx.db.all = ((sql: string, ...params: never[]) => {
    if (sql.includes("queue_entries") && reads++ > 0) throw new Error("disk failed");
    return all(sql, ...params);
  }) as typeof all;
  try {
    open();
  } finally {
    t.ctx.db.all = all;
  }
  expect([closes, hub().count(), s().streamingUsers()]).toEqual([1, 0, []]);
});

test("the heartbeat ticks the hub: a removed device's stream closes and contact is written", async () => {
  const bt = createSharingTestContext({ background: true });
  try {
    const [pa, pb] = [bt.user("Person A"), bt.user("Person B")];
    bt.engine.admit(pa.user.id);
    expect((await call(bt.app, "POST", "/api/client/queue", { key: pb.key })).status).toBe(200);
    const sb = await openStream(bt, pb.key);
    await sb.next("status");
    removeDevice(bt.ctx, pb.device.id, { kind: "setup" });
    bt.clock.advance(HEARTBEAT_INTERVAL_MS);
    expect(await closed(sb)).toBe("stream closed");
    expect(bt.sharing.hub.count()).toBe(0);
    expect(listQueue(bt.ctx.db).find((q) => q.user_id === pb.user.id)?.last_contact_at).toBe(bt.clock.now());
  } finally {
    bt.cleanup();
  }
});

test("8.3: a deadline the clock reaches during a pass still pushes a status", () => {
  const start = t.clock.now() + 30 * MIN;
  seedBooking(t, c.user.id, start, start + 60 * MIN);
  const ca = collect(a);
  t.clock.jump(30 * MIN - 1);
  // The real clock can tick during a pass: the first read sees the millisecond before the start, later reads the start.
  const clock = t.clock;
  const realNow = clock.now.bind(clock);
  let ticked = false;
  clock.now = () => {
    const n = realNow();
    if (!ticked) {
      ticked = true;
      clock.jump(1);
    }
    return n;
  };
  try {
    s().reconcile();
  } finally {
    clock.now = realNow;
  }
  expect(t.events(c.user.id).some((e) => e.type === "booking_ready")).toBe(true);
  t.clock.advance(1);
  expect(ca.last().machine.phase).toBe("reserved");
});
