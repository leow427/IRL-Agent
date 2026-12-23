import { afterEach, beforeEach, expect, test } from "bun:test";
import type { AuditActor } from "../../src/records/audit";
import { chargedForOwner, createBooking, extendBooking, getBooking } from "../../src/scheduler/bookings";
import { listBlocks } from "../../src/scheduler/maintenance";
import { listQueue } from "../../src/scheduler/queue";
import { buildStatus } from "../../src/scheduler/status";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const at = (h: number, m = 0, s = 0) => Date.UTC(2026, 11, 1, h, m, s);
const iso = (ms: number) => new Date(ms).toISOString();

type Person = ReturnType<SharingTestContext["user"]>;

let t: SharingTestContext;
let a: Person;
let b: Person;
let c: Person;
let admin: AuditActor;
beforeEach(() => {
  t = createSharingTestContext();
  [a, b, c] = [t.user("Person A"), t.user("Person B"), t.user("Person C")];
  admin = { kind: "user", userId: c.user.id, deviceId: null };
});
afterEach(() => t.cleanup());

const s = () => t.sharing.scheduler;
const goTo = (ms: number) => t.clock.advance(ms - t.clock.now());
const charged = (who: Person) => chargedForOwner(t.ctx, who.user.id, ["2026-12-01"]).get("2026-12-01");
const lastTurn = () => t.ctx.db.get<{ id: number; end_reason: string | null; ended_at: number | null }>("SELECT * FROM turns ORDER BY id DESC LIMIT 1")!;
const audit = (action: string) =>
  t.ctx.db.all<{ target_kind: string | null; target_id: string | null; details: string; actor_user_id: number | null }>(
    "SELECT target_kind, target_id, details, actor_user_id FROM audit_log WHERE action = ? ORDER BY id",
    action,
  );
const cancelledNotice = (who: Person, bookingId: number) =>
  t.events(who.user.id).filter((e) => e.type === "booking_cancelled" && e.booking_id === bookingId);

function admitTurn(who: Person) {
  const r = t.engine.admit(who.user.id);
  if (!r.ok) throw new Error(`not admitted: ${r.reason}`);
  return r.turn;
}

/** Advances to `until`, with a request from the person at least every 9 minutes. */
function keepActive(who: Person, until: number) {
  while (t.clock.now() < until) {
    t.clock.advance(Math.min(9 * MIN, until - t.clock.now()));
    t.engine.admit(who.user.id);
  }
}

test("S-20: a maintenance block cancels overlapping bookings, credits them and notifies their owners", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  const bb = seedBooking(t, b.user.id, at(17, 30), at(18, 30));
  const later = seedBooking(t, a.user.id, at(18), at(19));
  // Ends exactly at the block's start (seeded, so the overlap with A's booking is not checked).
  const before = seedBooking(t, c.user.id, at(16), at(16, 30));
  const { block, cancelledBookingIds } = s().addBlock({ startAt: at(16, 30), endAt: at(18) }, admin);
  expect(cancelledBookingIds).toEqual([ba.id, bb.id]);
  for (const id of [ba.id, bb.id]) {
    expect(getBooking(t.ctx.db, id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(15) });
  }
  // Bookings that meet the block at either end are untouched.
  expect(getBooking(t.ctx.db, later.id)!.state).toBe("scheduled");
  expect(getBooking(t.ctx.db, before.id)!.state).toBe("scheduled");
  // Neither had started, so nothing is charged (PA-25) beyond A's later booking.
  expect(charged(a)).toBe(60 * MIN);
  expect(charged(b)).toBe(0);
  expect(cancelledNotice(a, ba.id)).toEqual([{ type: "booking_cancelled", booking_id: ba.id, by: "maintenance" }]);
  expect(cancelledNotice(b, bb.id)).toEqual([{ type: "booking_cancelled", booking_id: bb.id, by: "maintenance" }]);
  expect(audit("maintenance.block_created")).toEqual([
    {
      target_kind: "maintenance_block",
      target_id: String(block.id),
      details: JSON.stringify({ cancelled_count: 2, end_at: iso(at(18)), start_at: iso(at(16, 30)) }),
      actor_user_id: c.user.id,
    },
  ]);
});

