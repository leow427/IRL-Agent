import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { disableUser } from "../../src/identity/users";
import * as machine from "../../src/scheduler/machine";
import type { Deadlines } from "../../src/scheduler/machine";
import { chargedForOwner, extendBooking, getBooking } from "../../src/scheduler/bookings";
import { listQueue } from "../../src/scheduler/queue";
import { heldTime } from "../../src/stats/usage";
import { crashAndRestart, createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);
const DOWN = 7 * MIN;
const setup = { kind: "setup" } as const;

type Person = ReturnType<SharingTestContext["user"]>;

let t: SharingTestContext;
let a: Person;
let b: Person;
beforeEach(() => {
  t = createSharingTestContext();
  [a, b] = [t.user("Person A"), t.user("Person B")];
});
afterEach(() => t.cleanup());

/** Joins with a stream open, as a client does. */
const join = (x: SharingTestContext, who: Person) => {
  x.sharing.scheduler.joinQueue(who.user.id);
  x.sharing.scheduler.setStreaming(who.user.id, true);
};
const lastTurn = (x: SharingTestContext) =>
  x.ctx.db.get<{ holder_user_id: number; kind: string; ended_at: number | null; end_reason: string | null }>("SELECT * FROM turns ORDER BY id DESC LIMIT 1")!;

const PAUSABLE = ["limitAt", "quietReleaseAt", "cardAt", "offerExpiresAt", "noShowAt"] as const satisfies ReadonlyArray<keyof Deadlines>;
const WALL = ["turnHardEnd", "nextStartAt", "warningsAt"] as const satisfies ReadonlyArray<keyof Deadlines>;

type PausableKey = (typeof PAUSABLE)[number];

/**
 * Each row: the name, which is the phase before the restart up to the first space; how to build it; the phase after
 * the restart, when it differs; and the pausable deadlines the state has running, so no row compares nulls only.
 * Every row has all four items: bun passes `done` for a missing one.
 */
const states: Array<[string, () => void, string | null, PausableKey[]]> = [
  ["free", () => {}, null, []],
  ["walk_up alone", () => void t.engine.admit(a.user.id), null, ["quietReleaseAt"]],
  [
    "walk_up with a queue limit running",
    () => {
      t.engine.admit(a.user.id);
      join(t, b);
      // A booking later in the day, so the S-12 warnings and the hard end are listed.
      seedBooking(t, b.user.id, at(17), at(18));
    },
    null,
    ["limitAt", "quietReleaseAt"],
  ],
  ["offered", () => join(t, b), null, ["offerExpiresAt"]],
  ["reserved", () => void seedBooking(t, a.user.id, at(15), at(17)), null, ["noShowAt"]],
  [
    "booked",
    () => {
      seedBooking(t, a.user.id, at(15), at(17));
      t.engine.admit(a.user.id);
    },
    null,
    ["quietReleaseAt", "cardAt"],
  ],
  [
    "booked with still-here",
    () => {
      seedBooking(t, a.user.id, at(15), at(17));
      t.engine.admit(a.user.id);
      t.clock.advance(26 * MIN);
      t.sharing.scheduler.stillHere(a.user.id);
    },
    null,
    ["quietReleaseAt"],
  ],
  [
    "handover",
    () => {
      t.engine.admit(a.user.id);
      t.startReply(t.engine.current()!.id);
      t.engine.release(a.user.id);
    },
    // In-flight replies end with the process, so the handover is over.
    "free",
    [],
  ],
  [
    "maintenance block",
    () => {
      t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id) VALUES (?, ?, ?, ?)", at(15), at(16), at(15), a.user.id);
      t.sharing.scheduler.reconcile({ changed: true });
    },
    null,
    [],
  ],
  ["maintenance switch", () => t.sharing.scheduler.setMaintenanceMode(true, setup), null, []],
];

test.each(states)("restart in %s restores the phase and extends paused timers by the downtime", (name, build, phaseAfter, running) => {
  build();
  // Shorter than the claim window and the handover grace, so the state still holds at the crash.
  t.clock.advance(30_000);
  const phase = t.sharing.scheduler.phase();
  expect(phase).toBe(name.split(" ")[0] as never);
  const before = t.sharing.scheduler.deadlines();
  for (const k of running) expect([k, before[k]]).toEqual([k, expect.any(Number)]);
  const bookings = t.sharing.scheduler.view().bookings;
  const t2 = crashAndRestart(t, DOWN);
  const after = t2.sharing.scheduler.deadlines();
  expect(t2.sharing.scheduler.phase()).toBe((phaseAfter ?? phase) as never);
  for (const k of PAUSABLE) expect([k, after[k]]).toEqual([k, before[k] === null ? null : before[k]! + DOWN]);
  for (const k of WALL) expect([k, after[k]]).toEqual([k, before[k]]);
  expect(after.handoverUntil).toBeNull();
  expect(t2.sharing.scheduler.view().bookings).toEqual(bookings);
});

