import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { AdminSystemResponse } from "@irl/shared";
import { version } from "../../package.json" with { type: "json" };
import { telemetryOf } from "../../src/context";
import { MIGRATIONS } from "../../src/db/migrations";
import { recordSecurityEvent } from "../../src/records/security-events";
import { setMaintenanceModeRow } from "../../src/scheduler/maintenance";
import { systemSummary } from "../../src/stats/system";
import { FakeClock } from "../support/fake-clock";
import { call, createTestContext, seedDevice, seedUser, TEST_ENGINE_KEY, TEST_ENGINE_READING } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

let t: SharingTestContext;
beforeEach(() => void (t = createSharingTestContext()));
afterEach(() => t.cleanup());

/** A disk of 1,000 blocks of 4 KiB with `bavail` free. */
const disk = (bavail: number, blocks = 1000) => systemSummary(t.ctx, { statfs: () => ({ bavail, bsize: 4096, blocks }) }).disk;

test("versions name the service, the schema, Bun, the engine, the model and the client versions", async () => {
  const versions = { service: version, schema: MIGRATIONS.length, bun: Bun.version, engine: null, engine_from_last_reading: false, model: "irl", upstream_model: "fake-model", client_min: null, client_recommended: null };
  expect(systemSummary(t.ctx).versions).toEqual(versions);
  await telemetryOf(t.ctx).sampleOnce();
  t.ctx.settings.set("client.recommended_version", "1.3.0", { kind: "setup" });
  t.ctx.settings.set("client.min_version", "1.2.0", { kind: "setup" });
  expect(systemSummary(t.ctx).versions).toEqual({ ...versions, engine: "0.0.0-test", client_min: "1.2.0", client_recommended: "1.3.0" });
});

test("O-8: a reading without an engine version, as with only the engine stopped, keeps the version last read and says so", async () => {
  await telemetryOf(t.ctx).sampleOnce();
  t.clock.advance(15_000);
  t.engineStatus.set({ ...TEST_ENGINE_READING, engineVersion: null });
  await telemetryOf(t.ctx).sampleOnce();
  expect(systemSummary(t.ctx).versions).toMatchObject({ engine: "0.0.0-test", engine_from_last_reading: true });
  t.clock.advance(15_000);
  t.engineStatus.set(TEST_ENGINE_READING);
  await telemetryOf(t.ctx).sampleOnce();
  expect(systemSummary(t.ctx).versions).toMatchObject({ engine: "0.0.0-test", engine_from_last_reading: false });
});

test("health reports model availability, maintenance and the age of the engine reading", async () => {
  const start = t.clock.now();
  const healthy = { service_started_at: iso(start), model_available: true, model_down_since: null, maintenance: false, engine_read_at: null, engine_failing_since: null };
  expect(systemSummary(t.ctx)).toMatchObject({ now: iso(start), time_zone: "America/Chicago", health: healthy });
  await telemetryOf(t.ctx).sampleOnce();

  t.clock.advance(60_000);
  t.engineStatus.set("fail");
  await telemetryOf(t.ctx).sampleOnce();
  t.probe.setUp(false);
  await t.sharing.model.probeOnce();
  t.clock.advance(5_000);
  await t.sharing.model.probeOnce();
  setMaintenanceModeRow(t.ctx.db, true, t.clock.now());
  expect(systemSummary(t.ctx)).toMatchObject({
    now: iso(start + 65_000),
    health: { service_started_at: iso(start), model_available: false, model_down_since: iso(start + 60_000), maintenance: true, engine_read_at: iso(start), engine_failing_since: iso(start + 60_000) },
  });

  // An outage that ended is not named.
  t.probe.setUp(true);
  await t.sharing.model.probeOnce();
  expect(systemSummary(t.ctx).health).toMatchObject({ model_available: true, model_down_since: null });
});

test("PA-416: the watchdog's last run warns after 10 minutes, also when there was none since the start", () => {
  const of = (o: object) => systemSummary({ ...t.ctx, ...o }).watchdog;
  expect(of({})).toBeNull();
  const config = { ...t.ctx.config, admin_dir: "C:\\admin", watchdog: { engine_task_name: "Basalt", engine_image: "basalt.exe" } };
  const start = t.clock.now();
  expect(of({ config })).toEqual({ last_run_at: null, warn: false });
  t.clock.advance(10 * 60_000 - 1);
  expect(of({ config })).toEqual({ last_run_at: null, warn: false });
  expect(of({ config, watchdogRanAt: start - 1 })).toEqual({ last_run_at: iso(start - 1), warn: true });
  expect(of({ config, watchdogRanAt: start })).toEqual({ last_run_at: iso(start), warn: false });
  t.clock.advance(1);
  expect(of({ config })).toEqual({ last_run_at: null, warn: true });
});