test("a block over a running booking ends its booked turn with the grace and charges the time held", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(18));
  goTo(at(16));
  const turn = admitTurn(a);
  t.startReply(turn.id);
  goTo(at(16, 20));
  expect(s().addBlock({ startAt: at(16, 30), endAt: at(17) }, admin).cancelledBookingIds).toEqual([ba.id]);
  expect(getBooking(t.ctx.db, ba.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(16, 20) });
  expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: "booking_cancelled", ended_at: at(16, 20) });
  expect(s().phase()).toBe("handover");
  expect(charged(a)).toBe(20 * MIN);
  t.clock.advance(60_000);
  expect(t.abortedReplies()).toBe(1);
  expect(s().phase()).toBe("free");
});

test("S-20: no turn starts inside a block and a walk-up turn ends at its start after warnings", () => {
  admitTurn(a);
  s().addBlock({ startAt: at(15, 30), endAt: at(16, 30) }, admin);
  keepActive(a, at(15, 30) - 1);
  const warnings = t.events(a.user.id).filter((e) => e.type === "card");
  expect(warnings).toEqual([
    { type: "card", card: { type: "booking_warning", starts_at: iso(at(15, 30)), minutes_before: 5, kind: "maintenance" } },
    { type: "card", card: { type: "booking_warning", starts_at: iso(at(15, 30)), minutes_before: 1, kind: "maintenance" } },
  ]);
  expect(buildStatus(t.ctx, a.user.id).cards).toContainEqual({ type: "booking_warning", starts_at: iso(at(15, 30)), minutes_before: 1, kind: "maintenance" });
  t.clock.advance(1);
  expect(lastTurn()).toMatchObject({ end_reason: "maintenance", ended_at: at(15, 30) });
  expect(s().phase()).toBe("maintenance");
  for (const who of [a, b]) {
    expect(t.engine.admit(who.user.id)).toMatchObject({ ok: false, reason: "maintenance", freeAt: at(16, 30) });
  }
  goTo(at(16, 30));
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, turn: { kind: "walk_up" } });
});

test("S-20: bookings and extensions cannot overlap a block", () => {
  const { block } = s().addBlock({ startAt: at(17), endAt: at(18) }, admin);
  const refused = expect.objectContaining({ code: "booking_refused", details: expect.objectContaining({ reason: "maintenance" }) });
  expect(() => createBooking(t.ctx, a.user.id, { startAt: at(16), endAt: at(17, 15) })).toThrow(refused);
  expect(() => createBooking(t.ctx, a.user.id, { startAt: at(17, 45), endAt: at(18, 15) })).toThrow(refused);
  expect(() => createBooking(t.ctx, a.user.id, { startAt: at(16), endAt: at(17, 15) })).toThrow("That time overlaps maintenance. Nothing was booked.");
  // Meeting the block exactly is allowed.
  const ok = createBooking(t.ctx, a.user.id, { startAt: at(16), endAt: at(17) });
  expect(() => extendBooking(t.ctx, a.user.id, ok.id, at(17, 15))).toThrow(refused);
  expect(() => extendBooking(t.ctx, a.user.id, ok.id, at(17, 15))).toThrow("That time overlaps maintenance. Your booking was not extended.");
  // A removed block no longer holds its time.
  s().removeBlock(block.id, admin);
  expect(extendBooking(t.ctx, a.user.id, ok.id, at(17, 15)).end_at).toBe(at(17, 15));
});

test("block times must be whole minutes, end after the start and start no earlier than the current minute", () => {
  t.clock.advance(30_000);
  const bad = expect.objectContaining({ code: "invalid_request" });
  expect(() => s().addBlock({ startAt: at(16), endAt: at(16) }, admin)).toThrow(bad);
  expect(() => s().addBlock({ startAt: at(16), endAt: at(16, 30, 1) }, admin)).toThrow(bad);
  expect(() => s().addBlock({ startAt: at(16, 0, 30), endAt: at(17) }, admin)).toThrow(bad);
  expect(() => s().addBlock({ startAt: at(14, 59), endAt: at(16) }, admin)).toThrow(bad);
  expect(listBlocks(t.ctx.db, { from: 0, includeRemoved: true })).toEqual([]);
  // The current minute is allowed.
  expect(s().addBlock({ startAt: at(15), endAt: at(16) }, admin).block).toMatchObject({ start_at: at(15), end_at: at(16) });
});

