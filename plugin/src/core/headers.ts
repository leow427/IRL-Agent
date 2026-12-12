import { PROJECT_HEADER } from "@irl/shared";

/**
 * F-3 and PA-107: the headers OpenCode adds that identify the session or trace it, besides every `x-opencode-*` header.
 * `x-parent-session-id` is on every subagent request.
 */
const REMOVED = ["x-session-id", "x-session-affinity", "x-parent-session-id", "traceparent", "tracestate", "b3", "authorization"];

/** PA-64: removes OpenCode's identifying headers from an IRL request and sets the IRL ones. */
export function rewriteHeaders(h: Headers, o: { key: string; clientVersion: string; projectId: number | null }): void {
  // Collected first: deleting while iterating skips entries.
  for (const name of [...h.keys()]) if (name.startsWith("x-opencode-") || REMOVED.includes(name)) h.delete(name);
  h.set("Authorization", `Bearer ${o.key}`);
  h.set("X-IRL-Client-Version", o.clientVersion);
  if (o.projectId !== null) h.set(PROJECT_HEADER, String(o.projectId));
}
