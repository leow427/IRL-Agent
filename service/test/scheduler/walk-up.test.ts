import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { createEngineClient } from "../../src/gateway/upstream";
import { disableUser } from "../../src/identity/users";
import * as machine from "../../src/scheduler/machine";
import { HEARTBEAT_INTERVAL_MS } from "../../src/scheduler/heartbeat";
import { machineBusyBody } from "../../src/scheduler/refusal";
import { MAX_TIMER_MS, RECONCILE_STEP_LIMIT } from "../../src/scheduler/scheduler";
import { sseCompletion, startFakeEngine } from "../support/fake-engine";
import { call, TEST_ENGINE_KEY } from "../support/harness";
import { flush } from "../support/wait";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";
import { heldTime } from "../../src/stats/usage";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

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

const lastTurn = (c: SharingTestContext) => c.ctx.db.get<{ end_reason: string | null; ended_at: number | null }>("SELECT end_reason, ended_at FROM turns ORDER BY id DESC LIMIT 1")!;
const openTurns = (c: SharingTestContext) => c.ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM turns WHERE ended_at IS NULL")!.n;
const chat = (c: SharingTestContext, key: string) =>
  call(c.app, "POST", "/v1/chat/completions", { key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } });

test("S-07: a free machine with nothing booked starts a walk-up turn with no time limit", () => {
  const a = t.user("Person A");
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up" } });
  for (let i = 0; i < 48; i++) {
    // 7.2 hours, never quiet for 10 minutes.
    t.clock.advance(9 * MIN);
    t.engine.admit(a.user.id);
  }
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  expect(t.sharing.scheduler.deadlines().limitAt).toBeNull();
});

test("S-11: a walk-up turn ends at exactly 10 quiet minutes and a newcomer starts at once", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1);
  expect(t.engine.current()).toBeNull();
  expect(lastTurn(t).end_reason).toBe("walk_up_quiet");
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true });
});

test("S-11 and PA-24: a reply in flight keeps the walk-up turn from lapsing", () => {
  const a = t.user("Person A");
  const admitted = t.engine.admit(a.user.id);
  if (!admitted.ok) throw new Error("not admitted");
  const finish = t.startReply(admitted.turn.id);
  t.clock.advance(30 * MIN);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  finish();
  t.clock.advance(10 * MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1);
  expect(t.engine.current()).toBeNull();
  expect(lastTurn(t).end_reason).toBe("walk_up_quiet");
});

test("S-24: only model requests count as activity", async () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  t.clock.advance(5 * MIN);
  expect((await call(t.app, "GET", "/api/client/status", { key: b.key })).status).toBe(200);
  expect(await (await call(t.app, "POST", "/api/client/release", { key: b.key })).json()).toEqual({ released: false });
  expect(t.sharing.scheduler.deadlines().quietReleaseAt).toBe(t.clock.now() + 5 * MIN);
  t.clock.advance(5 * MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1);
  expect(t.engine.current()).toBeNull();
  expect(lastTurn(t).end_reason).toBe("walk_up_quiet");
});

test("S-01 and S-21: only one turn is ever open", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, started: true });
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, code: "machine_busy", reason: "held", holderUserId: a.user.id });
  expect(openTurns(t)).toBe(1);
});

test("two people sending in the same instant: exactly one turn starts", async () => {
  const fake = await startFakeEngine(sseCompletion("hi"));
  stopFake = fake.stop;
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
  const a = t.user("Person A");
  const b = t.user("Person B");
  const [r1, r2] = await Promise.all([chat(t, a.key), chat(t, b.key)]);
  expect([r1.status, r2.status].sort()).toEqual([200, MACHINE_BUSY_STATUS].sort());
  expect(t.ctx.db.get<{ n: number }>("SELECT count(*) AS n FROM turns")!.n).toBe(1);
});

test("A-4: transitions due at a request's arrival instant apply before admission", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  // The wake timer has not fired: it stands for a real timer that fires late.
  t.clock.jump(10 * MIN);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true });
  expect(t.ctx.db.get<{ end_reason: string }>("SELECT end_reason FROM turns WHERE holder_user_id = ?", a.user.id)!.end_reason).toBe("walk_up_quiet");
});

