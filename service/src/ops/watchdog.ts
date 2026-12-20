import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Run } from "@irl/shared";
import { z } from "zod";
import { loadConfig, type ServiceConfig } from "../config";
import { createLogger } from "../log";
import { localDay } from "../records/requests";
import { isRealFolder, pruneAdminDir } from "./admin-files";
import { HealthDetail } from "./health-detail";
import { logFilesToDelete } from "./logs";
import { system32, writeEvent } from "./windows";

const MINUTE_MS = 60_000;
// PA-309
const BOOT_GRACE_MS = 10 * MINUTE_MS;
const RESTART_GRACE_MS = 10 * MINUTE_MS;
const DOWN_LIMIT_MS = 20 * MINUTE_MS;
const LOADING_LIMIT_MS = 15 * MINUTE_MS;
// Two runs a minute apart. Their starts vary by a few seconds, which must not cost another minute.
const UNREADY_LIMIT_MS = 55_000;
const MAX_RESTARTS = 3;
// A longer gap between two runs was not observed, such as a sleeping computer, so it counts for nothing.
const MAX_GAP_MS = 150_000;

const HEALTH_TIMEOUT_MS = 5_000;
const HEALTH_MAX_BYTES = 4096;
const PORT_WAIT_SECONDS = 30;
// Longer than one cycle of the service's own probe, so the second look sees a new one.
const SECOND_LOOK_MS = 10_000;

const count = z.number().nonnegative();
const WatchdogState = z.strictObject({
  /** What the last run saw: the engine's state, or why it had none. */
  seen: z.enum(["no_answer", "starting", "maintenance", "loaded", "loading", "unloaded", "unreachable"]).nullable(),
  /** When the last run counted the engine's state, null when it did not, so a gap is never counted. */
  counted_at: count.nullable(),
  down_ms: count,
  loading_ms: count,
  unready_ms: count,
  restarted_at: count.nullable(),
  restarts: count,
  gave_up: z.boolean(),
  cleanup_failed: z.boolean(),
});
export type WatchdogState = z.infer<typeof WatchdogState>;

export const FRESH_STATE: WatchdogState = {
  seen: null,
  counted_at: null,
  down_ms: 0,
  loading_ms: 0,
  unready_ms: 0,
  restarted_at: null,
  restarts: 0,
  gave_up: false,
  cleanup_failed: false,
};

/** The Design section's table, first match wins. `health` is null when the service gave no valid answer. */
export function decide(s: WatchdogState, health: HealthDetail | null, now: number, uptimeMs: number): { action: "none" | "restart" | "give_up"; state: WatchdogState } {
  const none = (state: WatchdogState) => ({ action: "none" as const, state });
  if (!health) return none({ ...s, seen: "no_answer", counted_at: null });
  // The service has just started. `model` already says available, so only the engine's own state is used.
  if (health.engine === null) return none({ ...s, seen: "starting", counted_at: null });
  const reset = { ...FRESH_STATE, restarted_at: s.restarted_at, cleanup_failed: s.cleanup_failed };
  if (health.engine === "loaded") return none({ ...reset, seen: "loaded" });
  if (health.maintenance) return none({ ...reset, seen: "maintenance" });

  const seen = health.engine;
  const sinceRestart = s.restarted_at === null ? Infinity : now - s.restarted_at;
  if (uptimeMs < BOOT_GRACE_MS || (sinceRestart >= 0 && sinceRestart < RESTART_GRACE_MS))
    return none({ ...s, seen, counted_at: null, down_ms: 0, loading_ms: 0, unready_ms: 0 });
  if (s.gave_up) return none({ ...s, seen, counted_at: null });

  const gap = s.counted_at === null ? 0 : now - s.counted_at;
  const elapsed = gap > 0 && gap <= MAX_GAP_MS ? gap : 0;
  const loading = seen === "loading";
  // The minute in which a load began or ended belongs to neither.
  const same = (s.seen === "loading") === loading ? elapsed : 0;
  const state: WatchdogState = {
    ...s,
    seen,
    counted_at: now,
    down_ms: s.down_ms + elapsed,
    loading_ms: loading ? s.loading_ms + same : 0,
    unready_ms: loading ? 0 : s.unready_ms + same,
  };
  if (state.down_ms < DOWN_LIMIT_MS && state.loading_ms < LOADING_LIMIT_MS && state.unready_ms < UNREADY_LIMIT_MS) return none(state);
  if (s.restarts >= MAX_RESTARTS) return { action: "give_up", state: { ...state, gave_up: true } };
  return { action: "restart", state: { ...reset, seen, restarted_at: now, restarts: s.restarts + 1 } };
}

