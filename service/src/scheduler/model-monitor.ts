import type { Clock, TimerId } from "../clock";
import type { Logger } from "../log";
import type { PauseLedger } from "./pause";

// PA-23
export const MODEL_PROBE_INTERVAL_MS = 5_000;
export const MODEL_PROBE_TIMEOUT_MS = 3_000;
export const MODEL_DOWN_AFTER_FAILURES = 2;

/** Resolves true when the model can answer. A throw counts as false. */
export type Probe = (signal: AbortSignal) => Promise<boolean>;

export interface ModelMonitor {
  available(): boolean;
  start(): void;
  stop(): void;
  probeOnce(): Promise<void>;
}

/**
 * Probes the engine every interval. MODEL_DOWN_AFTER_FAILURES failures in a row open a model outage from the first of
 * them; one success closes it (S-22).
 */
export function createModelMonitor(deps: {
  clock: Clock;
  ledger: PauseLedger;
  probe: Probe;
  log: Logger;
  onChange: (available: boolean) => void;
}): ModelMonitor {
  const { clock, ledger, probe, log, onChange } = deps;
  let up = true;
  let failures = 0;
  let firstFailureAt = 0;
  let timer: TimerId | null = null;
  // stop() bumps the epoch, so a probe that settles after it changes nothing.
  let epoch = 0;
  let inflight: AbortController | null = null;

  const probeOnce = async () => {
    const startedAt = clock.now();
    const myEpoch = epoch;
    const controller = new AbortController();
    inflight = controller;
    const timeout = clock.setTimeout(() => controller.abort(), MODEL_PROBE_TIMEOUT_MS);
    // The race ends a probe that ignores its signal.
    const aborted = new Promise<boolean>((resolve) => controller.signal.addEventListener("abort", () => resolve(false), { once: true }));
    let ok: boolean;
    try {
      ok = (await Promise.race([probe(controller.signal), aborted])) === true;
    } catch {
      ok = false;
    } finally {
      clock.clearTimeout(timeout);
      if (inflight === controller) inflight = null;
    }
    if (myEpoch !== epoch) return;
    if (ok) {
      failures = 0;
      ledger.close("model", clock.now());
      if (!up) {
        up = true;
        log.info("model.available");
        onChange(true);
      }
      return;
    }
    if (failures++ === 0) firstFailureAt = startedAt;
    if (up && failures >= MODEL_DOWN_AFTER_FAILURES) {
      // Opened first: if the insert throws, up stays true and the next failure retries it.
      ledger.open("model", firstFailureAt);
      up = false;
      log.warn("model.unavailable");
      onChange(false);
    }
  };

  let running = false;
  // The next probe is scheduled when one finishes, so two never overlap.
  const tick = async () => {
    timer = null;
    try {
      await probeOnce();
    } catch (e) {
      log.error("model.monitor_failed", { error_name: e instanceof Error ? e.name : typeof e });
    }
    if (running && timer === null) timer = clock.setTimeout(tick, MODEL_PROBE_INTERVAL_MS);
  };

  return {
    available: () => up,
    start() {
      if (running) return;
      running = true;
      timer = clock.setTimeout(tick, MODEL_PROBE_INTERVAL_MS);
    },
    stop() {
      running = false;
      epoch++;
      inflight?.abort();
      // Failures before a stop must not combine with ones after a restart into an outage spanning the stop.
      failures = 0;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
    },
    probeOnce,
  };
}

/**
 * GET <baseUrl>/v1/models with only the engine key. Up when the reply is 2xx and lists the configured model as loaded,
 * or with no status for engines that report none. Basalt keeps answering while it reloads the engine, listing the model
 * as unloaded or loading, and that counts as down.
 */
export function createEngineProbe(opts: { baseUrl: string; apiKey: string; model: string; fetchImpl?: typeof fetch }): Probe {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return async (signal) => {
    try {
      const res = await fetchImpl(`${opts.baseUrl}/v1/models`, {
        method: "GET",
        headers: { authorization: `Bearer ${opts.apiKey}` },
        // A redirect could carry the key elsewhere.
        redirect: "error",
        signal,
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { data?: unknown } | null;
      if (!Array.isArray(body?.data)) return false;
      return body.data.some(
        (e: { id?: unknown; status?: { value?: unknown } } | null) =>
          e?.id === opts.model && (e.status === undefined || e.status?.value === "loaded"),
      );
    } catch {
      return false;
    }
  };
}
