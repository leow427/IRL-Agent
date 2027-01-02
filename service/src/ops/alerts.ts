import type { AdminBackupState, Alert, Run } from "@irl/shared";
import type { TimerId } from "../clock";
import { sharingOf, type ServiceContext } from "../context";
import type { Db } from "../db/sqlite";
import { appendAudit, type AuditActor, checkAuditChain } from "../records/audit";
import { markForwarded, openReports, reportToForward } from "../records/reports";
import { formatLocalTime, localDayOf } from "../scheduler/lab-time";
import { maintenanceNow } from "../scheduler/machine";
import { DISK_WARN_USED_PCT, usedPctOf } from "../stats/system";
import { BACKUP_FROM_MINUTE, BACKUP_OVERDUE_MS } from "./backup";
import { OUTSIDE_RETRY_MS, type Outside } from "./outside";
import { writeEvent } from "./windows";

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;

// PA-328
const CHECK_INTERVAL_MS = MIN_MS;
const MODEL_DOWN_AFTER_MS = 10 * MIN_MS;
/** Below the percentage that raises the alert, so it does not flap. */
const DISK_CLEAR_BELOW_PCT = 78;
const ENROLL_WINDOW_MS = DAY_MS;
/** Owner decision 10 (PA-436): this many attempts within the window whose student ID matched no account. */
const ENROLL_UNMATCHED = 20;
const CHANNEL_DEADLINE_MS = 30_000;
/** A service that crashes again and again must not use up the emails of the month (PA-517). */
const STARTS_SENT_PER_DAY = 5;
const LISTED_CLEARED_MS = 30 * DAY_MS;
const LISTED_MAX = 50;

type BackupReason = Extract<AdminBackupState, { state: "failing" }>["error"];

/** What each kind's `details` hold: numbers and codes only. */
interface Details {
  model_down: { since: number };
  /** `since` is the last success for `overdue`, or the service's start when there is none. */
  backup: { error: Exclude<BackupReason, "overdue"> } | { error: "overdue"; since: number };
  disk_full: { used_pct: number };
  /**
   * `at` is the newest pause or, without one, the newest unmatched attempt. `scope` is there when sign-ins were paused,
   * `service` when a pause of every sign-in is among them, not only pauses of single student IDs. `unmatched` is there
   * from ENROLL_UNMATCHED attempts on.
   */
  enroll_failures: { at: number; scope?: "id" | "service"; unmatched?: { count: number; at: number } };
  /** Every entry of the audit log at which its chain is broken. */
  audit_chain: { entries: number[] };
  /** The open problem reports, and the number of the newest. */
  report: { count: number; newest: number };
}
type AlertKind = keyof Details;

/** The raise's Event Log ID. The clear's is the next one (PA-329). */
const EVENT_IDS: Record<AlertKind, number> = { model_down: 100, backup: 110, disk_full: 120, enroll_failures: 130, audit_chain: 140, report: 150 };

// As BACKUP_REASONS of the client's System screen says them.
const BACKUP_FAILED: Record<Exclude<BackupReason, "overdue">, string> = {
  snapshot_failed: "the database copy could not be made",
  check_failed: "the database copy failed its check",
  destination_unavailable: "the backup folder could not be written",
  encrypt_failed: "the encryption tool failed",
};

