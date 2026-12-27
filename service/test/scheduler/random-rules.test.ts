import { afterEach, expect, test } from "bun:test";
import { ApiError } from "../../src/errors";
import { chargedByDay, chargedForOwner, createBooking, extendBooking, getBooking, type BookingRow } from "../../src/scheduler/bookings";
import { localDaySpans } from "../../src/scheduler/lab-time";
import { covers, idle, limitAnchor, maintenanceNow, nextAction, phaseOf, type MachineView } from "../../src/scheduler/machine";
import { lostOffer, nextSeatAction, seatFor } from "../../src/scheduler/seats";
import { buildStatus } from "../../src/scheduler/status";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

/**
 * Random people, bookings, replies, outages, maintenance and restarts, with the rules of section 4 checked after every
 * step, for one seat and for several (S-21). The seeds are fixed. A failure names its seed, and `SEEDS=1 FROM=<seed>` runs that one alone. A longer run by
 * hand is `SEEDS=5000 bun test random-rules`.
 */
const SEEDS = Number(process.env.SEEDS ?? 8);
const FROM = Number(process.env.FROM ?? 12);
const STEPS = 150;
const MIN = 60_000;
const HOUR = 60 * MIN;
const NO_SHOW = 5 * MIN;
const QUARTER = 15 * MIN;

afterEach(cleanupTestDbs);

