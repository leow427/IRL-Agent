import type { Db } from "../db/sqlite";

export interface QueueEntryRow {
  id: number;
  user_id: number;
  joined_at: number;
  last_contact_at: number;
  offered_at: number | null;
}

/** In line order: by join time, then by arrival (S-18). */
export const listQueue = (db: Db): QueueEntryRow[] => db.all<QueueEntryRow>("SELECT * FROM queue_entries ORDER BY joined_at, id");

/** Joining twice keeps the first place (PA-37). */
export function insertQueueEntry(db: Db, userId: number, at: number): QueueEntryRow {
  db.run("INSERT INTO queue_entries (user_id, joined_at, last_contact_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO NOTHING", userId, at, at);
  return db.get<QueueEntryRow>("SELECT * FROM queue_entries WHERE user_id = ?", userId)!;
}

export function deleteQueueEntry(db: Db, userId: number): QueueEntryRow | null {
  return db.get<QueueEntryRow>("DELETE FROM queue_entries WHERE user_id = ? RETURNING *", userId) ?? null;
}

export function touchQueueEntry(db: Db, userId: number, at: number): void {
  db.run("UPDATE queue_entries SET last_contact_at = ? WHERE user_id = ?", at, userId);
}

export function setOffer(db: Db, entryId: number, at: number | null): void {
  db.run("UPDATE queue_entries SET offered_at = ? WHERE id = ?", at, entryId);
}
