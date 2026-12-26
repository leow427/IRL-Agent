import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditAction, type AuditActor } from "../records/audit";
import { hashToken } from "./tokens";

/** PA-233: a link works once, for 7 days. */
export const VIEWER_LINK_TTL_MS = 7 * 86_400_000;
/** PA-234: a browser stays signed in for 180 days after its last visit. */
export const VIEWER_SESSION_TTL_MS = 180 * 86_400_000;

/** The databases whose last write of a visit failed, so that a full disk is logged once and not for every request. */
const unwritable = new WeakSet<Db>();

export interface ViewerRow {
  id: number;
  name: string;
  created_at: number;
  last_visit_at: number | null;
  /** Browser sessions that have not expired. */
  browsers: number;
  /** Null without an unused link that still works. */
  link_expires_at: number | null;
}

/** The token is for display once; only its hash is stored. */
export interface IssuedLink {
  viewer: ViewerRow;
  token: string;
  expiresAt: number;
}

const randomToken = (bytes: number): string => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");

/** The viewer's id only: the log outlives the viewer, so it holds no name. */
const audit = (ctx: ServiceContext, actor: AuditActor, action: AuditAction, viewerId: number) =>
  appendAudit(ctx.db, ctx.clock, { actor, action, targetKind: "viewer", targetId: String(viewerId) });

export function listViewers(ctx: ServiceContext): ViewerRow[] {
  const now = ctx.clock.now();
  return ctx.db.all<ViewerRow>(
    `SELECT v.id, v.name, v.created_at, v.last_visit_at,
       (SELECT COUNT(*) FROM viewer_sessions s WHERE s.viewer_id = v.id AND s.last_visit_at > ?) AS browsers,
       (SELECT l.expires_at FROM viewer_links l WHERE l.viewer_id = v.id AND l.expires_at > ?) AS link_expires_at
     FROM viewers v ORDER BY v.name COLLATE NOCASE, v.id`,
    now - VIEWER_SESSION_TTL_MS,
    now,
  );
}

export function createViewer(ctx: ServiceContext, name: string, actor: AuditActor): IssuedLink {
  return ctx.db.transaction(() => {
    const { lastInsertRowid: id } = ctx.db.run("INSERT INTO viewers (name, created_at) VALUES (?, ?)", name, ctx.clock.now());
    audit(ctx, actor, "viewer.created", id);
    return issueViewerLink(ctx, id, actor);
  });
}

/** Replaces the viewer's unused link, if there is one. */
export function issueViewerLink(ctx: ServiceContext, viewerId: number, actor: AuditActor): IssuedLink {
  const token = randomToken(16);
  const expiresAt = ctx.clock.now() + VIEWER_LINK_TTL_MS;
  return ctx.db.transaction(() => {
    if (!ctx.db.get("SELECT 1 FROM viewers WHERE id = ?", viewerId)) throw new ApiError("not_found", "Viewer not found.");
    ctx.db.run("INSERT OR REPLACE INTO viewer_links (viewer_id, token_hash, expires_at) VALUES (?, ?, ?)", viewerId, hashToken(token), expiresAt);
    audit(ctx, actor, "viewer.link_issued", viewerId);
    return { viewer: listViewers(ctx).find((v) => v.id === viewerId)!, token, expiresAt };
  });
}

/** The viewer's link and browser sessions go with the row (ON DELETE CASCADE). */
export function removeViewer(ctx: ServiceContext, viewerId: number, actor: AuditActor): void {
  ctx.db.transaction(() => {
    if (ctx.db.run("DELETE FROM viewers WHERE id = ?", viewerId).changes === 0) throw new ApiError("not_found", "Viewer not found.");
    audit(ctx, actor, "viewer.removed", viewerId);
  });
}

/** Whether the link can still be used. Changes nothing, so a mail scanner may ask (PA-233). */
export const linkWorks = (ctx: ServiceContext, token: string): boolean =>
  ctx.db.get("SELECT 1 FROM viewer_links WHERE token_hash = ? AND expires_at > ?", hashToken(token), ctx.clock.now()) !== undefined;

/**
 * Uses the link up and returns a new browser session's token, or null when the link does not work. The DELETE is the
 * check, so of two presses at once one signs in. `oldSession` is the session this browser had, which ends.
 */
export function openLink(ctx: ServiceContext, token: string, oldSession: string | null): string | null {
  const now = ctx.clock.now();
  return ctx.db.transaction(() => {
    const link = ctx.db.get<{ viewer_id: number }>("DELETE FROM viewer_links WHERE token_hash = ? AND expires_at > ? RETURNING viewer_id", hashToken(token), now);
    if (!link) return null;
    if (oldSession !== null) ctx.db.run("DELETE FROM viewer_sessions WHERE token_hash = ?", hashToken(oldSession));
    const session = randomToken(32);
    ctx.db.run("INSERT INTO viewer_sessions (token_hash, viewer_id, last_visit_at) VALUES (?, ?, ?)", hashToken(session), link.viewer_id, now);
    audit(ctx, { kind: "system" }, "viewer.link_used", link.viewer_id);
    return session;
  });
}

const findSession = (ctx: ServiceContext, session: string) =>
  ctx.db.get<{ viewerId: number; name: string }>(
    "SELECT v.id AS viewerId, v.name FROM viewer_sessions s JOIN viewers v ON v.id = s.viewer_id WHERE s.token_hash = ? AND s.last_visit_at > ?",
    hashToken(session),
    ctx.clock.now() - VIEWER_SESSION_TTL_MS,
  );

/** Whether the browser session is valid, without counting as a visit. */
export const signedIn = (ctx: ServiceContext, session: string): boolean => findSession(ctx, session) !== undefined;

/** The session's viewer, or null when it has ended. The visit is recorded, and one that cannot be written counts as well. */
export function visit(ctx: ServiceContext, session: string): { viewerId: number; name: string } | null {
  const now = ctx.clock.now();
  const viewer = findSession(ctx, session);
  if (!viewer) return null;
  try {
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE viewer_sessions SET last_visit_at = ? WHERE token_hash = ?", now, hashToken(session));
      ctx.db.run("UPDATE viewers SET last_visit_at = ? WHERE id = ?", now, viewer.viewerId);
    });
    unwritable.delete(ctx.db);
  } catch (err) {
    if (!unwritable.has(ctx.db)) ctx.log.error("viewers.visit_not_recorded", { error_name: err instanceof Error ? err.name : typeof err });
    unwritable.add(ctx.db);
  }
  return viewer;
}
