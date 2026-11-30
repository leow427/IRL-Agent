import type { ServiceContext } from "../context";
import { appendAudit, type AuditActor } from "../records/audit";
import { generateOneTimeCode, hashToken, normalizeOneTimeCode } from "./tokens";
import { requireActiveUser } from "./users";

/** Section 5.3: 10 minutes. */
export const CODE_TTL_MS = 600_000;

/** Returns the code for display once; only its hash is stored. */
export function issueCode(
  ctx: ServiceContext,
  userId: number,
  issuer: { kind: "self" | "admin" | "setup"; userId: number | null },
  actor: AuditActor,
): { code: string; expiresAt: number } {
  const code = generateOneTimeCode();
  const now = ctx.clock.now();
  const expiresAt = now + CODE_TTL_MS;
  ctx.db.transaction(() => {
    requireActiveUser(ctx.db, userId);
    ctx.db.run(
      "INSERT INTO enrollment_codes (user_id, code_hash, issued_at, expires_at, issued_by_kind, issued_by_user_id) VALUES (?, ?, ?, ?, ?, ?)",
      userId,
      hashToken(normalizeOneTimeCode(code)!),
      now,
      expiresAt,
      issuer.kind,
      issuer.userId,
    );
    appendAudit(ctx.db, ctx.clock, {
      actor,
      action: issuer.kind === "setup" ? "setup.code_issued" : "code.issued",
      targetKind: "user",
      targetId: String(userId),
      details: { issued_by_kind: issuer.kind },
    });
  });
  return { code, expiresAt };
}

/** Spends a matching unexpired code for this account; true when one was spent. */
export function consumeCode(ctx: ServiceContext, userId: number, normalizedCode: string): boolean {
  const now = ctx.clock.now();
  return (
    ctx.db.run(
      `UPDATE enrollment_codes SET used_at = ?
       WHERE id = (SELECT id FROM enrollment_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL AND expires_at > ? LIMIT 1)`,
      now,
      userId,
      hashToken(normalizedCode),
      now,
    ).changes === 1
  );
}