test("disk space comes from statfs of the data folder and warns at 80 percent", () => {
  const asked: string[] = [];
  systemSummary(t.ctx, { statfs: (path) => (asked.push(path), { bavail: 1, bsize: 1, blocks: 1 }) });
  expect(asked).toEqual([t.ctx.config.data_dir]);
  expect(disk(210)).toEqual({ free_bytes: 210 * 4096, total_bytes: 1000 * 4096, used_pct: 79, warn: false });
  // The percentage is cut, not rounded, so the number shown never reads 80 without the warning, nor 100 with space left.
  expect(disk(201)).toMatchObject({ used_pct: 79, warn: false });
  expect(disk(200)).toMatchObject({ used_pct: 80, warn: true });
  expect(disk(1)).toMatchObject({ used_pct: 99, warn: true });
  expect(disk(0)).toMatchObject({ used_pct: 100, warn: true });
});

test("a statfs that throws reads as unknown, not as an error", async () => {
  expect(systemSummary(t.ctx, { statfs: () => { throw new Error("ENOENT"); } }).disk).toBeNull();
  // A file system that reports no size says nothing about its use.
  expect(disk(0, 0)).toBeNull();
  const gone = createTestContext({ data_dir: join(t.ctx.config.data_dir, "no-such-folder") });
  const { key } = seedDevice(gone.ctx, seedUser(gone.ctx, { role: "admin" }).id, { withCode: true });
  const res = await call(gone.app, "GET", "/api/admin/system", { key });
  expect(res.status).toBe(200);
  expect(AdminSystemResponse.parse(await res.json()).disk).toBeNull();
  gone.cleanup();
});

test("the database size is page count times page size", () => {
  const pragma = (name: string) => t.ctx.db.get<Record<string, number>>(`PRAGMA ${name}`)![name]!;
  const bytes = systemSummary(t.ctx).database_bytes;
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBe(pragma("page_count") * pragma("page_size"));
});

test("certificate and backup read not set up where neither is", () => {
  expect(systemSummary(t.ctx)).toMatchObject({ certificate: { state: "not_set_up" }, backup: { state: "not_set_up" } });
});

test("security event counts cover 24 hours and 30 days", () => {
  const add = (ago: number, type: Parameters<typeof recordSecurityEvent>[2]) => recordSecurityEvent(t.ctx.db, new FakeClock(t.clock.now() - ago), type, null);
  expect(systemSummary(t.ctx).security_events).toEqual({ last_24h: 0, last_30d: 0 });
  add(30 * DAY + 1, "enroll_no_match");
  add(30 * DAY, "enroll_bad_code");
  add(DAY + 1, "enroll_code_missing");
  add(DAY, "enroll_rate_limited");
  add(0, "enroll_no_match");
  expect(systemSummary(t.ctx).security_events).toEqual({ last_24h: 2, last_30d: 4 });
});

test("GET /api/admin/system reads the real disk, and carries no path, key or address", async () => {
  const { key } = seedDevice(t.ctx, seedUser(t.ctx, { role: "admin" }).id, { withCode: true });
  const res = await call(t.app, "GET", "/api/admin/system", { key });
  expect(res.status).toBe(200);
  const text = await res.text();
  const body = AdminSystemResponse.parse(JSON.parse(text));
  expect(JSON.parse(text)).toEqual(body);
  expect(body.disk!.total_bytes).toBeGreaterThan(0);
  expect(body.disk!.free_bytes).toBeGreaterThanOrEqual(0);
  expect(body.disk!.free_bytes).toBeLessThanOrEqual(body.disk!.total_bytes);
  const { data_dir, secrets_dir, engine, listen } = t.ctx.config;
  for (const secret of [data_dir, secrets_dir, engine.api_key_file, engine.base_url, listen.host, key, TEST_ENGINE_KEY]) {
    expect(text).not.toContain(JSON.stringify(secret).slice(1, -1));
  }
});