test("4.7: maintenance mode switched on mid-turn lets the reply finish within 60 seconds, then no turn starts until it is off", () => {
  const turn = admitTurn(a);
  t.startReply(turn.id);
  t.clock.advance(5 * MIN);
  s().setMaintenanceMode(true, admin);
  expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: "maintenance", ended_at: at(15, 5) });
  expect(t.events(a.user.id).at(-1)).toEqual({ type: "turn_ended", turn_id: turn.id, reason: "maintenance", grace_until: iso(at(15, 6)) });
  expect(s().phase()).toBe("handover");
  t.clock.advance(60_000 - 1);
  expect(t.abortedReplies()).toBe(0);
  t.clock.advance(1);
  expect(t.abortedReplies()).toBe(1);
  expect(s().phase()).toBe("maintenance");
  for (const who of [a, b]) {
    expect(t.engine.admit(who.user.id)).toMatchObject({ ok: false, reason: "maintenance", freeAt: null });
  }
  t.clock.advance(30 * MIN);
  expect(t.engine.current()).toBeNull();
  s().setMaintenanceMode(false, admin);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: true, turn: { kind: "walk_up" } });
  expect(audit("maintenance.mode_changed").map((r) => r.details)).toEqual(['{"on":true}', '{"on":false}']);
});

test("maintenance suspends offers and the queue resumes when it ends", () => {
  admitTurn(a);
  s().joinQueue(b.user.id);
  s().setStreaming(b.user.id, true);
  t.engine.release(a.user.id);
  expect(s().phase()).toBe("offered");
  s().setMaintenanceMode(true, admin);
  expect(s().phase()).toBe("maintenance");
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: null }]);
  t.clock.advance(10 * MIN);
  // The claim window does not run out while the offer is withdrawn: B is still first.
  expect(s().queuePosition(b.user.id)).toBe(1);
  s().setMaintenanceMode(false, admin);
  expect(s().phase()).toBe("offered");
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: at(15, 10) }]);
  expect(t.events(b.user.id).filter((e) => e.type === "offer")).toHaveLength(2);
});

test("removing a block does not restore cancelled bookings", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  const { block } = s().addBlock({ startAt: at(16, 30), endAt: at(17, 30) }, admin);
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("cancelled");
  t.clock.advance(MIN);
  expect(s().removeBlock(block.id, admin)).toMatchObject({ id: block.id, removed_at: at(15, 1) });
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("cancelled");
  expect(listBlocks(t.ctx.db, { from: t.clock.now() })).toEqual([]);
  expect(listBlocks(t.ctx.db, { from: t.clock.now(), includeRemoved: true })).toMatchObject([{ id: block.id, removed_at: at(15, 1) }]);
  expect(audit("maintenance.block_removed")).toMatchObject([{ target_kind: "maintenance_block", target_id: String(block.id) }]);
  // Removing it again finds nothing.
  expect(() => s().removeBlock(block.id, admin)).toThrow(expect.objectContaining({ code: "not_found" }));
  goTo(at(16));
  expect(s().phase()).toBe("free");
});

test("4.3: the booking whose turn the maintenance switch ends is cancelled, credited and not a no-show", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(18));
  goTo(at(16));
  const turn = admitTurn(a);
  t.startReply(turn.id);
  goTo(at(16, 40));
  s().setMaintenanceMode(true, admin);
  expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: "maintenance", ended_at: at(16, 40) });
  expect(getBooking(t.ctx.db, ba.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(16, 40), cancelled_by_user_id: null });
  expect(charged(a)).toBe(40 * MIN);
  expect(cancelledNotice(a, ba.id)).toEqual([{ type: "booking_cancelled", booking_id: ba.id, by: "maintenance" }]);
  expect(s().phase()).toBe("handover");
  t.clock.advance(60_000);
  expect(t.abortedReplies()).toBe(1);
  expect(s().phase()).toBe("maintenance");
  goTo(at(18, 30));
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("cancelled");
});

test("4.3: a booking that would start while the maintenance switch is on is cancelled at its start", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  goTo(at(15, 30));
  s().setMaintenanceMode(true, admin);
  goTo(at(16) - 1);
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("scheduled");
  t.clock.advance(1);
  expect(getBooking(t.ctx.db, ba.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(16) });
  expect(charged(a)).toBe(0);
  expect(cancelledNotice(a, ba.id)).toEqual([{ type: "booking_cancelled", booking_id: ba.id, by: "maintenance" }]);
  expect(t.events(a.user.id).some((e) => e.type === "booking_ready")).toBe(false);
  goTo(at(17, 30));
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("cancelled");
});

