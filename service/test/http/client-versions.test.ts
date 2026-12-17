import { afterEach, beforeEach, expect, test } from "bun:test";
import { ERROR_HTTP_STATUS, MACHINE_BUSY_STATUS, MeResponse } from "@irl/shared";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
beforeEach(() => {
  t = createTestContext();
});
afterEach(() => t.cleanup());

test("MeResponse carries the minimum and recommended versions", async () => {
  const { key } = seedDevice(t.ctx, seedUser(t.ctx).id);
  const me = async () => MeResponse.parse(await (await call(t.app, "GET", "/api/client/me", { key })).json()).client;
  expect(await me()).toEqual({ minimum_version: null, recommended_version: null });
  t.ctx.settings.set("client.min_version", "0.3.0", { kind: "setup" });
  t.ctx.settings.set("client.recommended_version", "0.3.1", { kind: "setup" });
  // The minimum now applies to this request too, so the client says its version.
  const res = await call(t.app, "GET", "/api/client/me", { key, headers: { "x-irl-client-version": "0.3.0" } });
  expect(MeResponse.parse(await res.json()).client).toEqual({ minimum_version: "0.3.0", recommended_version: "0.3.1" });
});

test("client.recommended_version accepts MAJOR.MINOR.PATCH or null only", () => {
  const set = (v: unknown) => t.ctx.settings.set("client.recommended_version", v, { kind: "setup" });
  for (const bad of ["0.3", "v1.0.0", "1.0.0-beta", "", 1]) expect(() => set(bad)).toThrow("Invalid setting value.");
  expect(set("1.2.3")).toBe("1.2.3");
  expect(set(null)).toBeNull();
});

test("PA-62: machine_busy and turn_ended answer 423", () => {
  expect(MACHINE_BUSY_STATUS).toBe(423);
  expect(ERROR_HTTP_STATUS.machine_busy).toBe(423);
  expect(ERROR_HTTP_STATUS.turn_ended).toBe(423);
});
