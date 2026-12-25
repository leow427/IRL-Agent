import { afterEach, beforeEach, expect, test } from "bun:test";
import { disableUser } from "../../src/identity/users";
import { chargedForOwner, extendBooking, getBooking, type BookingRow } from "../../src/scheduler/bookings";
import { listQueue } from "../../src/scheduler/queue";
import { heldTime } from "../../src/stats/usage";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (h: number, m = 0, s = 0) => Date.UTC(2026, 11, 1, h, m, s);
const iso = (ms: number) => new Date(ms).toISOString();

type Person = ReturnType<SharingTestContext["user"]>;

let t: SharingTestContext;
let a: Person;
let b: Person;
let c: Person;
let b1: BookingRow;
beforeEach(() => {
  t = createSharingTestContext();
  [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  b1 = seedBooking(t, a.user.id, at(16), at(18));
});
afterEach(() => t.cleanup());

const goTo = (ms: number) => t.clock.advance(ms - t.clock.now());
const lastTurn = () =>
  t.ctx.db.get<{ id: number; holder_user_id: number; kind: string; end_reason: string | null; started_at: number }>("SELECT * FROM turns ORDER BY id DESC LIMIT 1")!;
const endReasons = () => t.ctx.db.all<{ end_reason: string | null }>("SELECT end_reason FROM turns ORDER BY id").map((r) => r.end_reason);
const cards = (who: Person) => t.events(who.user.id).filter((e) => e.type === "card");

/** Advances to `until`, with a request from the person at least every 9 minutes. */
function keepActive(who: Person, until: number) {
  while (t.clock.now() < until) {
    t.clock.advance(Math.min(9 * MIN, until - t.clock.now()));
    t.engine.admit(who.user.id);
  }
}

function admitTurn(who: Person) {
  const r = t.engine.admit(who.user.id);
  if (!r.ok) throw new Error(`not admitted: ${r.reason}`);
  return r.turn;
}

/** Joins with a stream open, so only the claim window and turn limits apply. */
function join(who: Person) {
  t.sharing.scheduler.joinQueue(who.user.id);
  t.sharing.scheduler.setStreaming(who.user.id, true);
}

test("S-14: the owner's first prompt in the reserved window starts the booking", () => {
  t.clock.advance(HOUR);
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect(t.events(a.user.id)).toContainEqual({ type: "booking_ready", booking_id: b1.id, no_show_at: iso(at(16, 5)) });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "booked" } });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "active", started_at: at(16, 0) });
  expect(t.events(a.user.id).at(-1)).toMatchObject({ type: "turn_started", kind: "booked", booking_id: b1.id });
});

test("S-04: a booking not started within exactly 5 minutes is released", () => {
  t.clock.advance(HOUR + 5 * MIN - 1);
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  t.clock.advance(1);
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "no_show", ended_at: at(16, 5), end_reason: "no_show" });
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("4.7: an owner 7 minutes late finds the booking released and can walk up or queue", () => {
  goTo(at(16, 7));
  expect(getBooking(t.ctx.db, b1.id)!.state).toBe("no_show");
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "walk_up" } });
  t.engine.release(a.user.id);
  // With B holding instead, A is refused and can queue.
  admitTurn(b);
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "held" });
  expect(t.sharing.scheduler.joinQueue(a.user.id)).toEqual({ position: 1, offered: false });
});

test("S-03: nobody else can use the machine during a booked turn, whatever the queue", () => {
  goTo(at(16));
  admitTurn(a);
  join(b);
  join(c);
  for (let i = 0; i < 4; i++) {
    t.clock.advance(20 * MIN);
    admitTurn(a);
    expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "held", freeAt: at(18), freeAtMayMove: true, queuePosition: 1 });
    expect(t.engine.admit(c.user.id)).toMatchObject({ ok: false, reason: "held", queuePosition: 2 });
  }
  t.clock.advance(10 * MIN);
  expect(t.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(endReasons()).not.toContain("queue_turn_over");
  expect(t.events(b.user.id).some((e) => e.type === "offer")).toBe(false);
});

