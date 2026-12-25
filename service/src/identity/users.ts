import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor, type AuditDetails } from "../records/audit";
import { deleteProfile } from "./profiles";
import { hashStudentId, normalizeStudentId } from "./student-id";

export type Role = "staff" | "admin";

export interface UserRow {
  id: number;
  display_name: string;
  role: Role;
  status: "active" | "disabled";
  require_code: boolean;
  created_at: number;
  disabled_at: number | null;
}

// Never selects student_id_hash, so no caller can return it.
const COLUMNS = "id, display_name, role, status, require_code, created_at, disabled_at";

type StoredUser = Omit<UserRow, "require_code"> & { require_code: number };

const toUser = <T extends StoredUser>(r: T): Omit<T, "require_code"> & { require_code: boolean } => ({ ...r, require_code: r.require_code !== 0 });

function displayName(raw: string): string {
  const name = raw.trim();
  if (name.length < 1 || name.length > 80) throw new ApiError("invalid_request", "Display name must be 1 to 80 characters.");
  return name;
}

export function getUser(db: Db, id: number): UserRow | null {
  const r = db.get<StoredUser>(`SELECT ${COLUMNS} FROM users WHERE id = ?`, id);
  return r ? toUser(r) : null;
}

/** Whether a student ID hash is held for the account; the hash itself is never read out (OQ-3). */
export const hasStudentIdHash = (db: Db, id: number): boolean =>
  db.get<{ stored: number }>("SELECT student_id_hash IS NOT NULL AS stored FROM users WHERE id = ?", id)?.stored === 1;

/** Changes are refused on unknown and disabled accounts alike (a disabled account is never re-enabled, PA-11). */
export function requireActiveUser(db: Db, id: number): UserRow {
  const u = getUser(db, id);
  if (!u || u.status !== "active") throw new ApiError("not_found", "Account not found.");
  return u;
}

export function findActiveUserByStudentId(ctx: ServiceContext, normalized: string): UserRow | null {
  const r = ctx.db.get<StoredUser>(
    `SELECT ${COLUMNS} FROM users WHERE student_id_hash = ? AND status = 'active'`,
    hashStudentId(ctx.studentIdKey, normalized),
  );
  return r ? toUser(r) : null;
}

export function listUsers(db: Db): Array<UserRow & { device_count: number }> {
  return db
    .all<StoredUser & { device_count: number }>(
      `SELECT ${COLUMNS}, (SELECT COUNT(*) FROM devices d WHERE d.user_id = users.id) AS device_count FROM users ORDER BY id`,
    )
    .map(toUser);
}

export const countActiveAdmins = (db: Db): number =>
  db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'")!.n;

export const codeRequired = (user: UserRow): boolean => user.role === "admin" || user.require_code;

/** Section 5.1 safeguards, for a change that disables the account or removes its admin role. */
function guardAdminChange(db: Db, target: UserRow, change: { disables: boolean; removesAdmin: boolean }, actor: AuditActor): void {
  if (actor.kind === "user" && actor.userId === target.id && (change.disables || change.removesAdmin)) {
    throw new ApiError("admin_minimum", "You cannot remove your own admin role or disable your own account.");
  }
  if (!change.removesAdmin) return;
  const admins = countActiveAdmins(db);
  if (admins >= 2 && admins - 1 < 2) {
    throw new ApiError("admin_minimum", "At least two admin accounts must remain.");
  }
}

/** Codes that an admin issued for others end with the admin's rights: the person gets a new one from another admin. */
const removeIssuedCodes = (db: Db, adminId: number) =>
  db.run("DELETE FROM enrollment_codes WHERE issued_by_user_id = ? AND issued_by_kind = 'admin' AND used_at IS NULL", adminId);

/** Never quotes the submitted ID. */
function validStudentId(raw: string): string {
  const normalized = normalizeStudentId(raw);
  if (normalized === null) throw new ApiError("invalid_request", "Student ID must be 5 to 12 digits.");
  return normalized;
}
const studentIdInUse = () => new ApiError("student_id_in_use", "An active account already has this student ID.");

export function createUser(ctx: ServiceContext, input: { displayName: string; studentId: string; role: Role }, actor: AuditActor): UserRow {
  const name = displayName(input.displayName);
  const normalized = validStudentId(input.studentId);
  return ctx.db.transaction(() => {
    if (findActiveUserByStudentId(ctx, normalized)) throw studentIdInUse();
    const { lastInsertRowid: id } = ctx.db.run(
      "INSERT INTO users (display_name, student_id_hash, role, status, created_at) VALUES (?, ?, ?, 'active', ?)",
      name,
      hashStudentId(ctx.studentIdKey, normalized),
      input.role,
      ctx.clock.now(),
    );
    appendAudit(ctx.db, ctx.clock, { actor, action: "user.created", targetKind: "user", targetId: String(id), details: { role: input.role } });
    return getUser(ctx.db, id)!;
  });
}

