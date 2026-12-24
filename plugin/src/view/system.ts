import type { Alert, SecurityEventListResponse, SecurityEventType } from "@irl/shared";
import type { AdminBackupState, AdminSystemResponse } from "../core/replies";
import { line, stampedLines } from "./audit";
import { formatStamp } from "./devices";
import { MISMATCH } from "./greeting";
import { gib, noReading, tenths } from "./hardware";
import { screenTextWidth } from "./profile";
import { formatCount, formatDuration } from "./time";
import { fitLine, wrapText } from "./width";

type Events = SecurityEventListResponse["events"];

/** What each event means, as `service/src/identity/enrollment.ts` and `browsers.ts` record it. */
export const SECURITY_EVENT_TEXT: Record<SecurityEventType, (name: string, details: Events[number]["details"]) => string> = {
  enroll_no_match: () => "Sign-in refused: the student ID matched no account.",
  enroll_bad_code: (name) => `Sign-in refused for ${name}: wrong or expired one-time code.`,
  enroll_code_missing: (name) => `Sign-in refused for ${name}: this account needs a one-time code.`,
  enroll_rate_limited: (_, { scope }) =>
    `Sign-ins paused after too many attempts${scope === "service" ? ", for everyone" : scope === "id" ? ", for one student ID" : ""}.`,
  browser_no_match: () => "Sign-in to the booking page refused: the student ID matched no account.",
  browser_code_missing: (name) => `Sign-in to the booking page refused for ${name}: this account needs a one-time code.`,
};

function eventSentence(e: Events[number], names: ReadonlyMap<number, string> | null): string {
  if (!Object.hasOwn(SECURITY_EVENT_TEXT, e.type)) return `Unknown event: ${fitLine(e.type, 60)}.`;
  const name = e.user_id === null ? "an unknown account" : (names?.get(e.user_id) ?? `account ${e.user_id}`);
  return line(SECURITY_EVENT_TEXT[e.type as SecurityEventType](name, e.details));
}

/** "12.5 MiB", and from 1 GiB on "2.5 GiB". */
function size(bytes: number): string {
  const mib = bytes / 2 ** 20;
  return mib < 1024 ? `${tenths(mib)} MiB` : `${gib(mib)} GiB`;
}

export const BACKUP_REASONS: Record<Extract<AdminBackupState, { state: "failing" }>["error"], string> = {
  snapshot_failed: "the database copy could not be made",
  check_failed: "the database copy failed its check",
  destination_unavailable: "the backup folder could not be written",
  encrypt_failed: "the encryption tool failed",
  overdue: "no backup has run",
  unknown: "for a reason that this client does not know",
};

function backupLine(b: AdminBackupState, stamp: (iso: string) => string): string {
  switch (b.state) {
    case "not_set_up":
      return "Last backup: not set up yet.";
    case "pending":
      return "Last backup: none yet. The first one runs after 3:00 AM.";
    case "ok":
      return `Last backup: ${stamp(b.at)}, ${b.file}.`;
    case "unknown":
      return `Last backup: not known. ${MISMATCH}`;
    case "failing":
      return `Backups are failing since ${stamp(b.since)}: ${BACKUP_REASONS[b.error]}. Last good backup: ${b.last_ok_at === null ? "none" : stamp(b.last_ok_at)}.`;
  }
}

function watchdogLine({ watchdog, now }: AdminSystemResponse, stamp: (iso: string) => string): string {
  if (!watchdog) return "Watchdog: not set up yet.";
  const { last_run_at: last, warn } = watchdog;
  if (warn) return `Warning: the watchdog has not run since ${last === null ? "the service started" : stamp(last)}. Check its scheduled task and the configuration file.`;
  return last === null ? "Watchdog: no run yet since the service started." : `Watchdog: last run ${formatDuration(Date.parse(now) - Date.parse(last))} ago.`;
}

const CLEARED_SHOWN = 5;

