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
  acquire(signal: AbortSignal): Promise<() => void>;
  waiting(): number;
}

/** One request at a time reaches the engine (S-01, Basalt's `max-running` 1), served in arrival order. */
export function createUpstreamSlot(): UpstreamSlot {
  let busy = false;
  const line: Array<() => void> = [];
  const releaser = () => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = line.shift();
      if (next) next();
      else busy = false;
    };
  };
  return {
    acquire(signal) {
      if (signal.aborted) return Promise.reject(signal.reason);
      if (!busy) {
        busy = true;
        return Promise.resolve(releaser());
      }
      return new Promise((resolve, reject) => {
        const grant = () => {
          signal.removeEventListener("abort", leave);
          resolve(releaser());
        };
        const leave = () => {
          line.splice(line.indexOf(grant), 1);
          reject(signal.reason);
        };
        signal.addEventListener("abort", leave, { once: true });
        line.push(grant);
      });
    },
    waiting: () => line.length,
  };
}
