import { afterEach, beforeEach, expect, test } from "bun:test";
import { StatusResponse } from "@irl/shared";
import { ApiError } from "../../src/errors";
import { createBooking, extendBooking, getBooking } from "../../src/scheduler/bookings";
import { listQueue } from "../../src/scheduler/queue";
import { machineBusyBody } from "../../src/scheduler/refusal";
import { buildStatus } from "../../src/scheduler/status";
import { call } from "../support/harness";
import { crashAndRestart, createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

/** S-21: several people hold the machine at once. The rules of one seat are the other files of this folder. */
const MIN = 60_000;
const admin = { kind: "setup" } as const;
let t: SharingTestContext;
let start: number;
/** Seven people. */
let p: number[];
let keys: string[];

const setUp = (capacity: number, settings: Record<string, unknown> = {}) => {
  t = createSharingTestContext({ settings: { "machine.capacity": capacity, ...settings } });
  const people = ["A", "B", "C", "D", "E", "F", "G"].map((n) => t.user(`Person ${n}`));
  p = people.map((x) => x.user.id);
  keys = people.map((x) => x.key);
  start = t.clock.now();
};
beforeEach(() => setUp(4));
afterEach(() => {
  t.cleanup();
  cleanupTestDbs();
});

const s = () => t.sharing.scheduler;
const holders = () => t.engine.open().map((x) => x.holderUserId);
/** Starts the person's turn and keeps them working: a reply that never ends stops the quiet clock. */
const work = (id: number) => {
  const r = t.engine.admit(id);
  if (!r.ok) throw new Error(`not admitted: ${r.reason}`);
  return t.startReply(r.turn.id);
};
/** People wait with an open client, so their place has no contact timeout. */
const wait = (id: number) => (s().setStreaming(id, true), s().joinQueue(id));
const status = (id: number) => buildStatus(t.ctx, id);
const types = (id: number) => t.events(id).map((e) => (e.type === "card" ? e.card.type : e.type === "turn_ended" ? e.reason : e.type));
const lastEnd = (id: number) => t.ctx.db.get<{ end_reason: string; ended_at: number }>("SELECT end_reason, ended_at FROM turns WHERE holder_user_id = ? AND ended_at IS NOT NULL ORDER BY id DESC LIMIT 1", id);
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("nothing was refused");
};

test("four people work at once, and the fifth waits and gets the first free seat", () => {
  const done = p.slice(0, 4).map(work);
  expect(holders()).toEqual(p.slice(0, 4));
  expect(t.engine.admit(p[4]!)).toMatchObject({ ok: false, code: "machine_busy", reason: "held" });
  expect(wait(p[4]!)).toEqual({ position: 1, offered: false });
  // Person C goes first, although others have been there longer.
  done[2]!();
  t.engine.release(p[2]!);
  expect(status(p[4]!)).toMatchObject({ machine: { phase: "offered", offer: { to_you: true } }, queue: { your_position: 1 } });
  // The seat is promised, so nobody else gets it.
  expect(t.engine.admit(p[5]!)).toMatchObject({ ok: false, code: "machine_busy" });
  expect(s().imHere(p[4]!).kind).toBe("walk_up");
  expect(holders()).toEqual([p[0]!, p[1]!, p[3]!, p[4]!]);
  expect(listQueue(t.ctx.db)).toEqual([]);
});

test("a refusal says that every seat is taken, until when and the place in line", () => {
  setUp(2);
  seedBooking(t, p[0]!, start, start + 30 * MIN);
  work(p[0]!);
  work(p[1]!);
  const message = (id: number) => {
    const r = t.engine.admit(id);
    if (r.ok) throw new Error("admitted");
    return machineBusyBody(t.ctx, r).message;
  };
  expect(message(p[2]!)).toBe("All 2 seats are in use until 9:30 AM.");
  s().joinQueue(p[2]!);
  expect(message(p[2]!)).toBe("All 2 seats are in use until 9:15 AM. You are 1st in line.");
  t.engine.release(p[1]!);
  expect(message(p[1]!)).toBe("A seat is changing hands.");
});

test("a person has one seat, however often they ask", () => {
  work(p[0]!);
  expect(t.engine.admit(p[0]!)).toMatchObject({ ok: true, started: false });
  expect(holders()).toEqual([p[0]!]);
  expect(refusal(() => s().joinQueue(p[0]!)).details?.reason).toBe("holder");
  // Nor a second one while the replies of their last turn finish on it.
  t.engine.release(p[0]!);
  expect(t.engine.admit(p[0]!)).toMatchObject({ ok: false, reason: "handover" });
  expect(refusal(() => s().imHere(p[0]!)).details?.reason).toBe("handover");
  expect(t.engine.admit(p[1]!)).toMatchObject({ ok: true, started: true });
});

test("of two requests for the last seat one gets it, and the other is told that it is held", async () => {
  p.slice(0, 3).forEach(work);
  t.ctx.engine = { chat: () => Promise.resolve(Response.json({ choices: [] })) };
  const ask = (key: string) => call(t.app, "POST", "/v1/chat/completions", { key, body: { model: "irl", messages: [{ role: "user", content: "hi" }] } });
  const got = await Promise.all([ask(keys[3]!), ask(keys[4]!)]);
  expect(got.map((r) => r.status).sort()).toEqual([200, 423]);
  expect(t.engine.open().length).toBe(4);
});