test("S-05: releasing a booked turn early frees the rest of the booking", () => {
  goTo(at(16));
  admitTurn(a);
  goTo(at(16, 20));
  admitTurn(a);
  goTo(at(16, 30));
  t.engine.release(a.user.id);
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "released", ended_at: at(16, 30), end_reason: "early_end" });
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, turn: { kind: "walk_up" } });
  expect(chargedForOwner(t.ctx, a.user.id, ["2026-12-01"]).get("2026-12-01")).toBe(30 * MIN);
});

test("S-09: a booked turn with no prompt for 30 minutes is released", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(30 * MIN - 1);
  expect(t.engine.current()?.kind).toBe("booked");
  t.clock.advance(1);
  expect(lastTurn().end_reason).toBe("booked_quiet");
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "released", ended_at: at(16, 30), end_reason: "booked_quiet" });
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("S-10: the still-there card is due at 25 quiet minutes", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(5 * MIN);
  admitTurn(a);
  const quietFrom = t.clock.now();
  expect(t.sharing.scheduler.deadlines().cardAt).toBe(quietFrom + 25 * MIN);
  t.clock.advance(25 * MIN - 1);
  expect(cards(a)).toEqual([]);
  t.clock.advance(1);
  expect(cards(a)).toEqual([{ type: "card", card: { type: "still_there", release_at: iso(quietFrom + 30 * MIN) } }]);
  // Sent once, however many passes follow.
  t.sharing.scheduler.reconcile();
  t.clock.advance(MIN);
  expect(cards(a)).toHaveLength(1);
});

test("S-09: still-here holds the booking until 60 quiet minutes, then it is released regardless", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(20 * MIN);
  expect(() => t.sharing.scheduler.stillHere(a.user.id)).toThrow(expect.objectContaining({ code: "invalid_state", details: { reason: "no_card" } }));
  t.clock.advance(6 * MIN);
  expect(() => t.sharing.scheduler.stillHere(b.user.id)).toThrow(expect.objectContaining({ code: "invalid_state", details: { reason: "no_card" } }));
  expect(t.sharing.scheduler.stillHere(a.user.id)).toEqual({ quietReleaseAt: at(17) });
  // Idempotent once set.
  t.clock.advance(MIN);
  expect(t.sharing.scheduler.stillHere(a.user.id)).toEqual({ quietReleaseAt: at(17) });
  expect(t.ctx.db.get<{ s: number }>("SELECT still_here_at AS s FROM turns WHERE id = ?", lastTurn().id)!.s).toBe(at(16, 26));
  goTo(at(17) - 1);
  expect(t.engine.current()?.kind).toBe("booked");
  t.clock.advance(1);
  expect(lastTurn().end_reason).toBe("booked_quiet_final");
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "released", end_reason: "booked_quiet_final" });
});

test("S-22: still-here after an outage holds the turn, and the release is dated when the paused timer ran out", () => {
  goTo(at(16));
  admitTurn(a);
  goTo(at(16, 10));
  admitTurn(a);
  t.sharing.heartbeat.beat();
  // Down from 16:10 to 16:50: the card is due at 25 quiet minutes, 17:15, and still-here holds to 60, 17:50.
  const t2 = t.restart({ downMs: 40 * MIN });
  t2.clock.advance(25 * MIN);
  expect(t2.sharing.scheduler.stillHere(a.user.id)).toEqual({ quietReleaseAt: at(17, 50) });
  t2.clock.advance(35 * MIN - 1);
  expect(t2.engine.current()?.kind).toBe("booked");
  t2.clock.advance(1);
  // Not 17:10, the last request plus 60 minutes in wall time, which is before the still-here at 17:15.
  expect(t2.ctx.db.get("SELECT ended_at, end_reason FROM turns")).toEqual({ ended_at: at(17, 50), end_reason: "booked_quiet_final" });
  expect(getBooking(t2.ctx.db, b1.id)).toMatchObject({ state: "released", ended_at: at(17, 50) });
  // 16:00 to 17:50 less the 40 minutes down.
  expect(heldTime(t2.ctx, at(16), t2.clock.now())).toEqual(new Map([[a.user.id, 70 * MIN]]));
});

