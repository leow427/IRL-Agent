import { afterEach, beforeEach, expect, test } from "bun:test";
import { HARDWARE_POINTS, HARDWARE_WINDOWS, type HardwareWindow } from "@irl/shared";
import { telemetryOf } from "../../src/context";
import { recordRequest, type RequestRecord } from "../../src/records/requests";
import { gpuEnergy, hardwareStats, requestCounts } from "../../src/stats/hardware";
import { insertSample } from "../../src/telemetry/samples";
import { TEST_ENGINE_READING } from "../support/harness";
import { createSharingTestContext, type SharingTestContext } from "../support/sharing-harness";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const SPAN: Record<HardwareWindow, number> = { "1h": HOUR, "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY, "365d": 365 * DAY };

let t: SharingTestContext;
let userId: number;
let now: number;
beforeEach(() => {
  t = createSharingTestContext(); // 2026-12-01T15:00Z, on a UTC hour
  userId = t.user("Person A").user.id;
  now = t.clock.now();
});
afterEach(() => t.cleanup());

const sample = (at: number, gpuUtilPct: number | null, more: Partial<typeof TEST_ENGINE_READING> = {}) =>
  insertSample(t.ctx.db, at, { ...TEST_ENGINE_READING, gpuUtilPct, ...more });

const hourly = (hour: number, samples: number, avg: number | null, max: number | null, total: number | null = 24_576) =>
  t.ctx.db.run(
    `INSERT INTO hardware_hourly (hour, samples, gpu_util_avg, gpu_util_max, vram_used_avg, vram_used_max, vram_total_mib, gpu_temp_avg, gpu_temp_max, gpu_power_avg, gpu_power_max)
     VALUES (?1, ?2, ?3, ?4, 1000, 2000, ?5, 50, 60, 200, 300)`,
    hour,
    samples,
    avg,
    max,
    total,
  );

const request = (at: number, r: Partial<RequestRecord> = {}) =>
  recordRequest(t.ctx, {
    userId,
    turnId: null,
    startedAt: at,
    durationMs: 5000,
    busyMs: 5000,
    ttftMs: 1000,
    promptTokens: 10,
    completionTokens: 200,
    stream: true,
    outcome: "ok",
    errorCode: null,
    httpStatus: 200,
    clientVersion: null,
    projectId: null,
    ...r,
  });

/** 72 points, `empty` but for the given ones. */
const points = <E>(values: Record<number, number | null>, empty: E) => Array.from({ length: HARDWARE_POINTS }, (_, i) => (i in values ? values[i]! : empty));

test("each window has 72 points over its span, and a point with no sample is null, not zero", () => {
  for (const window of HARDWARE_WINDOWS) {
    const h = hardwareStats(t.ctx, window);
    expect(h).toMatchObject({ window, from: new Date(now - SPAN[window]).toISOString(), to: new Date(now).toISOString(), bucket_ms: SPAN[window] / 72, time_zone: "America/Chicago" });
    const { gpu_util_pct, vram_used_mib, gpu_temp_c, gpu_power_w, tokens_per_s, ttft_ms } = h.series;
    for (const s of [gpu_util_pct, vram_used_mib, gpu_temp_c, gpu_power_w]) expect(s).toEqual({ avg: points({}, null), max: points({}, null) });
    expect([tokens_per_s, ttft_ms]).toEqual([points({}, null), points({}, null)]);
    expect(h.vram_total_mib).toBeNull();
  }
});

test("1h and 24h use fine samples, and 7d to 365d use hourly rows weighted by sample count", () => {
  hourly(now - 2 * HOUR, 240, 10, 30);
  hourly(now - HOUR, 60, 40, 90);
  sample(now - 2 * MIN, 70);
  sample(now - MIN, 80, { vramUsedMib: 21_000, gpuTempC: 70, gpuPowerW: null });
  const last = (window: HardwareWindow) => {
    const { series } = hardwareStats(t.ctx, window);
    return [series.gpu_util_pct, series.vram_used_mib, series.gpu_temp_c, series.gpu_power_w].map((s) => [s.avg[71], s.max[71]]);
  };
  expect(last("24h")).toEqual([[75, 80], [20_500, 21_000], [65, 70], [TEST_ENGINE_READING.gpuPowerW, TEST_ENGINE_READING.gpuPowerW]]);
  // 50-second points: each sample has its own.
  expect(hardwareStats(t.ctx, "1h").series.gpu_util_pct.avg).toEqual(points({ 69: 70, 70: 80 }, null));
  for (const window of ["7d", "30d", "365d"] as const) expect(last(window)).toEqual([[16, 90], [1000, 2000], [50, 60], [200, 300]]);

  // An hour without a metric does not weigh on its average.
  hourly(now - 3 * HOUR, 240, null, null);
  expect(last("30d")[0]).toEqual([16, 90]);
});

test("a longer fine retention blanks no point of a longer window", () => {
  // Fine samples older than the old retention are gone, and their hourly rows remain.
  for (let h = 30 * 24; h >= 1; h--) hourly(now - h * HOUR, 240, 10, 30);
  sample(now - HOUR, 70);
  t.ctx.settings.set("retention.hardware_fine_days", 30, { kind: "setup" });
  for (const window of ["7d", "30d"] as const) {
    expect(hardwareStats(t.ctx, window).series.gpu_util_pct).toEqual({ avg: points({}, 10), max: points({}, 30) });
  }
});

test("vram_total_mib is the newest known total in the window", () => {
  sample(now - 2 * HOUR, 10, { vramTotalMib: 16_384 });
  sample(now - 30 * MIN, 10, { vramTotalMib: 24_576 });
  sample(now - MIN, 10, { vramTotalMib: null });
  hourly(now - 5 * HOUR, 240, 10, 10, 8192);
  expect(hardwareStats(t.ctx, "24h").vram_total_mib).toBe(24_576);
  expect(hardwareStats(t.ctx, "7d").vram_total_mib).toBe(24_576);
});

test("a long window adds the fine samples that no hourly row covers yet", () => {
  // A fresh install: samples and no hourly row.
  sample(now - 2 * HOUR, 10, { gpuTempC: 60 });
  sample(now - MIN, 90, { gpuTempC: 88 });
  for (const window of ["7d", "30d", "365d"] as const) {
    const h = hardwareStats(t.ctx, window);
    expect(h.series.gpu_util_pct).toEqual({ avg: points({ 71: 50 }, null), max: points({ 71: 90 }, null) });
    expect(h.series.gpu_temp_c.max[71]).toBe(88);
    expect(h.vram_total_mib).toBe(TEST_ENGINE_READING.vramTotalMib);
  }
  // The first hour is rolled up, so its sample no longer counts beside its row: (3 x 10 + 90) / 4.
  hourly(now - 2 * HOUR, 3, 10, 20);
  sample(now - HOUR - 1, 100);
  expect(hardwareStats(t.ctx, "7d").series.gpu_util_pct).toEqual({ avg: points({ 71: 30 }, null), max: points({ 71: 90 }, null) });
  // The first instant after the rolled-up hour counts.
  sample(now - HOUR, 100);
  expect(hardwareStats(t.ctx, "7d").series.gpu_util_pct.max[71]).toBe(100);
});

test("an hourly row in the future, which a clock that was ahead left, hides no fine sample", () => {
  hourly(now + 5 * DAY, 240, 90, 95);
  hourly(now - 2 * HOUR, 240, 40, 60);
  sample(now - 1, 70);
  const { series } = hardwareStats(t.ctx, "7d");
  expect(series.gpu_util_pct.max.at(-1)).toBe(70);
  expect(gpuEnergy(t.ctx.db, now - 1, now).coveredMs).toBe(15_000);
});

test("tokens per second is completion tokens over decode time, from ok requests with a first token", () => {
  request(now - MIN); // 200 tokens in 4 seconds
  request(now - MIN, { outcome: "error", errorCode: "stalled" });
  request(now - MIN, { ttftMs: null });
  request(now - MIN, { completionTokens: 0 });
  request(now - MIN, { completionTokens: null });
  request(now - MIN, { busyMs: 1000 }); // no decode time
  expect(hardwareStats(t.ctx, "24h").series.tokens_per_s).toEqual(points({ 71: 50 }, null));
  // By total time, not the mean of two rates: 800 tokens in 10 seconds.
  request(now - 2 * MIN, { completionTokens: 600, busyMs: 7000 });
  expect(hardwareStats(t.ctx, "24h").series.tokens_per_s[71]).toBe(80);
  request(now - 30 * MIN, { completionTokens: 7, busyMs: 3000 });
  expect(hardwareStats(t.ctx, "24h").series.tokens_per_s[70]).toBe(3.5);
});

test("time to first token is the point's average", () => {
  request(now - MIN, { ttftMs: 1000 });
  request(now - 2 * MIN, { ttftMs: 2000, outcome: "cancelled" });
  request(now - 3 * MIN, { ttftMs: null });
  request(now - 30 * MIN, { ttftMs: 400 });
  expect(hardwareStats(t.ctx, "24h").series.ttft_ms).toEqual(points({ 70: 400, 71: 1500 }, null));
});

test("requests and errors are counted per bucket, and errors are listed by code", () => {
  request(now - MIN);
  request(now - MIN, { outcome: "cancelled", errorCode: "client_disconnected" });
  request(now - MIN, { outcome: "error", errorCode: "stalled" });
  request(now - 30 * MIN, { outcome: "error", errorCode: "stalled" });
  request(now - 31 * MIN, { outcome: "error", errorCode: "model_unavailable" });
  request(now - MIN, { outcome: "refused", errorCode: "machine_busy" });
  request(now - 2 * DAY, { outcome: "error", errorCode: "stalled" });
  const h = hardwareStats(t.ctx, "24h");
  expect(h.series.requests).toEqual(points({ 70: 2, 71: 3 }, 0));
  expect(h.series.errors).toEqual(points({ 70: 2, 71: 1 }, 0));
  expect(h.errors_by_code).toEqual([{ code: "stalled", count: 2 }, { code: "model_unavailable", count: 1 }]);
});

test("requestCounts splits any span into equal parts, one included", () => {
  for (const at of [99, 100, 133, 134, 199, 200]) request(at);
  request(150, { outcome: "error", errorCode: "stalled" });
  request(150, { outcome: "refused", errorCode: "machine_busy" });
  expect(requestCounts(t.ctx.db, 100, 200, 1)).toEqual([{ requests: 5, errors: 1 }]);
  // Parts of 33 and a third.
  expect(requestCounts(t.ctx.db, 100, 200, 3).map((p) => p.requests)).toEqual([2, 2, 1]);
  expect(requestCounts(t.ctx.db, 300, 300, 1)).toEqual([{ requests: 0, errors: 0 }]);
});

test("energy adds hourly rows and the fine samples after them, and a gap adds nothing", () => {
  const { db } = t.ctx;
  const power = (hour: number, samples: number, watts: number | null) => {
    hourly(hour, samples, 10, 30);
    db.run("UPDATE hardware_hourly SET gpu_power_avg = ? WHERE hour = ?", watts, hour);
  };
  expect(gpuEnergy(db, now - DAY, now)).toEqual({ wh: 0, coveredMs: 0 });
  power(now - 3 * HOUR, 240, 300);
  for (let i = 0; i < 120; i++) sample(now - HOUR + i * 15_000, 50, { gpuPowerW: 200 });
  const all = { wh: 400, coveredMs: 5_400_000 };
  expect(gpuEnergy(db, now - DAY, now)).toEqual(all);
  // Rows without a power reading, a sample whose hour is rolled up, and a sample at the span's end add nothing.
  power(now - 2 * HOUR, 240, null);
  sample(now - 10 * MIN, 50, { gpuPowerW: null });
  sample(now - 3 * HOUR + 1, 50, { gpuPowerW: 900 });
  sample(now, 50, { gpuPowerW: 900 });
  expect(gpuEnergy(db, now - DAY, now)).toEqual(all);
  // An hourly row belongs to the span that holds its hour's start.
  expect(gpuEnergy(db, now - 3 * HOUR, now - 3 * HOUR + 1)).toEqual({ wh: 300, coveredMs: HOUR });
  expect(gpuEnergy(db, now - 3 * HOUR + 1, now - 2 * HOUR)).toEqual({ wh: 0, coveredMs: 0 });
});

test("outages that overlap the window are listed, an open one with no end", () => {
  const { ledger } = t.sharing;
  const add = (kind: "service" | "model", from: number, to: number | null) => {
    ledger.open(kind, from);
    if (to !== null) ledger.close(kind, to);
  };
  add("model", now - 30 * HOUR, now - 25 * HOUR); // over before the window
  add("service", now - 25 * HOUR, now - 23 * HOUR);
  add("model", now - HOUR, null);
  const iso = (ms: number) => new Date(ms).toISOString();
  expect(hardwareStats(t.ctx, "24h").outages).toEqual([
    { kind: "service", started_at: iso(now - 25 * HOUR), ended_at: iso(now - 23 * HOUR) },
    { kind: "model", started_at: iso(now - HOUR), ended_at: null },
  ]);
});

test("current is the latest reading with its time, and failing_since is set while reads fail", async () => {
  const telemetry = telemetryOf(t.ctx);
  expect(hardwareStats(t.ctx, "1h")).toMatchObject({ current: null, failing_since: null, service_started_at: new Date(now).toISOString() });
  await telemetry.sampleOnce();
  const current = {
    at: new Date(now).toISOString(),
    gpu_name: TEST_ENGINE_READING.gpuName,
    gpu_util_pct: TEST_ENGINE_READING.gpuUtilPct,
    vram_used_mib: TEST_ENGINE_READING.vramUsedMib,
    vram_total_mib: TEST_ENGINE_READING.vramTotalMib,
    gpu_temp_c: TEST_ENGINE_READING.gpuTempC,
    gpu_power_w: TEST_ENGINE_READING.gpuPowerW,
    ram_used_gib: TEST_ENGINE_READING.ramUsedGib,
    ram_total_gib: TEST_ENGINE_READING.ramTotalGib,
    // F-2: Basalt's `uptime_s` is not its uptime, so none is given.
    engine_uptime_s: null,
    engine_version: TEST_ENGINE_READING.engineVersion,
  };
  expect(hardwareStats(t.ctx, "1h")).toMatchObject({ current, failing_since: null });

  t.clock.advance(MIN);
  t.engineStatus.set("fail");
  await telemetry.sampleOnce();
  expect(hardwareStats(t.ctx, "1h")).toMatchObject({ current, failing_since: new Date(now + MIN).toISOString() });
  t.engineStatus.set(TEST_ENGINE_READING);
  await telemetry.sampleOnce();
  expect(hardwareStats(t.ctx, "1h").failing_since).toBeNull();
});

test("Review Focus 2: a service restart inside the window shows as null points and a service outage", async () => {
  await telemetryOf(t.ctx).sampleOnce();
  const t2 = t.restart({ downMs: 2 * HOUR, graceful: true });
  const back = now + 2 * HOUR;
  expect(hardwareStats(t2.ctx, "24h").current).toBeNull();
  await telemetryOf(t2.ctx).sampleOnce();
  t2.clock.advance(MIN);
  const h = hardwareStats(t2.ctx, "24h");
  // 20-minute points, the last one starting 19 minutes before the restart ended.
  const load = TEST_ENGINE_READING.gpuUtilPct;
  expect(h.series.gpu_util_pct).toEqual({ avg: points({ 65: load, 71: load }, null), max: points({ 65: load, 71: load }, null) });
  expect(h.outages).toEqual([{ kind: "service", started_at: new Date(now).toISOString(), ended_at: new Date(back).toISOString() }]);
  expect(h.service_started_at).toBe(new Date(back).toISOString());
});

test("requests_kept_days is the request retention setting, and request points before it are null, not zero", () => {
  expect(hardwareStats(t.ctx, "30d")).toMatchObject({ requests_kept_days: 90, series: { requests: points({}, 0), errors: points({}, 0) } });
  // Points are 5 days and 100 minutes long: point 54 starts 91.25 days ago, and point 55 starts 86.18 days ago.
  const start = (point: number) => now - 365 * DAY + point * ((365 * DAY) / 72);
  request(start(54) + 3 * DAY, { outcome: "error", errorCode: "stalled" }); // kept, in a point that is only partly covered
  request(start(55), { outcome: "error", errorCode: "model_unavailable" });
  const h = hardwareStats(t.ctx, "365d");
  const kept = (value: number | null, first: number | null) => Array.from({ length: 72 }, (_, i) => (i < 55 ? null : i === 55 ? first : value));
  expect(h.requests_kept_days).toBe(90);
  expect(h.series.requests).toEqual(kept(0, 1));
  expect(h.series.errors).toEqual(kept(0, 1));
  expect(h.series.tokens_per_s).toEqual(kept(null, null));
  expect(h.series.ttft_ms).toEqual(kept(null, 1000));
  // The codes add up to the error points.
  expect(h.errors_by_code).toEqual([{ code: "model_unavailable", count: 1 }]);

  t.ctx.settings.set("retention.requests_days", 30, { kind: "setup" });
  expect(hardwareStats(t.ctx, "30d").series.requests).toEqual(points({}, 0));
  expect(hardwareStats(t.ctx, "365d").requests_kept_days).toBe(30);
  t.ctx.settings.set("retention.requests_days", 1, { kind: "setup" });
  expect(hardwareStats(t.ctx, "365d").series.requests).toEqual(points({}, null));
});

test("a row at exactly the window's end is left out, and the last point holds rows just before it", () => {
  const inside = (at: number) => at === now - DAY || at === now - 1;
  for (const at of [now - DAY - 1, now - DAY, now - 1, now]) {
    sample(at, at === now - DAY ? 10 : at === now - 1 ? 20 : 99);
    request(at, inside(at) ? {} : { ttftMs: 3000, completionTokens: 9000 });
    request(at, { outcome: "error", errorCode: inside(at) ? "stalled" : "model_unavailable", ttftMs: null });
  }
  const day = hardwareStats(t.ctx, "24h");
  expect(day.series.gpu_util_pct.max).toEqual(points({ 0: 10, 71: 20 }, null));
  expect(day.series.requests).toEqual(points({ 0: 2, 71: 2 }, 0));
  expect(day.series.errors).toEqual(points({ 0: 1, 71: 1 }, 0));
  expect(day.series.ttft_ms).toEqual(points({ 0: 1000, 71: 1000 }, null));
  expect(day.series.tokens_per_s).toEqual(points({ 0: 50, 71: 50 }, null));
  expect(day.errors_by_code).toEqual([{ code: "stalled", count: 2 }]);
  // Hourly rows count by their hour's start.
  hourly(now - 7 * DAY - HOUR, 240, 99, 99);
  hourly(now - 7 * DAY, 240, 10, 10);
  hourly(now - HOUR, 240, 20, 20);
  hourly(now, 240, 99, 99);
  expect(hardwareStats(t.ctx, "7d").series.gpu_util_pct.max).toEqual(points({ 0: 10, 71: 20 }, null));
});

test("vram_total_mib takes the window's own rows only", () => {
  sample(now - DAY - 1, 10, { vramTotalMib: 8192 });
  sample(now, 10, { vramTotalMib: 8192 });
  expect(hardwareStats(t.ctx, "24h").vram_total_mib).toBeNull();
  sample(now - DAY, 10, { vramTotalMib: 16_384 });
  expect(hardwareStats(t.ctx, "24h").vram_total_mib).toBe(16_384);
});
