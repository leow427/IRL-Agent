import { afterEach, expect, test } from "bun:test";
import { cleanupTestDbs, openTestDb } from "../support/test-db";

afterEach(cleanupTestDbs);

test("migration 0006 adds busy_ms, the request time index and the hardware tables", () => {
  const { db } = openTestDb();
  const columns = (table: string) =>
    db.all<{ name: string; type: string; notnull: number; pk: number }>(`PRAGMA table_info(${table})`).map((c) => [c.name, c.type, c.notnull, c.pk]);
  expect(columns("requests")).toContainEqual(["busy_ms", "INTEGER", 0, 0]);
  expect(db.all<{ name: string }>("PRAGMA index_list(requests)").map((i) => i.name)).toContain("requests_started_at");
  expect(db.all<{ name: string }>("PRAGMA index_info(requests_started_at)").map((c) => c.name)).toEqual(["started_at"]);
  const real = (name: string) => [name, "REAL", 0, 0];
  expect(columns("hardware_samples")).toEqual([["at", "INTEGER", 0, 1], ...["gpu_util_pct", "vram_used_mib", "vram_total_mib", "gpu_temp_c", "gpu_power_w"].map(real)]);
  expect(columns("hardware_hourly")).toEqual([
    ["hour", "INTEGER", 0, 1],
    ["samples", "INTEGER", 1, 0],
    ...["gpu_util_avg", "gpu_util_max", "vram_used_avg", "vram_used_max", "vram_total_mib", "gpu_temp_avg", "gpu_temp_max", "gpu_power_avg", "gpu_power_max"].map(real),
  ]);
});