test("S-09: any prompt resets the quiet timer and clears still-here", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(26 * MIN);
  t.sharing.scheduler.stillHere(a.user.id);
  goTo(at(16, 40));
  admitTurn(a);
  expect(t.sharing.scheduler.deadlines()).toMatchObject({ quietReleaseAt: at(17, 10), cardAt: at(17, 5) });
  goTo(at(17, 10) - 1);
  expect(t.engine.current()?.kind).toBe("booked");
  t.clock.advance(1);
  expect(lastTurn().end_reason).toBe("booked_quiet");
  // The second quiet period had its own card.
  expect(cards(a)).toHaveLength(2);
});

test("S-24: any model request keeps a booked turn active", () => {
  goTo(at(16));
  admitTurn(a);
  for (let i = 0; i < 4; i++) {
    t.clock.advance(29 * MIN);
    admitTurn(a);
  }
  expect(t.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(getBooking(t.ctx.db, b1.id)!.state).toBe("active");
});

test("S-12: a walk-up holder is warned 5 and 1 minutes before a booking and the turn ends at its start", () => {
  goTo(at(15, 30));
  admitTurn(b);
  keepActive(b, at(15, 55) - 1);
  expect(cards(b)).toEqual([]);
  t.clock.advance(1);
  expect(cards(b)).toEqual([{ type: "card", card: { type: "booking_warning", starts_at: iso(at(16)), minutes_before: 5, kind: "booking" } }]);
  keepActive(b, at(15, 59) - 1);
  expect(cards(b)).toHaveLength(1);
  t.clock.advance(1);
  expect(cards(b).at(-1)).toEqual({ type: "card", card: { type: "booking_warning", starts_at: iso(at(16)), minutes_before: 1, kind: "booking" } });
  keepActive(b, at(16) - 1);
  t.clock.advance(1);
  expect(lastTurn()).toMatchObject({ holder_user_id: b.user.id, end_reason: "booking_starting" });
  expect(cards(b)).toHaveLength(2);
});

test("S-12: a walk-up turn that starts inside the warning window gets the warning already due", () => {
  goTo(at(15, 57));
  admitTurn(b);
  expect(cards(b)).toEqual([{ type: "card", card: { type: "booking_warning", starts_at: iso(at(16)), minutes_before: 5, kind: "booking" } }]);
  t.clock.advance(2 * MIN);
  expect(cards(b)).toHaveLength(2);
});

test("4.7: a booking that starts while a walk-up reply streams lets it finish within 60 seconds, then the owner has the machine", () => {
  goTo(at(15, 30));
  const turn = admitTurn(b);
  keepActive(b, at(15, 59));
  t.startReply(turn.id);
  goTo(at(16));
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(30_000);
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "handover" });
  expect(t.events(a.user.id).some((e) => e.type === "booking_ready")).toBe(false);
  t.clock.advance(30_000);
  expect(t.abortedReplies()).toBe(1);
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect(t.events(a.user.id)).toContainEqual({ type: "booking_ready", booking_id: b1.id, no_show_at: iso(at(16, 5)) });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "booked" } });
});

test("S-16: a booking that ends with nothing next and nobody waiting continues as walk-up", () => {
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(18) - 1);
  t.clock.advance(1);
  expect(endReasons()).toEqual(["booking_ended_continued", null]);
  expect(lastTurn()).toMatchObject({ holder_user_id: a.user.id, kind: "walk_up", started_at: at(18) });
  expect(t.sharing.scheduler.phase()).toBe("walk_up");
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "completed", ended_at: at(18) });
});

