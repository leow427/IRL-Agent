import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { version } from "../package.json" with { type: "json" };
import { parseArgs } from "node:util";
import { spawnRun, type Run } from "@irl/shared";
import { startBookingSiteLink } from "./booking-site/link";
import { systemClock, type Clock } from "./clock";
import { loadConfig } from "./config";
import type { ServiceContext } from "./context";
import { openExistingDb } from "./db/existing";
import type { OpenDbTestOptions } from "./db/sqlite";
import { createEngineClient, createUpstreamSlot } from "./gateway/upstream";
import { createApp } from "./http/app";
import { errorResponse } from "./http/errors";
import { createEnrollmentLimiter } from "./identity/enrollment";
import { createLogger, type Logger } from "./log";
import { installAlerts, type ReadDisk } from "./ops/alerts";
import { installBackups } from "./ops/backup";
import { startOutside } from "./ops/outside";
import { createHealthDetail } from "./ops/health-detail";
import { scheduleRetention } from "./records/retention";
import { installSharing } from "./scheduler/index";
import { createEngineProbe, createEngineWake, type Probe } from "./scheduler/model-monitor";
import { installTurns } from "./scheduler/turns";
import { BOOKING_SITE_KEY_FILE, readBookingSiteKey, readEngineApiKey, readStudentIdKey, STUDENT_ID_KEY_FILE } from "./secrets";
import { createSettings } from "./settings";
import { createEngineStatusReader, type EngineStatusReader } from "./telemetry/engine-status";
import { installTelemetry } from "./telemetry/index";

/** The database file inside `data_dir`. */
export const DB_FILE = "irl.db";