/** Written here only, so every channel and screen says the same. */
const TEXTS: { [K in AlertKind]: (d: Details[K], tz: string) => string } = {
  model_down: (d, tz) => `The model has been down since ${formatLocalTime(d.since, tz)}, outside maintenance.`,
  backup: (d, tz) =>
    d.error === "overdue" ? `No backup has succeeded since ${localDayOf(d.since, tz)} ${formatLocalTime(d.since, tz)}.` : `Backups are failing: ${BACKUP_FAILED[d.error]}.`,
  disk_full: (d) => `The disk is ${d.used_pct} percent full.`,
  enroll_failures: ({ at, scope, unmatched }, tz) =>
    [
      ...(scope ? [`Sign-ins were paused after repeated failures, most recently at ${formatLocalTime(at, tz)}.`] : []),
      ...(unmatched ? [`${unmatched.count} sign-in attempts within 24 hours used a student ID that no account has, most recently at ${formatLocalTime(unmatched.at, tz)}.`] : []),
    ].join(" "),
  audit_chain: ({ entries: [first, ...more] }) => `The audit log was changed or damaged at entry ${first}${more.length > 0 ? ` and at ${more.length} more` : ""}.`,
  report: ({ count }) => (count === 1 ? "1 problem report is open. Type /admin and press p to read it." : `${count} problem reports are open. Type /admin and press p to read them.`),
};
const textOf = (kind: AlertKind, details: string, tz: string) => (TEXTS[kind] as (d: unknown, tz: string) => string)(JSON.parse(details), tz);

/** The open alerts that no admin has marked read. */
export const unreadAlerts = (db: Db): number => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM alerts WHERE cleared_at IS NULL AND acknowledged_at IS NULL")!.n;

/** Open ones first, then those cleared in the last 30 days, each newest first. */
export function listAlerts(ctx: ServiceContext): Alert[] {
  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  return ctx.db
    .all<{ id: number; kind: AlertKind; raised_at: number; cleared_at: number | null; acknowledged_at: number | null; acknowledged_by: string | null; details: string }>(
      `SELECT a.id, a.kind, a.raised_at, a.cleared_at, a.acknowledged_at, u.display_name AS acknowledged_by, a.details
       FROM alerts a LEFT JOIN users u ON u.id = a.acknowledged_by_user_id
       WHERE a.cleared_at IS NULL OR a.cleared_at >= ?
       ORDER BY a.cleared_at IS NOT NULL, COALESCE(a.cleared_at, a.raised_at) DESC, a.id DESC LIMIT ?`,
      ctx.clock.now() - LISTED_CLEARED_MS,
      LISTED_MAX,
    )
    .map(({ details, ...a }) => ({ ...a, text: textOf(a.kind, details, ctx.config.lab_time_zone), raised_at: iso(a.raised_at)!, cleared_at: iso(a.cleared_at), acknowledged_at: iso(a.acknowledged_at) }));
}

/** Sends the new count to the open streams. A pass that fails is logged and repeated by the heartbeat. */
function sendStatus(ctx: ServiceContext): void {
  try {
    sharingOf(ctx).scheduler.reconcile({ changed: true });
  } catch (e) {
    ctx.log.error("scheduler.reconcile_failed", { error_name: nameOf(e) });
  }
}

/** Marks the open, unread ones of `ids` as read and returns how many there were. */
export function acknowledgeAlerts(ctx: ServiceContext, ids: readonly number[], by: AuditActor): number {
  const { db, clock } = ctx;
  const done = db.transaction(() => {
    let n = 0;
    for (const id of ids) {
      const alert = db.get<{ kind: AlertKind }>("SELECT kind FROM alerts WHERE id = ? AND cleared_at IS NULL AND acknowledged_at IS NULL", id);
      if (!alert) continue;
      db.run("UPDATE alerts SET acknowledged_at = ?, acknowledged_by_user_id = ? WHERE id = ?", clock.now(), by.kind === "user" ? by.userId : null, id);
      appendAudit(db, clock, { actor: by, action: "alert.acknowledged", targetKind: "alert", targetId: String(id), details: { kind: alert.kind } });
      n++;
    }
    return n;
  });
  if (done > 0) sendStatus(ctx);
  return done;
}

interface AlertChange {
  kind: AlertKind;
  raised: boolean;
  text: string;
}

/** Somewhere alerts are sent. A throw or a rejection means that the alert was not delivered. */
interface AlertChannel {
  name: string;
  send(change: AlertChange, signal: AbortSignal): void | Promise<void>;
}

