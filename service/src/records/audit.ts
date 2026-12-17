import { createHash } from "node:crypto";
import type { Clock } from "../clock";
import type { Db } from "../db/sqlite";

export type AuditActor = { kind: "user"; userId: number; deviceId: number | null } | { kind: "setup" } | { kind: "system" };

export type AuditAction =
  | "setup.admin_created"
  | "setup.code_issued"
  | "setup.roster_imported"
  | "user.created"
  | "user.updated"
  | "user.disabled"
  | "code.issued"
  | "device.enrolled"
  | "device.removed"
  | "require_code.changed"
  | "setting.changed"
  | "audit.checkpoint"
  | "booking.cancelled"
  | "turn.ended"
  | "maintenance.mode_changed"
  | "maintenance.block_created"
  | "maintenance.block_removed"
  | "profile.changed"
  | "project.created"
  | "project.updated";

export type AuditDetails = Record<string, string | number | boolean | null>;

export interface AuditRow {
  id: number;
  at: number;
  actor_kind: string;
  actor_user_id: number | null;
  actor_device_id: number | null;
  action: AuditAction;
  target_kind: string | null;
  target_id: string | null;
  details: AuditDetails;
  prev_hash: string;
  hash: string;
}

type StoredRow = Omit<AuditRow, "details"> & { details: string };

export const GENESIS_HASH = "0".repeat(64);

const sortKeys = (d: AuditDetails): AuditDetails => Object.fromEntries(Object.entries(d).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

function entryHash(r: Omit<AuditRow, "id" | "hash">): string {
  const fields = [r.at, r.actor_kind, r.actor_user_id, r.actor_device_id, r.action, r.target_kind, r.target_id, sortKeys(r.details), r.prev_hash];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

/** The stored details, or null when the text is not a JSON object (a planted row must not crash a reader). */
function parseDetails(text: string): AuditDetails | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as AuditDetails) : null;
  } catch {
    return null;
  }
}

// Bad details read as {} here; verifyAuditChain flags the row.
const parse = (r: StoredRow): AuditRow => ({ ...r, details: parseDetails(r.details) ?? {} });

export function appendAudit(
  db: Db,
  clock: Clock,
  e: { actor: AuditActor; action: AuditAction; targetKind?: string | null; targetId?: string | null; details?: AuditDetails },
): AuditRow {
  return db.transaction(() => {
    const last = db.get<{ hash: string }>("SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1");
    const entry = {
      at: clock.now(),
      actor_kind: e.actor.kind,
      actor_user_id: e.actor.kind === "user" ? e.actor.userId : null,
      actor_device_id: e.actor.kind === "user" ? e.actor.deviceId : null,
      action: e.action,
      target_kind: e.targetKind ?? null,
      target_id: e.targetId ?? null,
      details: sortKeys(e.details ?? {}),
      prev_hash: last?.hash ?? GENESIS_HASH,
    };
    const hash = entryHash(entry);
    const { lastInsertRowid } = db.run(
      `INSERT INTO audit_log (at, actor_kind, actor_user_id, actor_device_id, action, target_kind, target_id, details, prev_hash, hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      entry.at,
      entry.actor_kind,
      entry.actor_user_id,
      entry.actor_device_id,
      entry.action,
      entry.target_kind,
      entry.target_id,
      JSON.stringify(entry.details),
      entry.prev_hash,
      hash,
    );
    return { id: lastInsertRowid, ...entry, hash };
  });
}

export function listAudit(db: Db, opts: { afterId?: number; limit: number }): AuditRow[] {
  return db.all<StoredRow>("SELECT * FROM audit_log WHERE id > ? ORDER BY id LIMIT ?", opts.afterId ?? 0, opts.limit).map(parse);
}

export function verifyAuditChain(db: Db): { ok: true; checked: number } | { ok: false; brokenAtId: number } {
  const rows = db.all<StoredRow>("SELECT * FROM audit_log ORDER BY id").map((r) => ({ ...r, details: parseDetails(r.details) }));
  const checkpoint = rows.findLast((r) => r.action === "audit.checkpoint");
  const firstPrev = new Set([GENESIS_HASH]);
  if (typeof checkpoint?.details?.last_removed_hash === "string") firstPrev.add(checkpoint.details.last_removed_hash);
  let prev: string | undefined;
  for (const r of rows) {
    const linked = prev === undefined ? firstPrev.has(r.prev_hash) : r.prev_hash === prev;
    if (!linked || r.details === null || entryHash({ ...r, details: r.details }) !== r.hash) return { ok: false, brokenAtId: r.id };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}

export function pruneAudit(db: Db, clock: Clock, cutoffMs: number): number {
  // NaN would bind as NULL, match no kept row, and delete the whole log.
  if (!Number.isFinite(cutoffMs)) throw new Error("pruneAudit cutoff must be a finite number");
  return db.transaction(() => {
    // Only the leading run of old rows, so a clock that stepped back cannot leave a gap mid-chain.
    const firstKept = db.get<{ id: number | null }>("SELECT MIN(id) AS id FROM audit_log WHERE at >= ?", cutoffMs)!.id ?? Number.MAX_SAFE_INTEGER;
    const lastRemoved = db.get<{ hash: string }>("SELECT hash FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT 1", firstKept);
    if (!lastRemoved) return 0;
    const removed = db.run("DELETE FROM audit_log WHERE id < ?", firstKept).changes;
    appendAudit(db, clock, {
      actor: { kind: "system" },
      action: "audit.checkpoint",
      details: { last_removed_hash: lastRemoved.hash, removed_count: removed },
    });
    return removed;
  });
}
