import type { Clock } from "./clock";
import type { ServiceConfig } from "./config";
import type { Db } from "./db/sqlite";
import type { EngineClient, UpstreamSlot } from "./gateway/upstream";
import type { EnrollmentLimiter } from "./identity/enrollment";
import type { Logger } from "./log";
import type { Sharing } from "./scheduler/index";
import type { TurnEngine } from "./scheduler/turns";
import type { Backups } from "./ops/backup";
import type { Settings } from "./settings";
import type { Telemetry } from "./telemetry/index";

export interface ServiceContext {
  config: ServiceConfig;
  db: Db;
  clock: Clock;
  log: Logger;
  settings: Settings;
  /** Key for the student ID hash (section 5.2), read from a file under secrets_dir. */
  studentIdKey: Uint8Array;
  enrollmentLimiter: EnrollmentLimiter;
  hooks: { userDisabled: Array<(userId: number) => void> };
  turns: TurnEngine;
  engine: EngineClient;
  upstreamSlot: UpstreamSlot;
  /** Installed by the running service and the test harness, never by the setup command (installSharing). */
  sharing?: Sharing;
  /** Installed beside sharing (installTelemetry). */
  telemetry?: Telemetry;
  /** Installed by the running service (installBackups). */
  backups?: Backups;
  /** When the watchdog last asked for the detailed health check, kept in memory only. */
  watchdogRanAt?: number;
}

/** For Phase 2 routes, which exist only where sharing is installed. */
export function sharingOf(ctx: ServiceContext): Sharing {
  if (!ctx.sharing) throw new Error("sharing is not installed");
  return ctx.sharing;
}

/** For Phase 4 routes, which exist only where telemetry is installed. */
export function telemetryOf(ctx: ServiceContext): Telemetry {
  if (!ctx.telemetry) throw new Error("telemetry is not installed");
  return ctx.telemetry;
}
