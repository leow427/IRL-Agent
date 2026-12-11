import type { QueueJoinResponse, QueueLeaveResponse } from "@irl/shared";
import type { Hono } from "hono";
import { sharingOf, type ServiceContext } from "../../context";
import type { AppEnv } from "../app";

/** The client sharing routes. requireDevice runs group-wide (app.ts). Tasks 6 and 7 add booking and turn routes. */
export function registerSharingRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  // Every call is queue contact (PA-39), made before the change.
  app.post("/api/client/queue", (c) => {
    const { scheduler } = sharingOf(ctx);
    scheduler.touch(c.var.user.id);
    return c.json(scheduler.joinQueue(c.var.user.id) satisfies QueueJoinResponse);
  });

  app.delete("/api/client/queue", (c) => {
    const { scheduler } = sharingOf(ctx);
    scheduler.touch(c.var.user.id);
    return c.json({ left: scheduler.leaveQueue(c.var.user.id) } satisfies QueueLeaveResponse);
  });
}
