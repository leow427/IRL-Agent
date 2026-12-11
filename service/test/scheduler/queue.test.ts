import { afterEach, beforeEach, expect, test } from "bun:test";
import { createEngineClient } from "../../src/gateway/upstream";
import { listQueue } from "../../src/scheduler/queue";
import { machineBusyBody } from "../../src/scheduler/refusal";
import { sseCompletion, startFakeEngine } from "../support/fake-engine";
import { call, TEST_ENGINE_KEY } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;

type Person = ReturnType<SharingTestContext["user"]>;

let t: SharingTestContext;
let stopFake = () => {};
beforeEach(() => {
  t = createSharingTestContext();
});
afterEach(() => {
  stopFake();
  stopFake = () => {};
  t.cleanup();
});

const lastTurn = (c: SharingTestContext) =>
  c.ctx.db.get<{ holder_user_id: number; end_reason: string | null; started_at: number; queued_at: number | null }>("SELECT * FROM turns ORDER BY id DESC LIMIT 1")!;
const queuedUsers = (c: SharingTestContext) => listQueue(c.ctx.db).map((e) => e.user_id);

/** Advances ms, with a request from the person at least every 9 minutes so the walk-up quiet lapse never comes. */
function keepActive(c: SharingTestContext, who: Person, ms: number) {
  for (let left = ms; left > 0; ) {
    const step = Math.min(9 * MIN, left);
    c.clock.advance(step);
    left -= step;
    c.engine.admit(who.user.id);
  }
}

/** Joins with a stream open, so only the claim window and turn limits apply. */
function join(c: SharingTestContext, who: Person) {
  const r = c.sharing.scheduler.joinQueue(who.user.id);
  c.sharing.scheduler.setStreaming(who.user.id, true);
  return r;
}

test("S-08: a walk-up turn ends exactly 15 minutes after someone joins", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  keepActive(t, a, 20 * MIN);
  join(t, b);
  keepActive(t, a, 15 * MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1);
  expect(lastTurn(t).end_reason).toBe("queue_turn_over");
  expect(t.events(b.user.id).at(-1)).toMatchObject({ type: "offer" });
});

test("S-08: the next turn is also 15 minutes while anyone is still waiting", () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  join(t, b);
  join(t, c);
  keepActive(t, a, 15 * MIN - 1);
  t.clock.advance(1);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });
  const startedB = t.clock.now();
  expect(t.sharing.scheduler.deadlines().limitAt).toBe(startedB + 15 * MIN);
  keepActive(t, b, 15 * MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(b.user.id);
  t.clock.advance(1);
  expect(lastTurn(t)).toMatchObject({ holder_user_id: b.user.id, end_reason: "queue_turn_over" });
  expect(t.events(c.user.id).at(-1)).toMatchObject({ type: "offer" });
});

test("S-07: when the queue empties the walk-up limit is lifted", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  join(t, b);
  keepActive(t, a, 5 * MIN);
  expect(t.sharing.scheduler.leaveQueue(b.user.id)).toBe(true);
  expect(t.sharing.scheduler.deadlines().limitAt).toBeNull();
  keepActive(t, a, 30 * MIN);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
});

test("S-18: the first in line is offered the machine and a request from them starts the turn at once", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  t.clock.advance(MIN);
  const joined = t.clock.now();
  join(t, b);
  t.clock.advance(MIN);
  t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("offered");
  expect(t.events(b.user.id).at(-1)).toEqual({ type: "offer", expires_at: new Date(t.clock.now() + 2 * MIN).toISOString() });
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });
  expect(listQueue(t.ctx.db)).toEqual([]);
  // PA-38: the wait is kept on the turn.
  expect(lastTurn(t)).toMatchObject({ holder_user_id: b.user.id, queued_at: joined });
});

