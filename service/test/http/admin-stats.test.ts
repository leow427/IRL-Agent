import { afterEach, beforeEach, expect, test } from "bun:test";
import { AdminHardwareResponse, AdminUsageResponse, HARDWARE_WINDOWS } from "@irl/shared";
import { sharingOf, telemetryOf } from "../../src/context";
import { call, createTestContext, seedDevice, seedUser } from "../support/harness";

let t: ReturnType<typeof createTestContext>;
let adminId: number;
let adminKey: string;
beforeEach(() => {
  t = createTestContext();
  adminId = seedUser(t.ctx, { role: "admin", displayName: "Person A" }).id;
  adminKey = seedDevice(t.ctx, adminId, { withCode: true }).key;
});
afterEach(() => t.cleanup());

const get = (path: string) => call(t.app, "GET", path, { key: adminKey });
const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

test("GET /api/admin/usage answers each window and refuses another value", async () => {
  for (const days of [7, 30, 90, 365]) {
    const res = await get(`/api/admin/usage?days=${days}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as AdminUsageResponse).days).toBe(days);
  }
  expect(((await (await get("/api/admin/usage")).json()) as AdminUsageResponse).days).toBe(30);
  for (const days of ["14", "", "7.0", "all"]) {
    const res = await get(`/api/admin/usage?days=${days}`);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  }
});

test("GET /api/admin/usage validates against AdminUsageResponse", async () => {
  const now = t.clock.now();
  t.ctx.db.run("INSERT INTO turns (holder_user_id, kind, started_at, queued_at) VALUES (?, 'walk_up', ?, ?)", adminId, now - 3_600_000, now - 3_660_000);
  const body: unknown = await (await get("/api/admin/usage?days=7")).json();
  const u = AdminUsageResponse.parse(body);
  // Parsing strips what the schema does not name, so this also says the answer holds nothing more.
  expect(body).toEqual(u);
  expect(u.people).toMatchObject([{ user_id: adminId, display_name: "Person A", held_ms: 3_600_000, turns: 1 }]);
  expect(u.queue).toEqual({ waits: 1, median_ms: 60_000, longest_ms: 60_000 });
});

test("GET /api/admin/hardware answers each window and refuses another value", async () => {
  for (const window of HARDWARE_WINDOWS) {
    const res = await get(`/api/admin/hardware?window=${window}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as AdminHardwareResponse).window).toBe(window);
  }
  expect(((await (await get("/api/admin/hardware")).json()) as AdminHardwareResponse).window).toBe("24h");
  for (const window of ["2h", "", "24H"]) {
    const res = await get(`/api/admin/hardware?window=${window}`);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("invalid_request");
  }
});

test("GET /api/admin/hardware validates against AdminHardwareResponse", async () => {
  await telemetryOf(t.ctx).sampleOnce();
  sharingOf(t.ctx).ledger.open("model", t.clock.now());
  t.clock.advance(60_000);
  const body: unknown = await (await get("/api/admin/hardware?window=1h")).json();
  const h = AdminHardwareResponse.parse(body);
  expect(body).toEqual(h);
  expect(h.outages).toMatchObject([{ kind: "model", ended_at: null }]);
  expect(h.current).toMatchObject({ gpu_name: "Test GPU", at: new Date(t.clock.now() - 60_000).toISOString() });
});
