import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ServiceContext } from "../../src/context";
import type { Db } from "../../src/db/sqlite";
import { disableUser, type UserRow } from "../../src/identity/users";
import { createTurnEngine, type TurnEngine } from "../../src/scheduler/turns";
import type { Admission, AdmissionRule, TurnEvent } from "../../src/scheduler/types";
import { singleHolderWalkUp } from "../../src/scheduler/walk-up";
import type { FakeClock } from "../support/fake-clock";
import { createTestContext, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let ctx: ServiceContext;
let db: Db;
let clock: FakeClock;
let engine: TurnEngine;
let alice: UserRow;
let bob: UserRow;
beforeEach(() => {
  t = createTestContext();
  ({ ctx, clock } = t);
  db = ctx.db;
  engine = ctx.turns;
  alice = seedUser(ctx, { displayName: "Person A", studentId: "0000000" });
  bob = seedUser(ctx, { displayName: "Person B", studentId: "0000001" });
});
afterEach(() => t.cleanup());

type Admitted = Extract<Admission, { ok: true }>;
const admitted = (a: Admission): Admitted => {
  if (!a.ok) throw new Error("refused");
  return a;
};
const row = (id: number) =>
  db.get<{ ended_at: number | null; end_reason: string | null; last_request_at: number | null }>(
    "SELECT ended_at, end_reason, last_request_at FROM turns WHERE id = ?",
    id,
  )!;
const events = (e: TurnEngine): TurnEvent[] => {
  const seen: TurnEvent[] = [];
  e.subscribe((ev) => seen.push(ev));
  return seen;
};

test("S-07: a request on a free machine starts a walk-up turn", () => {
  const a = engine.admit(alice.id);
  expect(a).toMatchObject({ ok: true, started: true, turn: { kind: "walk_up", holderUserId: alice.id } });
  const turn = admitted(a).turn;
  expect(turn).toEqual({ id: turn.id, holderUserId: alice.id, kind: "walk_up", startedAt: clock.now(), endedAt: null, endReason: null, lastRequestAt: clock.now() });
  expect(engine.current()).toEqual(turn);
  expect(engine.isCurrent(turn.id)).toBe(true);
});

test("S-07: the holder keeps the turn with no time limit", () => {
  engine.admit(alice.id);
  // Eight hours, with a request every 9 minutes so the S-11 quiet lapse (Phase 2) never ends the turn.
  for (let i = 0; i < 54; i++) {
    clock.advance(9 * 60_000);
    expect(engine.admit(alice.id)).toMatchObject({ ok: true, started: false });
  }
});

test("S-01: another person is refused with machine_busy and is not queued", () => {
  engine.admit(alice.id);
  expect(engine.admit(bob.id)).toEqual({ ok: false, code: "machine_busy", reason: "held", freeAt: null, queuePosition: null, holderUserId: alice.id });
  expect(db.get<{ n: number }>("SELECT count(*) AS n FROM turns")!.n).toBe(1);
});

test("S-24: each admitted request updates last_request_at", () => {
  const first = admitted(engine.admit(alice.id)).turn;
  clock.advance(60_000);
  const again = admitted(engine.admit(alice.id));
  expect(again.turn).toEqual({ ...first, lastRequestAt: clock.now() });
  expect(row(first.id).last_request_at).toBe(clock.now());
  expect(engine.current()!.lastRequestAt).toBe(clock.now());
  // A refused request is not activity.
  clock.advance(60_000);
  engine.admit(bob.id);
  expect(row(first.id).last_request_at).toBe(clock.now() - 60_000);
});

test("release ends the caller's turn and frees the machine, and is a no-op for others", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  clock.advance(1000);
  expect(engine.release(bob.id)).toBeNull();
  expect(engine.current()?.id).toBe(turn.id);
  const ended = engine.release(alice.id);
  expect(ended).toEqual({ ...turn, endedAt: clock.now(), endReason: "released" });
  expect(row(turn.id)).toMatchObject({ ended_at: clock.now(), end_reason: "released" });
  expect(engine.current()).toBeNull();
  expect(engine.isCurrent(turn.id)).toBe(false);
  expect(engine.release(alice.id)).toBeNull();
  // The machine is free for the next person.
  expect(engine.admit(bob.id)).toMatchObject({ ok: true, started: true, turn: { holderUserId: bob.id } });
});

