import { PROFILE_MAX_CHARS, type ProfileResponse } from "@irl/shared";
import { createHash } from "node:crypto";
import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor } from "../records/audit";
import { requireActiveUser } from "./users";

export interface ProfileRow {
  user_id: number;
  body: string;
  updated_at: number;
  updated_by_kind: "self" | "admin";
  updated_by_device_id: number | null;
  /** The editing device's name while it is enrolled, else null. */
  device_name: string | null;
}

export const profileDigest = (body: string): string => createHash("sha256").update(body, "utf8").digest("hex");

export const getProfile = (db: Db, userId: number): ProfileRow | null =>
  db.get<ProfileRow>("SELECT p.*, d.name AS device_name FROM profiles p LEFT JOIN devices d ON d.id = p.updated_by_device_id WHERE p.user_id = ?", userId) ?? null;

export const deleteProfile = (db: Db, userId: number): void => void db.run("DELETE FROM profiles WHERE user_id = ?", userId);

/** PA-81: one transaction checks the base digest, writes the row and audits the change, never with its text. */
export function putProfile(ctx: ServiceContext, userId: number, body: string, by: "self" | "admin", actor: AuditActor, baseDigest?: string): ProfileRow {
  if (body.length > PROFILE_MAX_CHARS || body.includes("\0")) throw new ApiError("invalid_request", "A profile holds at most 8,000 characters and no NUL character.");
  return ctx.db.transaction(() => {
    requireActiveUser(ctx.db, userId);
    if (baseDigest !== undefined && baseDigest !== profileDigest(getProfile(ctx.db, userId)?.body ?? "")) {
      throw new ApiError("invalid_state", "The profile changed since it was read.", { reason: "profile_changed" });
    }
    const deviceId = by === "self" && actor.kind === "user" ? actor.deviceId : null;
    ctx.db.run(
      `INSERT INTO profiles (user_id, body, updated_at, updated_by_kind, updated_by_device_id) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at,
         updated_by_kind = excluded.updated_by_kind, updated_by_device_id = excluded.updated_by_device_id`,
      userId,
      body,
      ctx.clock.now(),
      by,
      deviceId,
    );
    appendAudit(ctx.db, ctx.clock, { actor, action: "profile.changed", targetKind: "user", targetId: String(userId), details: { by } });
    return getProfile(ctx.db, userId)!;
  });
}

export function toProfileResponse(row: ProfileRow | null): ProfileResponse {
  if (!row) return { body: "", digest: profileDigest(""), updated_at: null, updated_by: null, updated_by_device: null };
  const device = row.updated_by_device_id === null ? null : (row.device_name ?? "a removed device");
  return { body: row.body, digest: profileDigest(row.body), updated_at: new Date(row.updated_at).toISOString(), updated_by: row.updated_by_kind, updated_by_device: device };
}
