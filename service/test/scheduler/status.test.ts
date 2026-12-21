import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AuditActor } from "../../src/records/audit";
import { buildStatus } from "../../src/scheduler/status";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const setup: AuditActor = { kind: "setup" };

type Person = ReturnType<SharingTestContext["user"]>;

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
const status = (who: Person) => buildStatus(t.ctx, who.user.id);

function admitTurn(who: Person) {
  const r = t.engine.admit(who.user.id);
  if (!r.ok) throw new Error(`not admitted: ${r.reason}`);
  return r.turn;
}

test("S-19: every signed-in person sees the holder, the queue with names and the next booking", () => {
  const d = t.user("Person D");
  admitTurn(a);
  s().joinQueue(b.user.id);
  s().joinQueue(c.user.id);
  const start = t.clock.now() + 120 * MIN;
  const booking = seedBooking(t, d.user.id, start, start + 60 * MIN);

  const st = status(c);
  expect(st.machine).toMatchObject({ state: "held", held_by_you: false, holder: { display_name: "Person A" }, phase: "walk_up" });
  expect(st.queue).toEqual({
    entries: [
      { position: 1, display_name: "Person B", you: false, offered: false },
      { position: 2, display_name: "Person C", you: true, offered: false },
    ],
    your_position: 2,
  });
  expect(st.next_booking).toEqual({ id: booking.id, owner: { display_name: "Person D" }, yours: false, start_at: iso(start), end_at: iso(start + 60 * MIN) });
  expect(status(d).next_booking?.yours).toBe(true);
});

test.each(["free", "walk_up", "offered", "reserved", "booked", "handover", "maintenance"] as const)("status reports phase %s", (phase) => {
  const now = t.clock.now();
  if (phase === "walk_up") admitTurn(a);
  if (phase === "offered") s().joinQueue(b.user.id);
  if (phase === "reserved" || phase === "booked") seedBooking(t, a.user.id, now, now + 60 * MIN);
  if (phase === "booked") admitTurn(a);
  if (phase === "handover") {
    t.startReply(admitTurn(a).id);
    t.engine.release(a.user.id);
  }
  if (phase === "maintenance") s().setMaintenanceMode(true, setup);

  const st = status(b);
  expect(st.machine.phase).toBe(phase);
  expect(st.machine.state).toBe(phase === "walk_up" || phase === "booked" ? "held" : "free");
  if (phase === "offered") {
    expect(st.machine.offer).toEqual({ to_you: true, display_name: "Person B", expires_at: iso(now + 2 * MIN) });
    expect(status(c).machine.offer?.to_you).toBe(false);
    expect(st.queue.entries).toEqual([{ position: 1, display_name: "Person B", you: true, offered: true }]);
  } else {
    expect(st.machine.offer).toBeNull();
  }
  if (phase === "reserved") {
    expect(st.machine.reserved).toMatchObject({ owner: { display_name: "Person A" }, yours: false, no_show_at: iso(now + 5 * MIN), end_at: iso(now + 60 * MIN) });
    expect(status(a).machine.reserved?.yours).toBe(true);
  } else {
    expect(st.machine.reserved).toBeNull();
  }
  expect(st.machine.handover_until).toBe(phase === "handover" ? iso(now + 60_000) : null);
  expect(st.maintenance.mode).toBe(phase === "maintenance");
  expect(st.machine.free_at).toBe(
    phase === "reserved" || phase === "booked" ? iso(now + 60 * MIN) : phase === "handover" ? iso(now + 60_000) : null,
  );
});

test("4.6: status carries what each footer line needs", () => {
  const now = t.clock.now();
  // "free · nothing booked until 2:00 PM"
  const later = now + 120 * MIN;
  seedBooking(t, b.user.id, later, later + 60 * MIN);
  expect(status(a).machine.phase).toBe("free");
  expect(status(a).next_booking?.start_at).toBe(iso(later));

  // "yours · 1 person waiting, 14:32 left"
  admitTurn(a);
  s().joinQueue(c.user.id);
  expect(status(a).your_turn).toEqual({ kind: "walk_up", ends_at: iso(later), limit_at: iso(now + 15 * MIN), quiet_release_at: iso(now + 10 * MIN), still_here: false });
  expect(status(a).machine).toMatchObject({ free_at: iso(now + 15 * MIN), free_at_may_move: true });
  t.engine.release(a.user.id);
  s().leaveQueue(c.user.id);

  // "yours, booked until 3:00 PM", and for a person waiting behind it, "in use until 3:00 PM · you're 1st in line"
  t.clock.advance(later - now);
  admitTurn(b);
  s().joinQueue(c.user.id);
  expect(status(b).your_turn).toMatchObject({ kind: "booked", ends_at: iso(later + 60 * MIN), limit_at: null });
  const cs = status(c);
  expect(cs.machine).toMatchObject({ phase: "booked", free_at: iso(later + 60 * MIN), free_at_may_move: true });
  expect(cs.queue.your_position).toBe(1);

  // "paused · your turn ended"
  t.engine.release(b.user.id);
  expect(status(b).your_last_turn).toEqual({ kind: "booked", ended_at: iso(t.clock.now()), reason: "released" });
  expect(status(b).time_zone).toBe("America/Chicago");
  expect(status(b).now).toBe(iso(t.clock.now()));
});

