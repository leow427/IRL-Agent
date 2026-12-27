import type { AdminUsageResponse, ProjectUsage, UsageDays } from "@irl/shared";
import { sharingOf, type ServiceContext } from "../context";
import type { BookingRow } from "../scheduler/bookings";
import { localDayOf, localMidnight } from "../scheduler/lab-time";
import type { TurnEndReason, TurnKind } from "../scheduler/types";

const DAY_MS = 86_400_000;
const QUARTER_MS = 15 * 60_000;

type Figures = AdminUsageResponse["totals"];
type ProjectFigures = Omit<ProjectUsage, "project_id" | "name">;
type DailySum = Omit<ProjectFigures, "booked_ms">;

const noUse = (): Figures => ({
  held_ms: 0,
  turns: 0,
  walk_up_turns: 0,
  booked_turns: 0,
  booked_ms: 0,
  used_ms: 0,
  no_shows: 0,
  quiet_releases: 0,
  requests: 0,
  busy_ms: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
});
const noProjectUse = (): ProjectFigures => ({ booked_ms: 0, requests: 0, busy_ms: 0, prompt_tokens: 0, completion_tokens: 0 });

const add = <T extends Record<keyof T, number>>(to: T, values: Partial<T>): void => {
  for (const k in values) to[k] = (to[k] + values[k]!) as T[typeof k];
};
const isUsed = (figures: object): boolean => Object.values(figures).some((v) => v !== 0);

/** The figures under a key, zeros at first. */
function entry<K, T>(map: Map<K, T>, key: K, empty: () => T): T {
  let v = map.get(key);
  if (!v) map.set(key, (v = empty()));
  return v;
}

/** The part of each turn inside [from, to). An open turn counts to `to`. Callers take out outages, as booking charges do (S-15). */
const heldSpans = (ctx: ServiceContext, from: number, to: number): Array<{ userId: number; start: number; end: number }> =>
  ctx.db.all(
    `SELECT holder_user_id AS userId, MAX(started_at, ?1) AS start, MIN(COALESCE(ended_at, ?2), ?2) AS end
     FROM turns WHERE started_at < ?2 AND (ended_at IS NULL OR ended_at > ?1)`,
    from,
    to,
  );

/** Held milliseconds by user id in [from, to), less outages, for people with any. */
export function heldTime(ctx: ServiceContext, from: number, to: number): Map<number, number> {
  const held = new Map<number, number>();
  const { ledger } = sharingOf(ctx);
  for (const s of heldSpans(ctx, from, to)) {
    if (s.end > s.start) held.set(s.userId, (held.get(s.userId) ?? 0) + s.end - s.start - ledger.overlap(s.start, s.end));
  }
  return held;
}

/** The spans in which somebody held the machine: turns of several people at the same time count once. */
function inUse(ctx: ServiceContext, from: number, to: number): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  for (const { start, end } of heldSpans(ctx, from, to).sort((x, y) => x.start - y.start)) {
    const last = spans.at(-1);
    if (end <= start) continue;
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }
  return spans;
}

/** How long the machine was held in [from, to), by one person or by several, less outages. Never more than the span. */
export function machineHeld(ctx: ServiceContext, from: number, to: number): number {
  const { ledger } = sharingOf(ctx);
  return inUse(ctx, from, to).reduce((sum, s) => sum + s.end - s.start - ledger.overlap(s.start, s.end), 0);
}

/** The machine's held time by lab-local hour. Every zone's offset is whole quarter hours, so no piece crosses a local hour. */
function heldByHour(ctx: ServiceContext, from: number, to: number): number[] {
  const hours = new Array<number>(24).fill(0);
  const { ledger } = sharingOf(ctx);
  // One formatter for the whole call: a year has tens of thousands of pieces.
  const hourOf = new Intl.DateTimeFormat("en-US", { timeZone: ctx.config.lab_time_zone, hourCycle: "h23", hour: "numeric" });
  for (const s of inUse(ctx, from, to)) {
    const paused = ledger.overlap(s.start, s.end) > 0;
    for (let at = s.start; at < s.end; ) {
      const end = Math.min(s.end, (Math.floor(at / QUARTER_MS) + 1) * QUARTER_MS);
      hours[Number(hourOf.format(at))]! += end - at - (paused ? ledger.overlap(at, end) : 0);
      at = end;
    }
  }
  return hours;
}

function queueWaits(waits: number[]): AdminUsageResponse["queue"] {
  if (waits.length === 0) return { waits: 0, median_ms: null, longest_ms: null };
  const sorted = waits.toSorted((x, y) => x - y);
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  return { waits: sorted.length, median_ms: median, longest_ms: sorted.at(-1)! };
}

/**
 * Every usage figure of [from, to), with `to` at most now (PA-206). An open turn or booking counts to `to`. A booking
 * belongs to the span that holds its start, whole. The daily totals are those of the lab-local days the span touches.
 */