test("S-18: anyone else is refused while an offer stands", () => {
  const [a, b, c, d] = [t.user("Person A"), t.user("Person B"), t.user("Person C"), t.user("Person D")];
  t.engine.admit(a.user.id);
  join(t, b);
  join(t, c);
  t.engine.release(a.user.id);
  const refused = t.engine.admit(c.user.id);
  // Owner decision: the offered person still counts in the line.
  expect(refused).toMatchObject({ ok: false, reason: "offered", freeAt: null, queuePosition: 2, holderUserId: null });
  if (refused.ok) throw new Error("admitted");
  expect(machineBusyBody(t.ctx, refused).message.endsWith("You are 2nd in line.")).toBe(true);
  expect(t.engine.admit(d.user.id)).toMatchObject({ ok: false, reason: "offered", queuePosition: null });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "offered", queuePosition: null });
  expect(t.engine.current()).toBeNull();
});

test("S-25 server half: a queued person's held request is admitted when the offer arrives", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "held" });
  join(t, b);
  // The client resends its held request as soon as the offer arrives.
  let resent: ReturnType<typeof t.engine.admit> | null = null;
  let at = 0;
  t.sharing.scheduler.subscribe((e) => {
    if (e.type === "notify" && e.userId === b.user.id && e.event.type === "offer" && !resent) {
      resent = t.engine.admit(b.user.id);
      at = t.clock.now();
    }
  });
  t.clock.advance(MIN);
  const released = t.clock.now();
  t.engine.release(a.user.id);
  expect(resent).toMatchObject({ ok: true, started: true });
  expect(at).toBe(released);
  expect(t.engine.current()?.holderUserId).toBe(b.user.id);
  expect(listQueue(t.ctx.db)).toEqual([]);
});

test("S-18: a member without contact for 2 minutes is removed", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  t.sharing.scheduler.joinQueue(b.user.id);
  t.clock.advance(2 * MIN - 1);
  expect(queuedUsers(t)).toEqual([b.user.id]);
  t.clock.advance(1);
  expect(queuedUsers(t)).toEqual([]);
  expect(t.events(b.user.id).at(-1)).toEqual({ type: "queue_removed", reason: "contact_timeout" });
});

test("S-18: contact by status poll or queue call keeps a member listed", async () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  t.sharing.scheduler.joinQueue(b.user.id);
  for (let i = 0; i < 7; i++) {
    t.clock.advance(90_000);
    t.engine.admit(a.user.id);
    const res = i % 2 === 0 ? await call(t.app, "GET", "/api/client/status", { key: b.key }) : await call(t.app, "POST", "/api/client/queue", { key: b.key });
    expect(res.status).toBe(200);
  }
  t.clock.advance(2 * MIN - 1);
  expect(queuedUsers(t)).toEqual([b.user.id]);
  t.clock.advance(1);
  expect(queuedUsers(t)).toEqual([]);
});

test("S-18: an open stream keeps a member listed, and its close counts as contact", () => {
  const u = createSharingTestContext({ settings: { "walk_up.queue_turn_minutes": 60 } });
  try {
    const a = u.user("Person A");
    const b = u.user("Person B");
    u.engine.admit(a.user.id);
    join(u, b);
    keepActive(u, a, 20 * MIN);
    expect(queuedUsers(u)).toEqual([b.user.id]);
    u.sharing.scheduler.setStreaming(b.user.id, false);
    u.clock.advance(2 * MIN - 1);
    expect(queuedUsers(u)).toEqual([b.user.id]);
    u.clock.advance(1);
    expect(queuedUsers(u)).toEqual([]);
  } finally {
    u.cleanup();
  }
});

