import type { Clock } from "../clock";
import type { Db } from "../db/sqlite";

export interface BlockRow {
  id: number;
  start_at: number;
  end_at: number;
  created_at: number;
  created_by_user_id: number;
  removed_at: number | null;
}

/** Blocks not yet over at `from`, by start. */
export const listBlocks = (db: Db, opts: { from: number; includeRemoved?: boolean }): BlockRow[] =>
  db.all<BlockRow>(
    `SELECT * FROM maintenance_blocks WHERE end_at > ? ${opts.includeRemoved ? "" : "AND removed_at IS NULL"} ORDER BY start_at, id`,
    opts.from,
  );

export const insertBlock = (db: Db, clock: Clock, input: { startAt: number; endAt: number }, byUserId: number): BlockRow =>
  db.get<BlockRow>(
    "INSERT INTO maintenance_blocks (start_at, end_at, created_at, created_by_user_id) VALUES (?, ?, ?, ?) RETURNING *",
    input.startAt,
    input.endAt,
    clock.now(),
    byUserId,
  )!;

/** Null when the block is missing or already removed. */
export const removeBlock = (db: Db, clock: Clock, id: number): BlockRow | null =>
  db.get<BlockRow>("UPDATE maintenance_blocks SET removed_at = ? WHERE id = ? AND removed_at IS NULL RETURNING *", clock.now(), id) ?? null;

export const getMaintenanceMode = (db: Db): boolean =>
  db.get<{ m: number }>("SELECT maintenance_mode AS m FROM scheduler_state WHERE id = 1")?.m === 1;

export function setMaintenanceModeRow(db: Db, on: boolean, at: number): void {
  db.run("UPDATE scheduler_state SET maintenance_mode = ?, maintenance_changed_at = ? WHERE id = 1", on ? 1 : 0, at);
}
