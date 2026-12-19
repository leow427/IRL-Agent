import type { Db } from "../db/sqlite";
import type { EngineReading } from "./engine-status";

export const HOUR_MS = 3_600_000;

export function insertSample(db: Db, at: number, r: EngineReading): void {
  db.run(
    "INSERT OR IGNORE INTO hardware_samples (at, gpu_util_pct, vram_used_mib, vram_total_mib, gpu_temp_c, gpu_power_w) VALUES (?, ?, ?, ?, ?, ?)",
    at,
    r.gpuUtilPct,
    r.vramUsedMib,
    r.vramTotalMib,
    r.gpuTempC,
    r.gpuPowerW,
  );
}

/**
 * Writes the hourly row of every UTC hour with samples that is after the newest hourly row and ended by beforeMs
 * (PA-204). Returns how many it wrote; a repeat writes none.
 */
export function rollUpHours(db: Db, beforeMs: number): number {
  const newest = db.get<{ hour: number | null }>("SELECT MAX(hour) AS hour FROM hardware_hourly")!.hour;
  return db.run(
    `INSERT OR IGNORE INTO hardware_hourly
       (hour, samples, gpu_util_avg, gpu_util_max, vram_used_avg, vram_used_max, vram_total_mib, gpu_temp_avg, gpu_temp_max, gpu_power_avg, gpu_power_max)
     SELECT at - at % ${HOUR_MS}, COUNT(*), AVG(gpu_util_pct), MAX(gpu_util_pct), AVG(vram_used_mib), MAX(vram_used_mib), MAX(vram_total_mib),
       AVG(gpu_temp_c), MAX(gpu_temp_c), AVG(gpu_power_w), MAX(gpu_power_w)
     FROM hardware_samples WHERE at >= ? AND at < ? GROUP BY 1`,
    newest === null ? 0 : newest + HOUR_MS,
    beforeMs - (beforeMs % HOUR_MS),
  ).changes;
}
