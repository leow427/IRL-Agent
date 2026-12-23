import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { appendAudit, type AuditActor } from "../records/audit";
import { CODE_TTL_MS } from "./codes";
import { DEVICE_IDLE_EXPIRY_MS, type DeviceRow } from "./devices";
import { generateOneTimeCode, hashToken, normalizeOneTimeCode } from "./tokens";
import { getUser, type UserRow } from "./users";

/** A browser stays signed in to the booking site for 30 days after its last use (D-62). */
export const BROWSER_SESSION_TTL_MS = 30 * 86_400_000;
/** How old the stored time of the last use may get. Each write is a commit that waits for the disk. */
const LAST_USED_STEP_MS = 3_600_000;
/** The databases whose last write of last_used_at failed, so that a full disk is logged once and not for every request. */
const unwritable = new WeakSet<Db>();

/** Replaces the device's unused code, if there is one. The code is for display once; only its hash is stored. */
export function issueBrowserCode(ctx: ServiceContext, deviceId: number): { code: string; expiresAt: number } {
  const code = generateOneTimeCode();
  const expiresAt = ctx.clock.now() + CODE_TTL_MS;
  ctx.db.run("INSERT OR REPLACE INTO browser_codes (device_id, code_hash, expires_at) VALUES (?, ?, ?)", deviceId, hashToken(normalizeOneTimeCode(code)!), expiresAt);
  return { code, expiresAt };
}

/** Uses the code up and returns the new browser session's token, or null. The DELETE is the check, so a code works once. */
export function signInBrowser(ctx: ServiceContext, rawCode: string): string | null {
  const code = normalizeOneTimeCode(rawCode);
  if (code === null) return null;
  const now = ctx.clock.now();
  return ctx.db.transaction(() => {
    const used = ctx.db.get<{ device_id: number }>("DELETE FROM browser_codes WHERE code_hash = ? AND expires_at > ? RETURNING device_id", hashToken(code), now);
    if (!used) return null;
    const session = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    ctx.db.run("INSERT INTO browser_sessions (token_hash, device_id, last_used_at) VALUES (?, ?, ?)", hashToken(session), used.device_id, now);
    const { user_id: userId } = ctx.db.get<{ user_id: number }>("SELECT user_id FROM devices WHERE id = ?", used.device_id)!;
    appendAudit(ctx.db, ctx.clock, { actor: { kind: "user", userId, deviceId: used.device_id }, action: "browser.signed_in", targetKind: "user", targetId: String(userId) });
    return session;
  });
}

/** The active account of a browser session, or null when it has ended. */
export function browserUser(ctx: ServiceContext, session: string): UserRow | null {
  const now = ctx.clock.now();
  const hash = hashToken(session);
  const row = ctx.db.get<{ user_id: number; last_used_at: number }>(
    "SELECT d.user_id, s.last_used_at FROM browser_sessions s JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ? AND s.last_used_at > ? AND d.last_used_at > ?",
    hash,
    now - BROWSER_SESSION_TTL_MS,
    now - DEVICE_IDLE_EXPIRY_MS,
  );
  const user = row ? getUser(ctx.db, row.user_id) : null;
  if (!row || user?.status !== "active") return null;
  if (Math.abs(now - row.last_used_at) >= LAST_USED_STEP_MS) {
    try {
      ctx.db.run("UPDATE browser_sessions SET last_used_at = ? WHERE token_hash = ?", now, hash);
      unwritable.delete(ctx.db);
    } catch (err) {
      if (!unwritable.has(ctx.db)) ctx.log.error("browsers.last_used_not_recorded", { error_name: err instanceof Error ? err.name : typeof err });
      unwritable.add(ctx.db);
    }
  }
  return user;
}

export const signOutBrowser = (ctx: ServiceContext, session: string): void => void ctx.db.run("DELETE FROM browser_sessions WHERE token_hash = ?", hashToken(session));

export const countBrowsers = (ctx: ServiceContext, userId: number): number =>
  ctx.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM browser_sessions s JOIN devices d ON d.id = s.device_id WHERE d.user_id = ? AND s.last_used_at > ?",
    userId,
    ctx.clock.now() - BROWSER_SESSION_TTL_MS,
  )!.n;

/** Signs out every browser of the device's account, whichever laptop signed it in, and ends its unused codes. */
export function signOutBrowsers(ctx: ServiceContext, device: DeviceRow): number {
  const actor: AuditActor = { kind: "user", userId: device.user_id, deviceId: device.id };
  return ctx.db.transaction(() => {
    const mine = "device_id IN (SELECT id FROM devices WHERE user_id = ?)";
    ctx.db.run(`DELETE FROM browser_codes WHERE ${mine}`, device.user_id);
    const count = ctx.db.run(`DELETE FROM browser_sessions WHERE ${mine}`, device.user_id).changes;
    if (count > 0) appendAudit(ctx.db, ctx.clock, { actor, action: "browser.signed_out", targetKind: "user", targetId: String(device.user_id), details: { count } });
    return count;
  });
}
