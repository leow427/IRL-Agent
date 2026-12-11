import type { ErrorCode } from "@irl/shared";
import type { ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import type { Turn, TurnEndReason, TurnKind } from "../scheduler/types";

export type RequestOutcome = "ok" | "error" | "cancelled" | "refused";
export type RecordErrorCode = ErrorCode | "stalled" | "client_disconnected" | "upstream_rejected";

/** Counts and timings only (D-07): no field can hold request or reply content. */
export interface RequestRecord {
  userId: number;
  turnId: number | null;
  startedAt: number;
  /** From arrival to the end of the reply: the person's wait included. */
  durationMs: number;
  /** Machine time, from dispatch to the engine until the reply ended or was aborted; 0 if it never reached the engine. Not a column: it feeds daily_totals.busy_ms. */
  busyMs: number;
  ttftMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  stream: boolean;
  outcome: RequestOutcome;
  errorCode: RecordErrorCode | null;
  httpStatus: number;
  clientVersion: string | null;
}

/** The calendar day (YYYY-MM-DD) of an instant in the given IANA time zone. */
export function localDay(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(epochMs);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Inserts the request row and adds it to the person's daily totals for the lab's local day, in one transaction. */
export function recordRequest(ctx: ServiceContext, r: RequestRecord): void {
  const refused = r.outcome === "refused";
  ctx.db.transaction(() => {
    ctx.db.run(
      `INSERT INTO requests (user_id, turn_id, started_at, duration_ms, ttft_ms, prompt_tokens, completion_tokens, stream, outcome, error_code, http_status, client_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.userId,
      r.turnId,
      r.startedAt,
      r.durationMs,
      r.ttftMs,
      r.promptTokens,
      r.completionTokens,
      r.stream ? 1 : 0,
      r.outcome,
      r.errorCode,
      r.httpStatus,
      r.clientVersion,
    );
    ctx.db.run(
      `INSERT INTO daily_totals (day, user_id, request_count, refused_count, error_count, prompt_tokens, completion_tokens, busy_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (day, user_id) DO UPDATE SET
         request_count = request_count + excluded.request_count,
         refused_count = refused_count + excluded.refused_count,
         error_count = error_count + excluded.error_count,
         prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         completion_tokens = completion_tokens + excluded.completion_tokens,
         busy_ms = busy_ms + excluded.busy_ms`,
      localDay(r.startedAt, ctx.config.lab_time_zone),
      r.userId,
      refused ? 0 : 1,
      refused ? 1 : 0,
      r.outcome === "error" ? 1 : 0,
      r.promptTokens ?? 0,
      r.completionTokens ?? 0,
      refused ? 0 : r.busyMs,
    );
  });
}

export interface DailyRow {
  day: string;
  request_count: number;
  refused_count: number;
  error_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  busy_ms: number;
}

/** The request columns a person may see about their own requests: no user, turn or HTTP status. */
export interface RequestRow {
  started_at: number;
  duration_ms: number;
  ttft_ms: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  stream: boolean;
  outcome: RequestOutcome;
  error_code: string | null;
  client_version: string | null;
}

/** One account's own records, newest first (section 12.3). PA-18: all daily totals and turns, the newest `limit` requests. */
export function usageForUser(db: Db, userId: number, opts: { limit: number }): { daily: DailyRow[]; turns: Turn[]; requests: RequestRow[] } {
  const daily = db.all<DailyRow>(
    `SELECT day, request_count, refused_count, error_count, prompt_tokens, completion_tokens, busy_ms
     FROM daily_totals WHERE user_id = ? ORDER BY day DESC`,
    userId,
  );
  const turns = db
    .all<{ id: number; kind: TurnKind; started_at: number; ended_at: number | null; end_reason: TurnEndReason | null; last_request_at: number | null }>(
      "SELECT id, kind, started_at, ended_at, end_reason, last_request_at FROM turns WHERE holder_user_id = ? ORDER BY started_at DESC, id DESC",
      userId,
    )
    .map((r) => ({ id: r.id, holderUserId: userId, kind: r.kind, startedAt: r.started_at, endedAt: r.ended_at, endReason: r.end_reason, lastRequestAt: r.last_request_at }));
  const requests = db
    .all<Omit<RequestRow, "stream"> & { stream: number }>(
      `SELECT started_at, duration_ms, ttft_ms, prompt_tokens, completion_tokens, stream, outcome, error_code, client_version
       FROM requests WHERE user_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`,
      userId,
      opts.limit,
    )
    .map((r) => ({ ...r, stream: r.stream !== 0 }));
  return { daily, turns, requests };
}