test("reconcile is not re-entered when it starts a turn", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.engine.admit(a.user.id);
  const spy = spyOn(machine, "nextAction");
  let changed = 0;
  t.sharing.scheduler.subscribe((e) => void (e.type === "changed" && changed++));
  let callsDuringAdmit = -1;
  // A continuation-style action: engine.admit called from inside an applied action (the end_turn's turn_ended event).
  const off = t.engine.subscribe((e) => {
    if (e.type !== "turn_ended" || callsDuringAdmit !== -1) return;
    const before = spy.mock.calls.length;
    expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, started: true });
    callsDuringAdmit = spy.mock.calls.length - before;
  });
  try {
    t.clock.advance(10 * MIN);
  } finally {
    off();
    spy.mockRestore();
  }
  expect(callsDuringAdmit).toBe(0);
  expect(t.engine.current()?.holderUserId).toBe(b.user.id);
  expect(changed).toBe(1);
});

test("wake timer delays are clamped below 2^31 milliseconds", () => {
  t.ctx.settings.set("booking.horizon_days", 60, { kind: "setup" });
  const a = t.user("Person A");
  const startAt = t.clock.now() + 40 * DAY;
  const { lastInsertRowid: id } = t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (?, ?, ?, 'scheduled', ?)",
    a.user.id,
    startAt,
    startAt + 60 * MIN,
    t.clock.now(),
  );
  t.sharing.scheduler.reconcile();
  // The first wake is the one that lets paused agents resume (PA-431).
  t.clock.advance(5 * MIN);
  expect(t.clock.timerDelays()).toEqual([MAX_TIMER_MS]);
  // Firing early only recomputes: no transition, and the next wake is the remainder.
  t.clock.advance(MAX_TIMER_MS);
  expect(t.sharing.scheduler.phase()).toBe("free");
  expect(t.ctx.db.get<{ state: string }>("SELECT state FROM bookings WHERE id = ?", id)!.state).toBe("scheduled");
  expect(t.clock.timerDelays()).toEqual([40 * DAY - 5 * MIN - MAX_TIMER_MS]);
  expect(Math.max(...t.clock.timerDelays())).toBeLessThanOrEqual(MAX_TIMER_MS);
});

