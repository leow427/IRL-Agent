import { AckAlertsRequest, type AckAlertsResponse, type AlertListResponse, AdminHardwareQuery, type AdminHardwareResponse, type AdminSystemResponse, AdminUsageQuery, type AdminUsageResponse, type RunBackupResponse, type UsageDays } from "@irl/shared";
import type { Hono } from "hono";
import type { ServiceContext } from "../../context";
import { acknowledgeAlerts, listAlerts } from "../../ops/alerts";
import { hardwareStats } from "../../stats/hardware";
import { systemSummary } from "../../stats/system";
import { usageStats } from "../../stats/usage";
import type { AppEnv } from "../app";
import { actor } from "./admin";
import { parseBody, parseQuery } from "./device";

/** Section 10.3. requireDevice and requireAdmin run group-wide (app.ts). */
export function registerAdminStatsRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/api/admin/usage", (c) => c.json(usageStats(ctx, Number(parseQuery(c, AdminUsageQuery).days) as UsageDays) satisfies AdminUsageResponse));
  app.get("/api/admin/hardware", (c) => c.json(hardwareStats(ctx, parseQuery(c, AdminHardwareQuery).window) satisfies AdminHardwareResponse));
  app.get("/api/admin/system", (c) => c.json(systemSummary(ctx) satisfies AdminSystemResponse));
  app.post("/api/admin/backup/run", async (c) => {
    if (!ctx.backups) throw new Error("backups are not installed");
    return c.json((await ctx.backups.request(actor(c))) satisfies RunBackupResponse);
  });
  app.get("/api/admin/alerts", (c) => c.json({ alerts: listAlerts(ctx) } satisfies AlertListResponse));
  app.post("/api/admin/alerts/ack", async (c) => {
    const { ids } = await parseBody(c, AckAlertsRequest);
    return c.json({ acknowledged: acknowledgeAlerts(ctx, ids, actor(c)) } satisfies AckAlertsResponse);
  });
}
