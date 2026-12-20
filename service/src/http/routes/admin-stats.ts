import { AdminHardwareQuery, type AdminHardwareResponse, type AdminSystemResponse, AdminUsageQuery, type AdminUsageResponse, type UsageDays } from "@irl/shared";
import type { Hono } from "hono";
import type { ServiceContext } from "../../context";
import { hardwareStats } from "../../stats/hardware";
import { systemSummary } from "../../stats/system";
import { usageStats } from "../../stats/usage";
import type { AppEnv } from "../app";
import { parseQuery } from "./device";

/** Section 10.3. requireDevice and requireAdmin run group-wide (app.ts). */
export function registerAdminStatsRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/api/admin/usage", (c) => c.json(usageStats(ctx, Number(parseQuery(c, AdminUsageQuery).days) as UsageDays) satisfies AdminUsageResponse));
  app.get("/api/admin/hardware", (c) => c.json(hardwareStats(ctx, parseQuery(c, AdminHardwareQuery).window) satisfies AdminHardwareResponse));
  app.get("/api/admin/system", (c) => c.json(systemSummary(ctx) satisfies AdminSystemResponse));
}