test("a booking that starts while every seat is taken warns and ends one walk-up, the one that has run longest", () => {
  for (const id of p.slice(0, 4)) {
    work(id);
    t.clock.advance(MIN);
  }
  const at = start + 60 * MIN;
  const b = createBooking(t.ctx, p[4]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - MIN - t.clock.now());
  expect(types(p[0]!).filter((x) => x === "booking_warning").length).toBe(2);
  expect(status(p[0]!).cards.map((c) => c.type)).toEqual(["booking_warning", "booking_warning"]);
  t.clock.advance(MIN);
  expect(lastEnd(p[0]!)).toEqual({ end_reason: "booking_starting", ended_at: at });
  for (const id of p.slice(1, 4)) {
    expect(types(id)).toEqual(["turn_started"]);
    expect(status(id)).toMatchObject({ cards: [], your_turn: { ends_at: null, limit_at: null } });
  }
  // The owner starts once the grace of the ended turn is over.
  expect(t.engine.admit(p[4]!)).toMatchObject({ ok: false, reason: "handover" });
  t.clock.advance(MIN);
  expect(status(p[4]!).machine).toMatchObject({ phase: "reserved", reserved: { booking_id: b.id, yours: true } });
  expect(t.engine.admit(p[5]!)).toMatchObject({ ok: false });
  expect(s().imHere(p[4]!).kind).toBe("booked");
  expect(getBooking(t.ctx.db, b.id)!.state).toBe("active");
  expect(holders()).toEqual([p[1]!, p[2]!, p[3]!, p[4]!]);
});

test("a booking takes a free seat and leaves every walk-up alone", () => {
  setUp(2);
  work(p[0]!);
  const at = start + 45 * MIN;
  createBooking(t.ctx, p[1]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - start);
  expect(types(p[0]!)).toEqual(["turn_started"]);
  expect(t.engine.admit(p[1]!)).toMatchObject({ ok: true, turn: { kind: "booked" } });
  expect(holders()).toEqual([p[0]!, p[1]!]);
});

test("PA-496: who takes the seat kept for a booking once its warnings are due is the one it ends", () => {
  setUp(2);
  work(p[0]!);
  const at = start + 45 * MIN;
  createBooking(t.ctx, p[1]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - 3 * MIN - start);
  work(p[2]!);
  expect(types(p[2]!)).toEqual(["turn_started", "booking_warning"]);
  t.clock.advance(3 * MIN);
  expect([types(p[0]!), lastEnd(p[2]!)?.end_reason]).toEqual([["turn_started"], "booking_starting"]);
});

test("PA-496: so it is for a newcomer who has a later booking of their own", () => {
  setUp(2);
  work(p[0]!);
  const at = start + 45 * MIN;
  createBooking(t.ctx, p[1]!, { startAt: at, endAt: at + 60 * MIN });
  createBooking(t.ctx, p[2]!, { startAt: at + 15 * MIN, endAt: at + 30 * MIN });
  t.clock.advance(at - 2 * MIN - start);
  work(p[2]!);
  expect([types(p[0]!), types(p[2]!)]).toEqual([["turn_started"], ["turn_started", "booking_warning"]]);
  t.clock.advance(2 * MIN);
  expect(lastEnd(p[2]!)?.end_reason).toBe("booking_starting");
  // The newcomer's own booking then ends the other walk-up, with its whole warning.
  t.clock.advance(2 * MIN);
  s().imHere(p[1]!);
  t.clock.advance(8 * MIN);
  expect(types(p[0]!)).toEqual(["turn_started", "booking_warning"]);
  t.clock.advance(5 * MIN);
  expect(lastEnd(p[0]!)?.end_reason).toBe("booking_starting");
});

test("PA-496: of two newcomers the last one took the kept seat", () => {
  setUp(2);
  const at = start + 45 * MIN;
  createBooking(t.ctx, p[0]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - 4 * MIN - start);
  work(p[1]!);
  t.clock.advance(MIN);
  work(p[2]!);
  expect([types(p[1]!), types(p[2]!)]).toEqual([["turn_started"], ["turn_started", "booking_warning"]]);
  t.clock.advance(3 * MIN);
  expect(holders()).toEqual([p[1]!]);
});

test("PA-495: a booking made after the warning does not pass the end on to somebody else", () => {
  setUp(2);
  work(p[0]!);
  t.clock.advance(MIN);
  work(p[1]!);
  const at = start + 45 * MIN;
  createBooking(t.ctx, p[2]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - MIN / 2 - t.clock.now());
  expect(types(p[0]!)).toEqual(["turn_started", "booking_warning", "booking_warning"]);
  createBooking(t.ctx, p[0]!, { startAt: at + 30 * MIN, endAt: at + 45 * MIN });
  t.clock.advance(MIN / 2);
  expect([lastEnd(p[0]!)?.end_reason, types(p[1]!)]).toEqual(["booking_starting", ["turn_started"]]);
});

