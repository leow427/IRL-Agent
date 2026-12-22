import { afterEach, expect, test } from "bun:test";
import { ApiError } from "../../src/errors";
import { chargedByDay, chargedForOwner, createBooking, extendBooking, getBooking, type BookingRow } from "../../src/scheduler/bookings";
import { localDaySpans } from "../../src/scheduler/lab-time";
import { idle, limitAnchor, maintenanceNow, nextAction, phaseOf } from "../../src/scheduler/machine";
import { buildStatus } from "../../src/scheduler/status";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";
import { cleanupTestDbs } from "../support/test-db";

/**
 * Random people, bookings, replies, outages, maintenance and restarts, with the rules of section 4 checked after every
 * step. The seeds are fixed. A failure names its seed, and `SEEDS=1 FROM=<seed>` runs that one alone. A longer run by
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

/** Runs one seed and returns the first broken rule, or null. `seen` counts what the run reached. */
function runSeed(seed: number, seen: Map<string, number>): string | null {
  const r = rng(seed * 7919 + 1);
  let t: SharingTestContext = createSharingTestContext({ background: r() < 0.3, start: Date.UTC(2026, 11, 1, 15) + Math.floor(r() * 24) * QUARTER });
  const people = ["A", "B", "C", "D"].map((n) => t.user(n));
  const admin = { kind: "user" as const, userId: people[3]!.user.id, deviceId: people[3]!.device.id };
  const trace: string[] = [];
  let broken: string | null = null;
  const bad = (what: string) => void (broken ??= `seed ${seed}, step ${trace.length}: ${what}\n  ${trace.slice(-12).join(" | ")}`);
  const count = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);
  let replies: Array<() => void> = [];
  let modelUp = true;
  /** When the machine was last seen not idle. */
  let busyAt = t.clock.now();
  let warned = new Set<string>();
  const closed = new Set<number>();

  const watch = () => {
    busyAt = t.clock.now();
    warned = new Set();
    t.sharing.scheduler.subscribe((e) => {
      const v = t.sharing.scheduler.view();
      if (!idle(v)) busyAt = v.now;
      if (e.type !== "notify" || e.event.type !== "card" || e.event.card.type !== "booking_warning") return;
      // PA-432: a warning is given once, to the holder, and the turn ends at the time it names if nothing changes.
      const { starts_at, minutes_before, kind } = e.event.card;
      const key = `${v.turn?.id} ${starts_at} ${minutes_before}`;
      if (warned.has(key)) bad(`warned twice: ${key}`);
      warned.add(key);
      count(`warning ${v.turn?.kind} ${kind}`);
      if (e.userId !== v.turn?.holderUserId) bad("a warning to someone who does not hold the machine");
      const then = nextAction({ ...v, now: Date.parse(starts_at), paused: true, elapsed: () => 0, dueAt: () => null });
      if (then?.type !== "end_turn") bad(`a warning of an end that does not come: ${then?.type}`);
    });
  };

  const check = () => {
    const v = t.sharing.scheduler.view();
    const { db } = t.ctx;
    const due = nextAction(v);
    if (due) bad(`an action is still due after the pass: ${due.type}`);
    const open = db.all<{ id: number }>("SELECT id FROM turns WHERE ended_at IS NULL");
    if (open.length > 1) bad("two open turns");
    if (open[0]?.id !== t.engine.current()?.id) bad("memory and database disagree on the turn");
    if (db.all("SELECT 1 FROM bookings WHERE state = 'active'").length !== (v.turn?.kind === "booked" ? 1 : 0)) bad("an active booking without its turn, or a booked turn without its booking");
    if (v.turn && maintenanceNow(v)) bad("a turn during maintenance");
    const offers = v.queue.filter((q) => q.offeredAt !== null).length;
    if (offers > 1 || (offers > 0 && v.turn)) bad("two offers, or one while the machine is held");
    if (phaseOf(v) === "free" && v.queue.length > 0) bad("free with people waiting");
    if (v.queue.some((q) => q.userId === v.turn?.holderUserId)) bad("the holder waits in the queue");
    const anchor = limitAnchor(v);
    if (anchor !== null && !v.paused && v.elapsed(anchor) >= v.d.queueTurnMs) bad("a walk-up turn over its limit");
    if (db.get("SELECT 1 FROM turns a JOIN turns b ON b.id = a.id + 1 WHERE a.ended_at IS NULL OR b.started_at < a.ended_at")) bad("turns overlap");
    if (db.get("SELECT 1 FROM turns WHERE ended_at < started_at")) bad("a turn ends before it starts");
    if (db.get("SELECT 1 FROM bookings WHERE ended_at > end_at")) bad("a booking ended after its end");
    const live = "state IN ('scheduled', 'active')";
    if (db.get(`SELECT 1 FROM (SELECT * FROM bookings WHERE ${live}) a JOIN (SELECT * FROM bookings WHERE ${live}) b ON a.id < b.id AND a.start_at < b.end_at AND b.start_at < a.end_at`)) bad("bookings overlap");

    // PA-433: a no-show had the whole no-show time, and a booking lost to an outage had less and costs nothing. Checked
    // once, because a later restart can date an outage back to the last heartbeat.
    for (const b of db.all<BookingRow>("SELECT * FROM bookings WHERE state = 'no_show' OR end_reason = 'outage'")) {
      if (closed.has(b.id)) continue;
      closed.add(b.id);
      count(b.state === "no_show" ? "no-show" : "lost booking");
      const had = t.sharing.ledger.activeElapsed(b.start_at, Math.min(v.now, b.end_at));
      if (had >= Math.min(NO_SHOW, b.end_at - b.start_at) !== (b.state === "no_show")) bad(`${b.state} after ${had / MIN} minutes`);
      if (b.end_reason === "outage" && [...chargedByDay(b, t.sharing.ledger, "America/Chicago").values()].some((ms) => ms > 0)) bad("a lost booking is charged");
    }

    // PA-431: agents may resume only on a machine idle for 5 minutes as far as this run saw.
    if (!idle(v)) busyAt = v.now;
    const may = buildStatus(t.ctx, people[0]!.user.id).machine.agents_may_resume;
    if (may && v.now - busyAt < 5 * MIN) bad("agents may resume too early");
    if (may) count("agents may resume");

    // The calendar arithmetic is slow, so the cap is checked now and then.
    const days = trace.length % 25 !== 0 ? [] : localDaySpans(v.now, v.now + 8 * 24 * HOUR, "America/Chicago").map((d) => d.day);
    for (const { user } of people) {
      const { machine } = buildStatus(t.ctx, user.id);
      const freeAt = machine.free_at === null ? null : Date.parse(machine.free_at);
      if (freeAt !== null && freeAt < v.now - 1) bad(`free_at in the past in ${machine.phase}`);
      // PA-434: the holder has no booking of their own at that time.
      if (freeAt !== null && v.turn && v.bookings.some((b) => b.state === "scheduled" && b.ownerUserId === v.turn!.holderUserId && b.startAt <= freeAt && freeAt < b.endAt)) bad("free_at inside the holder's next booking");
      for (const ms of chargedForOwner(t.ctx, user.id, days).values()) if (ms > 5 * HOUR || ms < 0) bad("over the daily cap");
    }
    const failure = t.logLines.find((l) => /step_limit|_failed/.test(l));
    if (failure) bad(`logged ${failure}`);
  };

  const step = () => {
    const u = people[Math.floor(r() * 4)]!.user.id;
    const s = t.sharing.scheduler;
    const now = t.clock.now();
    const minute = now - (now % MIN);
    const booking = () => t.ctx.db.get<BookingRow>("SELECT * FROM bookings WHERE owner_user_id = ? AND state IN ('scheduled', 'active') ORDER BY start_at LIMIT 1", u);
    /** Each action with its weight. */
    const ops: Array<[number, string, () => unknown]> = [
      [22, `admit ${u}`, () => {
        const a = t.engine.admit(u);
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
        if (b) extendBooking(t.ctx, u, b.id, b.end_at + QUARTER);
      }],
      [3, `cancel ${u}`, () => {
        const b = booking();
        if (b) s.cancelBooking(b.id, r() < 0.5 ? { kind: "owner", userId: u } : { kind: "admin", userId: admin.userId });
      }],
      [5, `here ${u}`, () => s.imHere(u)],
      [2, `still here ${u}`, () => s.stillHere(u)],
      [2, `release ${u}`, () => t.engine.release(u)],
      [1, "maintenance mode", () => s.setMaintenanceMode(r() < 0.4, admin)],
      [1, "block", () => s.addBlock({ startAt: minute + Math.floor(r() * 60) * MIN, endAt: minute + (61 + Math.floor(r() * 30)) * MIN }, admin)],
      [1, "admin ends the turn", () => {
        const turn = t.engine.current();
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
      // The agents of three people wake at the same moment: one runs and the others stay paused.
      [3, "paused agents resume", () => {
        if (!s.agentsMayResume()) return;
        const got = people.slice(0, 3).map((p) => t.engine.admit(p.user.id).ok);
        if (got.join() !== "true,false,false") bad(`paused agents resumed as ${got}`);
      }],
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

test("random use of the machine never breaks a sharing rule", () => {
  const seen = new Map<string, number>();
  const broken: string[] = [];
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    const failure = runSeed(seed, seen);
    if (failure) broken.push(failure);
  }
  if (SEEDS > 100) console.log(`${SEEDS * STEPS} steps`, Object.fromEntries([...seen].sort()));
  expect(broken).toEqual([]);
  // The rules of PA-431 to PA-433 were really reached.
  if (process.env.SEEDS === undefined) expect([...seen.keys()]).toEqual(expect.arrayContaining(["agents may resume", "no-show", "lost booking", "warning booked queue"]));
}, 600_000);