test("a disabled holder's turn ends at once with no handover", () => {
  const a = t.user("Person A");
  const admitted = t.engine.admit(a.user.id);
  if (!admitted.ok) throw new Error("not admitted");
  t.startReply(admitted.turn.id);
  disableUser(t.ctx, a.user.id, { kind: "setup" });
  expect(t.abortedReplies()).toBe(1);
  expect(t.engine.current()).toBeNull();
  expect(lastTurn(t).end_reason).toBe("account_disabled");
  expect(t.events(a.user.id).at(-1)).toMatchObject({ type: "turn_ended", reason: "account_disabled", grace_until: null });
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("a setting change applies to the running quiet timer", () => {
  const a = t.user("Person A");
  t.engine.admit(a.user.id);
  t.clock.advance(4 * MIN);
  t.ctx.settings.set("walk_up.quiet_minutes", 5, { kind: "setup" });
  t.clock.advance(MIN - 1);
  expect(t.engine.current()?.holderUserId).toBe(a.user.id);
  t.clock.advance(1);
  expect(t.engine.current()).toBeNull();
  expect(lastTurn(t).end_reason).toBe("walk_up_quiet");
});

test("a changed event follows a turn started by admit, a release and a setting change", () => {
  const a = t.user("Person A");
  let changed = 0;
  t.sharing.scheduler.subscribe((e) => void (e.type === "changed" && changed++));
  t.engine.admit(a.user.id);
  expect(changed).toBe(1);
  t.engine.release(a.user.id);
  expect(changed).toBe(2);
  t.ctx.settings.set("walk_up.quiet_minutes", 5, { kind: "setup" });
  expect(changed).toBe(3);
});

test("a pass that fails at the wake is retried by the next heartbeat", () => {
  const bg = createSharingTestContext({ background: true });
  try {
    const a = bg.user("Person A");
    // Off the heartbeat's 5-second grid, so the wake and a heartbeat never fall at the same instant.
    bg.clock.advance(1);
    bg.engine.admit(a.user.id);
    bg.clock.advance(10 * MIN - 1);
    const spy = spyOn(machine, "nextAction").mockImplementationOnce(() => {
      throw new Error("one failing pass");
    });
    try {
      bg.clock.advance(1);
      expect(bg.engine.current()?.holderUserId).toBe(a.user.id);
      expect(bg.logLines.some((l) => l.includes("scheduler.reconcile_failed"))).toBe(true);
      bg.clock.advance(HEARTBEAT_INTERVAL_MS);
      expect(bg.engine.current()).toBeNull();
      expect(lastTurn(bg).end_reason).toBe("walk_up_quiet");
    } finally {
      spy.mockRestore();
    }
  } finally {
    bg.cleanup();
  }
});

test("the harness restart keeps the holder's turn and extends the quiet lapse by the downtime", () => {
  const a = t.user("Person A");
  const start = t.clock.now();
  t.engine.admit(a.user.id);
  t.clock.advance(4 * MIN);
  const t2 = t.restart({ downMs: 20 * MIN, graceful: true });
  expect(t2.engine.current()?.holderUserId).toBe(a.user.id);
  // 4 quiet minutes before the outage, 6 after it.
  t2.clock.advance(6 * MIN - 1);
  expect(t2.engine.current()?.holderUserId).toBe(a.user.id);
  t2.clock.advance(1);
  expect(t2.engine.current()).toBeNull();
  // Dated to when the paused quiet timer ran out, never before the service last treated the turn as current, and the
  // recorded outage is not held time (Phase 5 run, F-3).
  expect(t2.ctx.db.get<{ ended_at: number }>("SELECT ended_at FROM turns ORDER BY id DESC LIMIT 1")!.ended_at).toBe(start + 30 * MIN);
  expect(t2.sharing.ledger.outages(0, Infinity)).toMatchObject([{ kind: "service", startedAt: start + 4 * MIN, endedAt: start + 24 * MIN }]);
  expect(heldTime(t2.ctx, start, t2.clock.now())).toEqual(new Map([[a.user.id, 10 * MIN]]));
  // afterEach's t.cleanup() closes t2's database before removing the directory.
});

test("a turn found quiet at a restart with no heartbeat ends 10 minutes after its last request, and holds only that", () => {
  // The Phase 5 run (F-3): a Phase 1 database has no heartbeat, so the 18 days down were no outage and the quiet ran out in them.
  const a = t.user("Person A");
  const start = t.clock.now();
  t.engine.admit(a.user.id);
  t.clock.advance(4 * MIN);
  t.engine.admit(a.user.id);
  t.ctx.db.run("UPDATE scheduler_state SET heartbeat_at = NULL");
  const t2 = t.restart({ downMs: 18 * DAY });
  expect(t2.engine.current()).toBeNull();
  expect(t2.ctx.db.get("SELECT ended_at, end_reason FROM turns")).toEqual({ ended_at: start + 14 * MIN, end_reason: "walk_up_quiet" });
  expect(heldTime(t2.ctx, start, t2.clock.now())).toEqual(new Map([[a.user.id, 14 * MIN]]));
});

test("a held refusal gives the S-08 limit or an earlier booking start as free_at, and the caller's place in line", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  const c = t.user("Person C");
  t.engine.admit(a.user.id);
  t.clock.advance(MIN);
  const joined = t.clock.now();
  t.ctx.db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at) VALUES (?, ?, ?)", b.user.id, joined, joined);
  const refuse = (userId: number) => {
    const r = t.engine.admit(userId);
    if (r.ok) throw new Error("admitted");
    return machineBusyBody(t.ctx, r);
  };
  // The S-08 limit pauses with outages, so it may move.
  expect(refuse(c.user.id).details).toEqual({ reason: "held", free_at: new Date(joined + 15 * MIN).toISOString(), free_at_may_move: true, queue_position: null });
  const forB = refuse(b.user.id);
  expect(forB.details).toMatchObject({ queue_position: 1 });
  expect(forB.message.endsWith("You are 1st in line.")).toBe(true);
  // A booking start before the limit wins, and it does not move.
  const startAt = joined + 10 * MIN;
  t.ctx.db.run("INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (?, ?, ?, 'scheduled', ?)", c.user.id, startAt, startAt + 60 * MIN, joined);
  expect(refuse(c.user.id).details).toEqual({ reason: "held", free_at: new Date(startAt).toISOString(), free_at_may_move: false, queue_position: null });
});

