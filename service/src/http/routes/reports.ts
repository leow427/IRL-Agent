import { CreateReportRequest, SetReportDoneRequest, type AdminReportsResponse, type CreateReportResponse, type ReportInfo } from "@irl/shared";
import type { Hono } from "hono";
import type { ServiceContext } from "../../context";
import { createReport, deleteReport, listReports, setReportDone, type ReportRow } from "../../records/reports";
import type { AppEnv } from "../app";
import { actor } from "./admin";
import { iso, parseBody, parseId } from "./device";

export const REPORTS_PATH = "/api/client/reports";

export const toReportInfo = (r: ReportRow): ReportInfo => ({ id: r.id, created_at: iso(r.created_at), text: r.text, details: r.details, done_at: r.done_at === null ? null : iso(r.done_at) });

/** Problem reports (D-66). requireDevice and requireAdmin run group-wide (app.ts). */
export function registerReports(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.post(REPORTS_PATH, async (c) => c.json({ id: createReport(ctx, c.var.user.id, await parseBody(c, CreateReportRequest)) } satisfies CreateReportResponse, 201));

  app.get("/api/admin/reports", (c) =>
    c.json({ reports: listReports(ctx.db).map((r) => ({ ...toReportInfo(r), user_id: r.user_id, display_name: r.display_name })) } satisfies AdminReportsResponse),
  );

  app.put("/api/admin/reports/:id", async (c) => {
    const { done } = await parseBody(c, SetReportDoneRequest);
    setReportDone(ctx, parseId(c.req.param("id"), "Report"), done, actor(c));
    return c.body(null, 204);
  });

  app.delete("/api/admin/reports/:id", (c) => {
    deleteReport(ctx, parseId(c.req.param("id"), "Report"), actor(c));
    return c.body(null, 204);
  });
}