export type ReadDisk = (path: string) => Promise<{ bavail: number; blocks: number }>;

export interface Alerts {
  /** Checks every condition now and then every minute. */
  start(): void;
  /** Nothing touches the database afterwards. */
  stop(): void;
}

// A message can hold a path, so only the name is logged.
const nameOf = (e: unknown) => (e instanceof Error ? e.name : typeof e);

/**
 * Raises and clears the alerts of PA-328, PA-418 and PA-516 and sends each change to the channels: the log and, on
 * Windows, the Event Log. `outside` takes the same texts for an admin who is away (PA-517), and each problem report
 * whole in place of its alert (PA-519).
 */
export function installAlerts(ctx: ServiceContext, o: { run: Run; readDisk: ReadDisk; windows: boolean; outside?: Pick<Outside, "alert" | "report"> }): Alerts {
  const { db, clock, log, config } = ctx;
  const stopping = new AbortController();
  let timer: TimerId | null = null;

  const toLog: AlertChannel = {
    name: "log",
    send: ({ kind, raised, text }) => (raised ? log.warn("alert.raised", { kind, text }) : log.info("alert.cleared", { kind, text })),
  };
  const toEventLog: AlertChannel = {
    name: "event_log",
    async send({ kind, raised, text }, signal) {
      const id = EVENT_IDS[kind] + (raised ? 0 : 1);
      if (!(await writeEvent(o.run, { id, type: raised ? "WARNING" : "INFORMATION", text }, signal))) throw new Error("not written");
    },
  };
  const channels = [toLog, ...(o.windows ? [toEventLog] : [])].map((channel) => ({ channel, failing: false, last: Promise.resolve() }));

  async function deliver(c: (typeof channels)[number], change: AlertChange): Promise<void> {
    if (stopping.signal.aborted) return;
    const late = new AbortController();
    const deadline = clock.setTimeout(() => late.abort(), CHANNEL_DEADLINE_MS);
    const signal = AbortSignal.any([late.signal, stopping.signal]);
    try {
      // The race ends a send that ignores its signal.
      await Promise.race([c.channel.send(change, signal), new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("too late")), { once: true }))]);
      c.failing = false;
    } catch (e) {
      if (!c.failing && !stopping.signal.aborted) log.error("alert.channel_failed", { channel: c.channel.name, error_name: nameOf(e) });
      c.failing = true;
    } finally {
      clock.clearTimeout(deadline);
    }
  }

  function send(kind: AlertKind, raised: boolean, details: string): void {
    const now = textOf(kind, details, config.lab_time_zone);
    const text = raised ? now : `Cleared: ${now}`;
    // One at a time for each channel, so a clear never arrives before its raise.
    for (const c of channels) c.last = c.last.then(() => deliver(c, { kind, raised, text }));
    if (kind !== "report") o.outside?.alert(text);
    sendStatus(ctx);
  }

  const openAlert = (kind: AlertKind) => db.get<{ id: number; details: string; acknowledged_at: number | null }>("SELECT id, details, acknowledged_at FROM alerts WHERE kind = ? AND cleared_at IS NULL", kind);

  /**
   * Brings the alert in line with its condition: its details while it holds, or null. When `isOther` says that the open
   * alert was about another problem, a new one takes its place, so that one marked read does not hide the new problem.
   */
  function set<K extends AlertKind>(kind: K, now: Details[K] | null, isOther: (was: Details[K]) => boolean = () => false): void {
    const open = openAlert(kind);
    const details = now && JSON.stringify(now);
    if (!open && details === null) return;
    if (open && details !== null && !isOther(JSON.parse(open.details))) {
      if (open.details !== details) db.run("UPDATE alerts SET details = ? WHERE id = ?", details, open.id);
      return;
    }
    db.transaction(() => {
      if (open) db.run("UPDATE alerts SET cleared_at = ? WHERE id = ?", clock.now(), open.id);
      if (details !== null) db.run("INSERT INTO alerts (kind, raised_at, details) VALUES (?, ?, ?)", kind, clock.now(), details);
    });
    if (open) send(kind, false, open.details);
    if (details !== null) send(kind, true, details);
  }

  // After maintenance the model gets its 10 minutes again: loading it alone takes some of them.
  let lastMaintenanceAt = -Infinity;
  function checkModel(): void {
    const { scheduler, model, ledger } = sharingOf(ctx);
    const now = clock.now();
    if (maintenanceNow(scheduler.view())) {
      lastMaintenanceAt = now;
      return set("model_down", null);
    }
    if (openAlert("model_down")) {
      // A restart ends the recorded outage, so only a probe that finds the model ends the alert.
      if (model.available() && model.engine() === "loaded") set("model_down", null);
      return;
    }
    const outage = ledger.outages(0, Infinity).find((x) => x.kind === "model" && x.endedAt === null);
    if (!outage) return;
    const since = Math.max(outage.startedAt, lastMaintenanceAt);
    if (now - since >= MODEL_DOWN_AFTER_MS) set("model_down", { since });
  }

  function checkBackup(): void {
    const s = ctx.backups?.state();
    // With no run on record, a restart counts the 36 hours again, which does not end the problem.
    if (s?.state === "pending") return;
    if (s?.state !== "failing") return set("backup", null);
    set("backup", s.error === "overdue" ? { error: s.error, since: Date.parse(s.since) - BACKUP_OVERDUE_MS } : { error: s.error }, (was) => was.error !== s.error);
  }

  let reading = false;
  async function checkDisk(): Promise<void> {
    // A read that hangs holds a thread, so it is not joined by another one.
    if (reading) throw new Error("the last read has not ended");
    reading = true;
    try {
      const disk = await o.readDisk(config.data_dir);
      if (stopping.signal.aborted) return;
      if (!(disk.blocks > 0)) throw new Error("no size");
      const used_pct = usedPctOf(disk);
      set("disk_full", used_pct >= (openAlert("disk_full") ? DISK_CLEAR_BELOW_PCT : DISK_WARN_USED_PCT) ? { used_pct } : null);
    } finally {
      reading = false;
    }
  }

  function checkEnrollments(): void {
    const since = clock.now() - ENROLL_WINDOW_MS;
    const pauses = db.get<{ at: number | null; every: number | null }>(
      "SELECT MAX(at) AS at, MAX(json_extract(details, '$.scope') = 'service') AS every FROM security_events WHERE type = 'enroll_rate_limited' AND at > ?",
      since,
    )!;
    const scope = pauses.at === null ? undefined : pauses.every ? "service" : "id";
    // A wrong or missing code is not counted: its student ID matched, and the limit per ID pauses a run of them.
    const unmatchedAfter = (after: number) => db.get<{ count: number; at: number }>("SELECT COUNT(*) AS count, MAX(at) AS at FROM security_events WHERE type IN ('enroll_no_match', 'browser_no_match') AND at > ?", after)!;
    const open = openAlert("enroll_failures");
    const known = open && (JSON.parse(open.details) as Details["enroll_failures"]).unmatched;
    const counted = unmatchedAfter(since);
    // It ends 24 hours after the last attempt that made 20, so a steady rate near 20 a day does not raise it again and again.
    const unmatched = counted.count >= ENROLL_UNMATCHED ? counted : known && known.at > since ? known : undefined;
    const at = pauses.at ?? unmatched?.at;
    const readAt = open?.acknowledged_at ?? null;
    set("enroll_failures", at === undefined ? null : { at, scope, unmatched }, (was) => {
      if ((unmatched && !was.unmatched) || (scope === "service" && was.scope !== "service")) return true;
      // Marked read, it comes back for 20 more unmatched attempts, or when sign-ins are still paused a day later. Not for
      // every pause: one person with a wrong code would raise alerts all day.
      return readAt !== null && (unmatchedAfter(Math.max(readAt, since)).count >= ENROLL_UNMATCHED || (scope !== undefined && readAt <= since));
    });
  }

  // PA-418: at each start and after 3:00 AM, or an hour off in the night the clock changes. An alert stays open meanwhile.
  let chainCheckedFor: string | null = null;
  function checkChain(): void {
    const night = localDayOf(clock.now() - BACKUP_FROM_MINUTE * MIN_MS, config.lab_time_zone);
    if (night === chainCheckedFor) return;
    const { brokenIds } = checkAuditChain(db);
    // A break at another entry is a new problem. Retention only takes breaks away.
    set("audit_chain", brokenIds.length === 0 ? null : { entries: brokenIds }, (was) => {
      const known = new Set(was.entries);
      return brokenIds.some((id) => !known.has(id));
    });
    chainCheckedFor = night;
  }

  async function checkReports(): Promise<void> {
    const { count, newest } = openReports(db);
    set("report", newest === null ? null : { count, newest }, (was) => newest !== null && newest > was.newest);
    if (o.outside) await forwardReports(o.outside);
  }

  let forwarding = false;
  let retryAt = 0;
  /** The reports that arrived. They are kept here too, so that a full disk does not send one again and again. */
  const arrived = new Set<number>();
  async function forwardReports(outside: Pick<Outside, "report">): Promise<void> {
    if (forwarding || clock.now() < retryAt) return;
    forwarding = true;
    try {
      // Read one at a time, so that a report deleted meanwhile stays here. One that is refused does not hold back the next.
      for (let r = reportToForward(db, 0); r; r = reportToForward(db, r.id)) {
        if (arrived.has(r.id)) continue;
        const ok = await outside.report(r);
        if (stopping.signal.aborted) return;
        if (!ok) {
          retryAt = clock.now() + OUTSIDE_RETRY_MS;
          continue;
        }
        arrived.add(r.id);
        markForwarded(db, r.id, clock.now());
      }
    } finally {
      forwarding = false;
    }
  }

  const checks: Array<[AlertKind, () => void | Promise<void>]> = [["model_down", checkModel], ["backup", checkBackup], ["disk_full", checkDisk], ["enroll_failures", checkEnrollments], ["audit_chain", checkChain], ["report", checkReports]];
  const failing = new Set<AlertKind>();
  /** Never rejects. A check that fails changes nothing and is logged once until it works again. */
  async function runCheck(kind: AlertKind, check: () => void | Promise<void>): Promise<void> {
    try {
      await check();
      failing.delete(kind);
    } catch (e) {
      if (!failing.has(kind) && !stopping.signal.aborted) log.error("alert.check_failed", { kind, error_name: nameOf(e) });
      failing.add(kind);
    }
  }

  function tick(): void {
    timer = clock.setTimeout(tick, CHECK_INTERVAL_MS);
    for (const [kind, check] of checks) void runCheck(kind, check);
  }

  return {
    start() {
      const open = listAlerts(ctx).filter((a) => a.cleared_at === null);
      // Every start but the very first leaves an outage of the service.
      const starts = sharingOf(ctx).ledger.outages(clock.now() - DAY_MS, Infinity).filter((x) => x.kind === "service").length;
      const last = starts === STARTS_SENT_PER_DAY ? ["This is the fifth start within 24 hours. The next ones send no message."] : [];
      if (starts <= STARTS_SENT_PER_DAY)
        o.outside?.alert(["IRL Agent has started on the workstation.", ...last, ...(open.length > 0 ? ["Still open:", ...open.map((a) => a.text)] : [])].join(" "));
      tick();
    },
    stop() {
      stopping.abort();
      if (timer !== null) clock.clearTimeout(timer);
    },
  };
}
