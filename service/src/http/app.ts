import { Hono } from "hono";
import type { ServiceContext } from "../context";
import { errorResponse, installErrorHandling } from "./errors";
import { registerHealth } from "./routes/health";

export type AppEnv = { Variables: Record<string, never> };

export function createApp(ctx: ServiceContext): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use(async (c, next) => {
    const start = ctx.clock.now();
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
  registerHealth(app, ctx);
  installErrorHandling(app, ctx.log);
  return app;
}
