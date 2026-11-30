import { Hono } from "hono";
import type { ServiceContext } from "../context";
import type { DeviceRow } from "../identity/devices";
import type { UserRow } from "../identity/users";
import { requireAdmin, requireDevice } from "./auth";
import { errorResponse, installErrorHandling } from "./errors";
import { registerHealth } from "./routes/health";
import { checkClientVersion } from "./version";

/** user and device are set by requireDevice, clientVersion by checkClientVersion; read them only behind those. */
export type AppEnv = { Variables: { ctx: ServiceContext; user: UserRow; device: DeviceRow; clientVersion: string | null } };

export function createApp(ctx: ServiceContext): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    const start = ctx.clock.now();
    c.set("ctx", ctx);
    try {
      await next();
    } catch (err) {
      // Hono's onError takes only Error instances; anything else (fetch rejects with the bare abort reason) lands here.
      ctx.log.error("http.unhandled", { route: c.req.routePath, error_name: err instanceof Error ? err.name : typeof err });
      c.res = errorResponse("internal_error", "Internal error.");
    }
    // The route pattern only: concrete paths and queries can carry user data.
    ctx.log.info("http.request", {
      method: c.req.method,
      route: c.req.routePath,
      status: c.res.status,
      duration_ms: ctx.clock.now() - start,
    });
  });
  // Registration order is run order: the version check comes before the key check (plan Task 5).
  for (const group of ["/v1/*", "/api/client/*", "/api/device/*"]) app.use(group, checkClientVersion);
  for (const group of ["/v1/*", "/api/client/*", "/api/admin/*"]) app.use(group, requireDevice);
  app.use("/api/admin/*", requireAdmin);
  registerHealth(app, ctx);
  installErrorHandling(app, ctx.log);
  return app;
}