test("4.3: turning the maintenance switch on during a reserved window cancels the booking", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  goTo(at(16, 2));
  expect(s().phase()).toBe("reserved");
  s().setMaintenanceMode(true, admin);
  expect(getBooking(t.ctx.db, ba.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(16, 2) });
  expect(charged(a)).toBe(2 * MIN);
  expect(cancelledNotice(a, ba.id)).toHaveLength(1);
});

test("turning the maintenance switch off restores no cancelled booking", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  goTo(at(16, 2));
  s().setMaintenanceMode(true, admin);
  s().setMaintenanceMode(false, admin);
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("cancelled");
  expect(s().phase()).toBe("free");
  // The owner may walk up like anyone else; the booking stays cancelled.
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: true, turn: { kind: "walk_up" } });
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("cancelled");
});

test("setting the switch to its current value changes and audits nothing", () => {
  s().setMaintenanceMode(false, admin);
  expect(audit("maintenance.mode_changed")).toEqual([]);
  s().setMaintenanceMode(true, admin);
  s().setMaintenanceMode(true, admin);
  expect(audit("maintenance.mode_changed")).toHaveLength(1);
});

/** Makes the next audit insert of `action` fail, as a full disk or a broken chain would. */
const failAudit = (action: string) =>
  t.ctx.db.run(`CREATE TRIGGER "fail_${action}" BEFORE INSERT ON audit_log WHEN NEW.action = '${action}' BEGIN SELECT RAISE(ABORT, 'audit failed'); END`);

test("a block whose audit fails leaves no block, no cancellation and no ended turn", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(18));
  const bb = seedBooking(t, b.user.id, at(18), at(19));
  goTo(at(16));
  const turn = admitTurn(a);
  failAudit("maintenance.block_created");
  expect(() => s().addBlock({ startAt: at(16, 30), endAt: at(18, 30) }, admin)).toThrow();
  expect(listBlocks(t.ctx.db, { from: 0, includeRemoved: true })).toEqual([]);
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("active");
  expect(getBooking(t.ctx.db, bb.id)!.state).toBe("scheduled");
  expect(t.engine.current()?.id).toBe(turn.id);
  expect(t.events(a.user.id).some((e) => e.type === "booking_cancelled")).toBe(false);
  expect(t.events(b.user.id).some((e) => e.type === "booking_cancelled")).toBe(false);
});

test("removing a block that covers now ends maintenance and offers the machine to the first in line at once", () => {
  const { block } = s().addBlock({ startAt: at(15), endAt: at(16) }, admin);
  s().joinQueue(b.user.id);
  s().setStreaming(b.user.id, true);
  expect(s().phase()).toBe("maintenance");
  t.clock.advance(5 * MIN);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "maintenance", queuePosition: 1 });
  s().removeBlock(block.id, admin);
  expect(s().phase()).toBe("offered");
  expect(listQueue(t.ctx.db)).toMatchObject([{ user_id: b.user.id, offered_at: at(15, 5) }]);
});

test("A-4: maintenance and admin commands apply transitions already due first", () => {
  const turn = admitTurn(a);
  // The walk-up quiet lapse is due, but its timer has not fired yet.
  t.clock.jump(10 * MIN);
  expect(() => s().adminEndTurn(turn.id, admin)).toThrow(expect.objectContaining({ code: "invalid_state", details: { reason: "turn_not_current" } }));
  expect(audit("turn.ended")).toEqual([]);
  expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: "walk_up_quiet" });

  const second = admitTurn(a);
  t.clock.jump(10 * MIN);
  s().setMaintenanceMode(true, admin);
  expect(lastTurn()).toMatchObject({ id: second.id, end_reason: "walk_up_quiet" });
  s().setMaintenanceMode(false, admin);

  const third = admitTurn(a);
  t.clock.jump(10 * MIN);
  s().addBlock({ startAt: t.clock.now(), endAt: t.clock.now() + 60 * MIN }, admin);
  expect(lastTurn()).toMatchObject({ id: third.id, end_reason: "walk_up_quiet" });
});

test("A-4: removing a block applies its start first if it was already due", () => {
  const turn = admitTurn(a);
  const { block } = s().addBlock({ startAt: at(15, 5), endAt: at(16) }, admin);
  t.engine.admit(a.user.id);
  // The block's start is due, but its timer has not fired yet.
  t.clock.jump(5 * MIN);
  s().removeBlock(block.id, admin);
  expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: "maintenance", ended_at: at(15, 5) });
});

