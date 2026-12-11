import { afterEach, beforeEach, expect, test } from "bun:test";
import { createEngineClient } from "../../src/gateway/upstream";
import { chargedForOwner, getBooking } from "../../src/scheduler/bookings";
import { MODEL_PROBE_INTERVAL_MS } from "../../src/scheduler/model-monitor";
import type { SettingKey } from "../../src/settings";
import { startFakeEngine } from "../support/fake-engine";
import { call, TEST_ENGINE_KEY } from "../support/harness";
import { crashAndRestart, createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const at = (h: number, m = 0) => Date.UTC(2026, 11, 1, h, m);

type Person = ReturnType<SharingTestContext["user"]>;

// Each fresh context; a cleanup also closes the restarts made from it.
let opened: SharingTestContext[] = [];
afterEach(() => {
  for (const x of opened) x.cleanup();
  opened = [];
});
const fresh = (opts?: Parameters<typeof createSharingTestContext>[0]) => {
  const x = createSharingTestContext(opts);
  opened.push(x);
  return { x, a: x.user("Person A"), b: x.user("Person B") };
};

const goTo = (x: SharingTestContext, ms: number) => x.clock.advance(ms - x.clock.now());
const lastTurn = (x: SharingTestContext) =>
  x.ctx.db.get<{ holder_user_id: number; kind: string; ended_at: number | null; end_reason: string | null }>("SELECT * FROM turns ORDER BY id DESC LIMIT 1")!;

/** Two failed probes open a model outage from the first (PA-23); one success closes it. Lasts `ms` from now. */
async function modelOutage(x: SharingTestContext, ms: number) {
  x.probe.setUp(false);
  await x.sharing.model.probeOnce();
  x.clock.advance(MODEL_PROBE_INTERVAL_MS);
  await x.sharing.model.probeOnce();
  expect(x.sharing.ledger.isPaused()).toBe(true);
  x.clock.advance(ms - MODEL_PROBE_INTERVAL_MS);
  x.probe.setUp(true);
  await x.sharing.model.probeOnce();
  expect(x.sharing.ledger.isPaused()).toBe(false);
}

/** Advances to `until`, with a request from the person at least every 9 minutes. */
function keepActive(x: SharingTestContext, who: Person, until: number) {
  while (x.clock.now() < until) {
    x.clock.advance(Math.min(9 * MIN, until - x.clock.now()));
    x.engine.admit(who.user.id);
  }
}

/** Builds the state at 15:00 and returns whether the timer has fired; `due` is when it fires with no outage. */
interface Timer {
  settings?: Partial<Record<SettingKey, unknown>>;
  due: number;
  build(x: SharingTestContext, a: Person, b: Person): (x: SharingTestContext) => boolean;
}

const booked = (x: SharingTestContext, a: Person) => {
  seedBooking(x, a.user.id, at(15), at(17));
  x.engine.admit(a.user.id);
};
const queueGone = (b: Person) => (x: SharingTestContext) => x.sharing.scheduler.queuePosition(b.user.id) === null;
const noTurn = (x: SharingTestContext) => x.engine.current() === null;

const timers: Array<[string, SettingKey, Timer]> = [
  [
    "no-show",
    "booking.no_show_minutes",
    {
      due: at(15, 5),
      build(x, a) {
        const booking = seedBooking(x, a.user.id, at(15), at(17));
        return (y) => getBooking(y.ctx.db, booking.id)!.state === "no_show";
      },
    },
  ],
  ["booked quiet release", "booking.quiet_release_minutes", { due: at(15, 30), build: (x, a) => (booked(x, a), noTurn) }],
  [
    "still-there card",
    "booking.still_there_lead_minutes",
    {
      due: at(15, 25),
      build(x, a) {
        booked(x, a);
        return (y) => y.events(a.user.id).some((e) => e.type === "card" && e.card.type === "still_there");
      },
    },
  ],
  ["walk-up quiet lapse", "walk_up.quiet_minutes", { due: at(15, 10), build: (x, a) => (x.engine.admit(a.user.id), noTurn) }],
  [
    "queue turn length",
    "walk_up.queue_turn_minutes",
    {
      // Longer quiet time, so only the limit ends the turn.
      settings: { "walk_up.quiet_minutes": 60 },
      due: at(15, 15),
      build(x, a, b) {
        x.engine.admit(a.user.id);
        x.sharing.scheduler.joinQueue(b.user.id);
        x.sharing.scheduler.setStreaming(b.user.id, true);
        return noTurn;
      },
    },
  ],
  [
    "claim window",
    "queue.claim_minutes",
    {
      due: at(15, 2),
      build(x, _a, b) {
        x.sharing.scheduler.joinQueue(b.user.id);
        x.sharing.scheduler.setStreaming(b.user.id, true);
        return queueGone(b);
      },
    },
  ],
  [
    "contact timeout",
    "queue.contact_timeout_minutes",
    {
      due: at(15, 2),
      build(x, a, b) {
        x.engine.admit(a.user.id);
        // No stream open, so contact lapses.
        x.sharing.scheduler.joinQueue(b.user.id);
        return queueGone(b);
      },
    },
  ],
];

test.each(timers)("S-22: each pausable timer is extended by a model outage and by a service outage (%s)", async (_name, _key, timer) => {
  for (const run of ["model", "service"] as const) {
    let { x, a, b } = fresh({ settings: timer.settings });
    const fired = timer.build(x, a, b);
    // Mid-timer: every timer runs at least 2 minutes.
    x.clock.advance(MIN);
    if (run === "model") await modelOutage(x, 6 * MIN);
    else x = crashAndRestart(x, 6 * MIN);
    goTo(x, timer.due + 6 * MIN - 1);
    // A pass now, as a request would run one, catches a timer due early that the wake timer would not reach.
    x.sharing.scheduler.reconcile();
    expect([run, fired(x)]).toEqual([run, false]);
    x.clock.advance(1);
    expect([run, fired(x)]).toEqual([run, true]);
  }
});

test("S-22: booking start, booking end, warnings and the handover grace do not move", async () => {
  const { x: t, a, b } = fresh();
  seedBooking(t, b.user.id, at(15, 30), at(16, 30));
  t.engine.admit(a.user.id);
  const turn = t.engine.current()!;
  t.clock.advance(4 * MIN);
  // A model outage from 15:04 until after 16:30.
  t.probe.setUp(false);
  await t.sharing.model.probeOnce();
  t.clock.advance(MODEL_PROBE_INTERVAL_MS);
  await t.sharing.model.probeOnce();
  t.startReply(turn.id);
  const warnings = () => t.events(a.user.id).filter((e) => e.type === "card" && e.card.type === "booking_warning").length;
  goTo(t, at(15, 25) - 1);
  expect(warnings()).toBe(0);
  t.clock.advance(1);
  expect(warnings()).toBe(1);
  goTo(t, at(15, 29) - 1);
  expect(warnings()).toBe(1);
  t.clock.advance(1);
  expect(warnings()).toBe(2);
  goTo(t, at(15, 30) - 1);
  expect(t.engine.current()?.id).toBe(turn.id);
  t.clock.advance(1);
  expect(lastTurn(t)).toMatchObject({ end_reason: "booking_starting", ended_at: at(15, 30) });
  expect(t.sharing.scheduler.phase()).toBe("handover");
  goTo(t, at(15, 31) - 1);
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(1);
  expect(t.sharing.scheduler.phase()).toBe("reserved");
  expect(t.abortedReplies()).toBe(1);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, turn: { kind: "booked" } });
  goTo(t, at(16, 30) - 1);
  expect(t.engine.current()).toMatchObject({ holderUserId: b.user.id, kind: "booked" });
  t.clock.advance(1);
  expect(t.ctx.db.get<{ end_reason: string; ended_at: number }>("SELECT end_reason, ended_at FROM turns WHERE holder_user_id = ? AND kind = 'booked'", b.user.id)).toEqual({
    end_reason: "booking_ended_continued",
    ended_at: at(16, 30),
  });
  expect(t.sharing.ledger.isPaused()).toBe(true);
});