test("PA-495: a booking of the holder of a seat is theirs on that seat, and another's takes the other one", () => {
  setUp(2);
  work(p[0]!);
  t.clock.advance(MIN);
  work(p[1]!);
  // Person A, who has run longest, has the next hour booked, and person C's booking starts a little before it.
  const [mine, other] = [start + 60 * MIN, start + 45 * MIN];
  createBooking(t.ctx, p[0]!, { startAt: mine, endAt: mine + 60 * MIN });
  createBooking(t.ctx, p[2]!, { startAt: other, endAt: other + 60 * MIN });
  t.clock.advance(other - t.clock.now());
  expect([lastEnd(p[0]!), lastEnd(p[1]!)?.end_reason]).toEqual([undefined, "booking_starting"] as never);
  t.clock.advance(MIN);
  s().imHere(p[2]!);
  t.clock.advance(mine - t.clock.now());
  expect(lastEnd(p[0]!)?.end_reason).toBe("booking_started_own");
  expect(t.engine.open().map((x) => [x.holderUserId, x.kind])).toEqual([[p[2]!, "booked"], [p[0]!, "booked"]]);
});

test("a booking that ends as another starts, with a walk-up beside it: the walk-up that was warned ends", () => {
  for (const first of [0, 1]) {
    setUp(2);
    const at = start + 60 * MIN;
    const booked = () => (seedBooking(t, p[0]!, start, at), work(p[0]!));
    // Whichever of the two has been there longer.
    if (first === 0) booked();
    work(p[1]!);
    if (first === 1) booked();
    seedBooking(t, p[2]!, at, at + 60 * MIN);
    t.clock.advance(at - start);
    expect(lastEnd(p[1]!)).toEqual({ end_reason: "booking_starting", ended_at: at });
    expect(types(p[1]!).filter((x) => x === "booking_warning").length).toBe(2);
    // The booked turn goes on as a walk-up (S-16).
    expect([lastEnd(p[0]!)?.end_reason, t.engine.current(p[0]!)?.kind]).toEqual(["booking_ended_continued", "walk_up"]);
    t.clock.advance(MIN);
    expect([s().imHere(p[2]!).kind, types(p[0]!).filter((x) => x === "booking_warning")]).toEqual(["booked", []]);
    if (first === 0) t.cleanup();
  }
});

test("PA-500: a booking that starts as another ends takes the seat it warned, and the other one goes to the first in line", () => {
  for (const first of [0, 1]) {
    setUp(2);
    const at = start + 60 * MIN;
    const booked = () => (seedBooking(t, p[0]!, start, at), work(p[0]!));
    if (first === 0) booked();
    work(p[1]!);
    if (first === 1) booked();
    seedBooking(t, p[2]!, at, at + 60 * MIN);
    t.clock.advance(50 * MIN);
    wait(p[3]!);
    t.clock.advance(10 * MIN);
    expect([lastEnd(p[0]!)?.end_reason, lastEnd(p[1]!)?.end_reason]).toEqual(["booking_ended", "booking_starting"]);
    t.clock.advance(MIN);
    expect([s().imHere(p[2]!).kind, s().imHere(p[3]!).kind]).toEqual(["booked", "walk_up"]);
    if (first === 0) t.cleanup();
  }
});

test("S-08: one waiting person limits one walk-up, the longest, and two limit two", () => {
  for (const id of p.slice(0, 4)) {
    work(id);
    t.clock.advance(MIN);
  }
  const limits = () => p.slice(0, 4).map((id) => status(id).your_turn!.limit_at);
  expect(limits()).toEqual([null, null, null, null]);
  wait(p[4]!);
  const limit = new Date(start + 19 * MIN).toISOString();
  expect(limits()).toEqual([limit, null, null, null]);
  expect(status(p[4]!).machine).toMatchObject({ phase: "walk_up", holder: { display_name: "Person A" }, free_at: limit });
  t.clock.advance(MIN);
  wait(p[5]!);
  expect(limits()).toEqual([limit, new Date(start + 20 * MIN).toISOString(), null, null]);
  t.clock.advance(14 * MIN);
  expect(holders()).toEqual([p[1]!, p[2]!, p[3]!]);
  expect(lastEnd(p[0]!)?.end_reason).toBe("queue_turn_over");
  // Somebody else leaves: the second in line has a seat now, and nobody else is limited.
  t.engine.release(p[3]!);
  t.clock.advance(MIN);
  expect(limitsOf([1, 2])).toEqual([null, null]);
  expect(listQueue(t.ctx.db).map((q) => q.offered_at !== null)).toEqual([true, true]);
  function limitsOf(ids: number[]) {
    return ids.map((i) => status(p[i]!).your_turn!.limit_at);
  }
});

test("a waiting person passes over the walk-up whose seat a booking takes first", () => {
  setUp(2);
  work(p[0]!);
  t.clock.advance(MIN);
  work(p[1]!);
  const at = start + 45 * MIN;
  createBooking(t.ctx, p[2]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - 10 * MIN - t.clock.now());
  wait(p[3]!);
  expect(status(p[0]!).your_turn).toMatchObject({ ends_at: new Date(at).toISOString(), limit_at: null });
  expect(status(p[1]!).your_turn).toMatchObject({ ends_at: null, limit_at: new Date(at + 5 * MIN).toISOString() });
});

/** What each of these people is told of the time limit that the queue puts on their turn. */
const limitsOf = (ids: number[]) => ids.map((id) => status(id).your_turn!.limit_at);
const iso = (min: number) => new Date(start + min * MIN).toISOString();