test("the matrix states have their timers running before the restart", () => {
  // Guards the matrix above against states that compare nulls only.
  seedBooking(t, a.user.id, at(15), at(17));
  t.clock.advance(MIN);
  expect(t.sharing.scheduler.deadlines().noShowAt).toBe(at(15, 5));
  t.engine.admit(a.user.id);
  expect(t.sharing.scheduler.deadlines()).toMatchObject({ quietReleaseAt: at(15, 31), cardAt: at(15, 26), turnHardEnd: at(17) });
});

test("after a long downtime an open booked turn ends at its booking's end, which completes at its end", () => {
  const booking = seedBooking(t, a.user.id, at(15), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 3 * DAY);
  // S-16: nothing is booked next and nobody waits, so A keeps the machine as a walk-up turn.
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "completed", end_reason: "booking_ended_continued", ended_at: at(17) });
  // Held from 15:00 to the last heartbeat at 15:10; the rest of the booking fell in the outage.
  expect(chargedForOwner(t2.ctx, a.user.id, ["2026-12-01"]).get("2026-12-01")).toBe(10 * MIN);
});

test("after a downtime past a reserved booking's end it is lost to the outage (PA-433)", () => {
  const booking = seedBooking(t, a.user.id, at(15), at(17));
  t.clock.advance(2 * MIN);
  const t2 = crashAndRestart(t, 3 * HOUR);
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(15) });
  expect(t2.sharing.scheduler.phase()).toBe("free");
});

test("restart with the maintenance switch on: an unstarted booking is cancelled, never a no-show (OQ-2)", () => {
  t.sharing.scheduler.setMaintenanceMode(true, setup);
  const booking = seedBooking(t, a.user.id, at(15, 30), at(16, 30));
  const t2 = crashAndRestart(t, 45 * MIN);
  expect(t2.sharing.scheduler.phase()).toBe("maintenance");
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(15, 30) });
  expect(t2.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "maintenance" });
});

test("recorded end clamped: a booked turn the switch ends after a long downtime cancels its booking with the end clamped to the booking's end", () => {
  const booking = seedBooking(t, a.user.id, at(15), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  // A crash after the switch's row committed and before the pass that ends the turn.
  t.ctx.db.run("UPDATE scheduler_state SET maintenance_mode = 1, maintenance_changed_at = ? WHERE id = 1", t.clock.now());
  const t2 = crashAndRestart(t, 3 * HOUR);
  expect(lastTurn(t2)).toMatchObject({ end_reason: "maintenance", ended_at: t2.clock.now() });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(17) });
});

test("after a downtime past both of an owner's back-to-back bookings the open turn ends with the first, and the second is lost to the outage", () => {
  const first = seedBooking(t, a.user.id, at(15), at(16));
  const second = seedBooking(t, a.user.id, at(16), at(17));
  t.engine.admit(a.user.id);
  join(t, b);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 3 * HOUR);
  // B waits, so the machine passes to B: the expired second booking is not chained into a turn for A.
  expect(getBooking(t2.ctx.db, first.id)).toMatchObject({ state: "completed", end_reason: "booking_ended", ended_at: at(16) });
  expect(getBooking(t2.ctx.db, second.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
  expect(t2.engine.current()).toBeNull();
  expect(t2.sharing.scheduler.phase()).toBe("offered");
  expect(listQueue(t2.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: t2.clock.now() }]);
});

/** A restart after `downMs` with no heartbeat, as from a Phase 1 database: the downtime is no recorded outage (Phase 5 run, F-3). */
const restartWithoutHeartbeat = (x: SharingTestContext, downMs: number) => {
  x.ctx.db.run("UPDATE scheduler_state SET heartbeat_at = NULL");
  return x.restart({ downMs });
};

