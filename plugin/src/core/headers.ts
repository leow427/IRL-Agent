import { CLIENT_VERSION_HEADER, PROJECT_HEADER } from "@irl/shared";

/**
 * The headers of an IRL request: the content type of OpenCode's own, and the ones the service reads (PA-458). Everything
 * else OpenCode adds stays here, also a header of a later release: v2.5.1 adds its session and project IDs and tracing
 * IDs. Its runtime still sends its own headers, with OpenCode's version in `User-Agent`.
 */
export function irlHeaders(from: Headers, o: { key: string; clientVersion: string; projectId: number | null }): Headers {
  const h = new Headers({ Authorization: `Bearer ${o.key}`, [CLIENT_VERSION_HEADER]: o.clientVersion });
  const type = from.get("content-type");
  if (type !== null) h.set("content-type", type);
  if (o.projectId !== null) h.set(PROJECT_HEADER, String(o.projectId));
  return h;
}
