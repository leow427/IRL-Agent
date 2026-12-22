import { afterEach, beforeEach, expect, test } from "bun:test";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import { createEngineClient } from "../../src/gateway/upstream";
import { sseCompletion, startFakeEngine, type FakeBehaviour } from "../support/fake-engine";
import { call, TEST_ENGINE_KEY } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";
import { until } from "../support/wait";

let t: SharingTestContext;
let fakes: Array<() => void> = [];
beforeEach(() => {
  t = createSharingTestContext();
});
afterEach(() => {
  for (const stop of fakes) stop();
  fakes = [];
  t.cleanup();
});

async function useFake(b: FakeBehaviour) {
  const fake = await startFakeEngine(b);
  fakes.push(fake.stop);
  t.ctx.engine = createEngineClient({ baseUrl: fake.baseUrl, apiKey: TEST_ENGINE_KEY });
  return fake;
}

const chat = (key: string) => call(t.app, "POST", "/v1/chat/completions", { key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } });
const requestRows = () => t.ctx.db.all<{ turn_id: number | null; outcome: string; error_code: string | null }>("SELECT turn_id, outcome, error_code FROM requests ORDER BY id");

test("S-13: a hung upstream reply is cut 60 seconds after the turn ends", async () => {
  // No first byte, so the 300-second first-byte timeout cannot fire first.
  const fake = await useFake({ kind: "hang" });
  const a = t.user("Person A");
  const pending = chat(a.key);
  await until(() => fake.received.length === 1);
  expect(await (await call(t.app, "POST", "/api/client/release", { key: a.key })).json()).toEqual({ released: true });
  expect(t.sharing.scheduler.phase()).toBe("handover");
  t.clock.advance(60_000 - 1);
  expect(fake.aborted()).toBe(0);
  t.clock.advance(1);
  await until(() => fake.aborted() === 1);
  const res = await pending;
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect((await res.json()).error.code).toBe("turn_ended");
  expect(requestRows()).toEqual([{ turn_id: expect.any(Number), outcome: "cancelled", error_code: "turn_ended" }]);
  expect(t.sharing.scheduler.phase()).toBe("free");
});

test("4.7: the holder's parallel requests are served one at a time and a waiting one survives a turn handoff to the same person", async () => {
  const reply = sseCompletion("hi") as Extract<FakeBehaviour, { kind: "sse" }>;
  const fake = await useFake({ kind: "sse", events: [reply.events[0]!], hold: true });
  const a = t.user("Person A");
  const first = chat(a.key);
  await until(() => fake.received.length === 1);
  const second = chat(a.key);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  const oldTurn = t.engine.current()!;
  // A simulated PA-32 conversion: the turn row ends and another starts for the same person, with no handover.
  t.engine.endTurn(oldTurn.id, "booking_started_own");
  const admitted = t.engine.admit(a.user.id);
  if (!admitted.ok) throw new Error("not admitted");
  expect(admitted.turn.id).not.toBe(oldTurn.id);
  fake.finishHeld();
  expect((await first).status).toBe(200);
  // A-3: the waiting request reaches the engine under the new turn.
  await until(() => fake.received.length === 2);
  fake.finishHeld();
  expect((await second).status).toBe(200);
  expect(requestRows().map((r) => r.turn_id)).toEqual([oldTurn.id, admitted.turn.id]);
});

test("PA-407: a request refused because its turn ended carries no Retry-After, also while the engine is not loaded", async () => {
  const fake = await useFake({ kind: "hang" });
  const a = t.user("Person A");
  const first = chat(a.key);
  await until(() => fake.received.length === 1);
  const second = chat(a.key);
  await until(() => t.ctx.upstreamSlot.waiting() === 1);
  t.probe.setState("unreachable");
  await t.sharing.model.probeOnce();
  await call(t.app, "POST", "/api/client/release", { key: a.key });
  t.clock.advance(60_000);
  await first;
  const res = await second;
  expect((await res.json()).error).toEqual({ code: "turn_ended", message: "Your turn ended before this request started." });
  expect(res.headers.get("retry-after")).toBeNull();
});

test("machine_busy details carry reason, free_at, free_at_may_move and queue_position", async () => {
  await useFake(sseCompletion("hi"));
  const a = t.user("Person A");
  const b = t.user("Person B");
  expect((await chat(a.key)).status).toBe(200);
  const res = await chat(b.key);
  expect(res.status).toBe(MACHINE_BUSY_STATUS);
  expect(res.headers.get("retry-after")).toBeNull();
  expect((await res.json()).error).toEqual({
    code: "machine_busy",
    message: "The machine is in use by Person A.",
    details: { reason: "held", free_at: null, free_at_may_move: false, queue_position: null },
  });
});

test("machine_busy free_at is the next booking start while a walk-up holder has no queue limit", async () => {
  await useFake(sseCompletion("hi"));
  const a = t.user("Person A");
  const b = t.user("Person B");
  const c = t.user("Person C");
  // 16:00Z, 10:00 AM in the lab's time zone: another owner's booking one hour ahead.
  const startAt = t.clock.now() + 60 * 60_000;
  t.ctx.db.run(
    "INSERT INTO bookings (owner_user_id, start_at, end_at, state, created_at) VALUES (?, ?, ?, 'scheduled', ?)",
    c.user.id,
    startAt,
    startAt + 60 * 60_000,
    t.clock.now(),
  );
  expect((await chat(a.key)).status).toBe(200);
  const res = await chat(b.key);
  expect((await res.json()).error).toEqual({
    code: "machine_busy",
    message: "The machine is in use by Person A until 10:00 AM.",
    details: { reason: "held", free_at: "2026-12-01T16:00:00.000Z", free_at_may_move: false, queue_position: null },
  });
});
