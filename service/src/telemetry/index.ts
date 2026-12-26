import type { TimerId } from "../clock";
import type { ServiceContext } from "../context";
import { EngineStatusError, type EngineReading, type EngineStatusReader } from "./engine-status";
import { HOUR_MS, insertSample, rollUpHours } from "./samples";

// PA-201
export const HARDWARE_SAMPLE_INTERVAL_MS = 15_000;
export const HARDWARE_READ_TIMEOUT_MS = 3_000;

export interface Telemetry {
  /** Reads at once and then every interval, when installed with `background`. */
  start(): void;
  stop(): void;
  /** One read and its row. While a read is in flight, that read. */
  sampleOnce(): Promise<void>;
  /** The last good reading, kept in memory only. */
  latest(): { at: number; reading: EngineReading } | null;
  /** The engine version of the newest reading that named one, and that reading's time, kept in memory only (O-8). */
  engineVersion(): { at: number; version: string } | null;
  /** When the first failed read of the current failing stretch started, or null. */
  failingSince(): number | null;
  /** When the service started. */
  startedAt: number;
}

/** Installs the hardware sampler on ctx (section 8.1). Tests leave `background` off and call sampleOnce. */
export function installTelemetry(ctx: ServiceContext, opts: { read: EngineStatusReader; background: boolean }): Telemetry {
  const { clock, db, log } = ctx;
  let latest: { at: number; reading: EngineReading } | null = null;
  let engineVersion: { at: number; version: string } | null = null;
  let failingSince: number | null = null;
  let lastHour: number | null = null;
  let timer: TimerId | null = null;
  // stop() clears it, so a read that settles afterwards changes nothing.
  let current: AbortController | null = null;
  let inflight: Promise<void> | null = null;

  const sample = async () => {
    const startedAt = clock.now();
    const controller = new AbortController();
    current = controller;
    const timeout = clock.setTimeout(() => controller.abort(), HARDWARE_READ_TIMEOUT_MS);
    // The race ends a read that ignores its signal.
    const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    let reading: EngineReading;
    try {
      reading = await Promise.race([opts.read(controller.signal), aborted]);
    } catch (e) {
      if (current !== controller || failingSince !== null) return;
      failingSince = startedAt;
      log.warn("telemetry.read_failed", { reason: controller.signal.aborted ? "timeout" : e instanceof EngineStatusError ? e.reason : "network" });
      return;
    } finally {
      clock.clearTimeout(timeout);
    }
    if (current !== controller) return;
    const at = clock.now();
    latest = { at, reading };
    if (reading.engineVersion !== null) engineVersion = { at, version: reading.engineVersion };
    if (failingSince !== null) {
      log.info("telemetry.read_recovered", { seconds: Math.round((at - failingSince) / 1000) });
      failingSince = null;
    }
    insertSample(db, at, reading);
    // The first sample after a start counts as another hour, so a restart leaves no complete hour behind. So does an earlier
    // hour, after the clock was set back.
    const hour = Math.floor(at / HOUR_MS);
    if (hour !== lastHour) {
      rollUpHours(db, at);
      lastHour = hour;
    }
  };

  const sampleOnce = () => (inflight ??= sample().finally(() => (inflight = null)));

  const tick = () => {
    // Set before the read, so reads start on the interval however long one takes.
    timer = clock.setTimeout(tick, HARDWARE_SAMPLE_INTERVAL_MS);
    // The name only: a message could quote a row.
    sampleOnce().catch((e) => log.error("telemetry.sample_failed", { error_name: e instanceof Error ? e.name : typeof e }));
  };

  return (ctx.telemetry = {
    start() {
      if (opts.background && timer === null) tick();
    },
    stop() {
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      const read = current;
      current = null;
      read?.abort();
    },
    sampleOnce,
    latest: () => latest,
    engineVersion: () => engineVersion,
    failingSince: () => failingSince,
    startedAt: clock.now(),
  });
}
