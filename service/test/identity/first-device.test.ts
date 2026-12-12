import { afterEach, beforeEach, expect, test } from "bun:test";
import { EnrollResponse } from "@irl/shared";
import { removeDevice } from "../../src/identity/devices";
import { enroll } from "../../src/identity/enrollment";
import { call, createTestContext, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

const input = { student_id: "0000000", device_name: "laptop", platform: "macOS" };

test("PA-78: the first enrollment of an account reports first_device and later ones do not", () => {
  const user = seedUser(t.ctx, { displayName: "Person A" });
  const first = enroll(t.ctx, input);
  expect(first.firstDevice).toBe(true);
  t.clock.advance(1000);
  const second = enroll(t.ctx, input);
  expect(second.firstDevice).toBe(false);
  for (const d of [first.device, second.device]) removeDevice(t.ctx, d.id, { kind: "setup" });
  t.clock.advance(1000);
  expect(enroll(t.ctx, input).firstDevice).toBe(false);
  // Set once, at the first enrollment.
  expect(t.ctx.db.get("SELECT first_enrolled_at FROM users WHERE id = ?", user.id)).toEqual({ first_enrolled_at: first.device.enrolled_at });
});

test("first_device is in the enrollment response body", async () => {
  seedUser(t.ctx);
  const res = await call(t.app, "POST", "/api/device/enroll", { body: input });
  expect(res.status).toBe(201);
  expect(EnrollResponse.parse(await res.json()).first_device).toBe(true);
  const again = await call(t.app, "POST", "/api/device/enroll", { body: input });
  expect(EnrollResponse.parse(await again.json()).first_device).toBe(false);
});
