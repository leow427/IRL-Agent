import { afterEach, beforeEach, expect, test } from "bun:test";
import { machineBusyBody } from "../../src/scheduler/refusal";
import { buildStatus } from "../../src/scheduler/status";
import type { Turn } from "../../src/scheduler/types";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

let t: SharingTestContext;
beforeEach(() => {
  t = createSharingTestContext();
});
afterEach(() => t.cleanup());

function admitTurn(c: SharingTestContext, who: { user: { id: number } }): Turn {
  const a = c.engine.admit(who.user.id);
  if (!a.ok) throw new Error("not admitted");
  return a.turn;
}

test("S-13: after a turn ends a streaming reply is aborted at exactly 60 seconds", () => {
  const a = t.user("Person A");
  const turn = admitTurn(t, a);
  t.startReply(turn.id);
  t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("handover");
  expect(t.events(a.user.id).at(-1)).toEqual({
    type: "turn_ended",
    turn_id: turn.id,
    reason: "released",
    grace_until: new Date(t.clock.now() + 60_000).toISOString(),
  });
  t.clock.advance(60_000 - 1);
  expect(t.abortedReplies()).toBe(0);
  t.clock.advance(1);
  expect(t.abortedReplies()).toBe(1);
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("S-13: handover ends early when the last reply finishes", () => {
  const a = t.user("Person A");
  const turn = admitTurn(t, a);
  const finish = t.startReply(turn.id);
  t.engine.release(a.user.id);
  t.clock.advance(10_000);
  expect(t.sharing.scheduler.phase()).toBe("handover");
  finish();
  expect(t.sharing.scheduler.phase()).toBe("free");
  expect(t.abortedReplies()).toBe(0);
});

test("S-13: no request is accepted during handover, from anyone", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  const turn = admitTurn(t, a);
  t.startReply(turn.id);
  t.engine.release(a.user.id);
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "handover", freeAt: t.clock.now() + 60_000, queuePosition: null });
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "handover", freeAt: t.clock.now() + 60_000, queuePosition: null });
  expect(t.engine.current()).toBeNull();
});

test("a turn that ends with no reply in flight has no handover", () => {
  const a = t.user("Person A");
  const turn = admitTurn(t, a);
  t.engine.release(a.user.id);
  expect(t.sharing.scheduler.phase()).toBe("free");
  expect(t.events(a.user.id).at(-1)).toEqual({ type: "turn_ended", turn_id: turn.id, reason: "released", grace_until: null });
});

test("a refusal during handover gives the caller's place in line", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  const turn = admitTurn(t, a);
  // Raw, after A starts: on a free machine the queue would get an offer, which Task 5 applies.
  t.ctx.db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at) VALUES (?, ?, ?)", b.user.id, t.clock.now(), t.clock.now());
  t.startReply(turn.id);
  t.engine.release(a.user.id);
  expect(t.engine.admit(b.user.id)).toMatchObject({ ok: false, reason: "handover", queuePosition: 1 });
  expect(t.engine.admit(a.user.id)).toMatchObject({ ok: false, reason: "handover", queuePosition: null });
});

test("a refusal during handover gives free_at equal to the status's handover_until (owner decision)", () => {
  const a = t.user("Person A");
  const b = t.user("Person B");
  t.startReply(admitTurn(t, a).id);
  t.engine.release(a.user.id);
  const handoverUntil = buildStatus(t.ctx, b.user.id).machine.handover_until;
  expect(handoverUntil).toBe(new Date(t.clock.now() + 60_000).toISOString());
  const refused = t.engine.admit(b.user.id);
  if (refused.ok) throw new Error("admitted during handover");
  expect(refused).toMatchObject({ reason: "handover", freeAt: t.clock.now() + 60_000 });
  expect(machineBusyBody(t.ctx, refused).details).toMatchObject({ reason: "handover", free_at: handoverUntil, free_at_may_move: false });
});

test("a throwing subscriber stops neither the release nor the grace abort", () => {
  const a = t.user("Person A");
  t.sharing.scheduler.subscribe(() => {
    throw new Error("subscriber failed");
  });
  const turn = admitTurn(t, a);
  t.startReply(turn.id);
  expect(t.engine.release(a.user.id)).toMatchObject({ endReason: "released" });
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(60_000);
  expect(t.abortedReplies()).toBe(1);
  expect(t.sharing.scheduler.phase()).toBe("free");
  const failures = t.logLines.filter((l) => l.includes("scheduler.listener_failed"));
  expect(failures.length).toBeGreaterThan(0);
  expect(failures.every((l) => !l.includes("subscriber failed"))).toBe(true);
});