test("4.3: a booking that ends with someone waiting hands over to the queue", () => {
  goTo(at(16));
  admitTurn(a);
  join(b);
  keepActive(a, at(18));
  expect(lastTurn()).toMatchObject({ holder_user_id: a.user.id, end_reason: "booking_ended" });
  expect(getBooking(t.ctx.db, b1.id)!.state).toBe("completed");
  expect(t.sharing.scheduler.phase()).toBe("offered");
  expect(t.events(b.user.id).at(-1)).toMatchObject({ type: "offer" });
});

test("4.3: a booking that ends into another booking hands over to its reserved window", () => {
  const next = seedBooking(t, c.user.id, at(18), at(19));
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(18));
  expect(lastTurn().end_reason).toBe("booking_ended");
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect(t.events(c.user.id)).toContainEqual({ type: "booking_ready", booking_id: next.id, no_show_at: iso(at(18, 5)) });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "reserved", freeAt: at(19), freeAtMayMove: true });
});

test("PA-32: a walk-up holder whose own booking starts keeps the machine as a booked turn", () => {
  goTo(at(15, 50));
  const turn = admitTurn(a);
  t.startReply(turn.id);
  keepActive(a, at(16));
  expect(endReasons()).toEqual(["booking_started_own", null]);
  expect(lastTurn()).toMatchObject({ holder_user_id: a.user.id, kind: "booked", started_at: at(16) });
  expect(t.sharing.scheduler.phase()).toBe("booked");
  expect(t.abortedReplies()).toBe(0);
  expect(cards(a)).toEqual([]);
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "active", started_at: at(16) });
});

test("PA-32: back-to-back bookings of one owner chain without handover", () => {
  const next = seedBooking(t, a.user.id, at(18), at(19));
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(17, 59));
  t.startReply(lastTurn().id);
  keepActive(a, at(18));
  expect(endReasons()).toEqual(["booking_chained", null]);
  expect(t.sharing.scheduler.phase()).toBe("booked");
  expect(t.abortedReplies()).toBe(0);
  expect(lastTurn()).toMatchObject({ kind: "booked", started_at: at(18) });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "completed", ended_at: at(18) });
  expect(getBooking(t.ctx.db, next.id)).toMatchObject({ state: "active", started_at: at(18) });
  expect(t.sharing.scheduler.deadlines().turnHardEnd).toBe(at(19));
});

test("4.7: a person's booking starts while their agent is paused: booking_ready arrives and the held request starts it", () => {
  goTo(at(15, 30));
  admitTurn(b);
  // A's agent was refused and holds its request in the client.
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "held", freeAt: at(16) });
  keepActive(b, at(16));
  expect(lastTurn()).toMatchObject({ holder_user_id: b.user.id, end_reason: "booking_starting" });
  expect(t.events(a.user.id).at(-1)).toEqual({ type: "booking_ready", booking_id: b1.id, no_show_at: iso(at(16, 5)) });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "booked" } });
});

test("PA-35: I'm here claims a queue offer", () => {
  admitTurn(c);
  join(b);
  t.engine.release(c.user.id);
  expect(t.sharing.scheduler.phase()).toBe("offered");
  expect(() => t.sharing.scheduler.imHere(a.user.id)).toThrow(expect.objectContaining({ code: "invalid_state", details: { reason: "not_reserved" } }));
  expect(t.sharing.scheduler.imHere(b.user.id)).toMatchObject({ holderUserId: b.user.id, kind: "walk_up" });
  expect(listQueue(t.ctx.db)).toEqual([]);
});

test("I'm here starts the reserved booking and is refused during a handover", () => {
  goTo(at(15, 50));
  const turn = admitTurn(b);
  keepActive(b, at(15, 59));
  t.startReply(turn.id);
  goTo(at(16));
  expect(() => t.sharing.scheduler.imHere(a.user.id)).toThrow(expect.objectContaining({ code: "invalid_state", details: { reason: "handover" } }));
  t.clock.advance(MIN);
  expect(() => t.sharing.scheduler.imHere(b.user.id)).toThrow(expect.objectContaining({ details: { reason: "not_reserved" } }));
  expect(t.sharing.scheduler.imHere(a.user.id)).toMatchObject({ holderUserId: a.user.id, kind: "booked", startedAt: at(16, 1) });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "active", started_at: at(16, 1) });
});

