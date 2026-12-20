import { CreateViewerRequest, type AdminViewer, type AdminViewersResponse, type ViewerLinkResponse } from "@irl/shared";
import type { Hono } from "hono";
import type { ServiceContext } from "../../context";
import { createViewer, issueViewerLink, listViewers, removeViewer, type IssuedLink, type ViewerRow } from "../../identity/viewers";
import { NOTICE_DEFAULT } from "../../settings";
import type { AppEnv } from "../app";
import { actor } from "./admin";
import { iso, parseBody, parseId } from "./device";

const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));

const toAdminViewer = (v: ViewerRow): AdminViewer => ({
  id: v.id,
  name: v.name,
  created_at: iso(v.created_at),
  last_visit_at: isoOrNull(v.last_visit_at),
  browsers: v.browsers,
  link_expires_at: isoOrNull(v.link_expires_at),
});

const toLinkResponse = ({ viewer, token, expiresAt }: IssuedLink): ViewerLinkResponse => ({
  viewer: toAdminViewer(viewer),
  path: `/dashboard/open/${token}`,
  expires_at: iso(expiresAt),
});

/** The people who may open the web dashboard (D-58). requireDevice and requireAdmin run group-wide (app.ts). */
export function registerAdminViewersRoutes(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/api/admin/viewers", (c) =>
    c.json({
      viewers: listViewers(ctx).map(toAdminViewer),
      notice_is_default: ctx.settings.get("notice.recorded_text") === NOTICE_DEFAULT,
    } satisfies AdminViewersResponse),
  );

  app.post("/api/admin/viewers", async (c) => {
    const { name } = await parseBody(c, CreateViewerRequest);
    return c.json(toLinkResponse(createViewer(ctx, name, actor(c))), 201);
  });

  app.post("/api/admin/viewers/:id/link", (c) => c.json(toLinkResponse(issueViewerLink(ctx, parseId(c.req.param("id"), "Viewer"), actor(c)))));

  app.delete("/api/admin/viewers/:id", (c) => {
    removeViewer(ctx, parseId(c.req.param("id"), "Viewer"), actor(c));
    return c.body(null, 204);
  });
}
