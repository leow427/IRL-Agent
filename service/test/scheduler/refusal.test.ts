import { afterEach, beforeEach, expect, test } from "bun:test";
import { machineBusyBody } from "../../src/scheduler/refusal";
import { createTestContext, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const refused = { ok: false, code: "machine_busy", reason: "held", freeAt: null, queuePosition: null, holderUserId: null } as const;

test("A-2: with a holder, the message names them", () => {
  const alice = seedUser(t.ctx, { displayName: "Person A" });
  expect(machineBusyBody(t.ctx, { ...refused, holderUserId: alice.id })).toEqual({
    message: "The machine is in use by Person A.",
    details: { free_at: null, queue_position: null },
  });
});

test("A-2: with nobody holding the machine, the message is generic and free_at is ISO 8601 in UTC", () => {
  expect(machineBusyBody(t.ctx, { ...refused, reason: "reserved", freeAt: Date.UTC(2026, 11, 1, 21, 0, 0), queuePosition: 2 })).toEqual({
    message: "The machine is not available right now.",
    details: { free_at: "2026-12-01T21:00:00.000Z", queue_position: 2 },
  });
});
