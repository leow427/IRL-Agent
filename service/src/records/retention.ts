import type { ServiceContext } from "../context";
import { BROWSER_SESSION_TTL_MS } from "../identity/browsers";
import { DEVICE_IDLE_EXPIRY_MS } from "../identity/devices";
import { VIEWER_SESSION_TTL_MS } from "../identity/viewers";
import { pruneLogs } from "../ops/logs";
import type { SettingKey } from "../settings";
import { rollUpHours } from "../telemetry/samples";
import { pruneAudit } from "./audit";
import { localDay } from "./requests";

const DAY_MS = 86_400_000;
const ALERTS_KEPT_MS = 90 * DAY_MS;

/** PA-17: the "nightly" job runs at startup and then every 24 hours. */
export const RETENTION_INTERVAL_MS = DAY_MS;

/** PA-11: what a disabled account's name becomes one year after disabling. */
export const REMOVED_NAME = "Removed account";

export interface RetentionReport {
  requests: number;
  dailyTotals: number;
  dailyProjectTotals: number;
  turns: number;
  turnProjects: number;
  securityEvents: number;
  audit: number;
  expiredDevices: number;
  codes: number;
  namesRemoved: number;
  bookings: number;
  outages: number;
  maintenanceBlocks: number;
  hardwareSamples: number;
  hardwareHours: number;
  viewerLinks: number;
  viewerSessions: number;
  browserCodes: number;
  browserSessions: number;
  alerts: number;
  reports: number;
}

/**
 * Rolls up the complete hours of hardware samples and deletes rows past their retention period (section 11.5) in one
 * transaction, then truncates the WAL so deleted pages do not linger in it. Only the browsers of the booking site refer to
 * a device, and they go with it, and the open turn has ended_at NULL, so no deletion here can fail on a reference or touch the turn
 * engine's state.
 */
export function runRetention(ctx: ServiceContext): RetentionReport {
  const { db, settings } = ctx;
  const now = ctx.clock.now();
  const before = (key: Extract<SettingKey, `retention.${string}`>) => now - settings.get(key) * DAY_MS;
  const dailyCutoff = localDay(before("retention.daily_totals_days"), ctx.config.lab_time_zone);
  const report = db.transaction((): RetentionReport => {
    // First, so no fine sample is deleted before its hour has a row (PA-204).
    rollUpHours(db, now);
    return {
      requests: db.run("DELETE FROM requests WHERE started_at < ?", before("retention.requests_days")).changes,
      // Daily totals are kept by the lab's local day, so the cutoff is a day too.
      dailyTotals: db.run("DELETE FROM daily_totals WHERE day < ?", dailyCutoff).changes,
      dailyProjectTotals: db.run("DELETE FROM daily_project_totals WHERE day < ?", dailyCutoff).changes,
      turns: db.run("DELETE FROM turns WHERE ended_at IS NOT NULL AND ended_at < ?", before("retention.turns_days")).changes,
      // After the turns, so a turn and its projects go in the same run (PA-227).
      turnProjects: db.run("DELETE FROM turn_projects WHERE turn_id NOT IN (SELECT id FROM turns)").changes,
      securityEvents: db.run("DELETE FROM security_events WHERE at < ?", before("retention.security_events_days")).changes,
      audit: pruneAudit(db, ctx.clock, before("retention.audit_days")),
      // The same test authenticateDeviceKey uses, so only keys that no longer work are removed.
      expiredDevices: db.run("DELETE FROM devices WHERE last_used_at <= ?", now - DEVICE_IDLE_EXPIRY_MS).changes,
      codes: db.run("DELETE FROM enrollment_codes WHERE used_at IS NOT NULL OR expires_at <= ?", now).changes,
      namesRemoved: db.run(
        "UPDATE users SET display_name = ?, name_removed_at = ? WHERE status = 'disabled' AND name_removed_at IS NULL AND disabled_at <= ?",
        REMOVED_NAME,
        now,
        before("retention.disabled_name_days"),
      ).changes,
      // PA-49. A finished booking's held time never passes end_at; a scheduled or active one is never deleted.
      bookings: db.run("DELETE FROM bookings WHERE state NOT IN ('scheduled', 'active') AND end_at < ?", before("retention.bookings_days")).changes,
      // PA-448: held time, booking charges and lost bookings (PA-433) are worked out from the outages, and the Hardware screen
      // lists them. So they stay as long as the longest of these records, and as long as a kept turn or booking that began
      // before that. After the turns and bookings above. The pause ledger keeps its copy in memory until a restart.
      outages: db.run(
        `DELETE FROM outages WHERE ended_at IS NOT NULL
         AND ended_at < MIN(?1, COALESCE((SELECT MIN(started_at) FROM turns), ?1), COALESCE((SELECT MIN(start_at) FROM bookings), ?1))`,
        Math.min(before("retention.turns_days"), before("retention.bookings_days"), before("retention.hardware_hourly_days")),
      ).changes,
      // A block ends at its end or at its removal, whichever comes first.
      maintenanceBlocks: db.run("DELETE FROM maintenance_blocks WHERE MIN(end_at, COALESCE(removed_at, end_at)) < ?", before("retention.bookings_days")).changes,
      hardwareSamples: db.run("DELETE FROM hardware_samples WHERE at < ?", before("retention.hardware_fine_days")).changes,
      hardwareHours: db.run("DELETE FROM hardware_hourly WHERE hour < ?", before("retention.hardware_hourly_days")).changes,
      // The same tests linkWorks and visit use, so only what no longer works is removed.
      viewerLinks: db.run("DELETE FROM viewer_links WHERE expires_at <= ?", now).changes,
      viewerSessions: db.run("DELETE FROM viewer_sessions WHERE last_visit_at <= ?", now - VIEWER_SESSION_TTL_MS).changes,
      browserCodes: db.run("DELETE FROM browser_codes WHERE expires_at <= ?", now).changes,
      browserSessions: db.run("DELETE FROM browser_sessions WHERE last_used_at <= ?", now - BROWSER_SESSION_TTL_MS).changes,
      alerts: db.run("DELETE FROM alerts WHERE cleared_at < ?", now - ALERTS_KEPT_MS).changes,
      // An open one too: the notice promises the period.
      reports: db.run("DELETE FROM reports WHERE created_at < ?", before("retention.reports_days")).changes,
    };
  });
  try {
    db.checkpoint();
  } catch {
    // A reader held the WAL open; the deletions are committed, and the next run or SQLite's own checkpoints catch up.
    ctx.log.warn("retention.checkpoint_incomplete");
  }
  ctx.log.info("retention.ran", { ...report });
  return report;
}

/** Runs the job now and then every RETENTION_INTERVAL_MS on ctx.clock; a failed run is logged and the next one still happens. */
export function scheduleRetention(ctx: ServiceContext): () => void {
  let timer: number | null = null;
  const tick = () => {
    try {
      runRetention(ctx);
    } catch (e) {
      // The name only: a message could quote a row.
      ctx.log.error("retention.failed", { error_name: e instanceof Error ? e.name : typeof e });
    }
    pruneLogs(ctx);
    timer = ctx.clock.setTimeout(tick, RETENTION_INTERVAL_MS);
  };
  tick();
  return () => {
    if (timer !== null) ctx.clock.clearTimeout(timer);
    timer = null;
  };
}