test("a booking start and a walk-up request in the same instant: the booking wins", () => {
  t.clock.jump(HOUR);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "reserved", freeAt: at(18), freeAtMayMove: true, holderUserId: null });
  expect(t.engine.current()).toBeNull();
});

test("an extension during a booked turn moves the turn's end", () => {
  goTo(at(16));
  admitTurn(a);
  extendBooking(t.ctx, a.user.id, b1.id, at(18, 30));
  expect(t.sharing.scheduler.deadlines().turnHardEnd).toBe(at(18, 30));
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "held", freeAt: at(18, 30) });
  keepActive(a, at(18, 30) - 1);
  expect(t.engine.current()?.kind).toBe("booked");
  t.clock.advance(1);
  expect(endReasons()[0]).toBe("booking_ended_continued");
});

test("restart: reserved, booked and still-here states survive a restart", () => {
  // In reserved: the no-show window is extended by the downtime.
  goTo(at(16, 2));
  t.sharing.heartbeat.beat();
  let t2 = t.restart({ downMs: 10 * MIN });
  expect(t2.sharing.scheduler.phase()).toBe("reserved");
  expect(t2.sharing.scheduler.deadlines().noShowAt).toBe(at(16, 15));
  expect(t2.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "booked" } });

  // Booked with still-here set: the 60-minute hold is kept, extended by the downtime.
  t2.clock.advance(26 * MIN);
  t2.sharing.scheduler.stillHere(a.user.id);
  t2.sharing.heartbeat.beat();
  t2 = t2.restart({ downMs: 5 * MIN });
  expect(t2.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(t2.sharing.scheduler.deadlines().quietReleaseAt).toBe(at(16, 12) + 60 * MIN + 5 * MIN);

  // The booking's end does not move.
  t2.engine.admit(a.user.id);
  t2.sharing.heartbeat.beat();
  t2 = t2.restart({ downMs: 5 * MIN });
  expect(t2.sharing.scheduler.deadlines().turnHardEnd).toBe(at(18));
});

test("5.7: disabling an account cancels its bookings and removes it from the queue", () => {
  const later = seedBooking(t, a.user.id, at(20), at(21));
  goTo(at(16));
  const turn = admitTurn(a);
  t.startReply(turn.id);
  join(b);
  disableUser(t.ctx, a.user.id, { kind: "setup" });
  expect(t.abortedReplies()).toBe(1);
  for (const id of [b1.id, later.id]) {
    expect(getBooking(t.ctx.db, id)).toMatchObject({ state: "cancelled", ended_at: at(16), end_reason: "account_disabled" });
  }
  expect(lastTurn().end_reason).toBe("account_disabled");
  expect(t.sharing.scheduler.phase()).toBe("offered");
  expect(t.events(b.user.id).at(-1)).toMatchObject({ type: "offer" });
});

test("5.7: disabling a queued person removes their entry after the commit", () => {
  admitTurn(a);
  join(b);
  join(c);
  t.engine.release(a.user.id);
  expect(listQueue(t.ctx.db)[0]).toMatchObject({ user_id: b.user.id });
  expect(t.sharing.scheduler.phase()).toBe("offered");
  // A failing later hook rolls the whole disable back, the queue entry included.
  t.ctx.hooks.userDisabled.push(() => {
    throw new Error("hook failed");
  });
  expect(() => disableUser(t.ctx, b.user.id, { kind: "setup" })).toThrow("hook failed");
  // The reconcile waits for the commit, so the rolled-back disable offers nothing.
  expect(t.events(c.user.id).some((e) => e.type === "offer")).toBe(false);
  expect(listQueue(t.ctx.db).map((e) => e.user_id)).toEqual([b.user.id, c.user.id]);
  t.ctx.hooks.userDisabled.pop();
  disableUser(t.ctx, b.user.id, { kind: "setup" });
  expect(listQueue(t.ctx.db).map((e) => e.user_id)).toEqual([c.user.id]);
  // The reconcile after the commit offers the machine to the next person.
  expect(t.events(c.user.id).at(-1)).toMatchObject({ type: "offer" });
});