test("F-3: a booked turn quiet before its booking's end, found after 18 days, ends and releases the booking when the quiet ran out", () => {
  const booking = seedBooking(t, a.user.id, at(16), at(18));
  t.clock.advance(HOUR);
  t.engine.admit(a.user.id);
  t.clock.advance(5 * MIN);
  t.engine.admit(a.user.id);
  const t2 = restartWithoutHeartbeat(t, 18 * DAY);
  expect(lastTurn(t2)).toMatchObject({ end_reason: "booked_quiet", ended_at: at(16, 35) });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "released", end_reason: "booked_quiet", ended_at: at(16, 35) });
  expect(heldTime(t2.ctx, at(16), t2.clock.now())).toEqual(new Map([[a.user.id, 35 * MIN]]));
});

test("F-3: a walk-up turn quiet before another person's booking started during the downtime ends when the quiet ran out", () => {
  seedBooking(t, b.user.id, at(15, 30), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(4 * MIN);
  t.engine.admit(a.user.id);
  const t2 = restartWithoutHeartbeat(t, HOUR);
  expect(lastTurn(t2)).toMatchObject({ holder_user_id: a.user.id, end_reason: "walk_up_quiet", ended_at: at(15, 14) });
  expect(heldTime(t2.ctx, at(15), t2.clock.now())).toEqual(new Map([[a.user.id, 14 * MIN]]));
});

test("F-3: a walk-up turn quiet before a block started during the downtime ends when the quiet ran out", () => {
  t.ctx.db.run("INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id) VALUES (?, ?, ?, ?)", at(15, 30), at(17), at(15), a.user.id);
  t.engine.admit(a.user.id);
  t.clock.advance(4 * MIN);
  t.engine.admit(a.user.id);
  const t2 = restartWithoutHeartbeat(t, HOUR);
  expect(lastTurn(t2)).toMatchObject({ holder_user_id: a.user.id, end_reason: "walk_up_quiet", ended_at: at(15, 14) });
  expect(heldTime(t2.ctx, at(15), t2.clock.now())).toEqual(new Map([[a.user.id, 14 * MIN]]));
});

test("F-3: a booked turn active to 17:55 of a booking to 18:00, found after 18 days, ends at the booking's end", () => {
  const booking = seedBooking(t, a.user.id, at(16), at(18));
  t.clock.advance(HOUR);
  t.engine.admit(a.user.id);
  // A request every 5 minutes up to 17:55, so the booking ends before the quiet time runs out.
  for (let i = 0; i < 23; i++) {
    t.clock.advance(5 * MIN);
    t.engine.admit(a.user.id);
  }
  const t2 = restartWithoutHeartbeat(t, 18 * DAY);
  const booked = t2.ctx.db.get<{ end_reason: string; ended_at: number }>("SELECT end_reason, ended_at FROM turns WHERE kind = 'booked'")!;
  expect(booked).toEqual({ end_reason: "booking_ended_continued", ended_at: at(18) });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "completed", ended_at: at(18) });
  // The walk-up continuation starts at the restart.
  expect(lastTurn(t2)).toMatchObject({ kind: "walk_up", ended_at: null });
  expect(t2.engine.current()?.startedAt).toBe(t2.clock.now());
  expect(heldTime(t2.ctx, at(16), t2.clock.now())).toEqual(new Map([[a.user.id, 2 * HOUR]]));
});

