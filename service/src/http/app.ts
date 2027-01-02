import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ServiceContext } from "../context";
import { registerChatRoute } from "../gateway/chat";
import { registerModelsRoute } from "../gateway/models";
import type { DeviceRow } from "../identity/devices";
import type { UserRow } from "../identity/users";
import { requireAdmin, requireDevice } from "./auth";
import { errorResponse, installErrorHandling } from "./errors";
import { registerAdmin } from "./routes/admin";
import { registerAdminSharingRoutes } from "./routes/admin-sharing";
import { registerAdminStatsRoutes } from "./routes/admin-stats";
import { registerAdminViewersRoutes } from "./routes/admin-viewers";
import { registerClient } from "./routes/client";
import { dashboardHeaders, registerDashboardRoutes } from "./routes/dashboard";
import { registerDevice } from "./routes/device";
import { registerEvents } from "./routes/events";
import { registerHealth } from "./routes/health";
import { registerInstall } from "./routes/install";
import { registerReports, REPORTS_PATH } from "./routes/reports";
import { registerSharingRoutes } from "./routes/sharing";
import { checkClientVersion } from "./version";

/** user and device are set by requireDevice, clientVersion by checkClientVersion; read them only behind those. */
export type AppEnv = { Variables: { ctx: ServiceContext; user: UserRow; device: DeviceRow; clientVersion: string | null } };

/** PA-07: API bodies outside the gateway. */
export const API_BODY_LIMIT_BYTES = 65_536;

export function createApp(ctx: ServiceContext): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  // First, so it also covers what the next middleware answers for a thrown non-Error. The pattern matches /dashboard too.
  app.use("/dashboard/*", dashboardHeaders);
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
  // Registration order is run order: the body limit first, and the version check before the key check (plan Task 5).
  const limit = bodyLimit({ maxSize: API_BODY_LIMIT_BYTES, onError: () => errorResponse("request_too_large", "The request body is too large.") });
  for (const group of ["/api/client/*", "/api/admin/*", "/api/device/*", "/dashboard/*"]) app.use(group, limit);
  // PA-515: a client that cannot update is a reason to report.
  const checkVersion: typeof checkClientVersion = (c, next) => (c.req.path === REPORTS_PATH ? next() : checkClientVersion(c, next));
  for (const group of ["/v1/*", "/api/client/*", "/api/device/*"]) app.use(group, checkVersion);
  // The whole body before the key check, so a request held open cannot outlast a promotion, removal or disable.
  // Hono serves the handler's later c.req.json() from its cache. /v1 re-checks the key after its body instead (Task 10).
  for (const group of ["/api/client/*", "/api/admin/*"]) {
    app.use(group, async (c, next) => {
      if (c.req.raw.body) await c.req.arrayBuffer();
      await next();
    });
  }
  for (const group of ["/v1/*", "/api/client/*", "/api/admin/*"]) app.use(group, requireDevice);
  app.use("/api/admin/*", requireAdmin);
  registerHealth(app, ctx);
  registerInstall(app, ctx);
  registerDevice(app, ctx);
  registerClient(app, ctx);
  registerReports(app, ctx);
  registerEvents(app, ctx);
  registerSharingRoutes(app, ctx);
  registerAdmin(app, ctx);
  registerAdminSharingRoutes(app, ctx);
  registerAdminStatsRoutes(app, ctx);
  registerAdminViewersRoutes(app, ctx);
  registerDashboardRoutes(app, ctx);
  registerModelsRoute(app, ctx);
  registerChatRoute(app, ctx);
  installErrorHandling(app, ctx.log);
  return app;
}