test("S-18: a person who lets an offer lapse is removed, the next person is offered, and the lapsed person can rejoin", () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  join(t, b);
  join(t, c);
  t.engine.release(a.user.id);
  const freed = t.clock.now();
  t.clock.advance(2 * MIN - 1);
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: freed }, { user_id: c.user.id, offered_at: null }]);
  t.clock.advance(1);
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: c.user.id, offered_at: t.clock.now() }]);
  expect(t.events(b.user.id).at(-1)).toEqual({ type: "queue_removed", reason: "offer_lapsed" });
  expect(t.events(c.user.id).at(-1)).toEqual({ type: "offer", expires_at: new Date(t.clock.now() + 2 * MIN).toISOString() });
  expect(t.sharing.scheduler.joinQueue(b.user.id)).toEqual({ position: 2, offered: false });
});

test("4.3: when every offer lapses the machine becomes free", () => {
  const [a, b, c, d] = [t.user("Person A"), t.user("Person B"), t.user("Person C"), t.user("Person D")];
  t.engine.admit(a.user.id);
  join(t, b);
  join(t, c);
  t.engine.release(a.user.id);
  t.clock.advance(2 * MIN);
  expect(t.sharing.scheduler.phase()).toBe("offered");
  expect(queuedUsers(t)).toEqual([c.user.id]);
  t.clock.advance(2 * MIN);
  expect(queuedUsers(t)).toEqual([]);
  expect(t.sharing.scheduler.phase()).toBe("free");
  expect(t.engine.admit(d.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });
});

test("4.7: after a turn ends the agent's next request is refused without queueing and the person can rejoin", () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  join(t, b);
  join(t, c);
  keepActive(t, a, 15 * MIN - 1);
  t.clock.advance(1);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "held" });
  expect(queuedUsers(t)).toEqual([c.user.id]);
  expect(t.sharing.scheduler.joinQueue(a.user.id)).toEqual({ position: 2, offered: false });
});

test("4.7: one person on two devices is one holder and cannot queue behind themselves", async () => {
  const fake = await startFakeEngine(sseCompletion("hi"));
  stopFake = fake.stop;
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
  const a = t.user("Person A");
  const second = t.secondDevice(a.user.id);
  const chat = (key: string) => call(t.app, "POST", "/v1/chat/completions", { key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } });
  const first = await chat(a.key);
  expect(first.status).toBe(200);
  await first.text();
  const turnId = t.engine.current()!.id;
  const again = await chat(second.key);
  expect(again.status).toBe(200);
  await again.text();
  expect(t.engine.current()?.id).toBe(turnId);
  const res = await call(t.app, "POST", "/api/client/queue", { key: second.key });
  expect(res.status).toBe(409);
  expect((await res.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "holder" } });
  expect(listQueue(t.ctx.db)).toEqual([]);
});

test("4.7: an unattended agent's turn passes 15 minutes after someone joins and its later requests are refused without queueing", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  join(t, b);
  for (let i = 1; i < 15; i++) {
    t.clock.advance(MIN);
    expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true });
  }
  t.clock.advance(MIN);
  expect(lastTurn(t).end_reason).toBe("queue_turn_over");
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "offered" });
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true });
  for (let i = 0; i < 5; i++) {
    t.clock.advance(MIN);
    expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "held" });
    expect(queuedUsers(t)).not.toContain(a.user.id);
  }
});

test("4.7: after a quiet lapse the agent's next request starts a new turn if free and is refused if not", () => {
  const a = t.user("Person A");
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  expect(lastTurn(t).end_reason).toBe("walk_up_quiet");
  t.clock.advance(15 * MIN);
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });

  const u = createSharingTestContext();
  try {
    const a2 = u.user("Person A");
    const b2 = u.user("Person B");
    u.engine.admit(a2.user.id);
    u.clock.advance(10 * MIN);
    u.clock.advance(2 * MIN);
    expect(u.engine.admit(b2.user.id)).toMatchObject({ ok: true, started: true });
    u.clock.advance(MIN);
    u.engine.admit(b2.user.id);
    expect(u.engine.admit(a2.user.id)).toMatchObject({ ok: false, reason: "held" });
    expect(queuedUsers(u)).toEqual([]);
  } finally {
    u.cleanup();
  }
});