test("a block that starts in the current minute ends a walk-up turn at once", () => {
  const turn = admitTurn(a);
  t.clock.advance(30_000);
  expect(s().addBlock({ startAt: at(15), endAt: at(16) }, admin).cancelledBookingIds).toEqual([]);
  expect(lastTurn()).toMatchObject({ id: turn.id, end_reason: "maintenance", ended_at: at(15, 0, 30) });
});

test("4.3: a booking whose start passes during a late wake with the switch on is charged nothing", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  goTo(at(15, 30));
  s().setMaintenanceMode(true, admin);
  // The wake fires 3 minutes late.
  t.clock.jump(at(16, 3) - t.clock.now());
  t.clock.advance(0);
  expect(getBooking(t.ctx.db, ba.id)).toMatchObject({ state: "cancelled", end_reason: "maintenance", ended_at: at(16) });
  expect(charged(a)).toBe(0);
});

test("the maintenance refusal says when maintenance ends: null while the switch is on, else the end of back-to-back blocks", () => {
  s().addBlock({ startAt: at(15), endAt: at(16) }, admin);
  s().addBlock({ startAt: at(16), endAt: at(17) }, admin);
  s().addBlock({ startAt: at(17), endAt: at(18) }, admin);
  s().addBlock({ startAt: at(18, 30), endAt: at(19) }, admin);
  t.clock.advance(30 * MIN);
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "maintenance", freeAt: at(18) });
  s().setMaintenanceMode(true, admin);
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "maintenance", freeAt: null });
});

test("an admin command whose audit fails changes nothing", () => {
  const ba = seedBooking(t, a.user.id, at(16), at(17));
  const turn = admitTurn(a);
  failAudit("turn.ended");
  expect(() => s().adminEndTurn(turn.id, admin)).toThrow();
  expect(t.engine.current()?.id).toBe(turn.id);

  failAudit("maintenance.mode_changed");
  expect(() => s().setMaintenanceMode(true, admin)).toThrow();
  expect(s().phase()).toBe("walk_up");
  expect(t.sharing.scheduler.view().maintenanceMode).toBe(false);

  const { block } = s().addBlock({ startAt: at(18), endAt: at(19) }, admin);
  failAudit("maintenance.block_removed");
  expect(() => s().removeBlock(block.id, admin)).toThrow();
  expect(listBlocks(t.ctx.db, { from: 0 })).toMatchObject([{ id: block.id, removed_at: null }]);
  expect(getBooking(t.ctx.db, ba.id)!.state).toBe("scheduled");
});

test("during maintenance I'm here and I'm still here are refused with the maintenance reason", () => {
  seedBooking(t, a.user.id, at(16), at(17));
  goTo(at(15, 30));
  s().setMaintenanceMode(true, admin);
  goTo(at(16, 1));
  const refused = expect.objectContaining({ code: "invalid_state", details: { reason: "maintenance" } });
  // Before not_reserved and no_card.
  for (const who of [a, b]) {
    expect(() => s().imHere(who.user.id)).toThrow(refused);
    expect(() => s().stillHere(who.user.id)).toThrow(refused);
  }
  s().setMaintenanceMode(false, admin);
  s().addBlock({ startAt: at(16, 1), endAt: at(17) }, admin);
  expect(() => s().imHere(a.user.id)).toThrow(refused);
  expect(() => s().stillHere(a.user.id)).toThrow(refused);
});

test("F-1: the model monitor does not wake the engine during maintenance mode or a maintenance block", async () => {
  let wakes = 0;
  const w = createSharingTestContext({ wake: () => (wakes++, Promise.resolve()) });
  try {
    const actor: AuditActor = { kind: "user", userId: w.user("Person C").user.id, deviceId: null };
    const failTwice = async () => {
      for (let i = 0; i < 2; i++) await w.sharing.model.probeOnce();
    };
    w.probe.setUp(false);
    w.sharing.scheduler.setMaintenanceMode(true, actor);
    await failTwice();
    expect(w.sharing.model.available()).toBe(false);
    expect(wakes).toBe(0);
    w.sharing.scheduler.setMaintenanceMode(false, actor);
    w.sharing.scheduler.addBlock({ startAt: w.clock.now(), endAt: w.clock.now() + 60 * MIN }, actor);
    await failTwice();
    expect(wakes).toBe(0);
    w.clock.advance(60 * MIN);
    await w.sharing.model.probeOnce();
    expect(wakes).toBe(1);
  } finally {
    w.cleanup();
  }
});