/** Every open alert and the newest cleared ones, so a history does not push the rest of the screen down. */
function alertLines(alerts: Alert[], tz: string): string[] {
  if (alerts.length === 0) return ["No alerts."];
  const open = alerts.filter((a) => a.cleared_at === null);
  const cleared = alerts.filter((a) => a.cleared_at !== null);
  const more = cleared.length - CLEARED_SHOWN;
  return [
    ...[...open, ...cleared.slice(0, CLEARED_SHOWN)].flatMap((a) => stampedLines(a.cleared_at ?? a.raised_at, tz, line(alertSentence(a)), screenTextWidth())),
    ...(more > 0 ? [`${more} more cleared in the last 30 days.`] : []),
  ];
}

/** PA-330. A cleared alert stands at the time it cleared. */
function alertSentence(a: Alert): string {
  if (a.cleared_at !== null) return `Cleared: ${a.text}`;
  if (a.acknowledged_at === null) return a.text;
  return `${a.text} (read${a.acknowledged_by === null ? "" : ` by ${a.acknowledged_by}`})`;
}

/**
 * The System screen of `/admin` (section 13.5, PA-211), with every age counted from `s.now`, the service's time. `events`
 * are the newest ones and `alerts` the open ones, then the cleared ones, or why they could not be read. `names` is null
 * when the people could not be read.
 */
export function systemView(s: AdminSystemResponse, events: Events | string, names: ReadonlyMap<number, string> | null, alerts: Alert[] | string): string[] {
  const stamp = (iso: string) => formatStamp(Date.parse(iso), s.time_zone);
  const wrap = (text: string) => wrapText(line(text), screenTextWidth());
  const { versions: v, health: h, disk } = s;
  const silent = noReading(h.engine_failing_since, h.engine_read_at !== null, s.time_zone);
  // What was read before the reads failed says nothing about now.
  const engine = v.engine === null ? "unknown" : h.engine_failing_since === null && !v.engine_from_last_reading ? v.engine : `${v.engine} at its last reading`;
  const database = `Database ${size(s.database_bytes)}.`;
  return [
    `As of ${stamp(s.now)} lab time`,
    "",
    "Alerts",
    ...(typeof alerts === "string" ? wrap(`The alerts could not be read. ${alerts}`) : alertLines(alerts, s.time_zone)),
    "",
    "Versions",
    ...wrap(`Service ${v.service}, database schema ${v.schema}, Bun ${v.bun}.`),
    ...wrap(`Engine ${engine}, model ${v.model} (engine name ${v.upstream_model}).`),
    ...wrap(`Client: minimum ${v.client_min ?? "none"}, recommended ${v.client_recommended ?? "none"}.`),
    "",
    "Health",
    `Service up since ${stamp(h.service_started_at)}.`,
    h.model_available ? "Model: available." : `Model: down${h.model_down_since === null ? "" : ` since ${stamp(h.model_down_since)}`}. Timers are paused.`,
    `Maintenance mode: ${h.maintenance ? "on" : "off"}.`,
    ...(silent.length > 0 ? silent : [`Engine reading: ${formatDuration(Date.parse(s.now) - Date.parse(h.engine_read_at!))} ago.`]),
    ...(s.watchdog === undefined ? [] : wrap(watchdogLine(s, stamp))),
    "",
    "Disk",
    ...(disk === null
      ? wrap(`Disk space: unknown. The service could not read it. ${database}`)
      : [
          ...wrap(`${size(disk.free_bytes)} free of ${size(disk.total_bytes)}, ${disk.used_pct} percent used. ${database}`),
          ...(disk.warn ? wrap(`Warning: the disk is ${disk.used_pct} percent full. Clear old logs and check the backups.`) : []),
        ]),
    "",
    "Certificate and backup",
    ...wrap(`Certificate expiry: ${s.certificate.state === "unknown" ? `not known. ${MISMATCH}` : "not set up yet."}`),
    ...wrap(backupLine(s.backup, stamp)),
    "",
    "Security events",
    `${formatCount(s.security_events.last_24h)} in the last 24 hours, ${formatCount(s.security_events.last_30d)} in the last 30 days.`,
    ...(typeof events === "string"
      ? wrap(`The newest events could not be read. ${events}`)
      : [
          ...(names === null && events.some((e) => e.user_id !== null) ? ["Names could not be read, so accounts are shown by number."] : []),
          ...events.flatMap((e) => stampedLines(e.at, s.time_zone, eventSentence(e, names), screenTextWidth())),
        ]),
  ];
}
