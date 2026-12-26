import { afterEach, expect, test } from "bun:test";
import { telemetryOf } from "../../src/context";
import { parseEngineStatus } from "../../src/telemetry/engine-status";
import { installTelemetry } from "../../src/telemetry/index";
import { insertSample, rollUpHours } from "../../src/telemetry/samples";
import { FakeClock } from "../support/fake-clock";
import { createTestContext, TEST_ENGINE_READING } from "../support/harness";
import { createSharingTestContext } from "../support/sharing-harness";
import { openTestDb } from "../support/test-db";
import { flush } from "../support/wait";

const S = 1000;
const HOUR = 3_600_000;
/** The fake clock's default start, which is on a UTC hour. */
const START = Date.UTC(2026, 11, 1, 15, 0, 0);

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function setup(opts: Parameters<typeof createTestContext>[1] = {}) {
  const t = createTestContext(undefined, { background: true, ...opts });
  cleanups.push(t.cleanup);
  const ats = () => t.ctx.db.all<{ at: number }>("SELECT at FROM hardware_samples ORDER BY at").map((r) => r.at);
  const logged = () => t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event.startsWith("telemetry."));
  return { ...t, telemetry: telemetryOf(t.ctx), ats, logged };
}

/** Advances in steps, letting each read settle as it would in real time. */
async function run(clock: FakeClock, ms: number, step = 15 * S) {
  for (let left = ms; left > 0; left -= step) {
    clock.advance(Math.min(step, left));
    await flush();
  }
}

test("a sample is written every 15 seconds on the injected clock", async () => {
  const t = setup();
  await flush();
  expect(t.ats()).toEqual([START]);
  await run(t.clock, 60 * S);
  expect(t.ats()).toEqual([0, 15, 30, 45, 60].map((s) => START + s * S));
  expect(t.ctx.db.get("SELECT * FROM hardware_samples WHERE at = ?", START)).toEqual({
    at: START,
    gpu_util_pct: TEST_ENGINE_READING.gpuUtilPct,
    vram_used_mib: TEST_ENGINE_READING.vramUsedMib,
    vram_total_mib: TEST_ENGINE_READING.vramTotalMib,
    gpu_temp_c: TEST_ENGINE_READING.gpuTempC,
    gpu_power_w: TEST_ENGINE_READING.gpuPowerW,
  });
  expect(t.logged()).toEqual([]);
});

test("without background nothing is read, and stop() ends the reads", async () => {
  const quiet = setup({ background: false });
  await run(quiet.clock, 60 * S);
  expect(quiet.engineStatus.reads()).toBe(0);

  const t = setup();
  await flush();
  t.telemetry.stop();
  await run(t.clock, 60 * S);
  expect(t.engineStatus.reads()).toBe(1);
});

test("a read under way at stop() writes nothing and logs nothing", async () => {
  const t = setup();
  await flush();
  let settle = () => {};
  const other = installTelemetry(t.ctx, { read: () => new Promise((resolve) => (settle = () => resolve(TEST_ENGINE_READING))), background: false });
  t.clock.advance(1);
  const read = other.sampleOnce();
  settle();
  other.stop();
  await read;
  expect(t.ats()).toEqual([START]);
  expect(other.latest()).toBeNull();

  t.engineStatus.set("hang");
  t.clock.advance(15 * S);
  t.telemetry.stop();
  await flush();
  expect(t.ats()).toEqual([START]);
  expect(t.logged()).toEqual([]);
});

test("a restart closes the old database only after its sampler has stopped", async () => {
  const t = createSharingTestContext({ background: true });
  cleanups.push(() => t.cleanup());
  await flush();
  t.engineStatus.set("hang");
  t.clock.advance(15 * S);
  const t2 = t.restart({ downMs: 60 * S });
  await flush();
  await run(t2.clock, 15 * S);
  expect(t.engineStatus.reads()).toBe(2);
  expect(t2.engineStatus.reads()).toBe(2);
  expect([...t.logLines, ...t2.logLines].filter((l) => l.includes("telemetry."))).toEqual([]);
  expect(telemetryOf(t2.ctx).startedAt).toBe(START + 75 * S);
});