test("F-3: a walk-up turn found after another person's booking started during the downtime ends at the booking's start", () => {
  seedBooking(t, b.user.id, at(15, 5), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(MIN);
  t.engine.admit(a.user.id);
  // Quiet from 15:01, so the 10 minute quiet time would run out at 15:11, after the start at 15:05.
  const t2 = restartWithoutHeartbeat(t, HOUR);
  expect(lastTurn(t2)).toMatchObject({ holder_user_id: a.user.id, end_reason: "booking_starting", ended_at: at(15, 5) });
  expect(heldTime(t2.ctx, at(15), t2.clock.now())).toEqual(new Map([[a.user.id, 5 * MIN]]));
});

test("PA-47: after a downtime past another person's booking a walk-up holder keeps the turn, and the booking is lost to the outage at once", () => {
  const booking = seedBooking(t, b.user.id, at(15, 30), at(16));
  t.engine.admit(a.user.id);
  t.clock.advance(5 * MIN);
  const t2 = crashAndRestart(t, 2 * HOUR);
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
  expect(getBooking(t2.ctx.db, booking.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(15, 30) });
});

test("PA-47: the owner's own back-to-back booking that passed during downtime is lost to the outage at once while the owner keeps the machine", () => {
  const first = seedBooking(t, a.user.id, at(15), at(16));
  const second = seedBooking(t, a.user.id, at(16), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 3 * HOUR);
  // S-16: nobody waits, so A keeps the machine as a walk-up turn.
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
  expect(getBooking(t2.ctx.db, first.id)).toMatchObject({ state: "completed", ended_at: at(16) });
  expect(getBooking(t2.ctx.db, second.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
  expect(() => extendBooking(t2.ctx, a.user.id, second.id, at(17, 30))).toThrow(expect.objectContaining({ code: "booking_refused", details: { reason: "not_extendable" } }));
});

test("PA-47: a passed booking of the owner is lost to the outage at once while the owner's later booking runs as the booked turn", () => {
  seedBooking(t, a.user.id, at(15), at(16));
  const skipped = seedBooking(t, a.user.id, at(16), at(17));
  const later = seedBooking(t, a.user.id, at(17), at(19));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 2 * HOUR + 20 * MIN);
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(getBooking(t2.ctx.db, later.id)?.state).toBe("active");
  expect(getBooking(t2.ctx.db, skipped.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
});

test("PA-33: the owner's own back-to-back booking still running after downtime chains, although someone waits", () => {
  const c = t.user("Person C");
  seedBooking(t, a.user.id, at(15), at(16));
  const second = seedBooking(t, a.user.id, at(16), at(17));
  t.engine.admit(a.user.id);
  join(t, c);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, HOUR + 20 * MIN);
  expect(t2.ctx.db.all<{ end_reason: string | null }>("SELECT end_reason FROM turns ORDER BY id")).toEqual([{ end_reason: "booking_chained" }, { end_reason: null }]);
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(getBooking(t2.ctx.db, second.id)).toMatchObject({ state: "active" });
});

test("PA-33: another owner's booking that started after the booking's end and passed during downtime is not booked next", () => {
  const own = seedBooking(t, a.user.id, at(15), at(16));
  const other = seedBooking(t, b.user.id, at(16, 30), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 2 * HOUR + 20 * MIN);
  expect(t2.ctx.db.get<{ end_reason: string }>("SELECT end_reason FROM turns ORDER BY id LIMIT 1")?.end_reason).toBe("booking_ended_continued");
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
  expect(getBooking(t2.ctx.db, own.id)).toMatchObject({ state: "completed", ended_at: at(16) });
  expect(getBooking(t2.ctx.db, other.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16, 30) });
});

test("a restart exactly at the end of the owner's skipped back-to-back booking does not chain it and closes it at once", () => {
  seedBooking(t, a.user.id, at(15), at(16));
  const second = seedBooking(t, a.user.id, at(16), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, at(17) - at(15, 10));
  expect(t2.clock.now()).toBe(at(17));
  expect(t2.ctx.db.get<{ end_reason: string }>("SELECT end_reason FROM turns ORDER BY id LIMIT 1")?.end_reason).toBe("booking_ended_continued");
  expect(getBooking(t2.ctx.db, second.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
});

test("PA-33: another owner's booking already running when a booked turn's end is reached after downtime ends the turn as booking_ended", () => {
  const first = seedBooking(t, a.user.id, at(15), at(16));
  const skipped = seedBooking(t, a.user.id, at(16), at(17));
  const other = seedBooking(t, b.user.id, at(17), at(19));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 2 * HOUR + 20 * MIN);
  expect(t2.ctx.db.all<{ end_reason: string }>("SELECT end_reason FROM turns ORDER BY id")).toEqual([{ end_reason: "booking_ended" }]);
  expect(getBooking(t2.ctx.db, first.id)).toMatchObject({ state: "completed", end_reason: "booking_ended", ended_at: at(16) });
  expect(getBooking(t2.ctx.db, skipped.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
  expect(getBooking(t2.ctx.db, other.id)?.state).toBe("scheduled");
  expect(t2.sharing.scheduler.phase()).toBe("reserved");
});

test("PA-33: another owner's back-to-back booking that passed entirely during downtime ends the turn and is lost to the outage", () => {
  const own = seedBooking(t, a.user.id, at(15), at(16));
  const other = seedBooking(t, b.user.id, at(16), at(17));
  t.engine.admit(a.user.id);
  t.clock.advance(10 * MIN);
  const t2 = crashAndRestart(t, 3 * HOUR);
  expect(lastTurn(t2)).toMatchObject({ holder_user_id: a.user.id, end_reason: "booking_ended" });
  expect(getBooking(t2.ctx.db, own.id)).toMatchObject({ state: "completed", ended_at: at(16) });
  expect(getBooking(t2.ctx.db, other.id)).toMatchObject({ state: "cancelled", end_reason: "outage", ended_at: at(16) });
  expect(t2.engine.current()).toBeNull();
  expect(t2.sharing.scheduler.phase()).toBe("free");
});

// A reply in flight keeps the quiet clock stopped (PA-24); the heartbeat records it, so a crash during a reply counts
// the reply's time as activity rather than quiet time.
test("a clean stop during a reply keeps the reply time: the quiet lapse runs from the stop", () => {
  t.engine.admit(a.user.id);
  t.startReply(t.engine.current()!.id);
  t.clock.advance(11 * MIN);
  const t2 = t.restart({ graceful: true, downMs: MIN });
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
  expect(t2.sharing.scheduler.deadlines().quietReleaseAt).toBe(t2.clock.now() + 10 * MIN);
});

test("restart in walk_up with a reply streaming: the quiet lapse runs from the crash, extended by the downtime", () => {
  t.engine.admit(a.user.id);
  // The reply to the turn's first request, 11 minutes long when the service crashes.
  t.startReply(t.engine.current()!.id);
  t.clock.advance(11 * MIN);
  const t2 = crashAndRestart(t, MIN);
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
  expect(t2.sharing.scheduler.deadlines().quietReleaseAt).toBe(t2.clock.now() + 10 * MIN);
});

test("restart in booked with a reply streaming for 31 minutes: the booking is not released", () => {
  const booking = seedBooking(t, a.user.id, at(15), at(17));
  t.engine.admit(a.user.id);
  t.startReply(t.engine.current()!.id);
  t.clock.advance(31 * MIN);
  const t2 = crashAndRestart(t, MIN);
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(getBooking(t2.ctx.db, booking.id)?.state).toBe("active");
  expect(t2.sharing.scheduler.deadlines().quietReleaseAt).toBe(t2.clock.now() + 30 * MIN);
});

test("the heartbeat's record of a reply in flight moves no quiet timer while the service runs", () => {
  const bg = createSharingTestContext({ background: true });
  try {
    const p = bg.user("Person A");
    bg.engine.admit(p.user.id);
    const turn = bg.engine.current()!;
    const finish = bg.startReply(turn.id);
    bg.clock.advance(25 * MIN);
    // Written at the last heartbeat.
    expect(bg.ctx.db.get<{ at: number }>("SELECT last_reply_end_at AS at FROM turns WHERE id = ?", turn.id)?.at).toBe(bg.clock.now());
    expect(bg.sharing.scheduler.deadlines().quietReleaseAt).toBeNull();
    expect(bg.engine.current()?.id).toBe(turn.id);
    bg.clock.advance(2_500);
    finish();
    const end = bg.clock.now();
    expect(bg.sharing.scheduler.deadlines().quietReleaseAt).toBe(end + 10 * MIN);
    bg.clock.advance(10 * MIN - 1);
    expect(bg.engine.current()?.id).toBe(turn.id);
    bg.clock.advance(1);
    expect(bg.ctx.db.get<{ ended_at: number; end_reason: string }>("SELECT ended_at, end_reason FROM turns WHERE id = ?", turn.id)).toEqual({
      ended_at: end + 10 * MIN,
      end_reason: "walk_up_quiet",
    });
  } finally {
    bg.cleanup();
  }
});

/** Holds off every pass, so a booking can still be scheduled after its end when it is cancelled. */
function withPassHeld(fn: () => void) {
  const spy = spyOn(machine, "nextAction").mockImplementation(() => null);
  try {
    fn();
  } finally {
    spy.mockRestore();
  }
}

test.each([["owner"], ["admin"]] as const)("recorded end clamped: a cancellation by the %s after the booking's end records its end", (kind) => {
  const booking = seedBooking(t, a.user.id, at(15, 30), at(16));
  withPassHeld(() => {
    t.clock.advance(HOUR + 30 * MIN);
    const by = kind === "owner" ? { kind, userId: a.user.id } : { kind, userId: b.user.id };
    expect(t.sharing.scheduler.cancelBooking(booking.id, by)).toMatchObject({ state: "cancelled", ended_at: at(16) });
  });
});

test("recorded end clamped: disabling an account after its booking's end records the booking's end", () => {
  const booking = seedBooking(t, a.user.id, at(15, 30), at(16));
  withPassHeld(() => {
    t.clock.advance(HOUR + 30 * MIN);
    disableUser(t.ctx, a.user.id, setup);
  });
  expect(getBooking(t.ctx.db, booking.id)).toMatchObject({ state: "cancelled", end_reason: "account_disabled", ended_at: at(16) });
});