/** The service's answer, or null when it is missing, late, redirected, too long or malformed. */
export async function readHealth(port: number, timeoutMs = HEALTH_TIMEOUT_MS): Promise<HealthDetail | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health/detail`, { redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200 || !res.body) return null;
    const decoder = new TextDecoder();
    let text = "";
    // Read in parts, so that a service that is not itself cannot fill the memory of a SYSTEM process.
    for await (const part of res.body) {
      text += decoder.decode(part, { stream: true });
      if (text.length > HEALTH_MAX_BYTES) return null;
    }
    return HealthDetail.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The processes that listen on an IPv4 port, from `netstat -ano -p TCP`. Windows translates the state, so it is not read. */
export function listenersOn(netstat: string, port: number): number[] {
  const pids = new Set<number>();
  for (const line of netstat.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    const pid = parts.at(-1) ?? "";
    if (parts[0] !== "TCP" || (parts[1] !== `127.0.0.1:${port}` && parts[1] !== `0.0.0.0:${port}`) || parts[2] !== "0.0.0.0:0" || !/^\d+$/.test(pid)) continue;
    pids.add(Number(pid));
  }
  return [...pids];
}

const RESTART_FAILURES = {
  netstat_failed: "The list of listening processes could not be read, so Basalt was not started.",
  port_held: "Its port was still in use after 30 seconds, so Basalt was not started.",
  task_not_started: "Its scheduled task did not start.",
};

type Engine = { task: string; image: string; port: number };

/** PA-310: the Phase 1 runbook's full restart. Returns why it failed, or null. A command that finds nothing to stop does not fail it. */
export async function restartEngine(run: Run, engine: Engine, sleep: (ms: number) => Promise<unknown>): Promise<keyof typeof RESTART_FAILURES | null> {
  const listeners = async () => {
    const r = await run(system32("netstat.exe"), ["-ano", "-p", "TCP"]);
    return r.status === 0 ? listenersOn(r.stdout, engine.port) : null;
  };
  await run(system32("schtasks.exe"), ["/End", "/TN", engine.task]);
  await run(system32("taskkill.exe"), ["/F", "/T", "/IM", engine.image]);
  let held = await listeners();
  for (const pid of held ?? []) {
    // 0 and 4 are Windows itself, and /T would end their children.
    if (pid > 4) await run(system32("taskkill.exe"), ["/F", "/T", "/PID", String(pid)]);
  }
  if (held?.length !== 0) held = await listeners();
  for (let i = 0; i < PORT_WAIT_SECONDS && held?.length !== 0; i++) {
    await sleep(1000);
    held = await listeners();
  }
  if (held === null) return "netstat_failed";
  if (held.length > 0) return "port_held";
  return (await run(system32("schtasks.exe"), ["/Run", "/TN", engine.task])).status === 0 ? null : "task_not_started";
}

/** The watchdog's own folder in admin_dir, made when it is missing. Throws when a folder on the way is missing or a link. */
export function watchdogFolder(adminDir: string): string {
  const dir = join(adminDir, "watchdog");
  // admin_dir itself is never made here: it would get the permissions of the folder above it.
  if (!isRealFolder(adminDir)) throw new Error("admin_dir must be an existing folder, and neither it nor a folder above it may be a link.");
  try {
    mkdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  if (!isRealFolder(dir)) throw new Error("The watchdog folder in admin_dir must be a folder and not a link.");
  return dir;
}

function readState(file: string): WatchdogState {
  try {
    return WatchdogState.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return FRESH_STATE;
  }
}

/** Replaces the file in one step, so a run that is cut short leaves the old one. */
function writeState(file: string, state: WatchdogState): void {
  const temporary = `${file}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, JSON.stringify(state), { flag: "wx" });
  renameSync(temporary, file);
}

