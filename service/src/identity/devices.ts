import type { DeviceInfo } from "@irl/shared";
import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { appendAudit, type AuditActor } from "../records/audit";
import { generateDeviceKey, hashToken } from "./tokens";
import { getUser, requireActiveUser, type UserRow } from "./users";

/** Section 5.5: a key unused for 180 days stops working. */
export const DEVICE_IDLE_EXPIRY_MS = 180 * 86_400_000;
/** Section 5.6: first-day limits last 24 hours. */
export const FIRST_DAY_MS = 86_400_000;
/** PA-447: how old the stored time of the last use may get. Each write is a commit that waits for the disk. */
const LAST_USED_STEP_MS = 60_000;
/** The databases whose last write of last_used_at failed, so that a full disk is logged once and not for every request. */
const unwritable = new WeakSet<Db>();

export interface DeviceRow {
  id: number;
  user_id: number;
  name: string;
  platform: string;
  enrolled_at: number;
  last_used_at: number;
  enrolled_with_code: boolean;
  limited_until: number | null;
  notices_seen_at: number;
}

// Never selects key_hash, so no caller can return it.
const COLUMNS = "d.id, d.user_id, d.name, d.platform, d.enrolled_at, d.last_used_at, d.enrolled_with_code, d.limited_until, d.notices_seen_at";

type Stored<T extends DeviceRow> = Omit<T, "enrolled_with_code"> & { enrolled_with_code: number };

const toDevice = <T extends DeviceRow>(r: Stored<T>): T => ({ ...r, enrolled_with_code: r.enrolled_with_code !== 0 }) as T;

export const getDevice = (db: Db, id: number): DeviceRow | null => {
  const r = db.get<Stored<DeviceRow>>(`SELECT ${COLUMNS} FROM devices d WHERE d.id = ?`, id);
  return r ? toDevice(r) : null;
};

const iso = (ms: number) => new Date(ms).toISOString();

export const toDeviceInfo = (d: DeviceRow): DeviceInfo => ({
  id: d.id,
  name: d.name,
  platform: d.platform,
  enrolled_at: iso(d.enrolled_at),
  last_used_at: iso(d.last_used_at),
  limited_until: d.limited_until === null ? null : iso(d.limited_until),
});

/** Returns the key for the client once; only its hash is stored. The caller audits the enrollment. */
export function insertDevice(
  ctx: ServiceContext,
  input: { userId: number; name: string; platform: string; withCode: boolean },
): { device: DeviceRow; key: string } {
  const key = generateDeviceKey();
  const now = ctx.clock.now();
  const id = ctx.db.transaction(() => {
    requireActiveUser(ctx.db, input.userId);
    const hasOther = ctx.db.get("SELECT 1 FROM devices WHERE user_id = ? AND last_used_at > ?", input.userId, now - DEVICE_IDLE_EXPIRY_MS);
    return ctx.db.run(
      `INSERT INTO devices (user_id, key_hash, name, platform, enrolled_at, last_used_at, enrolled_with_code, limited_until, notices_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.userId,
      hashToken(key),
      input.name,
      input.platform,
      now,
      now,
      input.withCode ? 1 : 0,
      !input.withCode && hasOther ? now + FIRST_DAY_MS : null,
      now,
    ).lastInsertRowid;
  });
  return { device: getDevice(ctx.db, id)!, key };
}

/** Null for an unknown key, a disabled account, or a key idle for DEVICE_IDLE_EXPIRY_MS. Success renews last_used_at, at most once a minute. */
export function authenticateDeviceKey(ctx: ServiceContext, key: string): { user: UserRow; device: DeviceRow } | null {
  const now = ctx.clock.now();
  const r = ctx.db.get<Stored<DeviceRow>>(`SELECT ${COLUMNS} FROM devices d WHERE d.key_hash = ?`, hashToken(key));
  if (!r || r.last_used_at + DEVICE_IDLE_EXPIRY_MS <= now) return null;
  const user = getUser(ctx.db, r.user_id);
  if (!user || user.status !== "active") return null;
  // Also when the clock was set back, so that the time stored is never far from the last use.
  if (Math.abs(now - r.last_used_at) >= LAST_USED_STEP_MS) {
    try {
      ctx.db.run("UPDATE devices SET last_used_at = ? WHERE id = ?", now, r.id);
      unwritable.delete(ctx.db);
    } catch (err) {
      if (!unwritable.has(ctx.db)) ctx.log.error("devices.last_used_not_recorded", { error_name: err instanceof Error ? err.name : typeof err });
      unwritable.add(ctx.db);
    }
  }
  return { user, device: toDevice({ ...r, last_used_at: now }) };
}

export const listDevicesForUser = (db: Db, userId: number): DeviceRow[] =>
  db.all<Stored<DeviceRow>>(`SELECT ${COLUMNS} FROM devices d WHERE d.user_id = ? ORDER BY d.id`, userId).map(toDevice);

export const listAllDevices = (db: Db): Array<DeviceRow & { user_display_name: string }> =>
  db
    .all<Stored<DeviceRow & { user_display_name: string }>>(
      `SELECT ${COLUMNS}, u.display_name AS user_display_name FROM devices d JOIN users u ON u.id = d.user_id ORDER BY d.id`,
    )
    .map(toDevice);

/** With ownerUserId, removes only a device of that account. True when a device was removed. */
export function removeDevice(ctx: ServiceContext, deviceId: number, actor: AuditActor, ownerUserId?: number): boolean {
  return ctx.db.transaction(() => {
    const d = getDevice(ctx.db, deviceId);
    if (!d || (ownerUserId !== undefined && d.user_id !== ownerUserId)) return false;
    ctx.db.run("DELETE FROM devices WHERE id = ?", deviceId);
    appendAudit(ctx.db, ctx.clock, {
      actor,
      action: "device.removed",
      targetKind: "device",
      targetId: String(deviceId),
      details: { user_id: d.user_id },
    });
    return true;
  });
}

/** Section 5.6: false while first-day limits apply. */
export const hasFullRights = (device: DeviceRow, now: number): boolean => device.limited_until === null || now >= device.limited_until;

/** Other devices of the same account enrolled after this device last acknowledged its notices. */
export const pendingDeviceNotices = (db: Db, device: DeviceRow): DeviceRow[] =>
  db
    .all<Stored<DeviceRow>>(
      `SELECT ${COLUMNS} FROM devices d WHERE d.user_id = ? AND d.id != ? AND d.enrolled_at > ? ORDER BY d.enrolled_at, d.id`,
      device.user_id,
      device.id,
      device.notices_seen_at,
    )
    .map(toDevice);

/**
 * Never moves notices_seen_at back, so a stale ack cannot bring notices back, and never past the newest other
 * device, so an ack from a fast clock cannot hide later enrollments.
 */
export function ackDeviceNotices(db: Db, deviceId: number, through: number): void {
  // NaN would bind as NULL, and MAX with a NULL argument is NULL.
  if (!Number.isFinite(through)) throw new Error("ackDeviceNotices through must be a finite number");
  db.run(
    `UPDATE devices SET notices_seen_at = MAX(notices_seen_at, MIN(?, COALESCE(
       (SELECT MAX(o.enrolled_at) FROM devices o WHERE o.user_id = devices.user_id AND o.id != devices.id), notices_seen_at)))
     WHERE id = ?`,
    through,
    deviceId,
  );
}