test("endTurn on a turn that is not open changes nothing", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  engine.release(alice.id);
  const seen = events(engine);
  expect(engine.endTurn(turn.id, "account_disabled")).toBeNull();
  expect(engine.endTurn(999, "released")).toBeNull();
  expect(row(turn.id).end_reason).toBe("released");
  expect(seen).toEqual([]);
});

test("the open turn survives a restart", () => {
  engine.admit(alice.id);
  const again = createTurnEngine({ db, clock, rules: [singleHolderWalkUp] });
  expect(again.current()?.holderUserId).toBe(alice.id);
  expect(again.admit(bob.id)).toMatchObject({ ok: false, holderUserId: alice.id });
});

test("rules run in order and the first decision wins", () => {
  const refuseAll: AdmissionRule = () => ({ action: "refuse", code: "machine_busy", reason: "reserved", freeAt: 123, queuePosition: 1 });
  const e = createTurnEngine({ db, clock, rules: [refuseAll, singleHolderWalkUp] });
  expect(e.admit(alice.id)).toMatchObject({ ok: false, reason: "reserved", freeAt: 123, holderUserId: null });
});

test("a rule returning null defers to the next, and the context carries now, the caller and the current turn", () => {
  const seen: unknown[] = [];
  const spy: AdmissionRule = (c) => (seen.push(c), null);
  const e = createTurnEngine({ db, clock, rules: [spy, singleHolderWalkUp] });
  expect(e.admit(alice.id)).toMatchObject({ ok: true, started: true });
  expect(seen).toEqual([{ now: clock.now(), userId: alice.id, current: null }]);
  expect(() => createTurnEngine({ db, clock, rules: [spy] }).admit(alice.id)).toThrow();
});

test("events fire on start, on a later admitted request and on end", () => {
  const seen = events(engine);
  const turn = admitted(engine.admit(alice.id)).turn;
  const again = admitted(engine.admit(alice.id)).turn;
  const ended = engine.release(alice.id);
  expect(seen).toEqual([
    { type: "turn_started", turn },
    { type: "request_admitted", turn: again },
    { type: "turn_ended", turn: ended! },
  ]);
});

test("subscribe returns an unsubscribe function", () => {
  const seen: TurnEvent[] = [];
  const off = engine.subscribe((e) => seen.push(e));
  off();
  engine.admit(alice.id);
  expect(seen).toEqual([]);
});

test("endTurn with abortInflight calls every tracked abort, release does not", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  let aborted = 0;
  const finish = engine.trackInflight(turn.id, () => aborted++);
  engine.release(alice.id);
  expect(aborted).toBe(0);
  expect(engine.inflight(turn.id)).toBe(1);
  // The reply finishes, which ends the S-13 handover (Phase 2), so the next person can start.
  finish();

  const next = admitted(engine.admit(bob.id)).turn;
  engine.trackInflight(next.id, () => aborted++);
  engine.trackInflight(next.id, () => aborted++);
  const seen = events(engine);
  expect(engine.endTurn(next.id, "account_disabled", { abortInflight: true })).toMatchObject({ endReason: "account_disabled" });
  expect(aborted).toBe(2);
  expect(engine.inflight(next.id)).toBe(0);
  expect(seen.map((e) => e.type)).toEqual(["turn_ended", "inflight_drained"]);
});

test("A-1: inflight counts tracked requests and abortInflight returns how many it aborted", () => {
  const t1 = admitted(engine.admit(alice.id));
  const u1 = engine.trackInflight(t1.turn.id, () => {});
  engine.trackInflight(t1.turn.id, () => {});
  expect(engine.inflight(t1.turn.id)).toBe(2);
  u1();
  u1();
  expect(engine.inflight(t1.turn.id)).toBe(1);
  expect(engine.abortInflight(t1.turn.id)).toBe(1);
  expect(engine.inflight(t1.turn.id)).toBe(0);
  expect(engine.abortInflight(t1.turn.id)).toBe(0);
  expect(engine.inflight(999)).toBe(0);
});

test("A-1: inflight_drained fires once when the count reaches zero, through untrack or abort", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  const seen = events(engine);
  const u1 = engine.trackInflight(turn.id, () => {});
  const u2 = engine.trackInflight(turn.id, () => {});
  u1();
  expect(seen).toEqual([]);
  clock.advance(500);
  u2();
  u2();
  u1();
  expect(seen).toEqual([{ type: "inflight_drained", turnId: turn.id, at: clock.now() }]);

  clock.advance(500);
  // An abort that untracks itself, as a stream's cancel path does, still gives one event.
  const u3 = engine.trackInflight(turn.id, () => u3());
  engine.trackInflight(turn.id, () => {});
  expect(engine.abortInflight(turn.id)).toBe(2);
  u3();
  expect(seen).toEqual([
    { type: "inflight_drained", turnId: turn.id, at: clock.now() - 500 },
    { type: "inflight_drained", turnId: turn.id, at: clock.now() },
  ]);
});

