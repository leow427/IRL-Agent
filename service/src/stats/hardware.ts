import { HARDWARE_POINTS, type AdminHardwareResponse, type HardwareWindow } from "@irl/shared";
import { sharingOf, telemetryOf, type ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { HARDWARE_SAMPLE_INTERVAL_MS } from "../telemetry/index";
import { HOUR_MS } from "../telemetry/samples";

const DAY_MS = 24 * HOUR_MS;
const SPAN_MS: Record<HardwareWindow, number> = { "1h": HOUR_MS, "24h": DAY_MS, "7d": 7 * DAY_MS, "30d": 30 * DAY_MS, "365d": 365 * DAY_MS };

const iso = (ms: number) => new Date(ms).toISOString();

/** The equal part of [?1, ?2) that holds a time, of ?3 parts. */
const pointOf = (time: string) => `CAST((${time} - ?1) * ?3 / (?2 - ?1) AS INTEGER)`;

/** One value per point, null where no row has one. */
function series<R extends { point: number }>(rows: R[], value: (row: R) => number | null): Array<number | null> {
  const points = new Array<number | null>(HARDWARE_POINTS).fill(null);
  for (const r of rows) points[r.point] = value(r);
  return points;
}

/** Requests and errors in each of `points` equal parts of [from, to), refused requests left out. */
export function requestCounts(db: Db, from: number, to: number, points: number): Array<{ requests: number; errors: number }> {
  const counts = Array.from({ length: points }, () => ({ requests: 0, errors: 0 }));
  for (const { point, ...count } of db.all<{ point: number; requests: number; errors: number }>(
    `SELECT ${pointOf("started_at")} AS point, COUNT(*) AS requests, SUM(outcome = 'error') AS errors
     FROM requests WHERE started_at >= ?1 AND started_at < ?2 AND outcome <> 'refused' GROUP BY point`,
    from,
    to,
    points,
  )) {
    counts[point] = count;
  }
  return counts;
}

/** The fine samples, in the columns of the hourly rows. */
const FINE_ROWS = `SELECT at, 1 AS samples, gpu_util_pct AS gpu_util_avg, gpu_util_pct AS gpu_util_max, vram_used_mib AS vram_used_avg, vram_used_mib AS vram_used_max,
  vram_total_mib, gpu_temp_c AS gpu_temp_avg, gpu_temp_c AS gpu_temp_max, gpu_power_w AS gpu_power_avg, gpu_power_w AS gpu_power_max FROM hardware_samples`;
/**
 * The hourly rows, by their hour's start, and the fine samples of the hours not rolled up yet. No sample counts twice. A row
 * after `to`, which a clock that was ahead left, does not count as the newest one.
 */
const hourlyRows = (to: number) => `SELECT hour AS at, samples, gpu_util_avg, gpu_util_max, vram_used_avg, vram_used_max,
  vram_total_mib, gpu_temp_avg, gpu_temp_max, gpu_power_avg, gpu_power_max FROM hardware_hourly
  UNION ALL ${FINE_ROWS} WHERE at >= (SELECT COALESCE(MAX(hour) + ${HOUR_MS}, 0) FROM hardware_hourly WHERE hour < ${to})`;

/**
 * The graphics card's energy in [from, to), and the time its power readings cover (PA-231). Each reading stands for one
 * sampling interval, and a gap adds nothing. An hourly row belongs to the span that holds its hour's start.
 */
export function gpuEnergy(db: Db, from: number, to: number): { wh: number; coveredMs: number } {
  const sum = db.get<{ watts: number; samples: number }>(
    `SELECT COALESCE(SUM(gpu_power_avg * samples), 0) AS watts, COALESCE(SUM(samples), 0) AS samples
     FROM (${hourlyRows(to)}) WHERE at >= ? AND at < ? AND gpu_power_avg IS NOT NULL`,
    from,
    to,
  )!;
  return { wh: (sum.watts * HARDWARE_SAMPLE_INTERVAL_MS) / HOUR_MS, coveredMs: sum.samples * HARDWARE_SAMPLE_INTERVAL_MS };
}

/** The GPU series over FINE_ROWS or hourlyRows (PA-208). */
function gpuSeries(db: Db, from: number, to: number, source: string) {
  const metric = (name: string) => {
    const rows = db.all<{ point: number; avg: number; max: number }>(
      `SELECT ${pointOf("at")} AS point, SUM(${name}_avg * samples) / SUM(samples) AS avg, MAX(${name}_max) AS max
       FROM (${source}) WHERE at >= ?1 AND at < ?2 AND ${name}_avg IS NOT NULL GROUP BY point`,
      from,
      to,
      HARDWARE_POINTS,
    );
    return { avg: series(rows, (r) => r.avg), max: series(rows, (r) => r.max) };
  };
  const total = db.get<{ mib: number }>(
    `SELECT vram_total_mib AS mib FROM (${source}) WHERE at >= ? AND at < ? AND vram_total_mib IS NOT NULL ORDER BY at DESC LIMIT 1`,
    from,
    to,
  );
  return {
    vramTotalMib: total?.mib ?? null,
    series: { gpu_util_pct: metric("gpu_util"), vram_used_mib: metric("vram_used"), gpu_temp_c: metric("gpu_temp"), gpu_power_w: metric("gpu_power") },
  };
}

function currentReading(ctx: ServiceContext): AdminHardwareResponse["current"] {
  const latest = telemetryOf(ctx).latest();
  if (!latest) return null;
  const r = latest.reading;
  return {
    at: iso(latest.at),
    gpu_name: r.gpuName,
    gpu_util_pct: r.gpuUtilPct,
    vram_used_mib: r.vramUsedMib,
    vram_total_mib: r.vramTotalMib,
    gpu_temp_c: r.gpuTempC,
    gpu_power_w: r.gpuPowerW,
    ram_used_gib: r.ramUsedGib,
    ram_total_gib: r.ramTotalGib,
    // F-2: no engine uptime is known. The field stays for clients that require it, and null leaves their line out.
    engine_uptime_s: null,
    engine_version: r.engineVersion,
  };
}

/** The hardware figures of the window ending now, each series in 72 points over [from, to) (section 10.3, PA-208). */
export function hardwareStats(ctx: ServiceContext, window: HardwareWindow): AdminHardwareResponse {
  const { db, settings } = ctx;
  const telemetry = telemetryOf(ctx);
  const to = ctx.clock.now();
  const from = to - SPAN_MS[window];
  const bucketMs = SPAN_MS[window] / HARDWARE_POINTS;
  // Not by the fine retention setting: raising it brings no deleted sample back. Its minimum is a day.
  const gpu = gpuSeries(db, from, to, SPAN_MS[window] <= DAY_MS ? FINE_ROWS : hourlyRows(to));

  // The first point that the request retention covers whole. Request rows before it are left out of every figure.
  const keptDays = settings.get("retention.requests_days");
  const firstKept = Math.max(0, Math.ceil((to - keptDays * DAY_MS - from) / bucketMs));
  const keptFrom = from + firstKept * bucketMs;
  const counts = requestCounts(db, from, to, HARDWARE_POINTS).map((c, i) => (i < firstKept ? null : c));
  const timings = db
    .all<{ point: number; tokens_per_s: number | null; ttft_ms: number }>(
      `SELECT ${pointOf("started_at")} AS point, AVG(ttft_ms) AS ttft_ms,
         SUM(completion_tokens) FILTER (WHERE outcome = 'ok' AND busy_ms > ttft_ms AND completion_tokens > 0) * 1000.0
           / SUM(busy_ms - ttft_ms) FILTER (WHERE outcome = 'ok' AND busy_ms > ttft_ms AND completion_tokens > 0) AS tokens_per_s
       FROM requests WHERE started_at >= ?1 AND started_at < ?2 AND ttft_ms IS NOT NULL GROUP BY point`,
      from,
      to,
      HARDWARE_POINTS,
    )
    .filter((r) => r.point >= firstKept);

  const failingSince = telemetry.failingSince();
  return {
    window,
    from: iso(from),
    to: iso(to),
    bucket_ms: bucketMs,
    time_zone: ctx.config.lab_time_zone,
    requests_kept_days: keptDays,
    service_started_at: iso(telemetry.startedAt),
    current: currentReading(ctx),
    failing_since: failingSince === null ? null : iso(failingSince),
    series: {
      ...gpu.series,
      tokens_per_s: series(timings, (r) => r.tokens_per_s),
      ttft_ms: series(timings, (r) => r.ttft_ms),
      requests: counts.map((c) => c && c.requests),
      errors: counts.map((c) => c && c.errors),
    },
    vram_total_mib: gpu.vramTotalMib,
    errors_by_code: db.all<{ code: string; count: number }>(
      `SELECT error_code AS code, COUNT(*) AS count FROM requests
       WHERE started_at >= ? AND started_at < ? AND outcome = 'error' GROUP BY error_code ORDER BY count DESC, code`,
      keptFrom,
      to,
    ),
    outages: sharingOf(ctx)
      .ledger.outages(from, to)
      .map((o) => ({ kind: o.kind, started_at: iso(o.startedAt), ended_at: o.endedAt === null ? null : iso(o.endedAt) })),
  };
}
