import { afterEach, beforeEach, expect, test } from "bun:test";
import { ReleaseResponse, StatusResponse } from "@irl/shared";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

function people() {
  const alice = seedUser(t.ctx, { displayName: "Person A", studentId: "0000000" });
  const bob = seedUser(t.ctx, { displayName: "Person B", studentId: "0000001" });
  return { alice, aliceKey: seedDevice(t.ctx, alice.id).key, bob, bobKey: seedDevice(t.ctx, bob.id).key };
}

/** The fields Phase 2 adds, as they read with no queue, booking, offer or maintenance (Task 9). */
const PHASE2_MACHINE = { agents_may_resume: false, free_at: null, free_at_may_move: false, handover_until: null, offer: null, reserved: null, capacity: 1, holders: [] };
const phase2 = () => ({
  timers_paused: false,
  maintenance: { mode: false, block: null },
  your_turn: null,
  cards: [],
  queue: { entries: [], your_position: null },
  next_booking: null,
  your_last_turn: null,
  time_zone: "America/Chicago",
  now: new Date(t.clock.now()).toISOString(),
  // Phase 3: the default booking rules (Task 1).
  rules: { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5, no_show_minutes: 5, capacity: 1 },
  alerts: null,
});

const status = async (key: string) => {
  const res = await call(t.app, "GET", "/api/client/status", { key });
  expect(res.status).toBe(200);
  return StatusResponse.parse(await res.json());
};

test("status shows free, then held by you, then held by another person's name", async () => {
  const { alice, aliceKey, bobKey } = people();
  expect(await status(aliceKey)).toEqual({
    machine: { state: "free", held_by_you: false, holder: null, turn: null, ...PHASE2_MACHINE, phase: "free" },
    model: { name: "irl", available: true },
    ...phase2(),
  });

  t.ctx.turns.admit(alice.id);
  const turn = { kind: "walk_up" as const, started_at: new Date(t.clock.now()).toISOString() };
  // A later request moves last_request_at, not started_at.
  t.clock.advance(60_000);
  t.ctx.turns.admit(alice.id);
  const holder = { display_name: "Person A", ...turn, free_at: null, free_at_may_move: false };
  const held = { state: "held" as const, holder: { display_name: "Person A" }, turn, ...PHASE2_MACHINE, phase: "walk_up" as const };
  expect(await status(aliceKey)).toEqual({
    machine: { ...held, held_by_you: true, holders: [{ ...holder, you: true }] },
    model: { name: "irl", available: true },
    ...phase2(),
    your_turn: { kind: "walk_up", ends_at: null, limit_at: null, quiet_release_at: new Date(t.clock.now() + 600_000).toISOString(), still_here: false },
  });
  expect(await status(bobKey)).toEqual({ machine: { ...held, held_by_you: false, holders: [{ ...holder, you: false }] }, model: { name: "irl", available: true }, ...phase2() });
});

test("status needs a device key", async () => {
  const res = await call(t.app, "GET", "/api/client/status");
  expect(res.status).toBe(401);
});

test("POST /api/client/release returns released true for the holder", async () => {
  const { alice, aliceKey, bobKey } = people();
  t.ctx.turns.admit(alice.id);

  const other = await call(t.app, "POST", "/api/client/release", { key: bobKey });
  expect(other.status).toBe(200);
  expect(ReleaseResponse.parse(await other.json())).toEqual({ released: false });
  expect(t.ctx.turns.current()?.holderUserId).toBe(alice.id);

  const mine = await call(t.app, "POST", "/api/client/release", { key: aliceKey });
  expect(ReleaseResponse.parse(await mine.json())).toEqual({ released: true });
  expect(t.ctx.turns.current()).toBeNull();
  expect((await status(aliceKey)).machine.state).toBe("free");

  const again = await call(t.app, "POST", "/api/client/release", { key: aliceKey });
  expect(ReleaseResponse.parse(await again.json())).toEqual({ released: false });
});

test("a release that names a turn ends only that one, and one that names none ends the turn there is", async () => {
  const { alice, aliceKey } = people();
  const release = (body?: unknown) => call(t.app, "POST", "/api/client/release", { key: aliceKey, body });
  t.ctx.turns.admit(alice.id);
  const first = (await status(aliceKey)).machine.turn!.started_at;
  t.clock.advance(60_000);
  expect(await (await release({ turn_started_at: first })).json()).toEqual({ released: true });
  // No turn at all is no refusal, as for a client that names none.
  expect(await (await release({ turn_started_at: first })).json()).toEqual({ released: false });

  t.ctx.turns.admit(alice.id);
  const refused = await release({ turn_started_at: first });
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toMatchObject({ code: "invalid_state", details: { reason: "turn_not_current" } });
  expect(t.ctx.turns.current()?.holderUserId).toBe(alice.id);
  expect((await release({ turn_started_at: "yesterday" })).status).toBe(400);
  expect(t.ctx.turns.current()?.holderUserId).toBe(alice.id);
  expect(await (await release()).json()).toEqual({ released: true });
});