test("abortInflight calls every abort when one throws, drains, and rethrows the first error", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  const seen = events(engine);
  let called = 0;
  engine.trackInflight(turn.id, () => {
    called++;
    throw new Error("first abort failed");
  });
  engine.trackInflight(turn.id, () => {
    called++;
    throw new Error("second abort failed");
  });
  engine.trackInflight(turn.id, () => called++);
  expect(() => engine.abortInflight(turn.id)).toThrow("first abort failed");
  expect(called).toBe(3);
  expect(engine.inflight(turn.id)).toBe(0);
  expect(seen).toEqual([{ type: "inflight_drained", turnId: turn.id, at: clock.now() }]);
});

test("A-4: a beforeAdmit that throws does not stop the next admit from calling it", () => {
  let calls = 0;
  const e = createTurnEngine({
    db,
    clock,
    rules: [singleHolderWalkUp],
    beforeAdmit: () => {
      calls++;
      if (calls === 1) throw new Error("hook failed");
    },
  });
  expect(() => e.admit(alice.id)).toThrow("hook failed");
  expect(e.current()).toBeNull();
  expect(e.admit(alice.id)).toMatchObject({ ok: true, started: true });
  expect(calls).toBe(2);
});

test("A-4: beforeAdmit runs first, outside the transaction, and its changes are seen", () => {
  let e!: TurnEngine;
  let inTx: boolean | undefined;
  e = createTurnEngine({
    db,
    clock,
    rules: [singleHolderWalkUp],
    beforeAdmit: () => {
      // Outside a transaction, afterCommit runs at once.
      let ran = false;
      db.afterCommit(() => (ran = true));
      inTx = !ran;
      const cur = e.current();
      if (cur?.holderUserId === alice.id) e.endTurn(cur.id, "released");
    },
  });
  e.admit(alice.id);
  expect(e.admit(bob.id)).toMatchObject({ ok: true, started: true, turn: { holderUserId: bob.id } });
  expect(inTx).toBe(false);
});

test("A-4: an admit made inside beforeAdmit does not call the hook again", () => {
  let calls = 0;
  let e!: TurnEngine;
  e = createTurnEngine({
    db,
    clock,
    rules: [singleHolderWalkUp],
    beforeAdmit: () => {
      calls++;
      if (calls === 1) e.admit(alice.id);
    },
  });
  expect(e.admit(bob.id)).toMatchObject({ ok: false, code: "machine_busy", reason: "held", holderUserId: alice.id });
  expect(calls).toBe(1);
  // The flag resets, so the next admit calls the hook again.
  e.admit(alice.id);
  expect(calls).toBe(2);
});

test("disabling the holder ends the turn with account_disabled", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  let aborted = 0;
  engine.trackInflight(turn.id, () => aborted++);
  const seen = events(engine);
  clock.advance(1000);
  disableUser(ctx, alice.id, { kind: "setup" });
  expect(row(turn.id)).toMatchObject({ ended_at: clock.now(), end_reason: "account_disabled" });
  expect(engine.current()).toBeNull();
  expect(aborted).toBe(1);
  expect(seen.map((e) => e.type)).toEqual(["turn_ended", "inflight_drained"]);
});

test("the disable hook follows ctx.turns when it is replaced", () => {
  const replaced = createTurnEngine({ db, clock, rules: [singleHolderWalkUp] });
  ctx.turns = replaced;
  const turn = admitted(replaced.admit(alice.id)).turn;
  let aborted = 0;
  replaced.trackInflight(turn.id, () => aborted++);
  disableUser(ctx, alice.id, { kind: "setup" });
  expect(row(turn.id).end_reason).toBe("account_disabled");
  expect(replaced.current()).toBeNull();
  expect(aborted).toBe(1);
});

test("a throwing turn_ended listener during a disable still aborts the replies", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  let aborted = 0;
  engine.trackInflight(turn.id, () => aborted++);
  engine.subscribe((e) => {
    if (e.type === "turn_ended") throw new Error("listener failed");
  });
  expect(() => disableUser(ctx, alice.id, { kind: "setup" })).toThrow("listener failed");
  expect(row(turn.id).end_reason).toBe("account_disabled");
  expect(aborted).toBe(1);
  expect(engine.inflight(turn.id)).toBe(0);
});