test("PA-497: the first in line gets the seat of a booking that ends before a walk-up's limit, and no walk-up is limited", () => {
  seedBooking(t, p[0]!, start, start + 30 * MIN);
  p.slice(0, 4).forEach(work);
  t.clock.advance(25 * MIN);
  wait(p[4]!);
  expect(status(p[4]!).machine).toMatchObject({ phase: "booked", holder: { display_name: "Person A" }, free_at: iso(30), free_at_may_move: true });
  expect(limitsOf(p.slice(1, 4))).toEqual([null, null, null]);
  expect(types(p[0]!)).toContain("booking_warning");
  t.clock.advance(5 * MIN);
  // S-16: the holder goes on as a walk-up only while no one is waiting.
  expect([lastEnd(p[0]!), holders()]).toEqual([{ end_reason: "booking_ended", ended_at: start + 30 * MIN }, p.slice(1, 4)]);
  t.clock.advance(MIN);
  expect(status(p[4]!).machine.offer?.to_you).toBe(true);
  expect(limitsOf(p.slice(1, 4))).toEqual([null, null, null]);
});

test("PA-497: an extension moves the waiting person to the longest walk-up, whose 15 minutes began when they joined", () => {
  const b = seedBooking(t, p[0]!, start, start + 30 * MIN);
  p.slice(0, 4).forEach(work);
  t.clock.advance(25 * MIN);
  wait(p[4]!);
  t.clock.advance(4 * MIN);
  expect(limitsOf(p.slice(1, 4))).toEqual([null, null, null]);
  extendBooking(t.ctx, p[0]!, b.id, start + 45 * MIN);
  expect(limitsOf(p.slice(1, 4))).toEqual([iso(40), null, null]);
  expect(status(p[4]!).machine).toMatchObject({ holder: { display_name: "Person B" }, free_at: iso(40) });
  t.clock.advance(11 * MIN);
  expect([lastEnd(p[1]!)?.end_reason, t.engine.current(p[0]!)?.kind]).toEqual(["queue_turn_over", "booked"]);
});

test("PA-497: of two waiting people the first gets the booking that ends, and the second limits a walk-up until the first leaves", () => {
  setUp(3);
  seedBooking(t, p[0]!, start, start + 10 * MIN);
  p.slice(0, 3).forEach(work);
  wait(p[3]!);
  t.clock.advance(MIN);
  wait(p[4]!);
  expect([p[3]!, p[4]!].map((id) => status(id).machine.free_at)).toEqual([iso(10), iso(16)]);
  expect(limitsOf(p.slice(1, 3))).toEqual([iso(16), null]);
  s().leaveQueue(p[3]!);
  expect(status(p[4]!).machine.free_at).toBe(iso(10));
  expect(limitsOf(p.slice(1, 3))).toEqual([null, null]);
});

test("PA-497: a booking that ends gives its seat to the first in line, also when a later booking is laid on that seat", () => {
  setUp(2);
  seedBooking(t, p[0]!, start, start + 30 * MIN);
  seedBooking(t, p[1]!, start, start + 60 * MIN);
  p.slice(0, 2).forEach(work);
  seedBooking(t, p[2]!, start + 60 * MIN, start + 120 * MIN);
  wait(p[3]!);
  expect(status(p[3]!).machine).toMatchObject({ holder: { display_name: "Person A" }, free_at: iso(30) });
  t.clock.advance(30 * MIN);
  expect(lastEnd(p[0]!)?.end_reason).toBe("booking_ended");
});

test("PA-497, S-22: an outage moves a walk-up's limit and not the end of a booking, so the booking can be the first to end", () => {
  setUp(2);
  seedBooking(t, p[0]!, start, start + 20 * MIN);
  p.slice(0, 2).forEach(work);
  wait(p[2]!);
  expect(limitsOf([p[1]!])).toEqual([iso(15)]);
  t.clock.advance(5 * MIN);
  t.sharing.ledger.open("model", t.clock.now());
  s().reconcile({ changed: true });
  t.clock.advance(10 * MIN);
  t.sharing.ledger.close("model", t.clock.now());
  s().reconcile({ changed: true });
  // The walk-up would now have until minute 25.
  expect([limitsOf([p[1]!]), status(p[2]!).machine.free_at]).toEqual([[null], iso(20)]);
  t.clock.advance(5 * MIN);
  expect([lastEnd(p[0]!)?.end_reason, t.engine.current(p[1]!)?.kind]).toEqual(["booking_ended", "walk_up"]);
});

/** What the status and a refusal tell the person about when the seat is free, which must agree. */
const told = (id: number) => {
  const r = t.engine.admit(id);
  if (r.ok) throw new Error("admitted");
  const { free_at, free_at_may_move } = status(id).machine;
  expect(machineBusyBody(t.ctx, r).details).toMatchObject({ free_at, free_at_may_move });
  return [free_at, free_at_may_move];
};
/** Person D is a walk-up on the last seat, every other seat is booked for an hour, and person E waits from minute `joins`. */
const lastSeat = (capacity: number, joins: number) => {
  setUp(capacity);
  for (const id of p.slice(0, capacity - 1)) {
    seedBooking(t, id, start, start + 60 * MIN);
    work(id);
  }
  work(p[3]!);
  t.clock.advance(joins * MIN);
  wait(p[4]!);
};
const book = (id: number, from: number, to: number) => seedBooking(t, id, start + from * MIN, start + to * MIN);