test("I'm still here is accepted during a model outage while the card shows", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(26 * MIN);
  t.sharing.ledger.open("model", t.clock.now());
  t.sharing.scheduler.reconcile({ changed: true });
  expect(t.sharing.scheduler.deadlines().cardAt).toBeNull();
  expect(t.sharing.scheduler.stillHere(a.user.id)).toEqual({ quietReleaseAt: null });
  t.clock.advance(MIN);
  t.sharing.ledger.close("model", t.clock.now());
  t.sharing.scheduler.reconcile({ changed: true });
  // The hold runs from the quiet start, extended by the outage, and the card shown before it is not sent again.
  expect(t.sharing.scheduler.deadlines().quietReleaseAt).toBe(at(17, 1));
  expect(cards(a)).toHaveLength(1);
});

test("a reply from the previous turn keeps a continued walk-up turn's quiet clock from running", () => {
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(17, 59));
  const finish = t.startReply(lastTurn().id);
  goTo(at(18));
  expect(lastTurn()).toMatchObject({ kind: "walk_up", started_at: at(18) });
  expect(t.sharing.scheduler.view().turn!.inflight).toBe(1);
  // Past the 10 quiet minutes of the walk-up turn, the reply still streams.
  t.clock.advance(15 * MIN);
  expect(t.engine.current()?.kind).toBe("walk_up");
  finish();
  // The quiet clock restarts when the predecessor's reply ends.
  expect(t.sharing.scheduler.deadlines().quietReleaseAt).toBe(at(18, 25));
  t.clock.advance(10 * MIN);
  expect(lastTurn().end_reason).toBe("walk_up_quiet");
});

test("a predecessor's reply still running when the continued turn ends is covered by the handover", () => {
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(17, 59));
  t.startReply(lastTurn().id);
  goTo(at(18));
  t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(60_000);
  expect(t.abortedReplies()).toBe(1);
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("a handover ends when the predecessor's carried reply finishes", () => {
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(17, 59));
  const finish = t.startReply(lastTurn().id);
  goTo(at(18));
  t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(10_000);
  finish();
  expect(t.sharing.scheduler.phase()).toBe("free");
  expect(t.abortedReplies()).toBe(0);
});

test("I'm still here is accepted after the card was sent when a model outage opens backdated", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(25 * MIN + 1000);
  expect(cards(a)).toHaveLength(1);
  // PA-23: the outage starts at the first failed probe, before the card's time in active quiet time.
  t.sharing.ledger.open("model", t.clock.now() - 3000);
  t.sharing.scheduler.reconcile({ changed: true });
  expect(t.sharing.scheduler.stillHere(a.user.id)).toEqual({ quietReleaseAt: null });
});

test("an admin cancellation of an active booking ends the turn with the grace and notifies the owner", () => {
  goTo(at(16));
  const turn = admitTurn(a);
  t.startReply(turn.id);
  t.clock.advance(20 * MIN);
  expect(t.sharing.scheduler.cancelBooking(b1.id, { kind: "admin", userId: c.user.id })).toMatchObject({
    state: "cancelled",
    ended_at: at(16, 20),
    end_reason: "admin",
    cancelled_by_user_id: c.user.id,
  });
  expect(lastTurn().end_reason).toBe("booking_cancelled");
  expect(t.sharing.scheduler.phase()).toBe("handover");
  expect(t.events(a.user.id)).toContainEqual({ type: "booking_cancelled", booking_id: b1.id, by: "admin" });
  t.clock.advance(60_000);
  expect(t.abortedReplies()).toBe(1);
  expect(chargedForOwner(t.ctx, a.user.id, ["2026-12-01"]).get("2026-12-01")).toBe(20 * MIN);
});

