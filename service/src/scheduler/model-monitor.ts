import type { Clock, TimerId } from "../clock";
import type { Logger } from "../log";
import type { PauseLedger } from "./pause";

// PA-23
export const MODEL_PROBE_INTERVAL_MS = 5_000;
export const MODEL_PROBE_TIMEOUT_MS = 3_000;
export const MODEL_DOWN_AFTER_FAILURES = 2;
// F-1: Basalt reloads a stopped engine only when a request arrives. A reload took about 220 s with Qwen3.8-Flash-Next. Muse Glimmer 1.5 loads in about 34 s.
export const MODEL_WAKE_MIN_INTERVAL_MS = 30_000;
export const MODEL_WAKE_TIMEOUT_MS = 600_000;

/** What Basalt's model list says about the model. Only `loaded` can answer. `unreachable` is no usable list at all. */
export const ENGINE_STATES = ["loaded", "loading", "unloaded", "unreachable"] as const;
export type EngineState = (typeof ENGINE_STATES)[number];

/** A throw counts as unreachable. */
export type Probe = (signal: AbortSignal) => Promise<EngineState>;
/** Sends the engine a request that makes it load the model. Settles when the engine answers. */
export type Wake = (signal: AbortSignal) => Promise<void>;

export interface ModelMonitor {
  available(): boolean;
  /** What the last probe found, null before the first. Unlike available(), it changes with a single probe. */
  engine(): EngineState | null;
  start(): void;
  stop(): void;
  probeOnce(): Promise<void>;
}

/**
 * Probes the engine every interval. MODEL_DOWN_AFTER_FAILURES failures in a row open a model outage from the first of
 * them; one success closes it (S-22). While the model is down, and canWake allows it, it keeps one wake request in
 * flight, at most one per MODEL_WAKE_MIN_INTERVAL_MS (F-1).
 */
export function createModelMonitor(deps: {
  clock: Clock;
  ledger: PauseLedger;
  probe: Probe;
  log: Logger;
  onChange: (available: boolean) => void;
  wake?: Wake;
  canWake?: () => boolean;
}): ModelMonitor {
  const { clock, ledger, probe, log, onChange } = deps;
  let up = true;
  let engine: EngineState | null = null;
  let failures = 0;
  let firstFailureAt = 0;
  let timer: TimerId | null = null;
  // stop() bumps the epoch, so a probe that settles after it changes nothing.
  let epoch = 0;
  let inflight: AbortController | null = null;
  let waking: AbortController | null = null;
  let lastWakeAt = -Infinity;

  const maybeWake = () => {
    const wake = deps.wake;
    const sinceWake = clock.now() - lastWakeAt;
    // Negative after the clock was set back: the last wake's time then says nothing, and waiting for it could take hours.
    if (up || !wake || waking || (sinceWake >= 0 && sinceWake < MODEL_WAKE_MIN_INTERVAL_MS)) return;
    if (deps.canWake && !deps.canWake()) return;
    lastWakeAt = clock.now();
    const controller = new AbortController();
    waking = controller;
    const timeout = clock.setTimeout(() => controller.abort(), MODEL_WAKE_TIMEOUT_MS);
    const done = () => {
      clock.clearTimeout(timeout);
      if (waking === controller) waking = null;
    };
    // An abort frees the slot even if the wake ignores its signal.
    controller.signal.addEventListener("abort", done, { once: true });
    log.info("model.wake_sent");
    // The result does not matter: the probe decides when the model is back.
    wake(controller.signal).catch(() => {}).finally(done);
  };

  const probeOnce = async () => {
    const startedAt = clock.now();
    const myEpoch = epoch;
    const controller = new AbortController();
    inflight = controller;
    const timeout = clock.setTimeout(() => controller.abort(), MODEL_PROBE_TIMEOUT_MS);
    // The race ends a probe that ignores its signal.
    const aborted = new Promise<EngineState>((resolve) => controller.signal.addEventListener("abort", () => resolve("unreachable"), { once: true }));
    let state: EngineState;
    try {
      state = await Promise.race([probe(controller.signal), aborted]);
    } catch {
      state = "unreachable";
    } finally {
      clock.clearTimeout(timeout);
      if (inflight === controller) inflight = null;
    }
    if (myEpoch !== epoch) return;
    engine = state;
    if (state === "loaded") {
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
    maybeWake();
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
    engine: () => engine,
    start() {
      if (running) return;
      running = true;
      timer = clock.setTimeout(tick, MODEL_PROBE_INTERVAL_MS);
    },
    stop() {
      running = false;
      epoch++;
      inflight?.abort();
      waking?.abort();
      // Failures before a stop must not combine with ones after a restart into an outage spanning the stop.
      failures = 0;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
    },
    probeOnce,
  };
}

/**
 * GET <baseUrl>/v1/models with only the engine key. Loaded when the reply is 2xx and lists the configured model as
 * loaded, or with no status for engines that report none. Basalt keeps answering while it reloads the engine, listing
 * the model as unloaded or loading. A model that is missing or has another status is unloaded.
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
      if (!res.ok) return "unreachable";
      const body = (await res.json()) as { data?: unknown } | null;
      if (!Array.isArray(body?.data)) return "unreachable";
      const entry = body.data.find((e: { id?: unknown } | null) => e?.id === opts.model) as { status?: { value?: unknown } | null } | undefined;
      if (!entry) return "unloaded";
      const value = entry.status === undefined ? "loaded" : entry.status?.value;
      return value === "loaded" || value === "loading" ? value : "unloaded";
    } catch {
      return "unreachable";
    }
  };
}

/** POST <baseUrl>/v1/chat/completions for one token, with only the engine key. Never throws. */
export function createEngineWake(opts: { baseUrl: string; apiKey: string; model: string; fetchImpl?: typeof fetch }): Wake {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return async (signal) => {
    try {
      const res = await fetchImpl(`${opts.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: opts.model, max_tokens: 1, stream: false, messages: [{ role: "user", content: "ready" }] }),
        redirect: "error",
        signal,
      });
      await res.arrayBuffer();
    } catch {
      // The probe reports the outcome.
    }
  };
}
