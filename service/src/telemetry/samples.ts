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
 * Writes the hourly row of every UTC hour with samples that ended by beforeMs (PA-204). Returns how many it wrote; a repeat
 * writes none. It looks at every hour rather than at those after the newest row, because a clock that was ahead leaves a row
 * in the future. A row is replaced only by one of more samples: a clock set back adds to an hour already written, and the
 * retention of the fine samples takes away from one.
 */
export function rollUpHours(db: Db, beforeMs: number): number {
  return db.run(
    `INSERT INTO hardware_hourly
       (hour, samples, gpu_util_avg, gpu_util_max, vram_used_avg, vram_used_max, vram_total_mib, gpu_temp_avg, gpu_temp_max, gpu_power_avg, gpu_power_max)
     SELECT at - at % ${HOUR_MS}, COUNT(*), AVG(gpu_util_pct), MAX(gpu_util_pct), AVG(vram_used_mib), MAX(vram_used_mib), MAX(vram_total_mib),
       AVG(gpu_temp_c), MAX(gpu_temp_c), AVG(gpu_power_w), MAX(gpu_power_w)
     FROM hardware_samples WHERE at < ? GROUP BY 1
     ON CONFLICT (hour) DO UPDATE SET samples = excluded.samples, gpu_util_avg = excluded.gpu_util_avg, gpu_util_max = excluded.gpu_util_max,
       vram_used_avg = excluded.vram_used_avg, vram_used_max = excluded.vram_used_max, vram_total_mib = excluded.vram_total_mib,
       gpu_temp_avg = excluded.gpu_temp_avg, gpu_temp_max = excluded.gpu_temp_max, gpu_power_avg = excluded.gpu_power_avg, gpu_power_max = excluded.gpu_power_max
     WHERE excluded.samples > hardware_hourly.samples`,
    beforeMs - (beforeMs % HOUR_MS),
  ).changes;
}
