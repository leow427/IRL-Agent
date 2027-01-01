import type { EnrollRequest } from "@irl/shared";
import type { ServiceContext } from "../context";
import { ApiError } from "../errors";
import { appendAudit } from "../records/audit";
import { countSecurityEvents, recordSecurityEvent, type SecurityEventType } from "../records/security-events";
import { consumeCode } from "./codes";
import { insertDevice, type DeviceRow } from "./devices";
import { hashStudentId, normalizeStudentId } from "./student-id";
import { normalizeOneTimeCode } from "./tokens";
import { codeRequired, findActiveUserByStudentId, type UserRow } from "./users";

/**
 * Per submitted ID, keyed by its keyed hash, in memory only (PA-05). Every attempt that reaches the account
 * lookup counts, successful or not (owner decision amending PA-05); refused attempts do not.
 */
export interface EnrollmentLimiter {
  attempts(idKey: string, since: number): { count: number; oldestAt: number | null };
  recordAttempt(idKey: string, at: number): void;
  /** Whether the lockout's event is written. A lockout is named by its scope key and the oldest attempt it counts. */
  isNoted(scopeKey: string, periodStart: number): boolean;
  note(scopeKey: string, periodStart: number): void;
}

export function createEnrollmentLimiter(): EnrollmentLimiter {
  const byId = new Map<string, number[]>();
  const noted = new Map<string, number>();
  return {
    attempts(idKey, since) {
      // Pruned across every ID on each call, so the maps hold only the current window.
      for (const [k, times] of byId) {
        const kept = times.filter((at) => at >= since);
        if (kept.length === 0) byId.delete(k);
        else byId.set(k, kept);
      }
      for (const [k, start] of noted) if (start < since) noted.delete(k);
      const times = byId.get(idKey) ?? [];
      return { count: times.length, oldestAt: times.length ? Math.min(...times) : null };
    },
    recordAttempt(idKey, at) {
      byId.set(idKey, [...(byId.get(idKey) ?? []), at]);
    },
    isNoted: (scopeKey, periodStart) => noted.get(scopeKey) === periodStart,
    note: (scopeKey, periodStart) => void noted.set(scopeKey, periodStart),
  };
}

/** PA-58: one body for every failure, so a reply reveals neither which IDs exist nor which accounts need a code. */
const FAILED_MESSAGE = "Enrollment failed. Check the student ID, and enter a one-time code if your account requires one.";
const LIMITED_MESSAGE = "Too many enrollment attempts. Try again later.";
const FAILURE_TYPES: SecurityEventType[] = ["enroll_no_match", "enroll_bad_code", "enroll_code_missing"];

type Enrolled = { key: string; device: DeviceRow; user: UserRow; firstDevice: boolean };
type Outcome = ({ ok: true } & Enrolled) | { ok: false; error: ApiError; counted: boolean; lockout?: [scopeKey: string, periodStart: number] };

export function enroll(ctx: ServiceContext, input: EnrollRequest): Enrolled {
  const now = ctx.clock.now();
  const windowMs = ctx.settings.get("enroll.window_minutes") * 60_000;
  // The window is (now - windowMs, now], so an attempt stops counting exactly windowMs later.
  const since = now - windowMs + 1;
  const normalized = normalizeStudentId(input.student_id);
  const contact = ctx.settings.get("support.contact");
  const help = contact === null ? "" : ` For help, ask: ${contact}`;
  // Never stored or logged; a malformed ID gets a key too, so it is limited like any other.
  const idKey = hashStudentId(ctx.studentIdKey, normalized ?? input.student_id.trim());

  // Failures return out of the transaction instead of throwing, so their security events commit:
  // the service-wide limit counts them, with the device.enrolled audit rows of successes.
  const out = ctx.db.transaction((): Outcome => {
    const limited = (oldestAt: number, scope: "service" | "id"): Outcome => {
      // Once per lockout, so a flood of refused attempts writes one row (owner decision).
      const lockout: [string, number] = [scope === "id" ? idKey : "service", oldestAt];
      if (!ctx.enrollmentLimiter.isNoted(...lockout)) recordSecurityEvent(ctx.db, ctx.clock, "enroll_rate_limited", null, { scope });
      const retry = Math.ceil((oldestAt + windowMs - now) / 1000);
      return { ok: false, counted: false, lockout, error: new ApiError("enrollment_rate_limited", LIMITED_MESSAGE + help, { retry_after_seconds: retry }) };
    };
    const failed = (type: SecurityEventType, userId: number | null): Outcome => {
      recordSecurityEvent(ctx.db, ctx.clock, type, userId);
      return { ok: false, counted: true, error: new ApiError("enrollment_failed", FAILED_MESSAGE + help) };
    };

    const failures = countSecurityEvents(ctx.db, { types: FAILURE_TYPES, since });
    const successes = ctx.db.get<{ count: number; oldestAt: number | null }>(
      "SELECT COUNT(*) AS count, MIN(at) AS oldestAt FROM audit_log WHERE action = 'device.enrolled' AND at >= ?",
      since,
    )!;
    if (failures.count + successes.count >= ctx.settings.get("enroll.service_max_failures")) {
      return limited(Math.min(failures.oldestAt ?? now, successes.oldestAt ?? now), "service");
    }
    // Before the account lookup, so a known and an unknown ID reach the limit at the same attempt.
    const perId = ctx.enrollmentLimiter.attempts(idKey, since);
    if (perId.count >= ctx.settings.get("enroll.id_max_failures")) return limited(perId.oldestAt ?? now, "id");

    const user = normalized === null ? null : findActiveUserByStudentId(ctx, normalized);
    if (!user) return failed("enroll_no_match", null);
    let withCode = false;
    if (input.code !== undefined) {
      const code = normalizeOneTimeCode(input.code);
      if (code === null || !consumeCode(ctx, user.id, code)) return failed("enroll_bad_code", user.id);
      withCode = true;
    } else if (codeRequired(user)) {
      return failed("enroll_code_missing", user.id);
    }

    const { device, key } = insertDevice(ctx, { userId: user.id, name: input.device_name, platform: input.platform, withCode });
    // PA-78: set once, at the account's first enrollment ever.
    const firstDevice =
      ctx.db.run("UPDATE users SET first_enrolled_at = ? WHERE id = ? AND first_enrolled_at IS NULL", device.enrolled_at, user.id).changes > 0;
    appendAudit(ctx.db, ctx.clock, {
      actor: { kind: "user", userId: user.id, deviceId: device.id },
      action: "device.enrolled",
      targetKind: "device",
      targetId: String(device.id),
      // No device name: section 11.2 keeps it only while the device exists, and the audit log outlives it.
      details: { device_id: device.id, platform: device.platform, with_code: withCode },
    });
    return { ok: true, key, device, user, firstDevice };
  });

  if (out.ok || out.counted) ctx.enrollmentLimiter.recordAttempt(idKey, now);
  // After the commit, so that a lockout whose event could not be written is not taken for noted.
  if (!out.ok && out.lockout) ctx.enrollmentLimiter.note(...out.lockout);
  if (!out.ok) throw out.error;
  return { key: out.key, device: out.device, user: out.user, firstDevice: out.firstDevice };
}