test("Review Focus 1: a read that hangs is aborted after 3 seconds, writes no row, and never overlaps the next", async () => {
  const t = setup();
  await flush();
  t.engineStatus.set("hang");
  t.clock.advance(15 * S);
  expect(t.engineStatus.reads()).toBe(2);
  t.clock.advance(3 * S - 1);
  await flush();
  expect(t.logged()).toEqual([]);
  t.clock.advance(1);
  await flush();
  expect(t.logged()).toEqual([expect.objectContaining({ level: "warn", event: "telemetry.read_failed", reason: "timeout" })]);
  expect(t.ats()).toEqual([START]);
  // The next read starts 15 seconds after the hung one started, not after it ended.
  t.clock.advance(12 * S - 1);
  expect(t.engineStatus.reads()).toBe(2);
  t.clock.advance(1);
  expect(t.engineStatus.reads()).toBe(3);
  // Ticks while a read is in flight are skipped.
  const reading = t.telemetry.sampleOnce();
  expect(t.engineStatus.reads()).toBe(3);
  t.clock.advance(3 * S);
  await reading;
});

test("Review Focus 1: a read that ignores its signal still ends after 3 seconds", async () => {
  const t = setup({ background: false });
  const telemetry = installTelemetry(t.ctx, { read: () => new Promise(() => {}), background: false });
  const read = telemetry.sampleOnce();
  t.clock.advance(3 * S);
  await read;
  expect(telemetry.failingSince()).toBe(START);
});

test("Review Focus 1: a failing stretch is logged once when it starts and once when it ends", async () => {
  const t = setup();
  await flush();
  t.engineStatus.set("fail");
  await run(t.clock, 150 * S);
  expect(t.engineStatus.reads()).toBe(11);
  expect(t.ats()).toEqual([START]);
  t.engineStatus.set(TEST_ENGINE_READING);
  await run(t.clock, 30 * S);
  expect(t.logged()).toEqual([
    { ts: expect.any(String), level: "warn", event: "telemetry.read_failed", reason: "network" },
    { ts: expect.any(String), level: "info", event: "telemetry.read_recovered", seconds: 150 },
  ]);
  expect(t.ats()).toEqual([0, 165, 180].map((s) => START + s * S));
});

test("Review Focus 1: a reply without the stored fields writes no row and is logged with reason body", async () => {
  const t = setup({ background: false });
  const telemetry = installTelemetry(t.ctx, { read: async () => parseEngineStatus({ machine: { graphics: {} } }), background: false });
  await telemetry.sampleOnce();
  expect(t.ats()).toEqual([]);
  expect(t.logged()).toEqual([expect.objectContaining({ event: "telemetry.read_failed", reason: "body" })]);
});

test("latest() keeps the last good reading, and failingSince() marks a failing stretch", async () => {
  const t = setup({ background: false });
  expect([t.telemetry.latest(), t.telemetry.failingSince(), t.telemetry.startedAt]).toEqual([null, null, START]);
  await t.telemetry.sampleOnce();
  const good = { at: START, reading: TEST_ENGINE_READING };
  expect([t.telemetry.latest(), t.telemetry.failingSince()]).toEqual([good, null]);
  t.engineStatus.set("fail");
  t.clock.advance(15 * S);
  await t.telemetry.sampleOnce();
  t.clock.advance(15 * S);
  await t.telemetry.sampleOnce();
  expect([t.telemetry.latest(), t.telemetry.failingSince()]).toEqual([good, START + 15 * S]);
  const next = { ...TEST_ENGINE_READING, gpuUtilPct: 1 };
  t.engineStatus.set(next);
  t.clock.advance(15 * S);
  await t.telemetry.sampleOnce();
  expect([t.telemetry.latest(), t.telemetry.failingSince()]).toEqual([{ at: START + 45 * S, reading: next }, null]);
});

