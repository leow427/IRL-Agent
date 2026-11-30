import type { Clock } from "../clock";
import type { Db } from "../db/sqlite";
import type { AuditDetails } from "./audit";

export type SecurityEventType = "enroll_no_match" | "enroll_bad_code" | "enroll_code_missing" | "enroll_rate_limited";

export function recordSecurityEvent(db: Db, clock: Clock, type: SecurityEventType, userId: number | null, details: AuditDetails = {}): void {
  db.run("INSERT INTO security_events (at, type, user_id, details) VALUES (?, ?, ?, ?)", clock.now(), type, userId, JSON.stringify(details));
}

/** Events of the given types at or after `since`, optionally for one account. */
export function countSecurityEvents(
  db: Db,
  q: { types: SecurityEventType[]; since: number; userId?: number },
): { count: number; oldestAt: number | null } {
  if (q.types.length === 0) return { count: 0, oldestAt: null };
  const userClause = q.userId === undefined ? "" : " AND user_id = ?";
  const params = q.userId === undefined ? [...q.types, q.since] : [...q.types, q.since, q.userId];
  return db.get<{ count: number; oldestAt: number | null }>(
    `SELECT COUNT(*) AS count, MIN(at) AS oldestAt FROM security_events
     WHERE type IN (${q.types.map(() => "?").join(", ")}) AND at >= ?${userClause}`,
    ...params,
  )!;
}

/** Newest first. */
export function listSecurityEvents(
  db: Db,
  opts: { limit: number },
): Array<{ id: number; at: number; type: SecurityEventType; user_id: number | null; details: AuditDetails }> {
  return db
    .all<{ id: number; at: number; type: SecurityEventType; user_id: number | null; details: string }>(
      "SELECT id, at, type, user_id, details FROM security_events ORDER BY id DESC LIMIT ?",
      opts.limit,
    )
    .map((r) => ({ ...r, details: JSON.parse(r.details) as AuditDetails }));
}