test("S-27: a non-holder's requests are refused without queueing while held and start a turn when free", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  for (let i = 0; i < 3; i++) {
    t.clock.advance(MIN);
    expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "held" });
  }
  expect(listQueue(t.ctx.db)).toEqual([]);
  t.engine.release(a.user.id);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });
});

test("PA-34: an offer is withdrawn at a booking start and the person stays first", () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  join(t, b);
  t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("offered");
  // Raw: the booking helpers arrive with Task 6.
  const startAt = t.clock.now() + MIN;
  const { lastInsertRowid: booking } = t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (?, ?, ?, 'scheduled', ?)",
    c.user.id,
    startAt,
    startAt + 60 * MIN,
    t.clock.now(),
  );
  t.sharing.scheduler.reconcile({ changed: true });
  t.clock.advance(MIN);
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: null }]);
  expect(t.sharing.scheduler.queuePosition(b.user.id)).toBe(1);
  // When the machine is next free, a fresh offer with a full claim window.
  t.ctx.db.run("UPDATE bookings SET state = 'cancelled' WHERE id = ?", booking);
  t.sharing.scheduler.reconcile({ changed: true });
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: startAt }]);
  expect(t.sharing.scheduler.deadlines().offerExpiresAt).toBe(startAt + 2 * MIN);
  expect(t.events(b.user.id).filter((e) => e.type === "offer")).toHaveLength(2);
});

test("two people joining in the same instant are ordered by arrival", () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  expect(t.sharing.scheduler.joinQueue(b.user.id)).toEqual({ position: 1, offered: false });
  expect(t.sharing.scheduler.joinQueue(c.user.id)).toEqual({ position: 2, offered: false });
  expect(t.sharing.scheduler.queuePosition(c.user.id)).toBe(2);
});

test("joining and leaving while someone holds announce a change", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  let changed = 0;
  t.sharing.scheduler.subscribe((e) => void (e.type === "changed" && changed++));
  t.sharing.scheduler.joinQueue(b.user.id);
  expect(changed).toBe(1);
  // Joining twice keeps the place and changes nothing.
  t.sharing.scheduler.joinQueue(b.user.id);
  expect(changed).toBe(1);
  t.sharing.scheduler.leaveQueue(b.user.id);
  expect(changed).toBe(2);
  expect(t.sharing.scheduler.leaveQueue(b.user.id)).toBe(false);
  expect(changed).toBe(2);
});

test("an offer is sent once per offer", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  join(t, b);
  t.engine.release(a.user.id);
  t.sharing.scheduler.reconcile({ changed: true });
  t.clock.advance(MIN);
  expect(t.events(b.user.id).filter((e) => e.type === "offer")).toHaveLength(1);
  expect(t.sharing.scheduler.streamingUsers()).toEqual([b.user.id]);
  t.sharing.scheduler.setStreaming(b.user.id, false);
  expect(t.sharing.scheduler.streamingUsers()).toEqual([]);
});

test("restart: the queue order, an outstanding offer and its claim window survive a restart", () => {
  const [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  t.engine.admit(a.user.id);
  t.sharing.scheduler.joinQueue(b.user.id);
  t.sharing.scheduler.joinQueue(c.user.id);
  const offeredAt = t.clock.now();
  t.engine.release(a.user.id);
  t.clock.advance(30_000);
  t.sharing.heartbeat.beat();
  const t2 = t.restart({ downMs: 5 * MIN });
  expect(t2.sharing.scheduler.phase()).toBe("offered");
  expect(listQueue(t2.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: offeredAt }, { user_id: c.user.id, offered_at: null }]);
  // 90 seconds of the claim window remain after the 5 minutes down.
  expect(t2.sharing.scheduler.deadlines().offerExpiresAt).toBe(offeredAt + 2 * MIN + 5 * MIN);
});