for (const capacity of [4, 2]) {
  test(`PA-511: a waiting person is told the end of the booking that takes the seat first (seats: ${capacity})`, () => {
    lastSeat(capacity, 5);
    book(p[5]!, 17, 22);
    expect(told(p[4]!)).toEqual([iso(22), true]);
    // The list keeps the end of the walk-up's own hold, and a person who is not in line is told that too.
    expect(status(p[4]!).machine.holders!.find((h) => h.display_name === "Person D")).toMatchObject({ free_at: iso(17), free_at_may_move: false });
    expect(told(p[6]!)).toEqual([iso(17), false]);
    // The grace tells its own end, as for everyone (owner decision). While the seat is reserved and once the booking is
    // under way, the time is the booking's end again.
    t.clock.advance(12 * MIN);
    expect([status(p[4]!).machine.phase, told(p[4]!)]).toEqual(["handover", [iso(18), false]]);
    t.clock.advance(MIN);
    expect([status(p[4]!).machine.phase, told(p[4]!)]).toEqual(["reserved", [iso(22), true]]);
    work(p[5]!);
    expect([status(p[4]!).machine.phase, told(p[4]!)]).toEqual(["booked", [iso(22), true]]);
  });

  test(`PA-511: bookings of others that follow without a gap count, up to one of the person's own (seats: ${capacity})`, () => {
    lastSeat(capacity, 5);
    book(p[5]!, 17, 22);
    book(p[6]!, 22, 30);
    book(p[5]!, 31, 40);
    expect(told(p[4]!)).toEqual([iso(30), true]);
    lastSeat(capacity, 5);
    book(p[5]!, 17, 22);
    book(p[4]!, 22, 30);
    book(p[6]!, 30, 40);
    expect(told(p[4]!)).toEqual([iso(22), true]);
  });

  test(`PA-511: a booking of the person's own, or one after the walk-up's limit, changes nothing (seats: ${capacity})`, () => {
    lastSeat(capacity, 5);
    book(p[4]!, 17, 22);
    book(p[5]!, 22, 30);
    expect(told(p[4]!)).toEqual([iso(17), false]);
    // The seat is free at minute 15, whether the booking starts long after that or shortly.
    for (const from of [45, 17]) {
      lastSeat(capacity, 0);
      book(p[5]!, from, from + 5);
      expect(told(p[4]!)).toEqual([iso(15), true]);
    }
  });
}

test("PA-511: with one seat the time stays the end of the holder's own hold, whose name stands beside it", () => {
  lastSeat(1, 5);
  book(p[5]!, 17, 22);
  expect(told(p[4]!)).toEqual([iso(17), false]);
});

test("PA-511: a person whose own booking has begun is told its end, whatever follows", () => {
  lastSeat(1, 5);
  book(p[4]!, 17, 22);
  book(p[5]!, 22, 30);
  t.clock.advance(13 * MIN);
  expect(status(p[4]!).machine).toMatchObject({ phase: "reserved", reserved: { yours: true }, free_at: iso(22) });
});

test("bookings of different people overlap up to the capacity, a person's own never", () => {
  setUp(2);
  const [from, to] = [start + 60 * MIN, start + 120 * MIN];
  const book = (id: number, a: number, b: number) => createBooking(t.ctx, id, { startAt: a, endAt: b });
  const first = book(p[0]!, from, to);
  book(p[1]!, from + 15 * MIN, to + 60 * MIN);
  const full = refusal(() => book(p[2]!, from - 15 * MIN, to));
  expect([full.code, full.details?.reason, full.message]).toEqual(["booking_refused", "conflict", "Every seat is booked for part of that time. Nothing was booked."]);
  const own = refusal(() => book(p[0]!, to - 15 * MIN, to + 15 * MIN));
  expect([own.details?.reason, own.message]).toEqual(["conflict", "That time overlaps a booking of yours. Nothing was booked."]);
  // Both seats are only taken from the second start to the first end.
  book(p[2]!, from, from + 15 * MIN);
  book(p[3]!, to, to + 30 * MIN);
  expect(refusal(() => extendBooking(t.ctx, p[0]!, first.id, to + 15 * MIN)).message).toBe("Every seat is booked for part of that time. Your booking was not extended.");
  expect(extendBooking(t.ctx, p[1]!, 2, to + 75 * MIN).end_at).toBe(to + 75 * MIN);
});

