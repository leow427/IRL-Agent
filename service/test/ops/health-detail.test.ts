import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHealthDetail, HealthDetail, WATCHDOG_HEADER } from "../../src/ops/health-detail";
import { insertBlock } from "../../src/scheduler/maintenance";
import { MODEL_PROBE_INTERVAL_MS } from "../../src/scheduler/model-monitor";
import { call } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

let t: SharingTestContext;
let wakes: number;
beforeEach(() => {
  wakes = 0;
  t = createSharingTestContext({ wake: async () => void wakes++ });
});
afterEach(() => t.cleanup());

const get = (path = "/health/detail", init?: RequestInit) => createHealthDetail(t.ctx)(new Request(`http://127.0.0.1:8788${path}`, init));
const detail = async () => HealthDetail.parse(await get().json());

test("the answer carries the times, the model, the engine and maintenance, and nothing else", async () => {
  const startedAt = new Date(t.clock.now()).toISOString();
  t.clock.advance(60_000);
  expect(get().status).toBe(200);
  expect(await get().json()).toEqual({
    status: "ok",
    now: new Date(t.clock.now()).toISOString(),
    started_at: startedAt,
    model: "available",
    engine: null,
    maintenance: false,
  });
});

test("it reports the monitor's last probe and never sends one", async () => {
  for (const state of ["unloaded", "loading", "unreachable"] as const) {
    t.probe.setState(state);
    await t.sharing.model.probeOnce();
    expect((await detail()).engine).toBe(state);
  }
  expect((await detail()).model).toBe("down");
  t.probe.setUp(true);
  // Not asked again, so the last answer stands.
  expect(await detail()).toMatchObject({ model: "down", engine: "unreachable" });
  expect(t.probe.calls()).toBe(3);
  await t.sharing.model.probeOnce();
  expect(await detail()).toMatchObject({ model: "available", engine: "loaded" });
});

test("maintenance mode and a block both show as maintenance and stop the wake", async () => {
  const now = t.clock.now();
  const admin = t.user("Person A").user.id;
  const actor = { kind: "user", userId: admin, deviceId: null } as const;
  t.probe.setState("unloaded");
  insertBlock(t.ctx.db, t.clock, { startAt: now, endAt: now + MODEL_PROBE_INTERVAL_MS }, admin);
  for (let i = 0; i < 3; i++) await t.sharing.model.probeOnce();
  expect(await detail()).toMatchObject({ model: "down", maintenance: true });
  expect(wakes).toBe(0);

  // The block is over, and the mode takes its place.
  t.clock.jump(MODEL_PROBE_INTERVAL_MS);
  expect((await detail()).maintenance).toBe(false);
  t.sharing.scheduler.setMaintenanceMode(true, actor);
  await t.sharing.model.probeOnce();
  expect((await detail()).maintenance).toBe(true);
  expect(wakes).toBe(0);

  t.sharing.scheduler.setMaintenanceMode(false, actor);
  await t.sharing.model.probeOnce();
  expect((await detail()).maintenance).toBe(false);
  expect(wakes).toBe(1);
});

test("PA-416: only the watchdog's own request counts as its run, also when the answer is 503", async () => {
  get();
  expect(t.ctx.watchdogRanAt).toBeUndefined();
  get("/health/detail", { headers: { [WATCHDOG_HEADER]: "1" } });
  expect(t.ctx.watchdogRanAt).toBe(t.clock.now());
  t.clock.advance(60_000);
  t.ctx.db.close();
  expect(get("/health/detail", { headers: { [WATCHDOG_HEADER]: "1" } }).status).toBe(503);
  expect(t.ctx.watchdogRanAt).toBe(t.clock.now());
});

test("a database that does not answer gives 503 with no details", async () => {
  t.ctx.db.close();
  expect(get().status).toBe(503);
  expect(await get().json()).toEqual({ status: "down" });
});

test("every other path and method answers 404, and so does this path on the main listener", async () => {
  for (const path of ["/", "/healthz", "/health/detail/", "/api/client/status"]) expect(get(path).status).toBe(404);
  expect(get("/health/detail", { method: "POST" }).status).toBe(404);
  expect((await call(t.app, "GET", "/health/detail")).status).toBe(404);
});