/** The mulberry32 generator: numbers from 0 to 1, the same for the same seed. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Runs one seed and returns the first broken rule, or null. `seen` counts what the run reached. With several seats an admin also changes their number. */
function runSeed(seed: number, seen: Map<string, number>, capacity = 1): string | null {
  const r = rng(seed * 7919 + 1);
  let t: SharingTestContext = createSharingTestContext({ background: r() < 0.3, start: Date.UTC(2026, 11, 1, 15) + Math.floor(r() * 24) * QUARTER });
  const people = (capacity === 1 ? ["A", "B", "C", "D"] : ["A", "B", "C", "D", "E", "F", "G"]).map((n) => t.user(n));
  if (capacity > 1) t.ctx.settings.set("machine.capacity", capacity, { kind: "setup" });
  const seatsNow = () => t.ctx.settings.get("machine.capacity");
  const held = (v: MachineView) => v.turn !== null || v.handover !== null;
  const admin = { kind: "user" as const, userId: people[3]!.user.id, deviceId: people[3]!.device.id };
  const trace: string[] = [];
  let broken: string | null = null;
  const bad = (what: string) => void (broken ??= `seed ${seed}, step ${trace.length}: ${what}\n  ${trace.slice(-12).join(" | ")}`);
  const count = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);
  let replies: Array<() => void> = [];
  let modelUp = true;
  /** When no seat was last seen idle. */
  let busyAt = t.clock.now();
  let warned = new Set<string>();
  const closed = new Set<number>();
  /** When each turn was first warned of a booking. Unknown for one that was open at a restart, so it counts as the start. */
  let told = new Map<number, number>();
  /** The last change that can leave less than the whole warning (PA-510): an extension, another number of seats, or a booked start, which an outage can delay. */
  let hurried = 0;

  const watch = () => {
    busyAt = t.clock.now();
    warned = new Set();
    told = new Map(t.engine.open().map((x) => [x.id, 0]));
    t.sharing.scheduler.subscribe((e) => {
      const all = t.sharing.scheduler.seats();
      if (!all.some(idle)) busyAt = all[0]!.now;
      if (e.type === "notify" && e.event.type === "turn_ended" && e.event.reason === "booking_starting") {
        // S-12: whoever a booking ends was warned 5 minutes before, or since their turn began.
        const id = e.event.turn_id;
        const turn = t.ctx.db.get<{ started_at: number; ended_at: number }>("SELECT started_at, ended_at FROM turns WHERE id = ?", id)!;
        const latest = Math.max(turn.ended_at - 5 * MIN, turn.started_at, hurried);
        if ((told.get(id) ?? Infinity) > latest + 1) bad(`turn ${id} was not warned in time of the booking that ended it`);
        count("ended for a booking");
      }
      if (e.type !== "notify" || e.event.type !== "card" || e.event.card.type !== "booking_warning") return;
      // PA-432: a warning is given once, to the holder, and the turn ends at the time it names if nothing changes.
      const v = all.find((s) => s.turn?.holderUserId === e.userId);
      if (!v) return bad("a warning to someone who does not hold the machine");
      const { starts_at, minutes_before, kind } = e.event.card;
      const key = `${v.turn?.id} ${starts_at} ${minutes_before}`;
      if (warned.has(key)) bad(`warned twice: ${key}`);
      warned.add(key);
      if (!told.has(v.turn!.id)) told.set(v.turn!.id, t.clock.now());
      count(`warning ${v.turn?.kind} ${kind}`);
      const then = nextAction({ ...v, now: Date.parse(starts_at), paused: true, elapsed: () => 0, dueAt: () => null });
      if (then?.type !== "end_turn") bad(`a warning of an end that does not come: ${then?.type}`);
    });
  };

  const check = () => {
    const lab = t.sharing.scheduler.lab();
    const all = t.sharing.scheduler.seats(lab.now);
    const { now } = lab;
    const { db } = t.ctx;
    const due = lostOffer(all) ?? nextSeatAction(all);
    if (due) bad(`an action is still due after the pass: ${due.type}`);
    const open = db.all<{ id: number }>("SELECT id FROM turns WHERE ended_at IS NULL ORDER BY started_at, id");
    if (capacity === 1 && open.length > 1) bad("two open turns");
    if (open.map((o) => o.id).join() !== t.engine.open().map((o) => o.id).join()) bad("memory and database disagree on the turns");
    if (db.all("SELECT 1 FROM bookings WHERE state = 'active'").length !== all.filter((v) => v.turn?.kind === "booked").length) bad("an active booking without its turn, or a booked turn without its booking");
    const holders = all.filter(held).map((v) => (v.turn ?? v.handover)!.holderUserId);
    if (new Set(holders).size !== holders.length) bad("a person with two seats");
    if (all.length !== Math.max(seatsNow(), holders.length)) bad("too many or too few seats");
    if (seatsNow() > 1) count(`${holders.length} of ${seatsNow()} seats in use`);
    const surplus = Math.max(0, holders.length - seatsNow());
    if (surplus > 0) count("over the capacity");
    let limited = 0;
    for (const v of all) {
      if (v.turn && maintenanceNow(v)) bad("a turn during maintenance");
      const offers = v.queue.filter((q) => q.offeredAt !== null).length;
      if (offers > 1 || (offers > 0 && held(v))) bad("two offers, or one while the seat is held");
      if (phaseOf(v) === "free" && v.queue.length > 0) bad("free with people waiting");
      if (v.queue.some((q) => q.userId === v.turn?.holderUserId)) bad("the holder waits in the queue");
      const anchor = limitAnchor(v);
      if (anchor !== null) limited++;
      if (anchor !== null && !v.paused && v.elapsed(anchor) >= v.d.queueTurnMs) bad("a walk-up turn over its limit");
      if (v.bookings.filter((b) => covers(b, now)).length > 1) bad("two bookings that run at once on one seat");
      if (capacity > 1 && v.turn?.kind === "walk_up" && v.bookings.some((b) => b.startAt > now)) count("a booking ahead of a walk-up");
    }
    // S-08: one waiting person limits one walk-up, unless the capacity was lowered.
    if (limited > lab.queue.length + surplus) bad(`${limited} walk-ups limited for ${lab.queue.length} waiting`);
    if (limited > 1) count("two walk-ups limited");
    // S-04: a booking whose time has come has a seat that waits for nobody else, unless a grace still runs on it.
    for (const b of lab.bookings.filter((b) => covers(b, now) && !maintenanceNow(lab as never))) {
      const phase = phaseOf(seatFor(all, b.ownerUserId));
      if (b.state === "scheduled" && phase !== "reserved" && phase !== "handover") bad(`a booking whose time has come meets ${phase}`);
    }
    // People wait only while every seat is taken, reserved or offered. Someone with a seat of their own, whose grace runs or
    // which is reserved for them, waits for that one.
    const waiting = lab.queue.find((q) => q.offeredAt === null && !holders.includes(q.userId) && !lab.bookings.some((b) => b.ownerUserId === q.userId && covers(b, now)));
    if (waiting && all.some((v) => phaseOf(v) === "free")) bad(`a free seat while ${waiting.userId} waits`);
    if (capacity === 1 && db.get("SELECT 1 FROM turns a JOIN turns b ON b.id = a.id + 1 WHERE a.ended_at IS NULL OR b.started_at < a.ended_at")) bad("turns overlap");
    if (db.get("SELECT 1 FROM turns a JOIN turns b ON b.id > a.id AND a.holder_user_id = b.holder_user_id WHERE a.ended_at IS NULL OR b.started_at < a.ended_at")) bad("a person's turns overlap");
    if (db.get("SELECT 1 FROM turns WHERE ended_at < started_at")) bad("a turn ends before it starts");
    if (db.get("SELECT 1 FROM bookings WHERE ended_at > end_at")) bad("a booking ended after its end");
    const live = "state IN ('scheduled', 'active')";
    if (capacity === 1 && db.get(`SELECT 1 FROM (SELECT * FROM bookings WHERE ${live}) a JOIN (SELECT * FROM bookings WHERE ${live}) b ON a.id < b.id AND a.start_at < b.end_at AND b.start_at < a.end_at`)) bad("bookings overlap");
    if (db.get(`SELECT 1 FROM bookings a JOIN bookings b ON a.id < b.id AND a.owner_user_id = b.owner_user_id AND a.start_at < b.end_at AND b.start_at < a.end_at WHERE a.${live} AND b.${live}`)) bad("a person's bookings overlap");
    const atOnce = db.get<{ n: number }>(`SELECT count(*) AS n FROM bookings a JOIN bookings b ON b.start_at <= a.start_at AND a.start_at < b.end_at WHERE a.${live} AND b.${live} GROUP BY a.id ORDER BY n DESC LIMIT 1`)?.n ?? 0;
    if (atOnce > seatsNow()) bad(`${atOnce} bookings at once for ${seatsNow()} seats`);
    if (atOnce > 1) count(`${atOnce} bookings at once`);

    // PA-433: a no-show had the whole no-show time, and a booking lost to an outage had less and costs nothing. Checked
    // once, because a later restart can date an outage back to the last heartbeat.
    for (const b of db.all<BookingRow>("SELECT * FROM bookings WHERE state = 'no_show' OR end_reason = 'outage'")) {
      if (closed.has(b.id)) continue;
      closed.add(b.id);
      count(b.state === "no_show" ? "no-show" : "lost booking");
      const had = t.sharing.ledger.activeElapsed(b.start_at, Math.min(now, b.end_at));
      if (had >= Math.min(NO_SHOW, b.end_at - b.start_at) !== (b.state === "no_show")) bad(`${b.state} after ${had / MIN} minutes`);
      if (b.end_reason === "outage" && [...chargedByDay(b, t.sharing.ledger, "America/Chicago").values()].some((ms) => ms > 0)) bad("a lost booking is charged");
    }

    // PA-431: agents may resume only on a machine idle for 5 minutes as far as this run saw.
    if (!all.some(idle)) busyAt = now;
    const may = buildStatus(t.ctx, people[0]!.user.id).machine.agents_may_resume;
    if (may && now - busyAt < 5 * MIN) bad("agents may resume too early");
    if (may) count("agents may resume");

    // The calendar arithmetic is slow, so the cap is checked now and then.
    const days = trace.length % 25 !== 0 ? [] : localDaySpans(now, now + 8 * 24 * HOUR, "America/Chicago").map((d) => d.day);
    for (const { user } of people) {
      const { machine } = buildStatus(t.ctx, user.id);
      const v = seatFor(all, user.id);
      if (machine.holders!.filter((h) => h.you).length !== (machine.held_by_you ? 1 : 0) || machine.held_by_you !== (t.engine.current(user.id) !== null)) bad("a status that names the wrong holder");
      if (machine.phase === "free" && (all.length === holders.length || lab.queue.some((q) => q.userId === user.id && !holders.includes(user.id)))) bad("a status that calls a full machine free");
      const freeAt = machine.free_at === null ? null : Date.parse(machine.free_at);
      if (freeAt !== null && freeAt < now - 1) bad(`free_at in the past in ${machine.phase}`);
      // PA-434: the holder has no booking of their own at that time.
      if (freeAt !== null && v.turn && v.bookings.some((b) => b.state === "scheduled" && b.ownerUserId === v.turn!.holderUserId && b.startAt <= freeAt && freeAt < b.endAt)) bad("free_at inside the holder's next booking");
      for (const ms of chargedForOwner(t.ctx, user.id, days).values()) if (ms > 5 * HOUR || ms < 0) bad("over the daily cap");
    }
    const failure = t.logLines.find((l) => /step_limit|_failed/.test(l));
    if (failure) bad(`logged ${failure}`);
  };

  const step = () => {
    const u = people[Math.floor(r() * people.length)]!.user.id;
    const s = t.sharing.scheduler;
    const now = t.clock.now();
    const minute = now - (now % MIN);
    const booking = () => t.ctx.db.get<BookingRow>("SELECT * FROM bookings WHERE owner_user_id = ? AND state IN ('scheduled', 'active') ORDER BY start_at LIMIT 1", u);
    const begun = (kind: string) => {
      if (kind === "booked") hurried = now;
      if (s.seats().filter(held).length > seatsNow()) bad("a turn beyond the capacity");
    };
    /** Each action with its weight. */
    const ops: Array<[number, string, () => unknown]> = [
      [22, `admit ${u}`, () => {
        const a = t.engine.admit(u);
        if (a.ok && a.started) begun(a.turn.kind);
        if (a.ok && r() < 0.7) replies.push(t.startReply(a.turn.id));
      }],
      [12, "reply done", () => replies.splice(Math.floor(r() * replies.length), 1)[0]?.()],
      [8, `join ${u}`, () => (s.touch(u), s.joinQueue(u))],
      [2, `leave ${u}`, () => s.leaveQueue(u)],
      [5, `stream ${u}`, () => s.setStreaming(u, r() < 0.7)],
      [7, `book ${u}`, () => {
        const startAt = Math.ceil(now / QUARTER) * QUARTER + (2 + Math.floor(r() * 5)) * QUARTER;
        createBooking(t.ctx, u, { startAt, endAt: startAt + (1 + Math.floor(r() * 5)) * QUARTER });
      }],
      [4, `extend ${u}`, () => {
        const b = booking();
        hurried = now;
        if (b) extendBooking(t.ctx, u, b.id, b.end_at + QUARTER);
      }],
      [3, `cancel ${u}`, () => {
        const b = booking();
        if (b) s.cancelBooking(b.id, r() < 0.5 ? { kind: "owner", userId: u } : { kind: "admin", userId: admin.userId });
      }],
      [5, `here ${u}`, () => begun(s.imHere(u).kind)],
      [2, `still here ${u}`, () => s.stillHere(u)],
      [2, `release ${u}`, () => t.engine.release(u)],
      [1, "maintenance mode", () => s.setMaintenanceMode(r() < 0.4, admin)],
      [1, "block", () => s.addBlock({ startAt: minute + Math.floor(r() * 60) * MIN, endAt: minute + (61 + Math.floor(r() * 30)) * MIN }, admin)],
      [1, "admin ends the turn", () => {
        const open = t.engine.open();
        const turn = open[Math.floor(r() * open.length)];
        if (turn) s.adminEndTurn(turn.id, admin);
      }],
      [3, modelUp ? "model down" : "model up", () => {
        if (modelUp) t.sharing.ledger.open("model", now);
        else t.sharing.ledger.close("model", now);
        modelUp = !modelUp;
        s.reconcile({ changed: true });
      }],
      [2, "restart", () => {
        replies = [];
        modelUp = true;
        if (r() < 0.5) t.sharing.heartbeat.beat();
        t = t.restart({ downMs: Math.floor(r() * 3) * 17 * MIN, graceful: r() < 0.5 });
        t.probe.setUp(true);
        watch();
      }],
      // The agents of three people wake at the same moment: those with a seat run and the others stay paused.
      [3, "paused agents resume", () => {
        if (!s.agentsMayResume()) return;
        const all = s.seats();
        const free = all.filter((v) => phaseOf(v) === "free").length;
        const paused = people.filter((p) => phaseOf(seatFor(all, p.user.id)) === "free").slice(0, 3);
        const got = paused.map((p) => t.engine.admit(p.user.id).ok);
        if (got.join() !== paused.map((_, i) => i < free).join() || paused.length < Math.min(free, 3)) bad(`paused agents resumed as ${got} on ${free} free seats`);
      }],
      ...(capacity === 1 ? [] : [[2, "capacity", () => {
        hurried = now;
        const open = t.engine.open().length;
        t.ctx.settings.set("machine.capacity", 1 + Math.floor(r() * 4), { kind: "setup" });
        if (t.engine.open().length !== open) bad("another number of seats ended a turn");
      }] as [number, string, () => unknown]]),
      [20, "wait", () => t.clock.advance(Math.floor(r() * r() * 40 * MIN))],
    ];
    let x = r() * ops.reduce((sum, [weight]) => sum + weight, 0);
    const [, name, act] = ops.find(([weight]) => (x -= weight) < 0)!;
    try {
      act();
    } catch (e) {
      // A refusal is an answer like any other.
      if (!(e instanceof ApiError)) bad(`${name} threw ${e}`);
    }
    trace.push(name === "wait" ? `+${((t.clock.now() - now) / MIN).toFixed(1)} min` : name);
  };

  watch();
  for (let i = 0; i < STEPS && !broken; i++) {
    step();
    check();
  }
  t.cleanup();
  return broken;
}

test.each([1, 2, 3, 4])("random use of the machine never breaks a sharing rule, with %d seats", (capacity) => {
  const seen = new Map<string, number>();
  const broken: string[] = [];
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    const failure = runSeed(seed, seen, capacity);
    if (failure) broken.push(failure);
  }
  if (SEEDS > 100) console.log(`${SEEDS * STEPS} steps`, Object.fromEntries([...seen].sort()));
  expect(broken).toEqual([]);
  // The rules of PA-431 to PA-433 were really reached.
  if (process.env.SEEDS === undefined) expect([...seen.keys()]).toEqual(expect.arrayContaining(["agents may resume", "no-show", "lost booking", capacity === 1 ? "warning booked queue" : "2 bookings at once"]));
}, 600_000);
