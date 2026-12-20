import { z } from "zod";
import { DisplayName } from "./admin";

const iso = z.iso.datetime();

/** A person who may open the web dashboard (D-58). `browsers` counts the signed-in ones, and `link_expires_at` is null without an unused link. */
export const AdminViewer = z.object({
  id: z.number().int(),
  name: z.string(),
  created_at: iso,
  last_visit_at: iso.nullable(),
  browsers: z.number().int(),
  link_expires_at: iso.nullable(),
});
export type AdminViewer = z.infer<typeof AdminViewer>;

/** `notice_is_default` is false when an admin wrote the staff notice, which may then not name the managers (PA-238). */
export const AdminViewersResponse = z.object({ viewers: z.array(AdminViewer), notice_is_default: z.boolean() });
export type AdminViewersResponse = z.infer<typeof AdminViewersResponse>;

export const CreateViewerRequest = z.object({ name: DisplayName });
export type CreateViewerRequest = z.infer<typeof CreateViewerRequest>;

/** `path` holds the link's token and is answered this once: the service keeps only its hash. */
export const ViewerLinkResponse = z.object({ viewer: AdminViewer, path: z.string(), expires_at: iso });
export type ViewerLinkResponse = z.infer<typeof ViewerLinkResponse>;