test("overlapping bookings all start on time, with walk-ups on every seat before", () => {
  p.slice(0, 4).forEach(work);
  const at = start + 45 * MIN;
  for (const id of p.slice(3, 7)) createBooking(t.ctx, id, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(at - start);
  // Person D was there already and goes on in their booking.
  expect(t.engine.open().map((x) => [x.holderUserId, x.kind])).toEqual([[p[3]!, "booked"]]);
  t.clock.advance(MIN);
  for (const id of p.slice(4, 7)) expect(s().imHere(id).kind).toBe("booked");
  expect(t.engine.admit(p[0]!)).toMatchObject({ ok: false, reason: "held", freeAt: at + 60 * MIN });
});

test("S-04: a no-show gives its seat to the first in line, and the other seats do not notice", () => {
  setUp(2);
  work(p[0]!);
  const b = seedBooking(t, p[1]!, start + 15 * MIN, start + 75 * MIN);
  t.clock.advance(15 * MIN);
  wait(p[2]!);
  // The seat is reserved, so the person waits for that of the walk-up until it is free.
  expect(status(p[2]!).machine).toMatchObject({ phase: "walk_up", free_at: new Date(start + 30 * MIN).toISOString() });
  t.clock.advance(5 * MIN);
  expect(getBooking(t.ctx.db, b.id)!.state).toBe("no_show");
  expect(status(p[2]!).machine.offer?.to_you).toBe(true);
  expect([types(p[0]!), status(p[0]!).your_turn!.limit_at]).toEqual([["turn_started"], null]);
});

test("PA-34: a booking that takes the offered seat takes the offer back, and the person keeps their place", () => {
  setUp(2);
  work(p[0]!);
  const done = work(p[1]!);
  wait(p[2]!);
  seedBooking(t, p[3]!, start + 15 * MIN, start + 75 * MIN);
  t.clock.advance(14 * MIN);
  done();
  t.engine.release(p[1]!);
  expect(status(p[2]!).machine.offer?.to_you).toBe(true);
  t.clock.advance(MIN);
  // The queue's limit of person A is reached at the same time.
  expect(listQueue(t.ctx.db).map((q) => [q.user_id, q.offered_at])).toEqual([[p[2]!, null]]);
  expect(status(p[3]!).machine).toMatchObject({ phase: "reserved", reserved: { yours: true } });
});

test("maintenance ends every turn, and only a person's own grace is theirs", () => {
  const done = p.slice(0, 3).map(work);
  done[0]!();
  s().setMaintenanceMode(true, admin);
  expect(holders()).toEqual([]);
  for (const id of p.slice(0, 3)) expect(lastEnd(id)?.end_reason).toBe("maintenance");
  expect(status(p[0]!).machine.phase).toBe("maintenance");
  expect(status(p[1]!).machine.phase).toBe("handover");
  expect(t.engine.admit(p[4]!)).toMatchObject({ ok: false, reason: "maintenance" });
  t.clock.advance(MIN);
  expect(t.abortedReplies()).toBe(2);
});

test("a block cancels every booking under way and ends its turn", () => {
  setUp(2);
  for (const id of p.slice(0, 2)) {
    seedBooking(t, id, start, start + 60 * MIN);
    work(id);
  }
  const { cancelledBookingIds } = s().addBlock({ startAt: start + 30 * MIN, endAt: start + 60 * MIN }, { kind: "user", userId: p[6]!, deviceId: 7 });
  expect([cancelledBookingIds, holders()]).toEqual([[1, 2], []]);
  for (const id of p.slice(0, 2)) expect(lastEnd(id)?.end_reason).toBe("booking_cancelled");
});

test("an admin ends the turn that they name", () => {
  p.slice(0, 3).forEach(work);
  s().adminEndTurn(t.engine.current(p[1]!)!.id, admin);
  expect([holders(), lastEnd(p[1]!)?.end_reason]).toEqual([[p[0]!, p[2]!], "admin_ended"]);
});

test("each seat has its own quiet clock, still-there card and grace", () => {
  setUp(2);
  for (const i of [0, 1]) seedBooking(t, p[i]!, start + i * 10 * MIN, start + 120 * MIN);
  t.engine.admit(p[0]!);
  t.clock.advance(10 * MIN);
  t.engine.admit(p[1]!);
  t.clock.advance(15 * MIN);
  expect([types(p[0]!), types(p[1]!)]).toEqual([["booking_ready", "turn_started", "still_there"], ["booking_ready", "turn_started"]]);
  expect(refusal(() => s().stillHere(p[1]!)).details?.reason).toBe("no_card");
  expect(s().stillHere(p[0]!).quietReleaseAt).toBe(start + 60 * MIN);
  // A request of person B clears no card of person A's, and their own only.
  t.clock.advance(12 * MIN);
  expect(status(p[1]!).cards.map((c) => c.type)).toEqual(["still_there"]);
  t.engine.admit(p[1]!);
  expect(status(p[1]!).cards).toEqual([]);
  t.clock.advance(23 * MIN);
  expect([holders(), lastEnd(p[0]!)?.end_reason]).toEqual([[p[1]!], "booked_quiet_final"]);
});

test("a restart with several open turns keeps each on its seat, with its own booking and clock", () => {
  setUp(3);
  seedBooking(t, p[0]!, start, start + 60 * MIN);
  work(p[0]!);
  const done = work(p[1]!);
  t.engine.admit(p[2]!);
  wait(p[3]!);
  t.clock.advance(5 * MIN);
  done();
  t = crashAndRestart(t, 2 * MIN);
  expect(t.engine.open().map((x) => [x.holderUserId, x.kind])).toEqual([[p[0]!, "booked"], [p[1]!, "walk_up"], [p[2]!, "walk_up"]]);
  // The time that the service was down counts for nobody (S-22). The clocks run from the last reply or request.
  expect(status(p[1]!).your_turn).toMatchObject({ limit_at: new Date(start + 17 * MIN).toISOString(), quiet_release_at: new Date(start + 17 * MIN).toISOString() });
  expect(status(p[2]!).your_turn).toMatchObject({ limit_at: null, quiet_release_at: new Date(start + 12 * MIN).toISOString() });
  expect(status(p[0]!).your_turn).toMatchObject({ kind: "booked", ends_at: new Date(start + 60 * MIN).toISOString() });
  t.clock.advance(5 * MIN);
  expect(holders()).toEqual([p[0]!, p[1]!]);
  expect(status(p[3]!).machine.offer?.to_you).toBe(true);
});

test("PA-435: a start whose second write failed is completed beside other open turns, and another's offer stands", () => {
  setUp(3);
  const dones = p.slice(0, 3).map(work);
  wait(p[3]!);
  wait(p[4]!);
  for (const i of [1, 2]) {
    dones[i]!();
    t.engine.release(p[i]!);
  }
  const offered = () => listQueue(t.ctx.db).filter((q) => q.offered_at !== null).map((q) => q.user_id);
  expect(offered()).toEqual([p[3]!, p[4]!]);
  t.clock.advance(MIN);
  t.ctx.db.run("CREATE TRIGGER broken BEFORE DELETE ON queue_entries BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  s().imHere(p[3]!);
  t.ctx.db.run("DROP TRIGGER broken");
  s().reconcile();
  expect([holders(), listQueue(t.ctx.db).map((q) => [q.user_id, q.offered_at])]).toEqual([[p[0]!, p[3]!], [[p[4]!, start]]]);
});

test("lowering the capacity ends nobody's turn, and nobody starts until the count is below it", () => {
  const dones = p.slice(0, 4).map(work);
  t.ctx.settings.set("machine.capacity", 2, admin);
  expect(holders()).toEqual(p.slice(0, 4));
  expect(status(p[0]!).machine).toMatchObject({ capacity: 2, held_by_you: true });
  const leave = (i: number) => (dones[i]!(), t.engine.release(p[i]!));
  leave(3);
  expect(t.engine.admit(p[4]!)).toMatchObject({ ok: false, reason: "held" });
  leave(2);
  expect(t.engine.admit(p[4]!)).toMatchObject({ ok: false, reason: "held" });
  leave(1);
  expect(t.engine.admit(p[4]!)).toMatchObject({ ok: true });
  expect(t.engine.admit(p[5]!)).toMatchObject({ ok: false });
});

test("PA-499: after the capacity was lowered, one waiting person or booking ends as many walk-ups as it takes", () => {
  p.slice(0, 4).forEach(work);
  t.ctx.settings.set("machine.capacity", 2, admin);
  wait(p[4]!);
  t.clock.advance(15 * MIN);
  expect(holders()).toEqual([p[3]!]);
  t.clock.advance(MIN);
  expect(status(p[4]!).machine.offer?.to_you).toBe(true);
});

test("a lower capacity is refused while it would end a turn at once: a booking waits for its owner", () => {
  setUp(2);
  work(p[0]!);
  const at = start + 30 * MIN;
  createBooking(t.ctx, p[1]!, { startAt: at, endAt: at + 60 * MIN });
  t.clock.advance(31 * MIN);
  const lower = () => t.ctx.settings.set("machine.capacity", 1, admin);
  expect(refusal(lower)).toMatchObject({ code: "invalid_request", details: { reason: "turn_would_end" } });
  expect([holders(), t.ctx.settings.get("machine.capacity")]).toEqual([[p[0]!], 2]);
  s().imHere(p[1]!);
  lower();
  expect(holders()).toEqual([p[0]!, p[1]!]);
});

test("a lower capacity is refused while it would end a turn at once: an offer goes back to a walk-up over its limit", () => {
  setUp(2);
  const [, done] = [work(p[0]!), work(p[1]!)];
  wait(p[2]!);
  // The offer comes a minute before the first walk-up's limit, and stands after it.
  t.clock.advance(14 * MIN);
  done();
  t.engine.release(p[1]!);
  t.clock.advance(1.5 * MIN);
  const lower = () => t.ctx.settings.set("machine.capacity", 1, admin);
  expect(refusal(lower).details).toEqual({ reason: "turn_would_end" });
  t.clock.advance(MIN);
  lower();
  expect(holders()).toEqual([p[0]!]);
});

test("a lower capacity is refused during an outage too, while it would end a turn once the model is back", () => {
  setUp(2);
  const [, done] = [work(p[0]!), work(p[1]!)];
  wait(p[2]!);
  t.clock.advance(14 * MIN);
  done();
  t.engine.release(p[1]!);
  t.clock.advance(1.5 * MIN);
  t.sharing.ledger.open("model", t.clock.now());
  s().reconcile({ changed: true });
  expect(refusal(() => t.ctx.settings.set("machine.capacity", 1, admin)).details).toEqual({ reason: "turn_would_end" });
  t.sharing.ledger.close("model", t.clock.now());
  s().reconcile({ changed: true });
  expect(holders()).toEqual([p[0]!]);
});

test("a lower capacity takes back an offer whose seat is gone", () => {
  setUp(2);
  s().setMaintenanceMode(true, admin);
  wait(p[0]!);
  wait(p[1]!);
  s().setMaintenanceMode(false, admin);
  const offers = () => listQueue(t.ctx.db).map((q) => q.offered_at !== null);
  expect(offers()).toEqual([true, true]);
  t.ctx.settings.set("machine.capacity", 1, admin);
  expect(offers()).toEqual([true, false]);
  s().imHere(p[0]!);
  expect(t.engine.admit(p[1]!)).toMatchObject({ ok: false, reason: "held" });
});

test("a capacity below the bookings that overlap is refused, with their time, and one that carries them is not", () => {
  const at = start + 60 * MIN;
  for (const id of p.slice(0, 3)) createBooking(t.ctx, id, { startAt: at + 30 * MIN * p.indexOf(id), endAt: at + 120 * MIN });
  const e = refusal(() => t.ctx.settings.set("machine.capacity", 2, admin));
  // 15:00 UTC is 9:00 in the lab, and all three run from 11:00.
  expect([e.code, e.message]).toEqual(["invalid_request", "More than 2 people have booked Tue 1 at 11:00 AM. Cancel bookings there first, or wait until they are over."]);
  expect(e.details).toEqual({ reason: "bookings_overlap", at: new Date(at + 60 * MIN).toISOString() });
  expect(refusal(() => t.ctx.settings.set("machine.capacity", 1, admin)).message).toContain("More than 1 person has booked Tue 1 at 10:30 AM.");
  expect(t.ctx.settings.get("machine.capacity")).toBe(4);
  expect(t.ctx.settings.set("machine.capacity", 3, admin)).toBe(3);
  s().cancelBooking(1, { kind: "admin", userId: p[6]! });
  expect(t.ctx.settings.set("machine.capacity", 2, admin)).toBe(2);
});

test("PA-431: paused agents resume on the seats that are free, and the next one stays paused", () => {
  setUp(2);
  work(p[0]!);
  expect(status(p[1]!).machine.agents_may_resume).toBe(false);
  t.clock.advance(5 * MIN);
  expect(status(p[1]!).machine.agents_may_resume).toBe(true);
  // Not for someone who works already.
  expect(status(p[0]!).machine.agents_may_resume).toBe(false);
  expect(p.slice(1, 3).map((id) => t.engine.admit(id).ok)).toEqual([true, false]);
  expect(status(p[2]!).machine.agents_may_resume).toBe(false);
});

/** The machine of a status as the client of release 0.7.1 reads it, which drops the fields it does not know. */
const OldMachine = StatusResponse.shape.machine.omit({ capacity: true, holders: true });

test("a client of release 0.7.1 reads a status that is right for its person", async () => {
  const machine = async (i: number) => {
    const res = await call(t.app, "GET", "/api/client/status", { key: keys[i]! });
    return OldMachine.parse(((await res.json()) as { machine: unknown }).machine);
  };
  const free = { state: "free", phase: "free", held_by_you: false, holder: null, turn: null, free_at: null };
  setUp(2);
  t.engine.admit(p[0]!);
  // Their own turn, and a free machine for the others.
  expect(await machine(0)).toMatchObject({ state: "held", phase: "walk_up", held_by_you: true, holder: { display_name: "Person A" } });
  expect(await machine(1)).toMatchObject(free);
  seedBooking(t, p[1]!, start, start + 30 * MIN);
  expect(await machine(1)).toMatchObject({ state: "free", phase: "reserved", reserved: { yours: true } });
  s().imHere(p[1]!);
  // With every seat taken, the holder who is expected to finish first: person A has no known end.
  const until = new Date(start + 30 * MIN).toISOString();
  expect(await machine(2)).toMatchObject({ state: "held", phase: "booked", held_by_you: false, holder: { display_name: "Person B" }, turn: { kind: "booked" }, free_at: until });
  expect(await machine(0)).toMatchObject({ held_by_you: true, holder: { display_name: "Person A" } });
  // In line, the seat that they wait for.
  s().joinQueue(p[2]!);
  expect(await machine(2)).toMatchObject({ holder: { display_name: "Person A" }, free_at: new Date(start + 15 * MIN).toISOString() });
  t.engine.release(p[0]!);
  expect(await machine(2)).toMatchObject({ phase: "offered", offer: { to_you: true } });
  // The seat offered to someone else is not free for others.
  expect(await machine(3)).toMatchObject({ state: "held", holder: { display_name: "Person B" } });
});

test("the status lists every holder, the longest first, with the end of each", () => {
  setUp(3);
  work(p[0]!);
  t.clock.advance(MIN);
  seedBooking(t, p[1]!, start, start + 30 * MIN);
  work(p[1]!);
  const list = [
    { display_name: "Person A", you: true, kind: "walk_up", started_at: new Date(start).toISOString(), free_at: null, free_at_may_move: false },
    { display_name: "Person B", you: false, kind: "booked", started_at: new Date(start + MIN).toISOString(), free_at: new Date(start + 30 * MIN).toISOString(), free_at_may_move: true },
  ];
  expect(status(p[0]!)).toMatchObject({ machine: { capacity: 3 }, rules: { capacity: 3 } });
  expect(status(p[0]!).machine.holders).toEqual(list as never);
});

test("a disabled person's turn ends, and the others keep theirs", async () => {
  p.slice(0, 2).forEach(work);
  const { disableUser } = await import("../../src/identity/users");
  disableUser(t.ctx, p[0]!, admin);
  expect([holders(), t.abortedReplies()]).toEqual([[p[1]!], 1]);
});