test("a failed write is logged without its message, and the next read still happens", async () => {
  const t = setup();
  await flush();
  t.ctx.db.exec("CREATE TRIGGER sample_fail BEFORE INSERT ON hardware_samples BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await run(t.clock, 15 * S);
  t.ctx.db.exec("DROP TRIGGER sample_fail");
  expect(t.logged()).toEqual([{ ts: expect.any(String), level: "error", event: "telemetry.sample_failed", error_name: "SQLiteError" }]);
  await run(t.clock, 15 * S);
  expect(t.ats()).toEqual([START, START + 30 * S]);
});

test("Review Focus 2: each complete hour is rolled up once with its average and highest, and a restart repeats nothing", async () => {
  const t = createSharingTestContext({ background: false });
  cleanups.push(() => t.cleanup());
  const at = async (c: typeof t, ms: number, util: number | null) => {
    c.clock.jump(ms - c.clock.now());
    c.engineStatus.set({ ...TEST_ENGINE_READING, gpuUtilPct: util, gpuPowerW: util === null ? null : util * 2 });
    await telemetryOf(c.ctx).sampleOnce();
  };
  const hourly = (c: typeof t) => c.ctx.db.all("SELECT hour, samples, gpu_util_avg, gpu_util_max, gpu_power_avg, gpu_power_max FROM hardware_hourly ORDER BY hour");
  await at(t, START, 10);
  await at(t, START + HOUR - 1, 30);
  expect(hourly(t)).toEqual([]);
  await at(t, START + HOUR, 50);
  const first = { hour: START, samples: 2, gpu_util_avg: 20, gpu_util_max: 30, gpu_power_avg: 40, gpu_power_max: 60 };
  expect(hourly(t)).toEqual([first]);
  const t2 = t.restart({ downMs: 60 * S });
  // A null metric counts in neither the average nor the highest.
  await at(t2, START + HOUR + 30 * 60 * S, null);
  await at(t2, START + HOUR + 45 * 60 * S, 70);
  expect(hourly(t2)).toEqual([first]);
  await at(t2, START + 2 * HOUR + 1, 90);
  expect(hourly(t2)).toEqual([first, { hour: START + HOUR, samples: 3, gpu_util_avg: 60, gpu_util_max: 70, gpu_power_avg: 120, gpu_power_max: 140 }]);
  expect(t2.ctx.db.get("SELECT vram_used_avg, vram_used_max, vram_total_mib, gpu_temp_avg, gpu_temp_max FROM hardware_hourly WHERE hour = ?", START)).toEqual({
    vram_used_avg: TEST_ENGINE_READING.vramUsedMib,
    vram_used_max: TEST_ENGINE_READING.vramUsedMib,
    vram_total_mib: TEST_ENGINE_READING.vramTotalMib,
    gpu_temp_avg: TEST_ENGINE_READING.gpuTempC,
    gpu_temp_max: TEST_ENGINE_READING.gpuTempC,
  });
});

test("Review Focus 2: the first sample after a restart in a later hour rolls up the hour before it", async () => {
  const t = createSharingTestContext();
  cleanups.push(() => t.cleanup());
  await telemetryOf(t.ctx).sampleOnce();
  const t2 = t.restart({ downMs: 3 * HOUR });
  await telemetryOf(t2.ctx).sampleOnce();
  expect(t2.ctx.db.all("SELECT hour, samples FROM hardware_hourly")).toEqual([{ hour: START, samples: 1 }]);
});

test("Review Focus 2: the rollup leaves hours without samples out, never the hour under way, and reports what it wrote", () => {
  const { db, cleanup } = openTestDb();
  cleanups.push(cleanup);
  for (const at of [START, START + 3 * HOUR, START + 5 * HOUR]) insertSample(db, at, TEST_ENGINE_READING);
  // The middle of an hour: only the hours before it are complete.
  expect(rollUpHours(db, START + 5 * HOUR + 60 * S)).toBe(2);
  expect(rollUpHours(db, START + 5 * HOUR + 60 * S)).toBe(0);
  expect(db.all<{ hour: number }>("SELECT hour FROM hardware_hourly ORDER BY hour").map((r) => r.hour)).toEqual([START, START + 3 * HOUR]);
  // A second sample at the same instant is ignored.
  insertSample(db, START, { ...TEST_ENGINE_READING, gpuUtilPct: 99 });
  expect(db.get<{ u: number }>("SELECT gpu_util_pct AS u FROM hardware_samples WHERE at = ?", START)!.u).toBe(TEST_ENGINE_READING.gpuUtilPct!);
});

test("the hourly rows recover from a clock that was ahead or was set back", async () => {
  const t = createSharingTestContext({ background: false });
  cleanups.push(() => t.cleanup());
  const at = async (ms: number) => {
    t.clock.jump(ms - t.clock.now());
    await telemetryOf(t.ctx).sampleOnce();
  };
  const hourly = () => t.ctx.db.all<{ hour: number; samples: number }>("SELECT hour, samples FROM hardware_hourly ORDER BY hour").map((r) => [(r.hour - START) / HOUR, r.samples]);
  await at(START);
  // Ahead across a change of the hour, so that an hour in the future gets a row.
  await at(START + 100 * HOUR);
  await at(START + 101 * HOUR);
  expect(hourly()).toEqual([[0, 1], [100, 1]]);
  // Right again: the hour already written gets more samples, and the next ones are written as they end.
  await at(START + 60 * S);
  await at(START + HOUR);
  await at(START + 2 * HOUR);
  expect(hourly()).toEqual([[0, 2], [1, 1], [100, 1]]);
  // Fewer fine samples, as after their retention, change no row.
  t.ctx.db.run("DELETE FROM hardware_samples WHERE at = ?", START);
  expect(rollUpHours(t.ctx.db, START + 2 * HOUR)).toBe(0);
  expect(hourly()).toEqual([[0, 2], [1, 1], [100, 1]]);
});