test("an admin's cancellation of a scheduled booking notifies the owner and ended bookings are not cancellable", () => {
  expect(t.sharing.scheduler.cancelBooking(b1.id, { kind: "admin", userId: c.user.id })).toMatchObject({ state: "cancelled", end_reason: "admin" });
  expect(t.events(a.user.id)).toContainEqual({ type: "booking_cancelled", booking_id: b1.id, by: "admin" });
  expect(() => t.sharing.scheduler.cancelBooking(b1.id, { kind: "admin", userId: c.user.id })).toThrow(
    expect.objectContaining({ code: "invalid_state", details: { reason: "not_cancellable" } }),
  );
  const other = seedBooking(t, b.user.id, at(19), at(20));
  expect(() => t.sharing.scheduler.cancelBooking(other.id, { kind: "owner", userId: a.user.id })).toThrow(expect.objectContaining({ code: "not_found" }));
});

/** From its nth reading on, the clock shows a millisecond more, as a real one can inside one call. Returns the reset. */
function stepClockAfter(reads: number) {
  const now = t.clock.now.bind(t.clock);
  let n = 0;
  t.clock.now = () => now() + (n++ < reads ? 0 : 1);
  return () => {
    t.clock.now = now;
    return n;
  };
}
/** Runs `fn` on a new context for each reading of the clock inside its stepped call. */
function forEachStep(fn: (reads: number) => number) {
  for (let reads = 0; ; reads++) {
    t.cleanup();
    t = createSharingTestContext();
    [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
    if (fn(reads) <= reads) return;
  }
}

test("S-16 and PA-32: a turn that goes on ends and starts in one write, so a failure leaves the holder the turn and its reply", () => {
  for (const kind of ["booked", "walk_up"] as const) {
    t.cleanup();
    t = createSharingTestContext();
    a = t.user("Person A");
    seedBooking(t, a.user.id, at(16), at(17));
    // At 16:00 the own booking starts, at 17:00 it ends with nothing next.
    const boundary = kind === "walk_up" ? at(16) : at(17);
    goTo(kind === "walk_up" ? at(15, 55) : at(16));
    admitTurn(a);
    keepActive(a, boundary - MIN);
    const turn = lastTurn();
    const finish = t.startReply(turn.id);
    t.ctx.db.exec("CREATE TRIGGER broken BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    goTo(boundary + 1000);
    expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: null });
    expect(t.events(a.user.id).filter((e) => e.type === "turn_ended")).toEqual([]);
    t.ctx.db.exec("DROP TRIGGER broken");
    t.sharing.scheduler.reconcile();
    expect(endReasons()).toEqual([kind === "walk_up" ? "booking_started_own" : "booking_ended_continued", null]);
    expect(lastTurn().kind).toBe(kind === "walk_up" ? "booked" : "walk_up");
    // The next turn counts the reply as its own.
    expect(t.sharing.scheduler.view().turn!.inflight).toBe(1);
    finish();
  }
});

test("S-16: a block that starts just as a booking ends stops the reply with the grace, at whatever moment the clock moves", () => {
  forEachStep((reads) => {
    seedBooking(t, a.user.id, at(16), at(17));
    goTo(at(16));
    admitTurn(a);
    keepActive(a, at(16, 59));
    t.startReply(lastTurn().id);
    // Written directly, because a block starts on a whole minute and here it starts a millisecond after the end.
    t.ctx.db.run(
      "INSERT INTO maintenance_blocks (start_at, end_at, created_by_user_id, created_at) VALUES (?, ?, ?, ?)",
      at(17) + 1,
      at(18),
      a.user.id,
      at(16),
    );
    t.clock.jump(at(17) - t.clock.now());
    const reset = stepClockAfter(reads);
    t.sharing.scheduler.reconcile();
    const n = reset();
    t.clock.advance(1);
    t.sharing.scheduler.reconcile();
    // The booked turn ended for the block, or it went on and the walk-up turn did.
    expect(["booking_ended", "maintenance"]).toContain(lastTurn().end_reason!);
    expect([reads, t.sharing.scheduler.phase()]).toEqual([reads, "handover"]);
    t.clock.advance(MIN);
    expect([reads, t.abortedReplies()]).toEqual([reads, 1]);
    return n;
  });
});

