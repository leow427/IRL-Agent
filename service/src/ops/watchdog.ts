import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { limited, type Run } from "@irl/shared";
import { z } from "zod";
import { loadConfig, type ServiceConfig } from "../config";
import { createLogger } from "../log";
import { localDay } from "../records/requests";
import { isRealFolder, pruneAdminDir, renameFlushed } from "./admin-files";
import { HealthDetail } from "./health-detail";
import { logFilesToDelete } from "./logs";
import { readRecord } from "./managed-folders";
import { system32, writeEvent } from "./windows";
import { SERVICE_CODES, SERVICE_NAME, type ServiceCodes, serviceCodes } from "./windows-service";

const MINUTE_MS = 60_000;
// PA-309
const BOOT_GRACE_MS = 10 * MINUTE_MS;
const RESTART_GRACE_MS = 10 * MINUTE_MS;
const DOWN_LIMIT_MS = 20 * MINUTE_MS;
const LOADING_LIMIT_MS = 15 * MINUTE_MS;
// Two runs a minute apart. Their starts vary by a few seconds, which must not cost another minute.
const UNREADY_LIMIT_MS = 55_000;
const MAX_RESTARTS = 3;
// PA-414: then one attempt in this time, without end.
const SLOW_RETRY_MS = 2 * 60 * MINUTE_MS;
// PA-415
const SILENT_LIMIT_MS = 5 * MINUTE_MS;
/** A service that has answered this long after its last restart counts as recovered. */
const SERVICE_RECOVERED_MS = 60 * MINUTE_MS;
/** Looks a second or more apart. WinSW gives the service 15 seconds and then ends it. */
const SERVICE_STOP_LOOKS = 40;
// A longer gap between two runs was not observed, such as a sleeping computer, so it counts for nothing.
const MAX_GAP_MS = 150_000;

const HEALTH_TIMEOUT_MS = 5_000;
/** Longer than the health check's: a busy service is not a hung one. */
const ANSWER_TIMEOUT_MS = 15_000;
const HEALTH_MAX_BYTES = 4096;
const PORT_WAIT_SECONDS = 30;
// Longer than one cycle of the service's own probe, so the second look sees a new one.
const SECOND_LOOK_MS = 10_000;