test("a booked turn derives its own booking, not an ended one it overlaps", () => {
  const a = t.user("Person A");
  const now = t.clock.now();
  // Released early at 20 minutes, then rebooked from now: the released row still spans the turn's start.
  t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at, started_at, ended_at, end_reason) VALUES (?, ?, ?, 'released', ?, ?, ?, 'released')",
    a.user.id, now - 60 * MIN, now + 60 * MIN, now - 2 * 60 * MIN, now - 60 * MIN, now - 40 * MIN,
  );
  const { lastInsertRowid: rebooked } = t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at, started_at) VALUES (?, ?, ?, 'active', ?, ?)",
    a.user.id, now, now + 60 * MIN, now - 30 * MIN, now,
  );
  t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, last_request_at) VALUES (?, 'booked', ?, ?)", a.user.id, now, now);
  // A restart restores the open turn into a new engine.
  const t2 = t.restart();
  expect(t2.sharing.scheduler.view().turn?.bookingId).toBe(rebooked);
  expect(t2.sharing.scheduler.deadlines().turnHardEnd).toBe(now + 60 * MIN);
});

test("reconcile stops at the step limit even when every action re-admits", () => {
  const a = t.user("Person A");
  t.engine.admit(a.user.id);
  // A perpetual action: the current turn always ends, and a listener always starts the next one.
  const spy = spyOn(machine, "nextAction").mockImplementation((v) => (v.turn ? { type: "end_turn", turnId: v.turn.id, reason: "walk_up_quiet" } : null));
  const off = t.engine.subscribe((e) => void (e.type === "turn_ended" && t.engine.admit(a.user.id)));
  try {
    t.sharing.scheduler.reconcile();
    expect(spy.mock.calls.length).toBeLessThanOrEqual(RECONCILE_STEP_LIMIT + 1);
  } finally {
    off();
    spy.mockRestore();
  }
  expect(t.logLines.filter((l) => l.includes("scheduler.step_limit")).length).toBe(1);
});

test("idle heartbeats announce nothing, and each model availability change announces one change", async () => {
  const bg = createSharingTestContext({ background: true });
  try {
    let changed = 0;
    bg.sharing.scheduler.subscribe((e) => void (e.type === "changed" && changed++));
    const tick = async () => {
      bg.clock.advance(HEARTBEAT_INTERVAL_MS);
      await flush();
    };
    for (let i = 0; i < 3; i++) await tick();
    expect(changed).toBe(0);
    bg.probe.setUp(false);
    await tick();
    await tick();
    expect(bg.sharing.model.available()).toBe(false);
    expect(changed).toBe(1);
    bg.probe.setUp(true);
    await tick();
    expect(changed).toBe(2);
  } finally {
    bg.cleanup();
  }
});

test("a booked turn whose booking ended long before a restart still sees its booking and ends", () => {
  const a = t.user("Person A");
  const now = t.clock.now();
  // Booked 2 hours, then the workstation was off for 3 days.
  const startAt = now - 3 * DAY - 2 * 60 * MIN;
  const endAt = now - 3 * DAY;
  const { lastInsertRowid: booking } = t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at, started_at) VALUES (?, ?, ?, 'active', ?, ?)",
    a.user.id, startAt, endAt, startAt - DAY, startAt,
  );
  // The last request a minute before the end, so the booking ended before the quiet time ran out.
  t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, last_request_at) VALUES (?, 'booked', ?, ?)", a.user.id, startAt, endAt - MIN);
  // A block over now makes the booking's end a plain booking_ended: the walk-up continuation is Task 7's.
  t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id) VALUES (?, ?, ?, ?)", now - MIN, now + 60 * MIN, now - MIN, a.user.id);
  // Held off for the restart's first pass, so the state before the transition can be read.
  const spy = spyOn(machine, "nextAction").mockImplementation(() => null);
  let t2: SharingTestContext;
  try {
    t2 = t.restart();
    expect(machine.currentBooking(t2.sharing.scheduler.view())?.id).toBe(booking);
    expect(t2.sharing.scheduler.deadlines().turnHardEnd).toBe(endAt);
  } finally {
    spy.mockRestore();
  }
  t2.sharing.scheduler.reconcile();
  expect(t2.engine.current()).toBeNull();
  // Dated at the booking's end, not at the restart three days later (Phase 5 run, F-3).
  expect(lastTurn(t2)).toMatchObject({ end_reason: "booking_ended", ended_at: endAt });
});
