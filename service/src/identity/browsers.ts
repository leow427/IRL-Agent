import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor } from "../records/audit";
import { recordSecurityEvent } from "../records/security-events";
import { CODE_TTL_MS } from "./codes";
import { DEVICE_IDLE_EXPIRY_MS, type DeviceRow } from "./devices";
import { normalizeStudentId } from "./student-id";
import { generateOneTimeCode, hashToken, normalizeOneTimeCode } from "./tokens";
import { findActiveUserByStudentId, getUser, type UserRow } from "./users";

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

/** The new session's token. `deviceId` is the device whose code was used, or null after a sign-in with the student ID. */
function startSession(ctx: ServiceContext, userId: number, deviceId: number | null): string {
  const session = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  ctx.db.run("INSERT INTO browser_sessions (token_hash, user_id, device_id, last_used_at) VALUES (?, ?, ?, ?)", hashToken(session), userId, deviceId, ctx.clock.now());
  appendAudit(ctx.db, ctx.clock, { actor: { kind: "user", userId, deviceId }, action: "browser.signed_in", targetKind: "user", targetId: String(userId), details: { with_code: deviceId !== null } });
  return session;
}

/** Uses the code up. The DELETE is the check, so a code works once. */
function signInWithCode(ctx: ServiceContext, typed: string): string | null {
  const code = normalizeOneTimeCode(typed);
  if (code === null) return null;
  return ctx.db.transaction(() => {
    const used = ctx.db.get<{ device_id: number }>("DELETE FROM browser_codes WHERE code_hash = ? AND expires_at > ? RETURNING device_id", hashToken(code), ctx.clock.now());
    if (!used) return null;
    const { user_id: userId } = ctx.db.get<{ user_id: number }>("SELECT user_id FROM devices WHERE id = ?", used.device_id)!;
    return startSession(ctx, userId, used.device_id);
  });
}

/** The page's own count in the enrollment limiter, whose other keys are hashes. */
const PAGE_KEY = "booking page";

/**
 * D-63. The limit is the one of laptop sign-ins with a count of its own, so that guesses on a public page never pause
 * laptops. It counts failures only: without a second factor there is nothing to guess for an ID that works.
 */
function signInWithStudentId(ctx: ServiceContext, typed: string): string | null {
  const studentId = normalizeStudentId(typed);
  if (studentId === null) return null;
  const now = ctx.clock.now();
  const since = now - ctx.settings.get("enroll.window_minutes") * 60_000 + 1;
  if (ctx.enrollmentLimiter.attempts(PAGE_KEY, since).count >= ctx.settings.get("enroll.service_max_failures"))
    throw new ApiError("enrollment_rate_limited", "Too many sign-in attempts with a student ID. Try again later, or use a code: type /browser in IRL Agent.");
  const user = findActiveUserByStudentId(ctx, studentId);
  // Admins need no code here, unlike on a laptop: the page has no admin functions.
  if (user && !user.require_code) return ctx.db.transaction(() => startSession(ctx, user.id, null));
  ctx.enrollmentLimiter.recordAttempt(PAGE_KEY, now);
  if (!user) recordSecurityEvent(ctx.db, ctx.clock, "browser_no_match", null);
  return null;
}

/** The new browser session's token for a one-time code or a student ID, or null. A code comes first: eight digits can be either. */
export const signInBrowser = (ctx: ServiceContext, typed: string): string | null => signInWithCode(ctx, typed) ?? signInWithStudentId(ctx, typed);

/** The active account of a browser session, or null when it has ended. */
export function browserUser(ctx: ServiceContext, session: string): UserRow | null {
  const now = ctx.clock.now();
  const hash = hashToken(session);
  const row = ctx.db.get<{ user_id: number; last_used_at: number }>(
    "SELECT s.user_id, s.last_used_at FROM browser_sessions s LEFT JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ? AND s.last_used_at > ? AND (s.device_id IS NULL OR d.last_used_at > ?)",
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
    "SELECT COUNT(*) AS n FROM browser_sessions WHERE user_id = ? AND last_used_at > ?",
    userId,
    ctx.clock.now() - BROWSER_SESSION_TTL_MS,
  )!.n;

/** Signs out every browser of the device's account, however it was signed in, and ends its unused codes. */
export function signOutBrowsers(ctx: ServiceContext, device: DeviceRow): number {
  const actor: AuditActor = { kind: "user", userId: device.user_id, deviceId: device.id };
  return ctx.db.transaction(() => {
    ctx.db.run("DELETE FROM browser_codes WHERE device_id IN (SELECT id FROM devices WHERE user_id = ?)", device.user_id);
    const count = ctx.db.run("DELETE FROM browser_sessions WHERE user_id = ?", device.user_id).changes;
    if (count > 0) appendAudit(ctx.db, ctx.clock, { actor, action: "browser.signed_out", targetKind: "user", targetId: String(device.user_id), details: { count } });
    return count;
  });
}