const count = z.number().nonnegative();
const EngineState = z.strictObject({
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
export type EngineState = z.infer<typeof EngineState>;

/** Times here are Windows' uptime, which setting the clock does not change. */
const ServiceWatch = z.strictObject({
  /** Whether it ever answered this watchdog. If not, the fault may be the watchdog's own, such as a blocked connection. */
  answered: z.boolean(),
  /** The process that listened without answering at the last run, and for how long it has been seen to. */
  pid: count.nullable(),
  silent_ms: count,
  restarted_at: count.nullable(),
  restarts: count,
  gave_up: z.boolean(),
  /** Whether a restart has stopped the service and not yet started it, and whether that failure was reported. */
  start_due: z.enum(["no", "yes", "reported"]),
});
export type ServiceWatch = z.infer<typeof ServiceWatch>;

const WatchdogState = EngineState.extend({
  /** Windows' uptime at the last run. A smaller one now means that Windows has restarted since. */
  uptime_ms: count.nullable(),
  service: ServiceWatch,
});
type WatchdogState = z.infer<typeof WatchdogState>;

export const FRESH_STATE: EngineState = {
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
export const FRESH_SERVICE: ServiceWatch = { answered: false, pid: null, silent_ms: 0, restarted_at: null, restarts: 0, gave_up: false, start_due: "no" };

const isDown = (seen: EngineState["seen"]) => seen === "loading" || seen === "unloaded" || seen === "unreachable";

type Action = "none" | "restart" | "give_up";

/** The Design section's table, first match wins. `health` is null when the service gave no valid answer. */
export function decide(s: EngineState, health: HealthDetail | null, now: number, uptimeMs: number): { action: Action; state: EngineState } {
  const none = (state: EngineState) => ({ action: "none" as const, state });
  if (!health) return none({ ...s, seen: "no_answer", counted_at: null });
  // The service has just started. `model` already says available, so only the engine's own state is used.
  if (health.engine === null) return none({ ...s, seen: "starting", counted_at: null });
  const reset = { ...FRESH_STATE, restarted_at: s.restarted_at, cleanup_failed: s.cleanup_failed };
  if (health.engine === "loaded") return none({ ...reset, seen: "loaded" });
  if (health.maintenance) return none({ ...reset, seen: "maintenance" });

  const seen = health.engine;
  const sinceRestart = s.restarted_at === null ? Infinity : now - s.restarted_at;
  if (uptimeMs < BOOT_GRACE_MS || (sinceRestart >= 0 && sinceRestart < (s.gave_up ? SLOW_RETRY_MS : RESTART_GRACE_MS)))
    return none({ ...s, seen, counted_at: null, down_ms: 0, loading_ms: 0, unready_ms: 0 });

  const gap = s.counted_at === null ? 0 : now - s.counted_at;
  const elapsed = gap > 0 && gap <= MAX_GAP_MS ? gap : 0;
  const loading = seen === "loading";
  // The minute in which a load began or ended belongs to neither.
  const same = (s.seen === "loading") === loading ? elapsed : 0;
  const state: EngineState = {
    ...s,
    seen,
    counted_at: now,
    down_ms: s.down_ms + elapsed,
    loading_ms: loading ? s.loading_ms + same : 0,
    unready_ms: loading ? 0 : s.unready_ms + same,
  };
  if (state.down_ms < DOWN_LIMIT_MS && state.loading_ms < LOADING_LIMIT_MS && state.unready_ms < UNREADY_LIMIT_MS) return none(state);
  if (!s.gave_up && s.restarts >= MAX_RESTARTS) return { action: "give_up", state: { ...state, gave_up: true } };
  return { action: "restart", state: { ...reset, seen, restarted_at: now, restarts: s.restarts + 1, gave_up: s.gave_up } };
}

/** What a run found of the service: an answer, the process that listens without answering, or null when none listens. */
export type ServiceLook = "answers" | number | null;

/**
 * PA-415. Only a process that listens can be hung: the service listens last, so one that still migrates its database,
 * refuses to start or is stopped has no listener. `lastUptimeMs` is that of the run before.
 */
export function decideService(s: ServiceWatch, look: ServiceLook, uptimeMs: number, lastUptimeMs: number | null): { action: Action; state: ServiceWatch } {
  const none = (state: ServiceWatch) => ({ action: "none" as const, state });
  const sinceRestart = s.restarted_at === null ? Infinity : uptimeMs - s.restarted_at;
  if (look === "answers") return none(sinceRestart >= SERVICE_RECOVERED_MS ? { ...FRESH_SERVICE, answered: true } : { ...s, answered: true, pid: null, silent_ms: 0 });
  if (look === null || !s.answered || uptimeMs < BOOT_GRACE_MS) return none({ ...s, pid: null, silent_ms: 0 });
  const gap = lastUptimeMs === null ? 0 : uptimeMs - lastUptimeMs;
  // Another process, or time that no run observed, starts the count again.
  const state = { ...s, pid: look, silent_ms: look === s.pid && gap > 0 && gap <= MAX_GAP_MS ? s.silent_ms + gap : 0 };
  if (state.silent_ms < SILENT_LIMIT_MS || (s.gave_up && sinceRestart < SLOW_RETRY_MS)) return none(state);
  if (!s.gave_up && s.restarts >= MAX_RESTARTS) return { action: "give_up", state: { ...state, gave_up: true } };
  return { action: "restart", state: { ...state, pid: null, silent_ms: 0, restarted_at: uptimeMs, restarts: s.restarts + 1 } };
}

/** The service's answer, or null when it is missing, late, redirected, too long or malformed. */
export async function readHealth(port: number, timeoutMs = HEALTH_TIMEOUT_MS, headers: Record<string, string> = {}): Promise<HealthDetail | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health/detail`, { headers, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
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

/** Whether anything at all comes back, an error included. */
export async function answers(url: string, timeoutMs = ANSWER_TIMEOUT_MS): Promise<boolean> {
  try {
    await (await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) })).body?.cancel();
    return true;
  } catch {
    return false;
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

/** Looks at a service that gave no health answer. Both of its listeners are asked, and one answer from either is enough. */
async function lookAtService(deps: WatchdogDeps, { listen }: ServiceConfig): Promise<ServiceLook> {
  const replies = await Promise.all([`http://127.0.0.1:${listen.health_port}/`, `http://${listen.host}:${listen.port}/healthz`].map((url) => deps.answers(url)));
  if (replies.includes(true)) return "answers";
  const r = await deps.run(system32("netstat.exe"), ["-ano", "-p", "TCP"]);
  const pids = r.status === 0 ? listenersOn(r.stdout, listen.health_port) : [];
  return pids.length === 1 ? pids[0]! : null;
}

/** Why Windows could not start Basalt's task, or null. Read from the exit status and the XML, which are not translated. */
export async function engineTaskProblem(run: Run, task: string): Promise<string | null> {
  const r = await limited(run)(system32("schtasks.exe"), ["/Query", "/TN", task, "/XML"]);
  if (r.status !== 0) return "Windows does not find the scheduled task that watchdog.engine_task_name names.";
  const settings = /<Settings>.*<\/Settings>/s.exec(r.stdout.replaceAll("\0", ""))?.[0] ?? "";
  return /<(Enabled|AllowStartOnDemand)>\s*false/.test(settings) ? "The scheduled task that watchdog.engine_task_name names is disabled or cannot be started on demand." : null;
}

const RESTART_FAILURES = {
  task_unusable: "Its scheduled task is missing, disabled or cannot be started on demand, so Basalt was not stopped. Check watchdog.engine_task_name in the configuration.",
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
  if (await engineTaskProblem(run, engine.task)) return "task_unusable";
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

const SERVICE_FAILURES = {
  not_stopped: "It did not stop in time. The watchdog starts it once it has stopped.",
  not_started: "Windows did not start it. The watchdog tries again every minute.",
};

const isAutomatic = (c: ServiceCodes | null) => c?.start === SERVICE_CODES.automatic;

/** Starts the stopped service. A second watchdog or Windows itself may have been faster. */
async function startService(run: Run): Promise<keyof typeof SERVICE_FAILURES | null> {
  if ((await run(system32("sc.exe"), ["start", SERVICE_NAME])).status === 0) return null;
  const now = await serviceCodes(run);
  return now?.status === SERVICE_CODES.running || now?.status === SERVICE_CODES.startPending ? null : "not_started";
}

/** Returns why it failed, "taken_over" when a person or install-release disabled the service meanwhile, or null. */
export async function restartService(run: Run, sleep: (ms: number) => Promise<unknown>): Promise<keyof typeof SERVICE_FAILURES | "taken_over" | null> {
  await run(system32("sc.exe"), ["stop", SERVICE_NAME]);
  for (let i = 0; i < SERVICE_STOP_LOOKS; i++) {
    const now = await serviceCodes(run);
    if (now && !isAutomatic(now)) return "taken_over";
    if (now?.status === SERVICE_CODES.stopped) return startService(run);
    await sleep(1000);
  }
  return "not_stopped";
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

/** Whether install-release saw a release come up with this configuration. */
function cameUp(configPath: string): boolean {
  try {
    return (readRecord(configPath)?.release ?? null) !== null;
  } catch {
    return false;
  }
}

function readState(file: string, configPath: string): WatchdogState {
  try {
    return WatchdogState.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    // A damaged file must not switch the hang watch off while the service hangs. A missing one is that of a first run.
    return { ...FRESH_STATE, uptime_ms: null, service: { ...FRESH_SERVICE, answered: existsSync(file) && cameUp(configPath) } };
  }
}

/** Decision 6: a restart of Windows starts everything afresh. What the log last said and whether the service ever answered stay. */
function sinceBoot(s: WatchdogState, uptimeMs: number): WatchdogState {
  if (s.uptime_ms === null || uptimeMs >= s.uptime_ms) return s;
  return { ...FRESH_STATE, seen: s.seen, cleanup_failed: s.cleanup_failed, uptime_ms: null, service: { ...FRESH_SERVICE, answered: s.service.answered } };
}

/** Replaces the file in one step, so a run that is cut short leaves the old one. */
function writeState(file: string, state: WatchdogState): void {
  const temporary = `${file}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, JSON.stringify(state), { flag: "wx" });
  renameFlushed(temporary, file);
}

export type WatchdogDeps = {
  run: Run;
  now: () => number;
  uptimeMs: () => number;
  sleep: (ms: number) => Promise<unknown>;
  readHealth: (port: number) => Promise<HealthDetail | null>;
  answers: (url: string) => Promise<boolean>;
  error: (message: string) => void;
};

/** One run. Returns the exit code: 2, with nothing written, when the configuration is refused. */
export async function runWatchdog(configPath: string, given: WatchdogDeps): Promise<0 | 2> {
  const deps = { ...given, run: limited(given.run) };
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
  const before = sinceBoot(readState(stateFile, configPath), deps.uptimeMs());

  // First, so that a full disk gets its space back before the state is written.
  const pruned = pruneAdminDir(config.admin_dir, deps.now(), (names) => logFilesToDelete(names, today).filter((n) => n.startsWith("watchdog.")));
  if (pruned.deleted) log.info("watchdog.pruned", { count: pruned.deleted });
  const cleanup_failed = pruned.error !== undefined;
  // The name only: a message holds the path.
  if (cleanup_failed && !before.cleanup_failed) log.error("watchdog.prune_failed", { error_name: pruned.error instanceof Error ? pruned.error.name : typeof pruned.error });

  let { start_due } = before.service;
  const reportService = async (failure: keyof typeof SERVICE_FAILURES, reason: string) => {
    log.error("watchdog.service_restart_failed", { reason: failure });
    await event(304, "ERROR", `The watchdog could not restart the control service. ${reason}`);
  };
  const reportRestarted = () => event(303, "WARNING", "The watchdog restarted the control service because it did not answer for 5 minutes.");
  if (start_due !== "no") {
    // An earlier run was cut short, or its start failed. A stopped service would otherwise stay stopped.
    const now = await serviceCodes(deps.run);
    if (now && (!isAutomatic(now) || now.status === SERVICE_CODES.running || now.status === SERVICE_CODES.startPending)) start_due = "no";
    else if (now?.status === SERVICE_CODES.stopped) {
      const failure = await startService(deps.run);
      if (failure === null) {
        log.info("watchdog.service_started");
        start_due = "no";
        if (!before.service.gave_up) await reportRestarted();
      } else if (start_due === "yes") {
        await reportService(failure, SERVICE_FAILURES[failure]);
        start_due = "reported";
      }
    }
  }

  const look = async () => {
    const health = await deps.readHealth(config.listen.health_port);
    const service = health ? "answers" : await lookAtService(deps, config);
    const uptime_ms = deps.uptimeMs();
    const engineNow = decide({ ...before, cleanup_failed }, health, deps.now(), uptime_ms);
    const serviceNow = decideService({ ...before.service, start_due }, service, uptime_ms, before.uptime_ms);
    return { engine: engineNow.action, service: serviceNow.action, state: { ...engineNow.state, uptime_ms, service: serviceNow.state } };
  };
  // A state that cannot be written stops the run here, before the service hears of it, so that the System screen warns.
  writeState(stateFile, { ...before, service: { ...before.service, start_due } });
  let found = await look();
  if (found.engine !== "none" || found.service !== "none") {
    // `engine` is a single probe, and a healthy engine can be slow to answer one. A busy service can be slow too.
    await deps.sleep(SECOND_LOOK_MS);
    found = await look();
  }
  const { state } = found;
  let serviceAction = found.service;
  if (serviceAction !== "none") {
    const now = await serviceCodes(deps.run);
    if (now?.status !== SERVICE_CODES.running || !isAutomatic(now)) {
      // Somebody else is at work on it. The count stays, so the next run asks again.
      if (before.service.silent_ms < SILENT_LIMIT_MS) log.warn("watchdog.service_left_alone", { status: now?.status ?? null, start_type: now?.start ?? null });
      serviceAction = "none";
      state.service = { ...before.service, start_due, silent_ms: SILENT_LIMIT_MS };
    } else if (serviceAction === "restart") state.service.start_due = "yes";
  }
  // Before the restart: a run that is cut short must not restart Basalt again a minute later.
  writeState(stateFile, state);
  // Once it has given up, a load that starts and fails again and again would fill the log.
  if (state.seen !== before.seen && !(before.gave_up && isDown(before.seen) && isDown(state.seen))) log.info("watchdog.state", { state: state.seen });

  if (serviceAction === "give_up") {
    log.error("watchdog.service_gave_up", { restarts: state.service.restarts });
    await event(305, "ERROR", `The control service stopped answering again after ${MAX_RESTARTS} restarts. The watchdog now restarts it at most once every 2 hours.`);
  } else if (serviceAction === "restart") {
    const { restarts, gave_up } = state.service;
    log.warn("watchdog.service_restarting", { restart: restarts });
    const failure = await restartService(deps.run, deps.sleep);
    state.service.start_due = failure === null || failure === "taken_over" ? "no" : "reported";
    writeState(stateFile, state);
    if (failure === null) {
      log.info("watchdog.service_restarted", { restart: restarts });
      if (!gave_up) await reportRestarted();
    } else if (failure === "taken_over") log.warn("watchdog.service_left_alone", { reason: failure });
    else await reportService(failure, SERVICE_FAILURES[failure]);
  }

  if (found.engine === "give_up") {
    log.error("watchdog.gave_up", { restarts: state.restarts });
    await event(301, "ERROR", `Basalt did not load after ${MAX_RESTARTS} restarts. The watchdog now tries again once every 2 hours, until the model has loaded.`);
  } else if (found.engine === "restart") {
    log.warn("watchdog.restarting", { restart: state.restarts });
    const reason = await restartEngine(deps.run, engine, deps.sleep);
    // Event 301 has announced the attempts after giving up, so only the log names each one.
    if (reason === null) {
      log.info("watchdog.restarted", { restart: state.restarts });
      if (!state.gave_up) await event(300, "WARNING", "The watchdog restarted Basalt because the model was not available.");
    } else {
      log.error("watchdog.restart_failed", { restart: state.restarts, reason });
      if (!state.gave_up) await event(302, "ERROR", `The watchdog could not restart Basalt. ${RESTART_FAILURES[reason]}`);
    }
  }
  return 0;
}