test("S-14: an admission reads the clock once, so a booked turn always has its booking", () => {
  forEachStep((reads) => {
    const booking = seedBooking(t, a.user.id, at(16), at(17));
    goTo(at(16) - 1);
    const reset = stepClockAfter(reads);
    t.engine.admit(a.user.id);
    const n = reset();
    t.clock.advance(1);
    t.sharing.scheduler.reconcile();
    expect([reads, t.sharing.scheduler.view().turn]).toMatchObject([reads, { kind: "booked", bookingId: booking.id }]);
    expect([reads, getBooking(t.ctx.db, booking.id)!.state]).toEqual([reads, "active"]);
    return n;
  });
});

test("a deadline that the clock reaches during a pass still has its wake timer", () => {
  forEachStep((reads) => {
    admitTurn(a);
    t.clock.advance(10 * MIN - 1);
    const reset = stepClockAfter(reads);
    t.sharing.scheduler.reconcile();
    const n = reset();
    t.clock.advance(1);
    expect([reads, t.engine.current()]).toEqual([reads, null]);
    return n;
  });
});

test("S-18: joining again just as the own offer runs out gives a new place", () => {
  forEachStep((reads) => {
    admitTurn(b);
    join(a);
    t.engine.release(b.user.id);
    t.clock.jump(t.sharing.scheduler.deadlines().offerExpiresAt! - 1 - t.clock.now());
    const reset = stepClockAfter(reads);
    expect(t.sharing.scheduler.joinQueue(a.user.id)).toEqual({ position: 1, offered: true });
    return reset();
  });
});

test("A-4: a cancellation just as the booking ends leaves the own booking that follows it", () => {
  forEachStep((reads) => {
    const first = seedBooking(t, a.user.id, at(16), at(17));
    const next = seedBooking(t, a.user.id, at(17), at(18));
    goTo(at(16));
    admitTurn(a);
    keepActive(a, at(17) - 1);
    const reset = stepClockAfter(reads);
    try {
      t.sharing.scheduler.cancelBooking(first.id, { kind: "owner", userId: a.user.id });
    } catch (e) {
      // It had ended before the cancellation looked at it.
      expect(e).toMatchObject({ code: "invalid_state" });
    }
    const n = reset();
    expect([reads, getBooking(t.ctx.db, next.id)]).toMatchObject([reads, { ended_at: null }]);
    expect(getBooking(t.ctx.db, first.id)!.ended_at).not.toBeNull();
    return n;
  });
});

test("A-4: a release after the booking's end closes it as completed, also when the wake is late", () => {
  goTo(at(16));
  admitTurn(a);
  keepActive(a, at(17, 55));
  t.clock.jump(at(18) + 500 - t.clock.now());
  t.engine.release(a.user.id);
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "completed", ended_at: at(18) });
  expect(endReasons()).toEqual(["booking_ended_continued", "released"]);
});

test("PA-43: a longer quiet time takes the card away and shows it again at its new time", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.advance(25 * MIN);
  expect([cards(a).length, t.sharing.scheduler.cardShowing()]).toEqual([1, true]);
  t.ctx.settings.set("booking.quiet_release_minutes", 60, { kind: "setup" });
  expect(t.sharing.scheduler.cardShowing()).toBe(false);
  t.clock.advance(30 * MIN);
  expect([cards(a).length, t.sharing.scheduler.cardShowing()]).toEqual([2, true]);
});

test("PA-452: a disabled account's booking ends no earlier than it started, although the clock was set back", () => {
  goTo(at(16));
  admitTurn(a);
  t.clock.jump(-2 * MIN);
  disableUser(t.ctx, a.user.id, { kind: "setup" });
  expect(getBooking(t.ctx.db, b1.id)).toMatchObject({ state: "cancelled", started_at: at(16), ended_at: at(16) });
});
