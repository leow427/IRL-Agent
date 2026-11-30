import type { Hono } from "hono";
import type { ServiceContext } from "../../context";
import type { AppEnv } from "../app";

/** Up or down with no details (section 8.2): the process and its database only (PA-04). */
export function registerHealth(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/healthz", (c) => {
    try {
      ctx.db.get("SELECT 1");
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "down" }, 503);
    }
  });
}