test("4.7: the service restarts mid-turn: the holder keeps the turn and paused timers are extended", () => {
  // Walk-up: 4 quiet minutes before the crash, 20 minutes down.
  const w = fresh();
  w.x.engine.admit(w.a.user.id);
  w.x.clock.advance(4 * MIN);
  let x = crashAndRestart(w.x, 20 * MIN);
  expect(x.engine.current()).toMatchObject({ holderUserId: w.a.user.id, kind: "walk_up" });
  expect(x.sharing.scheduler.deadlines().quietReleaseAt).toBe(at(15, 30));

  // Booked: 10 quiet minutes before the crash, 20 minutes down; the booking's end does not move.
  const { x: t, a } = fresh();
  booked(t, a);
  t.clock.advance(10 * MIN);
  x = crashAndRestart(t, 20 * MIN);
  expect(x.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  expect(x.sharing.scheduler.deadlines()).toMatchObject({ quietReleaseAt: at(15, 50), cardAt: at(15, 45), turnHardEnd: at(17) });
});

test("4.7: the service is down for 20 minutes of a booking: it ends on time and 20 minutes return to the cap", () => {
  const { x: t, a } = fresh();
  const booking = seedBooking(t, a.user.id, at(16), at(18));
  goTo(t, at(16));
  t.engine.admit(a.user.id);
  keepActive(t, a, at(16, 30));
  const x = crashAndRestart(t, 20 * MIN);
  expect(x.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "booked" });
  keepActive(x, a, at(18) - 1);
  expect(x.engine.current()?.kind).toBe("booked");
  x.clock.advance(1);
  expect(getBooking(x.ctx.db, booking.id)).toMatchObject({ state: "completed", ended_at: at(18) });
  expect(chargedForOwner(x.ctx, a.user.id, ["2026-12-01"]).get("2026-12-01")).toBe(100 * MIN);
});

