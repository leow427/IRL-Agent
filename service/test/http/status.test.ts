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

const status = async (key: string) => {
  const res = await call(t.app, "GET", "/api/client/status", { key });
  expect(res.status).toBe(200);
  return StatusResponse.parse(await res.json());
};

test("status shows free, then held by you, then held by another person's name", async () => {
  const { alice, aliceKey, bobKey } = people();
  expect(await status(aliceKey)).toEqual({ machine: { state: "free", held_by_you: false, holder: null, turn: null }, model: { name: "irl" } });

  t.ctx.turns.admit(alice.id);
  const turn = { kind: "walk_up" as const, started_at: new Date(t.clock.now()).toISOString() };
  // A later request moves last_request_at, not started_at.
  t.clock.advance(60_000);
  t.ctx.turns.admit(alice.id);
  expect(await status(aliceKey)).toEqual({ machine: { state: "held", held_by_you: true, holder: { display_name: "Person A" }, turn }, model: { name: "irl" } });
  expect(await status(bobKey)).toEqual({ machine: { state: "held", held_by_you: false, holder: { display_name: "Person A" }, turn }, model: { name: "irl" } });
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