export type WatchdogDeps = {
  run: Run;
  now: () => number;
  uptimeMs: () => number;
  sleep: (ms: number) => Promise<unknown>;
  readHealth: (port: number) => Promise<HealthDetail | null>;
  error: (message: string) => void;
};

/** One run. Returns the exit code: 2, with nothing written, when the configuration is refused. */
export async function runWatchdog(configPath: string, deps: WatchdogDeps): Promise<0 | 2> {
  let config: ServiceConfig;
  let engine: Engine;
  let dir: string;
  try {
    // Before the file is read: a link could lead to a folder that the service account can write.
    if (!isRealFolder(dirname(resolve(configPath)))) throw new Error("The configuration must lie in an existing folder, and no folder above it may be a link.");
    config = loadConfig(configPath);
    if (!config.admin_dir || !config.watchdog) throw new Error("The configuration needs admin_dir and the watchdog section.");
    const url = new URL(config.engine.base_url);
    engine = { task: config.watchdog.engine_task_name, image: config.watchdog.engine_image, port: Number(url.port || (url.protocol === "https:" ? 443 : 80)) };
    dir = watchdogFolder(config.admin_dir);
  } catch (e) {
    deps.error(`The watchdog refused its configuration. ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const today = localDay(deps.now(), config.lab_time_zone);
  const logFile = join(dir, `watchdog.${today.replaceAll("-", "")}.log`);
  const writeLine = (line: string) => {
    try {
      appendFileSync(logFile, `${line}\n`);
    } catch {
      // A full disk or a locked file must not stop a restart.
    }
  };
  const log = createLogger(writeLine, { now: deps.now });
  const event = async (id: number, type: "WARNING" | "ERROR", text: string) => {
    if (!(await writeEvent(deps.run, { id, type, text }))) log.warn("watchdog.event_failed", { id });
  };
  const stateFile = join(dir, "state.json");
  const before = readState(stateFile);

  // First, so that a full disk gets its space back before the state is written.
  const pruned = pruneAdminDir(config.admin_dir, deps.now(), (names) => logFilesToDelete(names, today).filter((n) => n.startsWith("watchdog.")));
  if (pruned.deleted) log.info("watchdog.pruned", { count: pruned.deleted });
  const cleanup_failed = pruned.error !== undefined;
  // The name only: a message holds the path.
  if (cleanup_failed && !before.cleanup_failed) log.error("watchdog.prune_failed", { error_name: pruned.error instanceof Error ? pruned.error.name : typeof pruned.error });

  const look = async () => decide({ ...before, cleanup_failed }, await deps.readHealth(config.listen.health_port), deps.now(), deps.uptimeMs());
  let decision = await look();
  if (decision.action !== "none") {
    // `engine` is a single probe, and a healthy engine can be slow to answer one.
    await deps.sleep(SECOND_LOOK_MS);
    decision = await look();
  }
  const { action, state } = decision;
  // Before the restart: a run that is cut short must not restart Basalt again a minute later.
  writeState(stateFile, state);
  if (state.seen !== before.seen) log.info("watchdog.state", { state: state.seen });

  if (action === "give_up") {
    log.error("watchdog.gave_up", { restarts: state.restarts });
    await event(301, "ERROR", `Basalt did not load after ${MAX_RESTARTS} restarts. The watchdog will not restart it again until the model has loaded or maintenance has started.`);
  } else if (action === "restart") {
    log.warn("watchdog.restarting", { restart: state.restarts });
    const reason = await restartEngine(deps.run, engine, deps.sleep);
    if (reason === null) {
      log.info("watchdog.restarted", { restart: state.restarts });
      await event(300, "WARNING", "The watchdog restarted Basalt because the model was not available.");
    } else {
      log.error("watchdog.restart_failed", { restart: state.restarts, reason });
      await event(302, "ERROR", `The watchdog could not restart Basalt. ${RESTART_FAILURES[reason]}`);
    }
  }
  return 0;
}