export function updateUser(ctx: ServiceContext, id: number, patch: { displayName?: string; role?: Role; studentId?: string }, actor: AuditActor): UserRow {
  const name = patch.displayName === undefined ? undefined : displayName(patch.displayName);
  const studentId = patch.studentId === undefined ? undefined : validStudentId(patch.studentId);
  return ctx.db.transaction(() => {
    const user = requireActiveUser(ctx.db, id);
    const role = patch.role ?? user.role;
    const holder = studentId === undefined ? null : findActiveUserByStudentId(ctx, studentId);
    if (holder && holder.id !== id) throw studentIdInUse();
    guardAdminChange(ctx.db, user, { disables: false, removesAdmin: user.role === "admin" && role !== "admin" }, actor);
    ctx.db.run("UPDATE users SET display_name = ?, role = ? WHERE id = ?", name ?? user.display_name, role, id);
    // Names stay out of the audit log: it outlives the name's retention (section 11.2).
    const details: AuditDetails = {};
    if (name !== undefined && name !== user.display_name) details.name_changed = true;
    if (role !== user.role) Object.assign(details, { old_role: user.role, new_role: role });
    // Owner decision (D-40): devices enrolled as staff, and codes they could have issued, must not reach admin rights.
    // The person enrolls again with a code from setup or another admin.
    if (user.role === "staff" && role === "admin") {
      details.devices_removed = ctx.db.run("DELETE FROM devices WHERE user_id = ?", id).changes;
      details.codes_removed = ctx.db.run("DELETE FROM enrollment_codes WHERE user_id = ? AND used_at IS NULL", id).changes;
    }
    if (user.role === "admin" && role !== "admin") removeIssuedCodes(ctx.db, id);
    const newStudentId = studentId !== undefined && !holder;
    if (!newStudentId || patch.displayName !== undefined || patch.role !== undefined) {
      appendAudit(ctx.db, ctx.clock, { actor, action: "user.updated", targetKind: "user", targetId: String(id), details });
    }
    if (newStudentId) {
      // PA-437: the devices stay. A code issued while the account had the other ID ends, since that ID can be a colleague's.
      ctx.db.run("UPDATE users SET student_id_hash = ? WHERE id = ?", hashStudentId(ctx.studentIdKey, studentId), id);
      const codes_removed = ctx.db.run("DELETE FROM enrollment_codes WHERE user_id = ? AND used_at IS NULL", id).changes;
      // For the same reason, and the person signs in again with the new ID at once.
      ctx.db.run("DELETE FROM browser_sessions WHERE user_id = ? AND device_id IS NULL", id);
      appendAudit(ctx.db, ctx.clock, { actor, action: "user.student_id_changed", targetKind: "user", targetId: String(id), details: { codes_removed } });
    }
    return getUser(ctx.db, id)!;
  });
}

export function disableUser(ctx: ServiceContext, id: number, actor: AuditActor): UserRow {
  return ctx.db.transaction(() => {
    const user = getUser(ctx.db, id);
    if (!user) throw new ApiError("not_found", "Account not found.");
    if (user.status === "disabled") return user;
    guardAdminChange(ctx.db, user, { disables: true, removesAdmin: user.role === "admin" }, actor);
    ctx.db.run("UPDATE users SET status = 'disabled', disabled_at = ?, student_id_hash = NULL WHERE id = ?", ctx.clock.now(), id);
    ctx.db.run("DELETE FROM devices WHERE user_id = ?", id);
    ctx.db.run("DELETE FROM browser_sessions WHERE user_id = ?", id);
    ctx.db.run("DELETE FROM enrollment_codes WHERE user_id = ? AND used_at IS NULL", id);
    removeIssuedCodes(ctx.db, id);
    // Section 5.7: the profile goes with the account.
    deleteProfile(ctx.db, id);
    // Inside the transaction, so a failing hook leaves the account as it was.
    for (const hook of ctx.hooks.userDisabled) hook(id);
    appendAudit(ctx.db, ctx.clock, { actor, action: "user.disabled", targetKind: "user", targetId: String(id) });
    return getUser(ctx.db, id)!;
  });
}

export function setRequireCode(ctx: ServiceContext, userId: number, enabled: boolean, actor: AuditActor): UserRow {
  return ctx.db.transaction(() => {
    requireActiveUser(ctx.db, userId);
    ctx.db.run("UPDATE users SET require_code = ? WHERE id = ?", enabled ? 1 : 0, userId);
    // Someone else may have signed them in with the student ID, which can be the reason for the change (D-63).
    if (enabled) ctx.db.run("DELETE FROM browser_sessions WHERE user_id = ? AND device_id IS NULL", userId);
    appendAudit(ctx.db, ctx.clock, { actor, action: "require_code.changed", targetKind: "user", targetId: String(userId), details: { enabled } });
    return getUser(ctx.db, userId)!;
  });
}
