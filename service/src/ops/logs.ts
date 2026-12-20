import { readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { ServiceContext } from "../context";
import { localDay } from "../records/requests";

/** PA-305. WinSW writes one file per day and deletes none by age. WinSW 2.12.0 puts an underscore before the date, though its documentation shows a dot. */
export const LOG_RETENTION_DAYS = 14;

/** The WinSW and watchdog log files dated more than LOG_RETENTION_DAYS before `today` (YYYY-MM-DD). No other name is ever returned. */
export function logFilesToDelete(names: readonly string[], today: string): string[] {
  const cutoff = new Date(Date.parse(today) - LOG_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  return names.filter((name) => {
    const day = /^(?:irl-agent[._](\d{8})\.(?:out|err)|watchdog\.(\d{8}))\.log$/.exec(name);
    return day !== null && (day[1] ?? day[2])! < cutoff;
  });
}

/** Deletes old log files in logs_dir. Never throws, so the daily run goes on. */
export function pruneLogs(ctx: ServiceContext): void {
  const { logs_dir, lab_time_zone } = ctx.config;
  if (!logs_dir) return;
  let count = 0;
  let failure: unknown;
  try {
    for (const name of logFilesToDelete(readdirSync(logs_dir), localDay(ctx.clock.now(), lab_time_zone))) {
      try {
        unlinkSync(join(logs_dir, name));
        count++;
      } catch (e) {
        failure = e;
      }
    }
  } catch (e) {
    failure = e;
  }
  if (count) ctx.log.info("logs.pruned", { count });
  // The name only: a message holds the path.
  if (failure) ctx.log.error("logs.prune_failed", { error_name: failure instanceof Error ? failure.name : typeof failure });
}