test("S-22: while paused, deadlines are null and timers_paused is true", async () => {
  const now = t.clock.now();
  s().joinQueue(b.user.id);
  expect(status(b).machine.offer?.expires_at).toBe(iso(now + 2 * MIN));
  t.probe.setUp(false);
  await t.sharing.model.probeOnce();
  await t.sharing.model.probeOnce();

  const paused = status(b);
  expect(paused.timers_paused).toBe(true);
  expect(paused.model.available).toBe(false);
  expect(paused.machine.offer).toEqual({ to_you: true, display_name: "Person B", expires_at: null });

  // The offer made during the outage was sent with no deadline and is not resent: the snapshot carries it afterwards.
  t.clock.advance(MIN);
  t.probe.setUp(true);
  await t.sharing.model.probeOnce();
  const resumed = status(b);
  expect(resumed.timers_paused).toBe(false);
  expect(resumed.model.available).toBe(true);
  expect(resumed.machine.offer?.expires_at).toBe(iso(now + 3 * MIN));

  // A walk-up turn's limit and quiet release are null while paused.
  admitTurn(b);
  s().joinQueue(c.user.id);
  t.probe.setUp(false);
  await t.sharing.model.probeOnce();
  await t.sharing.model.probeOnce();
  expect(status(b).your_turn).toMatchObject({ limit_at: null, quiet_release_at: null });
  expect(status(c).machine.free_at).toBeNull();
});

test("cards and your_turn appear only for the holder", () => {
  const now = t.clock.now();
  seedBooking(t, a.user.id, now, now + 120 * MIN);
  admitTurn(a);
  t.clock.advance(25 * MIN);
  expect(status(a).cards).toEqual([{ type: "still_there", release_at: iso(now + 30 * MIN) }]);
  expect(status(a).your_turn).toMatchObject({ kind: "booked", still_here: false });
  expect(status(b).cards).toEqual([]);
  expect(status(b).your_turn).toBeNull();

  s().stillHere(a.user.id);
  expect(status(a).cards).toEqual([]);
  expect(status(a).your_turn).toMatchObject({ still_here: true, quiet_release_at: iso(now + 60 * MIN) });
});

test("a walk-up holder's status lists the booking warnings already due", () => {
  const start = t.clock.now() + 30 * MIN;
  seedBooking(t, b.user.id, start, start + 60 * MIN);
  admitTurn(a);
  // A request every 8 minutes keeps the walk-up turn from lapsing (S-11).
  for (const step of [8, 8, 8]) {
    t.clock.advance(step * MIN);
    admitTurn(a);
  }
  expect(status(a).cards).toEqual([]);
  t.clock.advance(MIN);
  expect(status(a).cards).toEqual([{ type: "booking_warning", starts_at: iso(start), minutes_before: 5, kind: "booking" }]);
  expect(status(c).cards).toEqual([]);
});

test("status never contains a student ID, a hash or a device key", () => {
  const now = t.clock.now();
  admitTurn(a);
  s().joinQueue(b.user.id);
  seedBooking(t, c.user.id, now + 120 * MIN, now + 180 * MIN);
  const hashes = t.ctx.db
    .all<{ h: Uint8Array | string | null }>("SELECT student_id_hash AS h FROM users")
    .map((r) => (typeof r.h === "string" ? r.h : Buffer.from(r.h!).toString("hex")));
  const secrets = ["0000000", "0000001", "0000002", a.key, b.key, c.key, ...hashes];
  for (const who of [a, b, c]) {
    const json = JSON.stringify(status(who));
    for (const secret of secrets) expect(json).not.toContain(secret);
  }
});

test("status reports a covering block and the end of back-to-back blocks", () => {
  const now = t.clock.now();
  const admin: AuditActor = { kind: "user", userId: c.user.id, deviceId: null };
  const { block } = s().addBlock({ startAt: now, endAt: now + 30 * MIN }, admin);
  s().addBlock({ startAt: now + 30 * MIN, endAt: now + 60 * MIN }, admin);
  const st = status(a);
  expect(st.machine).toMatchObject({ phase: "maintenance", free_at: iso(now + 60 * MIN), free_at_may_move: false });
  expect(st.maintenance).toEqual({ mode: false, block: { id: block.id, start_at: iso(now), end_at: iso(now + 30 * MIN) } });
});

test("a block created mid-minute is reported from its stored start, as the admin calendar shows it", () => {
  const minute = t.clock.now() - (t.clock.now() % MIN);
  t.clock.advance(30_000);
  const { block } = s().addBlock({ startAt: minute, endAt: minute + 30 * MIN }, { kind: "user", userId: c.user.id, deviceId: null });
  expect(s().view().blocks[0]!.startAt).toBe(minute + 30_000);
  expect(status(a).maintenance).toEqual({ mode: false, block: { id: block.id, start_at: iso(minute), end_at: iso(minute + 30 * MIN) } });
});

test("a future block is not reported while the machine is free", () => {
  const now = t.clock.now();
  s().addBlock({ startAt: now + 30 * MIN, endAt: now + 60 * MIN }, { kind: "user", userId: c.user.id, deviceId: null });
  const st = status(a);
  expect(st.machine.phase).toBe("free");
  expect(st.maintenance).toEqual({ mode: false, block: null });
});

test("your_last_turn is only the caller's own", () => {
  admitTurn(a);
  t.engine.release(a.user.id);
  expect(status(a).your_last_turn).toMatchObject({ kind: "walk_up", reason: "released" });
  expect(status(b).your_last_turn).toBeNull();
});