test("a turn_started listener that throws leaves the started turn in memory and in the database", () => {
  const off = engine.subscribe((e) => {
    if (e.type === "turn_started") throw new Error("listener failed");
  });
  expect(() => engine.admit(alice.id)).toThrow("listener failed");
  off();
  const open = db.all<{ id: number; holder_user_id: number }>("SELECT id, holder_user_id FROM turns WHERE ended_at IS NULL");
  expect(open).toEqual([{ id: open[0]!.id, holder_user_id: alice.id }]);
  expect(engine.current()).toMatchObject({ id: open[0]!.id, holderUserId: alice.id });
  expect(engine.release(alice.id)).toMatchObject({ id: open[0]!.id, endReason: "released" });
  expect(engine.admit(bob.id)).toMatchObject({ ok: true, started: true, turn: { holderUserId: bob.id } });
});

test("an admit inside a rolled-back transaction changes neither memory nor events", () => {
  const seen = events(engine);
  expect(() =>
    db.transaction(() => {
      engine.admit(alice.id);
      throw new Error("rolled back");
    }),
  ).toThrow("rolled back");
  expect(db.get<{ n: number }>("SELECT count(*) AS n FROM turns")!.n).toBe(0);
  expect(engine.current()).toBeNull();
  expect(seen).toEqual([]);

  // The repeat-admit path: last_request_at stays as it was in memory and in the row.
  const turn = admitted(engine.admit(alice.id)).turn;
  clock.advance(60_000);
  expect(() =>
    db.transaction(() => {
      engine.admit(alice.id);
      throw new Error("rolled back");
    }),
  ).toThrow("rolled back");
  expect(engine.current()!.lastRequestAt).toBe(turn.lastRequestAt);
  expect(row(turn.id).last_request_at).toBe(turn.lastRequestAt);
});

test("PA-21: disabling an account after it released its turn still aborts the reply in progress", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  let aborted = 0;
  engine.trackInflight(turn.id, () => aborted++);
  engine.release(alice.id);
  expect(aborted).toBe(0);
  disableUser(ctx, alice.id, { kind: "setup" });
  expect(aborted).toBe(1);
  expect(engine.inflight(turn.id)).toBe(0);
});

test("a rolled-back disable aborts nothing on a released turn", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  let aborted = 0;
  engine.trackInflight(turn.id, () => aborted++);
  engine.release(alice.id);
  ctx.hooks.userDisabled.push(() => {
    throw new Error("later hook failed");
  });
  expect(() => disableUser(ctx, alice.id, { kind: "setup" })).toThrow("later hook failed");
  expect(aborted).toBe(0);
  expect(engine.inflight(turn.id)).toBe(1);
});

test("disabling someone who is not the holder leaves the turn alone", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  disableUser(ctx, bob.id, { kind: "setup" });
  expect(engine.current()?.id).toBe(turn.id);
  expect(row(turn.id).ended_at).toBeNull();
});

test("a disable rolled back by a later hook leaves the turn, the memory, the events and the replies untouched", () => {
  const turn = admitted(engine.admit(alice.id)).turn;
  let aborted = 0;
  engine.trackInflight(turn.id, () => aborted++);
  const seen = events(engine);
  ctx.hooks.userDisabled.push(() => {
    throw new Error("later hook failed");
  });
  expect(() => disableUser(ctx, alice.id, { kind: "setup" })).toThrow("later hook failed");
  expect(row(turn.id)).toMatchObject({ ended_at: null, end_reason: null });
  expect(engine.current()).toEqual(turn);
  expect(engine.inflight(turn.id)).toBe(1);
  expect(aborted).toBe(0);
  expect(seen).toEqual([]);
  // The engine still matches the database: the holder keeps the turn and the next person is refused.
  expect(engine.admit(bob.id)).toMatchObject({ ok: false, holderUserId: alice.id });
});

test("PA-452: a turn that ends after the clock was set back does not end before its start", () => {
  const { turn } = admitted(engine.admit(alice.id));
  clock.jump(-3_600_000);
  expect(engine.release(alice.id)!.endedAt).toBe(turn.startedAt);
  expect(row(turn.id).ended_at).toBe(turn.startedAt);
});
