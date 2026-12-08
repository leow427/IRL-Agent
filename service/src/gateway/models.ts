import type { Hono } from "hono";
import type { ServiceContext } from "../context";
import type { AppEnv } from "../http/app";

/** Section 7.2: one stable name with the model's limits (PA-14), answered by the service, never by the engine. */
export function registerModelsRoute(app: Hono<AppEnv>, ctx: ServiceContext): void {
  const { public_name, context_tokens, max_output_tokens } = ctx.config.model;
  app.get("/v1/models", (c) =>
    c.json({
      object: "list",
      data: [{ id: public_name, object: "model", created: 0, owned_by: "irl", limits: { context: context_tokens, output: max_output_tokens } }],
    }),
  );
}
