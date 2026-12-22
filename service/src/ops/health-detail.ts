import { z } from "zod";
import { sharingOf, telemetryOf, type ServiceContext } from "../context";
import { errorResponse } from "../http/errors";
import { maintenanceNow } from "../scheduler/machine";
import { ENGINE_STATES } from "../scheduler/model-monitor";

/** The answer of GET /health/detail (PA-306), which the watchdog also parses. `maintenance` is the mode or a block. */
export const HealthDetail = z.strictObject({
  status: z.literal("ok"),
  now: z.iso.datetime(),
  started_at: z.iso.datetime(),
  model: z.enum(["available", "down"]),
  /** What the monitor's last probe found, null before the first. */
  engine: z.enum(ENGINE_STATES).nullable(),
  maintenance: z.boolean(),
});
export type HealthDetail = z.infer<typeof HealthDetail>;

/** The watchdog sends it, so that its runs are told apart from other readers. The service only shows the time to people. */
export const WATCHDOG_HEADER = "x-irl-watchdog";

/** Serves GET /health/detail and nothing else, for the loopback health listener. */
export function createHealthDetail(ctx: ServiceContext): (req: Request) => Response {
  return (req) => {
    if (req.method !== "GET" || new URL(req.url).pathname !== "/health/detail") return errorResponse("not_found", "Not found.");
    if (req.headers.has(WATCHDOG_HEADER)) ctx.watchdogRanAt = ctx.clock.now();
    try {
      const { model, scheduler } = sharingOf(ctx);
      const body: HealthDetail = {
        status: "ok",
        now: new Date(ctx.clock.now()).toISOString(),
        started_at: new Date(telemetryOf(ctx).startedAt).toISOString(),
        model: model.available() ? "available" : "down",
        engine: model.engine(),
        // Reads the database, so one that does not answer ends in the 503 below.
        maintenance: maintenanceNow(scheduler.view()),
      };
      return Response.json(body);
    } catch {
      return Response.json({ status: "down" }, { status: 503 });
    }
  };
}
