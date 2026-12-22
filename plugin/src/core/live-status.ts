import { StreamEvent as StreamEventSchema, tolerant } from "@irl/shared";
import { IrlApiError, versionMismatch, type IrlApi } from "./api";
import type { Clock, TimerId } from "./clock";
import type { StatusResponse, StreamEvent } from "./replies";
import { parseSse } from "./sse";

/** PA-92: a stream with no frame for this long, more than two of the service's 15-second pings, is down. */
export const STREAM_SILENCE_MS = 40_000;
/** PA-92: the delays before each reconnect, the last one repeated. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000] as const;
/** The delays start again only after a stream stayed open this long, so a stream closed at once backs off. */
export const STREAM_STABLE_MS = 30_000;
/** PA-92: the status poll while the stream is down. */
export const POLL_MS = 5000;

type Refusal = "account_disabled" | "client_too_old";

export interface LiveStatusDeps {
  api: IrlApi;
  clock: Clock;
  /** Every stream event except `status`, which goes to `onStatus`. */
  onEvent(e: StreamEvent): void;
  /** A status from the stream or a poll, or null, false and the error when it could not be fetched or read. */
  onStatus(s: StatusResponse | null, reachable: boolean, error?: unknown): void;
  /** The service refused the key or the client version. The live status has stopped. */
  onRefused(code: Refusal): void;
  /** A stream has opened, the first or a reconnect. */
  onOpen?(): void;
}

export interface LiveStatus {
  start(): void;
  stop(): void;
  /** Fetches the status once, whether the stream is up or not. A failure while the stream is up is dropped. */
  refresh(): Promise<void>;
  connected(): boolean;
}

const refusal = (e: unknown): Refusal | null =>
  e instanceof IrlApiError && (e.code === "account_disabled" || e.code === "client_too_old") ? e.code : null;

/**
 * Section 8.3: the event stream, its reconnects, and the status polls while it is down. While the stream is up the
 * only timer is its watchdog. While it is down there is one reconnect timer and one poll timer.
 */
export function createLiveStatus(deps: LiveStatusDeps): LiveStatus {
  const { api, clock } = deps;
  let running = false;
  /** The current stream attempt. Work from an older attempt sees it changed and stops. */
  let current: AbortController | null = null;
  let isConnected = false;
  let openedAt = 0;
  let attempt = 0;
  let watchdog: TimerId | null = null;
  let reconnect: TimerId | null = null;
  let poll: TimerId | null = null;
  let polling = false;

  const clear = (id: TimerId | null) => {
    if (id !== null) clock.clearTimeout(id);
    return null;
  };

  function stop(): void {
    running = false;
    current?.abort();
    current = null;
    isConnected = false;
    watchdog = clear(watchdog);
    reconnect = clear(reconnect);
    poll = clear(poll);
  }

  function refuse(code: Refusal): void {
    stop();
    deps.onRefused(code);
  }

  /** One status request. A poll's answer is dropped when the stream came back meanwhile, as its snapshot is newer. */
  async function fetchStatus(isPoll: boolean): Promise<void> {
    try {
      const status = await api.status();
      if (isPoll && (!running || isConnected)) return;
      deps.onStatus(status, true);
    } catch (e) {
      if (isPoll && !running) return;
      const code = refusal(e);
      if (code) refuse(code);
      // While the stream is up, its snapshots are the status, so one failed request changes nothing.
      else if (!isConnected) deps.onStatus(null, false, e);
    }
  }

  /** One poll now and the next in 5 seconds. A poll still waiting for its answer is not doubled. */
  function pollNow(): void {
    poll = clock.setTimeout(pollNow, POLL_MS);
    if (polling) return;
    polling = true;
    void fetchStatus(true).finally(() => void (polling = false));
  }

  function down(): void {
    if (isConnected && clock.now() - openedAt >= STREAM_STABLE_MS) attempt = 0;
    current?.abort();
    current = null;
    isConnected = false;
    watchdog = clear(watchdog);
    reconnect = clock.setTimeout(() => void connect(), RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!);
    attempt++;
    if (poll === null) pollNow();
  }

  function armWatchdog(ac: AbortController): void {
    watchdog = clear(watchdog);
    watchdog = clock.setTimeout(() => {
      watchdog = null;
      if (current === ac) down();
    }, STREAM_SILENCE_MS);
  }

  async function connect(): Promise<void> {
    reconnect = null;
    const ac = new AbortController();
    current = ac;
    let res: Response;
    try {
      res = await api.eventsResponse(ac.signal);
    } catch (e) {
      if (current !== ac) return;
      const code = refusal(e);
      return code ? refuse(code) : down();
    }
    if (current !== ac || !res.body) {
      await res.body?.cancel().catch(() => {});
      if (current === ac) down();
      return;
    }
    // Piping through a stream that the abort signal cuts lets the watchdog end a read that would never return.
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    res.body.pipeTo(pipe.writable, { signal: ac.signal }).catch(() => {});
    isConnected = true;
    openedAt = clock.now();
    poll = clear(poll);
    armWatchdog(ac);
    deps.onOpen?.();
    try {
      for await (const frame of parseSse(pipe.readable, () => current === ac && armWatchdog(ac))) {
        if (current !== ac) break;
        let data: unknown;
        try {
          data = JSON.parse(frame.data);
        } catch {
          continue;
        }
        const parsed = tolerant(StreamEventSchema).safeParse(data);
        if (!parsed.success) {
          if ((data as { type?: unknown } | null)?.type === "status") deps.onStatus(null, false, versionMismatch(res.status));
          continue;
        }
        if (parsed.data.type === "unknown") continue;
        if (parsed.data.type === "status") deps.onStatus(parsed.data.status, true);
        else deps.onEvent(parsed.data);
      }
    } catch {
      // A cut or failed stream is down, handled below.
    }
    if (current === ac) down();
  }

  return {
    start() {
      if (running) return;
      running = true;
      attempt = 0;
      void connect();
    },
    stop,
    refresh: () => fetchStatus(false),
    connected: () => isConnected,
  };
}