export function usageBetween(ctx: ServiceContext, from: number, to: number): Omit<AdminUsageResponse, "days" | "from" | "to" | "time_zone"> {
  const { db } = ctx;
  const people = new Map<number, Figures>();
  const projects = new Map<number | null, ProjectFigures>();
  const person = (id: number) => entry(people, id, noUse);
  const project = (id: number | null) => entry(projects, id, noProjectUse);

  for (const [userId, ms] of heldTime(ctx, from, to)) add(person(userId), { held_ms: ms });

  const waits: number[] = [];
  for (const t of db.all<{ holder_user_id: number; kind: TurnKind; started_at: number; queued_at: number | null }>(
    "SELECT holder_user_id, kind, started_at, queued_at FROM turns WHERE started_at >= ? AND started_at < ?",
    from,
    to,
  )) {
    add(person(t.holder_user_id), { turns: 1, ...(t.kind === "booked" ? { booked_turns: 1 } : { walk_up_turns: 1 }) });
    if (t.queued_at !== null) waits.push(Math.max(0, t.started_at - t.queued_at));
  }

  const quiet: TurnEndReason[] = ["walk_up_quiet", "booked_quiet", "booked_quiet_final"];
  for (const r of db.all<{ holder_user_id: number; n: number }>(
    "SELECT holder_user_id, COUNT(*) AS n FROM turns WHERE ended_at >= ? AND ended_at < ? AND end_reason IN (?, ?, ?) GROUP BY holder_user_id",
    from,
    to,
    ...quiet,
  )) {
    add(person(r.holder_user_id), { quiet_releases: r.n });
  }

  for (const b of db.all<BookingRow>(
    "SELECT * FROM bookings WHERE start_at >= ? AND start_at < ? AND state IN ('active', 'completed', 'released', 'no_show')",
    from,
    to,
  )) {
    const booked = b.end_at - b.start_at;
    const used = b.started_at === null ? 0 : Math.max(0, Math.min(b.end_at, b.ended_at ?? to) - b.started_at);
    add(person(b.owner_user_id), { booked_ms: booked, used_ms: used, no_shows: b.state === "no_show" ? 1 : 0 });
    add(project(b.project_id), { booked_ms: booked });
  }

  const tz = ctx.config.lab_time_zone;
  const days = [localDayOf(from, tz), localDayOf(to - 1, tz)] as const;
  const sums = "SUM(request_count) AS requests, SUM(busy_ms) AS busy_ms, SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens";
  // The daily totals count every request, so what the projects do not account for names no project.
  for (const { user_id, ...sum } of db.all<DailySum & { user_id: number }>(`SELECT user_id, ${sums} FROM daily_totals WHERE day BETWEEN ? AND ? GROUP BY user_id`, ...days)) {
    add(person(user_id), sum);
    add(project(null), sum);
  }
  for (const { project_id, ...sum } of db.all<DailySum & { project_id: number }>(
    `SELECT project_id, ${sums} FROM daily_project_totals WHERE day BETWEEN ? AND ? GROUP BY project_id`,
    ...days,
  )) {
    add(project(project_id), sum);
    add(project(null), { requests: -sum.requests, busy_ms: -sum.busy_ms, prompt_tokens: -sum.prompt_tokens, completion_tokens: -sum.completion_tokens });
  }

  const totals = noUse();
  for (const p of people.values()) add(totals, p);
  // The one total that is the machine's: people who hold it at the same time do not add up here.
  totals.held_ms = machineHeld(ctx, from, to);
  const names = (table: "users" | "projects", column: string) =>
    new Map(db.all<{ id: number; name: string }>(`SELECT id, ${column} AS name FROM ${table}`).map((r) => [r.id, r.name]));
  const userNames = names("users", "display_name");
  const projectNames = names("projects", "name");
  return {
    totals,
    queue: queueWaits(waits),
    hours: heldByHour(ctx, from, to),
    people: [...people]
      .filter(([, p]) => isUsed(p))
      .map(([id, p]) => ({ user_id: id, display_name: userNames.get(id)!, ...p }))
      .sort((x, y) => y.held_ms - x.held_ms || x.user_id - y.user_id),
    projects: [...projects]
      .filter(([, p]) => isUsed(p))
      .map(([id, p]) => ({ project_id: id, name: id === null ? null : projectNames.get(id)!, ...p }))
      .sort((x, y) => Number(x.project_id === null) - Number(y.project_id === null) || y.busy_ms - x.busy_ms || x.project_id! - y.project_id!),
  };
}

/** The last `days` lab-local days, today included, ending now (PA-207). */
export function usageWindow(ctx: ServiceContext, days: number): { from: number; to: number } {
  const tz = ctx.config.lab_time_zone;
  const to = ctx.clock.now();
  // A day string parses as UTC midnight, so this is calendar arithmetic, with no daylight saving in it.
  const first = new Date(Date.parse(localDayOf(to, tz)) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return { from: localMidnight(first, tz), to };
}

export function usageStats(ctx: ServiceContext, days: UsageDays): AdminUsageResponse {
  const { from, to } = usageWindow(ctx, days);
  return { days, from: new Date(from).toISOString(), to: new Date(to).toISOString(), time_zone: ctx.config.lab_time_zone, ...usageBetween(ctx, from, to) };
}
