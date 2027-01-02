import type { AuditAction } from "@irl/shared";
import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { ApiError } from "../errors";
import { appendAudit, type AuditActor } from "./audit";

/** How many reports a person can send within 24 hours. */
const PER_DAY = 20;
const DAY_MS = 86_400_000;
const LISTED_MAX = 100;

export interface ReportRow {
  id: number;
  created_at: number;
  text: string;
  details: string;
  done_at: number | null;
}

// A terminal shows it, so no escape sequence gets in.
const clean = (s: string) => s.replace(/[^\P{Cc}\n\t]/gu, "").trim();

/** Stores a report (D-66) and returns its number. The caller has checked the lengths. */
export function createReport(ctx: ServiceContext, userId: number, r: { text: string; details: string }): number {
  const text = clean(r.text);
  if (text === "") throw new ApiError("invalid_request", "A report needs a text.");
  const now = ctx.clock.now();
  return ctx.db.transaction(() => {
    if (ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM reports WHERE user_id = ? AND created_at > ?", userId, now - DAY_MS)!.n >= PER_DAY)
      throw new ApiError("invalid_state", `You have sent ${PER_DAY} reports within 24 hours. Try again later.`, { reason: "too_many_reports" });
    return Number(ctx.db.run("INSERT INTO reports (user_id, created_at, text, details) VALUES (?, ?, ?, ?)", userId, now, text, clean(r.details)).lastInsertRowid);
  });
}

/** One person's reports, newest first. */
export const reportsOf = (db: Db, userId: number): ReportRow[] =>
  db.all<ReportRow>("SELECT id, created_at, text, details, done_at FROM reports WHERE user_id = ? ORDER BY id DESC", userId);

/** Everyone's: the open ones, then those that are done, each newest first. */
export const listReports = (db: Db): Array<ReportRow & { user_id: number; display_name: string }> =>
  db.all(
    `SELECT r.id, r.created_at, r.text, r.details, r.done_at, r.user_id, u.display_name FROM reports r JOIN users u ON u.id = r.user_id
     ORDER BY r.done_at IS NOT NULL, r.id DESC LIMIT ?`,
    LISTED_MAX,
  );

/** The open reports: how many there are, and the newest one's number, null without any. */
export const openReports = (db: Db): { count: number; newest: number | null } =>
  db.get<{ count: number; newest: number | null }>("SELECT COUNT(*) AS count, MAX(id) AS newest FROM reports WHERE done_at IS NULL")!;

/** The oldest open report after number `after` that was not sent outside the lab yet (PA-519). */
export const reportToForward = (db: Db, after: number): Pick<ReportRow, "id" | "text" | "details"> | undefined =>
  db.get("SELECT id, text, details FROM reports WHERE forwarded_at IS NULL AND done_at IS NULL AND id > ? ORDER BY id LIMIT 1", after);

export const markForwarded = (db: Db, id: number, at: number): void => void db.run("UPDATE reports SET forwarded_at = ? WHERE id = ?", at, id);

/** Runs `change` on a report that exists and audits it, never with its text. A change of nothing is not audited. */
function changeReport(ctx: ServiceContext, id: number, actor: AuditActor, action: AuditAction, change: () => number): void {
  ctx.db.transaction(() => {
    if (!ctx.db.get("SELECT id FROM reports WHERE id = ?", id)) throw new ApiError("not_found", "Report not found.");
    if (change() > 0) appendAudit(ctx.db, ctx.clock, { actor, action, targetKind: "report", targetId: String(id) });
  });
}

export const setReportDone = (ctx: ServiceContext, id: number, done: boolean, actor: AuditActor): void =>
  changeReport(ctx, id, actor, done ? "report.done" : "report.reopened", () =>
    ctx.db.run("UPDATE reports SET done_at = ? WHERE id = ? AND (done_at IS NULL) = ?", done ? ctx.clock.now() : null, id, done ? 1 : 0).changes,
  );

export const deleteReport = (ctx: ServiceContext, id: number, actor: AuditActor): void =>
  changeReport(ctx, id, actor, "report.deleted", () => ctx.db.run("DELETE FROM reports WHERE id = ?", id).changes);
