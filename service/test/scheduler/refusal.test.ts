import { afterEach, beforeEach, expect, test } from "bun:test";
import { machineBusyBody } from "../../src/scheduler/refusal";
import type { Admission } from "../../src/scheduler/types";
import { createTestContext, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

type Refused = Extract<Admission, { ok: false }>;
const refused: Refused = { ok: false, code: "machine_busy", reason: "held", freeAt: null, queuePosition: null, holderUserId: null };
// 21:00Z is 3:00 PM in the lab's time zone (America/Chicago, UTC-6 in December).
const AT = Date.UTC(2026, 11, 1, 21, 0, 0);

test("A-2: with a holder, the message names them", () => {
  const alice = seedUser(t.ctx, { displayName: "Person A" });
  expect(machineBusyBody(t.ctx, { ...refused, holderUserId: alice.id })).toEqual({
    message: "The machine is in use by Person A.",
    details: { free_at: null, queue_position: null, reason: "held", free_at_may_move: false },
  });
});

test("A-2: with nobody holding the machine, the message follows the reason and free_at is ISO 8601 in UTC", () => {
  expect(machineBusyBody(t.ctx, { ...refused, reason: "reserved", freeAt: AT, freeAtMayMove: true, queuePosition: 2 })).toEqual({
    message: "The machine is reserved for a booking until 3:00 PM. You are 2nd in line.",
    details: { free_at: "2026-12-01T21:00:00.000Z", queue_position: 2, reason: "reserved", free_at_may_move: true },
  });
});

test("PA-45: each refusal reason has its message, with the time and the caller's place in line", () => {
  const alice = seedUser(t.ctx, { displayName: "Person A" });
  const message = (a: Partial<Refused>) => machineBusyBody(t.ctx, { ...refused, ...a }).message;
  expect(message({ holderUserId: alice.id, freeAt: AT })).toBe("The machine is in use by Person A until 3:00 PM.");
  expect(message({ reason: "reserved" })).toBe("The machine is reserved for a booking.");
  expect(message({ reason: "offered", queuePosition: 1 })).toBe("The machine has been offered to the next person in line. You are 1st in line.");
  expect(message({ reason: "handover" })).toBe("The machine is changing hands.");
  expect(message({ reason: "maintenance", freeAt: AT, queuePosition: 3 })).toBe("The machine is in maintenance until 3:00 PM. You are 3rd in line.");
  for (const [n, ordinal] of [[4, "4th"], [11, "11th"], [12, "12th"], [13, "13th"], [21, "21st"], [22, "22nd"], [23, "23rd"]] as const) {
    expect(message({ reason: "handover", queuePosition: n })).toBe(`The machine is changing hands. You are ${ordinal} in line.`);
  }
});
