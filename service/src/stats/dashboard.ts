import { z } from "zod";
import { sharingOf, type ServiceContext } from "../context";
import { projectRef } from "../records/projects";
import { projectsOfTurns } from "../records/requests";
import { localDayOf, localMidnight } from "../scheduler/lab-time";
import { gpuEnergy, requestCounts } from "./hardware";
import { heldTime, machineHeld, usageBetween, usageWindow } from "./usage";

const DAY_MS = 86_400_000;

export const DASHBOARD_PERIODS = ["this-month", "last-month", "90d", "365d"] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

interface Holder {
  name: string;
  since: number;
  projects: string[];
}

/** The figures of the managers' dashboard. Times are epoch milliseconds, and a span is [from, to). */
export interface DashboardData {
  now: number;
  timeZone: string;
  period: { id: DashboardPeriod; from: number; to: number };
  /** Set when the records start later than the period. It can be after the period's end. */
  recordsFrom: number | null;
  /** How many people can use the machine at once. */
  capacity: number;
  /** Every `heldMs` here is the machine's: time that several people held it together counts once. */
  use: {
    /** People who held the machine in the period, whether or not they sent a request. */
    people: number;
    heldMs: number;
    /** The same length of time before the period, or null when there is nothing fair to compare with. */
    before: { heldMs: number; days: number } | null;
    /** Monday to Sunday, clipped to the period. `people` are those who held the machine in that week. */
    weeks: Array<{ from: number; to: number; heldMs: number; people: number }>;
  };
  /** The turn that has been open longest, whatever the period. `projects` is empty until a request names one. */
  current: Holder | null;
  /** The other turns open now, the longest first. Always empty with one seat. */
  alsoCurrent: Holder[];
  /** The earliest booking that starts after now, whatever the period. */
  next: { name: string; startAt: number; project: string | null } | null;
  week: {
    from: number;
    to: number;
    /** A day of the week before and of the week after, inside the period, for `q.week`. Null at the period's ends. */
    previous: string | null;
    next: string | null;
    /** The turns that started in the week. `endedAt` is the real end, also after the week, or null while open. */
    turns: Array<{ name: string; startedAt: number; endedAt: number | null; projects: string[]; purpose: "projects" | "none_given" | "not_used" | "under_way" }>;
  };
  /** Everyone who held the machine in the period, the longest first. Together they can exceed `use.heldMs`. */
  byPerson: Array<{ name: string; heldMs: number }>;
  /** Machine time, not held time, added up over requests that ran at the same time. A null name is requests without a project. */
  byProject: Array<{ name: string | null; busyMs: number }>;
  /** `waits` counts turns that came from the queue. `hours` is held milliseconds by lab-local hour of day, 24 values. */
  enough: { waits: number; medianMs: number | null; longestMs: number | null; hours: number[]; noShows: number };
  /**
   * A cost is null when its price is not set. `kwh` is the graphics card's recorded energy, used or not, and
   * `coveredPct` the share of the period with a power reading: with 0, `kwh` and `electricityCost`
   * are unknown, not zero.
   */
  worth: { tokens: number; serviceCost: number | null; kwh: number; coveredPct: number; electricityCost: number | null };
  /** `requests` and `errors` count from `countedFrom` when it is set, which can be after the period's end. */
  reliability: { requests: number; errors: number; countedFrom: number | null; offlineMs: number };
}

/** A day string parses as UTC midnight, so this is calendar arithmetic, with no daylight saving in it. */
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

