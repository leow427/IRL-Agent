export interface EngineClient {
  chat(body: Record<string, unknown>, signal: AbortSignal): Promise<Response>;
}

/** Headers are built from scratch: only the engine's own key goes upstream, never a client header (Review Focus 1). */
export function createEngineClient(opts: { baseUrl: string; apiKey: string; fetchImpl?: typeof fetch }): EngineClient {
  const fetchImpl = opts.fetchImpl ?? fetch;
  return {
    chat: (body, signal) =>
      fetchImpl(`${opts.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          "Content-Type": "application/json",
          Accept: body.stream === true ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(body),
        // A redirect could carry the key elsewhere; it fails as model_unavailable instead.
        redirect: "error",
        signal,
        // Bun's own 5-minute idle timeout would override a gateway.stall_timeout_seconds above 300; the stall timer decides.
        timeout: false,
      }),
  };
}

export interface UpstreamSlot {
  /** Resolves to a release function, safe to call more than once. Rejects if the signal aborts while waiting. */
  acquire(signal: AbortSignal, userId: number): Promise<() => void>;
  waiting(): number;
}

/**
 * At most one request of each person and `capacity` in total reach the engine (S-01, S-21, Basalt's `max-running`), served
 * in arrival order. A person whose request runs is passed over, so their second one holds up nobody else.
 */
export function createUpstreamSlot(capacity: () => number = () => 1): UpstreamSlot {
  const running = new Set<number>();
  let line: Array<{ userId: number; grant: () => void }> = [];
  let seats = 1;
  const serve = () => {
    // Read before the line is touched: a failed read here would leave a request in it that nobody waits for any more.
    try {
      seats = capacity();
    } catch {
      // The last known number counts until the next read.
    }
    line = line.filter(({ userId, grant }) => {
      if (running.size >= seats || running.has(userId)) return true;
      running.add(userId);
      grant();
      return false;
    });
  };
  return {
    acquire(signal, userId) {
      if (signal.aborted) return Promise.reject(signal.reason);
      return new Promise((resolve, reject) => {
        const leave = () => {
          line = line.filter((x) => x.grant !== grant);
          reject(signal.reason);
        };
        const grant = () => {
          signal.removeEventListener("abort", leave);
          let done = false;
          resolve(() => {
            if (done) return;
            done = true;
            running.delete(userId);
            serve();
          });
        };
        signal.addEventListener("abort", leave, { once: true });
        line.push({ userId, grant });
        serve();
      });
    },
    waiting: () => line.length,
  };
}
