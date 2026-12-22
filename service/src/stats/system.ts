import { statfsSync } from "node:fs";
import { type AdminSystemResponse, SECURITY_EVENT_TYPES } from "@irl/shared";
import { version } from "../../package.json" with { type: "json" };
import { sharingOf, telemetryOf, type ServiceContext } from "../context";
import { countSecurityEvents } from "../records/security-events";
import { getMaintenanceMode } from "../scheduler/maintenance";

/** Section 13.3. */
export const DISK_WARN_USED_PCT = 80;

/** PA-416. */
const WATCHDOG_LATE_MS = 10 * 60_000;

const DAY_MS = 86_400_000;

type Statfs = (path: string) => { bavail: number; bsize: number; blocks: number };

const iso = (ms: number) => new Date(ms).toISOString();

/** Cut, not rounded, so 80 is shown exactly when the warning is, and 100 only with no space left. */
export const usedPctOf = (s: { bavail: number; blocks: number }): number => Math.floor(((s.blocks - s.bavail) * 100) / s.blocks);

/** The disk that holds `path`, or null when its size cannot be read. The error is dropped, since it names the path. */
function diskOf(path: string, statfs: Statfs): AdminSystemResponse["disk"] {
  try {
    const { bavail, bsize, blocks } = statfs(path);
    if (!(blocks > 0)) return null;
    const usedPct = usedPctOf({ bavail, blocks });
    return { free_bytes: bavail * bsize, total_bytes: blocks * bsize, used_pct: usedPct, warn: usedPct >= DISK_WARN_USED_PCT };
  } catch {
    return null;
  }
}

/** The state of the service and its machine (section 13.5, PA-211). */
export function systemSummary(ctx: ServiceContext, o: { statfs?: Statfs } = {}): AdminSystemResponse {
  const { db, settings, config } = ctx;
  const telemetry = telemetryOf(ctx);
  const { model, ledger } = sharingOf(ctx);
  const now = ctx.clock.now();
  const pragma = (name: "user_version" | "page_count" | "page_size") => db.get<Record<string, number>>(`PRAGMA ${name}`)![name]!;
  const latest = telemetry.latest();
  const engine = telemetry.engineVersion();
  const failingSince = telemetry.failingSince();
  const down = ledger.outages(0, Infinity).find((x) => x.kind === "model" && x.endedAt === null);
  const events = (days: number) => countSecurityEvents(db, { types: [...SECURITY_EVENT_TYPES], since: now - days * DAY_MS }).count;
  return {
    now: iso(now),
    time_zone: config.lab_time_zone,
    versions: {
      service: version,
      schema: pragma("user_version"),
      bun: Bun.version,
      engine: engine?.version ?? null,
      engine_from_last_reading: engine !== null && engine.at !== latest?.at,
      model: config.model.public_name,
      upstream_model: config.engine.upstream_model,
      client_min: settings.get("client.min_version"),
      client_recommended: settings.get("client.recommended_version"),
    },
    health: {
      service_started_at: iso(telemetry.startedAt),
      model_available: model.available(),
      model_down_since: down ? iso(down.startedAt) : null,
      maintenance: getMaintenanceMode(db),
      engine_read_at: latest && iso(latest.at),
      engine_failing_since: failingSince === null ? null : iso(failingSince),
    },
    watchdog:
      config.watchdog && config.admin_dir
        ? { last_run_at: ctx.watchdogRanAt === undefined ? null : iso(ctx.watchdogRanAt), warn: now - (ctx.watchdogRanAt ?? telemetry.startedAt) >= WATCHDOG_LATE_MS }
        : null,
    disk: diskOf(config.data_dir, o.statfs ?? ((path) => statfsSync(path))),
    database_bytes: pragma("page_count") * pragma("page_size"),
    certificate: { state: "not_set_up" },
    backup: ctx.backups?.state() ?? { state: "not_set_up" },
    security_events: { last_24h: events(1), last_30d: events(30) },
  };
}