export async function startService(
  configPath: string,
  opts?: { clock?: Clock; probe?: Probe; db?: OpenDbTestOptions; readStatus?: EngineStatusReader; run?: Run; readDisk?: ReadDisk },
): Promise<{ hostname: string; port: number; healthPort: number; stop(): void }> {
  const clock = opts?.clock ?? systemClock;
  const config = loadConfig(configPath);
  // Before the database opens, so a missing key (setup init not run) leaves nothing open.
  const studentIdKey = readStudentIdKey(join(config.secrets_dir, STUDENT_ID_KEY_FILE));
  const engineApiKey = readEngineApiKey(config.engine.api_key_file);
  const bookingSite = config.booking_site_url === undefined ? null : { url: config.booking_site_url, key: readBookingSiteKey(join(config.secrets_dir, BOOKING_SITE_KEY_FILE)) };
  const db = openExistingDb(join(config.data_dir, DB_FILE), opts?.db);
  const log = createLogger((line) => console.log(line), clock);
  const settings = createSettings(db, clock);
  const ctx: ServiceContext = installTurns({
    config,
    db,
    clock,
    log,
    settings,
    studentIdKey,
    enrollmentLimiter: createEnrollmentLimiter(),
    hooks: { userDisabled: [] },
    engine: createEngineClient({ baseUrl: config.engine.base_url, apiKey: engineApiKey }),
    upstreamSlot: createUpstreamSlot(() => settings.get("machine.capacity")),
  });
  const sharing = installSharing(ctx, {
    probe: opts?.probe ?? createEngineProbe({ baseUrl: config.engine.base_url, apiKey: engineApiKey, model: config.engine.upstream_model }),
    // A test that injects its own probe gets no wake, so it never reaches a real engine.
    wake: opts?.probe ? undefined : createEngineWake({ baseUrl: config.engine.base_url, apiKey: engineApiKey, model: config.engine.upstream_model }),
    background: true,
  });
  const telemetry = installTelemetry(ctx, {
    read:
      opts?.readStatus ??
      // Likewise: an injected probe without a status reader gets one that always fails.
      (opts?.probe ? () => Promise.reject(new Error("no engine in this test")) : createEngineStatusReader({ baseUrl: config.engine.base_url, apiKey: engineApiKey })),
    background: true,
  });
  // Likewise: with an injected probe, no program of this machine runs and its disk is not read.
  const run = opts?.run ?? (opts?.probe ? async () => ({ status: 127, stdout: "", stderr: "" }) : spawnRun);
  const backups = installBackups(ctx, { run });
  const outside = config.notify_url === undefined ? null : startOutside(ctx, { url: config.notify_url });
  const alerts = installAlerts(ctx, {
    run,
    outside: outside?.send,
    readDisk: opts?.readDisk ?? (opts?.probe ? async () => ({ bavail: 1, blocks: 1 }) : statfs),
    windows: process.platform === "win32",
  });
  let server: Bun.Server<undefined> | undefined;
  let health: Bun.Server<undefined>;
  try {
    server = Bun.serve({
      hostname: config.listen.host,
      port: config.listen.port,
      fetch: createApp(ctx).fetch,
      // 0 disables Bun's ~10 s idle close, which would cut a stream while the engine reads a long prompt.
      idleTimeout: 0,
      // Never Bun's development error page, which shows the thrown value.
      development: false,
      error: () => errorResponse("internal_error", "Internal error."),
    });
    // Its own port, which the reverse proxy never forwards, and always loopback, whatever listen.host says (PA-306).
    health = Bun.serve({
      hostname: "127.0.0.1",
      port: config.listen.health_port,
      fetch: createHealthDetail(ctx),
      development: false,
    });
  } catch (e) {
    // A port in use: leave nothing open.
    server?.stop(true);
    db.close();
    throw e;
  }
  // After Bun.serve, which can throw, and before the first request, which waits for this synchronous code to finish.
  sharing.start();
  telemetry.start();
  log.info("service.started", { host: server.hostname ?? config.listen.host, port: server.port ?? 0, health_port: health.port ?? 0, version });
  const stopRetention = scheduleRetention(ctx);
  backups.start();
  alerts.start();
  const bookingSiteLink = bookingSite && startBookingSiteLink(ctx, bookingSite);
  // A second stop would write the final heartbeat to a closed database.
  let stopped = false;
  return {
    hostname: server.hostname ?? config.listen.host,
    port: server.port ?? 0,
    healthPort: health.port ?? 0,
    stop() {
      if (stopped) return;
      stopped = true;
      stopRetention();
      bookingSiteLink?.stop();
      alerts.stop();
      outside?.stop();
      backups.stop();
      telemetry.stop();
      sharing.stop({ graceful: true });
      server.stop(true);
      health.stop(true);
      db.close();
    },
  };
}

/** The value of `--config`, or undefined when it is missing or the arguments are otherwise invalid. */
export function configPathFromArgs(args: string[]): string | undefined {
  try {
    return parseArgs({ args, strict: true, allowPositionals: false, options: { config: { type: "string" } } }).values.config;
  } catch {
    return undefined;
  }
}

/** PA-304: the first signal stops the service once and exits 0. Ctrl+C from WinSW arrives as SIGINT. */
export function installSignalHandlers(
  proc: { on(signal: string, fn: () => void): unknown },
  stop: () => void,
  exit: (code: number) => void,
  log: Logger,
): void {
  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"])
    proc.on(signal, () => {
      if (stopping) return;
      stopping = true;
      log.info("service.stopping", { signal });
      stop();
      log.info("service.stopped");
      exit(0);
    });
}

if (import.meta.main) {
  const configPath = configPathFromArgs(process.argv.slice(2));
  if (!configPath) {
    console.error("usage: bun run start -- --config <path>");
    process.exit(2);
  }
  const log = createLogger((line) => console.log(line), systemClock);
  try {
    const { stop } = await startService(configPath);
    installSignalHandlers(process, stop, process.exit, log);
  } catch (e) {
    // In the log that people read. Rethrown, so that the exit status and the stack trace on stderr stay.
    log.error("service.start_failed", { message: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