/** PA-229: every period starts at a lab-local midnight. */
function periodSpan(ctx: ServiceContext, id: DashboardPeriod): { from: number; to: number } {
  if (id === "90d" || id === "365d") return usageWindow(ctx, id === "90d" ? 90 : 365);
  const tz = ctx.config.lab_time_zone;
  const now = ctx.clock.now();
  const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`;
  const first = firstOfMonth(localDayOf(now, tz));
  const from = localMidnight(first, tz);
  return id === "this-month" ? { from, to: now } : { from: localMidnight(firstOfMonth(addDays(first, -1)), tz), to: from };
}

/** The weeks of a period, Monday to Sunday, each with its first day inside the period. There is always at least one. */
function weeksOf(from: number, to: number, tz: string): Array<{ day: string; from: number; to: number }> {
  const weeks = [];
  let day = localDayOf(from, tz);
  let start = from;
  do {
    const monday = addDays(day, 7 - ((new Date(day).getUTCDay() + 6) % 7));
    const end = Math.min(to, localMidnight(monday, tz));
    weeks.push({ day, from: start, to: end });
    day = monday;
    start = end;
  } while (start < to);
  return weeks;
}

/** The dashboard's figures (PA-230): each comes from the function that the admin screens use. */
export function dashboardData(ctx: ServiceContext, q: { period: DashboardPeriod; week: string | null }): DashboardData {
  const { db, settings } = ctx;
  const tz = ctx.config.lab_time_zone;
  const now = ctx.clock.now();
  const { from, to } = periodSpan(ctx, q.period);
  const length = to - from;
  const usage = usageBetween(ctx, from, to);

  const keptDays = Math.min(settings.get("retention.turns_days"), settings.get("retention.bookings_days"), settings.get("retention.daily_totals_days"));
  const firstAccount = db.get<{ at: number | null }>("SELECT MIN(created_at) AS at FROM users")!.at ?? now;
  const recordsFrom = Math.max(firstAccount, now - keptDays * DAY_MS);

  const weeks = weeksOf(from, to, tz);
  // A day after the period falls in its latest week here, which is what an unknown one shows too.
  const known = z.iso.date().safeParse(q.week).success && q.week! >= weeks[0]!.day;
  const shown = known ? weeks.findLastIndex((w) => w.day <= q.week!) : weeks.length - 1;
  const week = weeks[shown]!;

  const open = ctx.turns.open();
  const turns = db.all<{ id: number; name: string; startedAt: number; endedAt: number | null }>(
    `SELECT t.id, u.display_name AS name, t.started_at AS startedAt, t.ended_at AS endedAt
     FROM turns t JOIN users u ON u.id = t.holder_user_id WHERE t.started_at >= ? AND t.started_at < ? ORDER BY t.started_at, t.id`,
    week.from,
    week.to,
  );
  const turnProjects = projectsOfTurns(db, [...turns.map((t) => t.id), ...open.map((t) => t.id)]);
  const projectNames = (turnId: number) => (turnProjects.get(turnId) ?? []).flatMap((p) => projectRef(db, p.project_id)?.name ?? []);

  const [current = null, ...alsoCurrent] = open.map((t): Holder => ({
    name: db.get<{ name: string }>("SELECT display_name AS name FROM users WHERE id = ?", t.holderUserId)!.name,
    since: t.startedAt,
    projects: projectNames(t.id),
  }));

  const next = db.get<{ name: string; startAt: number; project_id: number | null }>(
    `SELECT u.display_name AS name, b.start_at AS startAt, b.project_id
     FROM bookings b JOIN users u ON u.id = b.owner_user_id WHERE b.state = 'scheduled' AND b.start_at > ? ORDER BY b.start_at LIMIT 1`,
    now,
  );

  const tokens = usage.totals.prompt_tokens + usage.totals.completion_tokens;
  const energy = gpuEnergy(db, from, to);
  const kwh = energy.wh / 1000;
  const cost = (price: number | null, amount: number) => (price === null ? null : price * amount);

  const requestsFrom = now - settings.get("retention.requests_days") * DAY_MS;
  const requests = requestCounts(db, Math.max(from, requestsFrom), to, 1)[0]!;

  return {
    now,
    timeZone: tz,
    period: { id: q.period, from, to },
    recordsFrom: recordsFrom > from ? recordsFrom : null,
    capacity: settings.get("machine.capacity"),
    use: {
      people: usage.people.filter((p) => p.held_ms > 0).length,
      heldMs: usage.totals.held_ms,
      before: length < DAY_MS || from - length < recordsFrom ? null : { heldMs: machineHeld(ctx, from - length, from), days: Math.round(length / DAY_MS) },
      weeks: weeks.map((w) => ({ from: w.from, to: w.to, heldMs: machineHeld(ctx, w.from, w.to), people: heldTime(ctx, w.from, w.to).size })),
    },
    current,
    alsoCurrent,
    next: next ? { name: next.name, startAt: next.startAt, project: projectRef(db, next.project_id)?.name ?? null } : null,
    week: {
      from: week.from,
      to: week.to,
      previous: weeks[shown - 1]?.day ?? null,
      next: weeks[shown + 1]?.day ?? null,
      turns: turns.map(({ id, ...t }) => {
        const projects = projectNames(id);
        const unused = t.endedAt === null ? "under_way" : "not_used";
        return { ...t, projects, purpose: projects.length > 0 ? "projects" : turnProjects.has(id) ? "none_given" : unused };
      }),
    },
    byPerson: usage.people.filter((p) => p.held_ms > 0).map((p) => ({ name: p.display_name, heldMs: p.held_ms })),
    byProject: usage.projects.filter((p) => p.busy_ms > 0).map((p) => ({ name: p.name, busyMs: p.busy_ms })),
    enough: { waits: usage.queue.waits, medianMs: usage.queue.median_ms, longestMs: usage.queue.longest_ms, hours: usage.hours, noShows: usage.totals.no_shows },
    worth: {
      tokens,
      serviceCost: cost(settings.get("dashboard.price_per_million_tokens"), tokens / 1e6),
      kwh,
      coveredPct: length > 0 ? Math.min(100, (energy.coveredMs / length) * 100) : 0,
      electricityCost: cost(settings.get("dashboard.price_per_kwh"), kwh),
    },
    reliability: {
      ...requests,
      countedFrom: requestsFrom > from ? requestsFrom : null,
      offlineMs: sharingOf(ctx).ledger.overlap(from, to),
    },
  };
}