test("S-22: an outage across local midnight credits each day with its own share", () => {
  // 05:00Z to 07:00Z on 2 December is 23:00 to 01:00 in the lab's time zone (UTC-6).
  const day = (h: number, m = 0) => Date.UTC(2026, 11, 2, h, m);
  const { x: t, a } = fresh({ start: day(5) });
  seedBooking(t, a.user.id, day(5), day(7));
  t.engine.admit(a.user.id);
  keepActive(t, a, day(5, 40));
  // Down from 23:40 to 00:20 local.
  const x = crashAndRestart(t, 40 * MIN);
  keepActive(x, a, day(7));
  const charged = chargedForOwner(x.ctx, a.user.id, ["2026-12-01", "2026-12-02"]);
  expect([charged.get("2026-12-01"), charged.get("2026-12-02")]).toEqual([40 * MIN, 40 * MIN]);
});

test("PA-46: a request during a model outage starts the turn and is forwarded to the engine", async () => {
  const { x: t, a } = fresh();
  const fake = await startFakeEngine({ kind: "status", status: 503 });
  try {
    t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
    t.probe.setUp(false);
    await t.sharing.model.probeOnce();
    t.clock.advance(MODEL_PROBE_INTERVAL_MS);
    await t.sharing.model.probeOnce();
    expect(t.sharing.model.available()).toBe(false);
    const res = await call(t.app, "POST", "/v1/chat/completions", { key: a.key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } });
    expect((await res.json()).error.code).toBe("model_unavailable");
    expect(fake.received).toHaveLength(1);
    expect(t.engine.current()).toMatchObject({ holderUserId: a.user.id, kind: "walk_up" });
    // The quiet lapse waits for the probe.
    expect(t.sharing.scheduler.deadlines().quietReleaseAt).toBeNull();
    t.clock.advance(30 * MIN);
    expect(t.engine.current()?.holderUserId).toBe(a.user.id);
    t.probe.setUp(true);
    await t.sharing.model.probeOnce();
    expect(t.sharing.scheduler.deadlines().quietReleaseAt).toBe(t.clock.now() + 10 * MIN);
  } finally {
    fake.stop();
  }
});
