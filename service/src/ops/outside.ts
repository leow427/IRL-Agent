import { reasonOf, waitFor } from "../booking-site/link";
import type { ServiceContext } from "../context";

export const OUTSIDE_RETRY_MS = 5 * 60_000;
/** How long an undelivered message is tried again. */
export const OUTSIDE_KEPT_MS = 24 * 3_600_000;
const SEND_TIMEOUT_MS = 30_000;

export interface Outside {
  /** `text` names no person and holds nothing that a person wrote. */
  send(text: string): void;
  stop(): void;
}

/**
 * Sends the texts of the alerts to one address outside the lab (PA-517), as the plain text that the ntfy service takes.
 * Whoever knows the address can read them, so it is never logged. Messages go one at a time, in order. Those that wait
 * are lost when the service stops, and its next start says which alerts are still open.
 */
export function startOutside(ctx: ServiceContext, o: { url: string; fetchImpl?: typeof fetch }): Outside {
  const { clock, log } = ctx;
  const fetchImpl = o.fetchImpl ?? fetch;
  const stopped = new AbortController();
  let up = true;
  let last = Promise.resolve();

  async function post(text: string): Promise<void> {
    const late = new AbortController();
    const timer = clock.setTimeout(() => late.abort(), SEND_TIMEOUT_MS);
    try {
      const res = await fetchImpl(o.url, { method: "POST", headers: { title: "IRL Agent" }, body: text, redirect: "error", signal: AbortSignal.any([stopped.signal, late.signal]) });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`status ${res.status}`);
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async function deliver(text: string, until: number): Promise<void> {
    while (!stopped.signal.aborted) {
      try {
        await post(text);
        up = true;
        return;
      } catch (e) {
        if (stopped.signal.aborted) return;
        // Once for each outage.
        if (up) log.warn("outside.unreachable", { reason: reasonOf(e) });
        up = false;
        if (clock.now() >= until) return;
        await waitFor(clock, OUTSIDE_RETRY_MS, stopped.signal);
      }
    }
  }

  return {
    send(text) {
      const until = clock.now() + OUTSIDE_KEPT_MS;
      last = last.then(() => deliver(text, until));
    },
    stop: () => stopped.abort(),
  };
}
