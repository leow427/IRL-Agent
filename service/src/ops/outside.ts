import { reasonOf, waitFor } from "../booking-site/link";
import type { ServiceContext } from "../context";

export const OUTSIDE_RETRY_MS = 5 * 60_000;
/** How long an undelivered alert is tried again. */
export const OUTSIDE_KEPT_MS = 24 * 3_600_000;
const SEND_TIMEOUT_MS = 30_000;

export interface Outside {
  /** The text of an alert, which names no person and holds nothing that a person wrote. It is tried again for a day. */
  alert(text: string): void;
  /** A problem report, without who sent it. It is tried once. Resolves to whether it arrived. */
  report(r: { id: number; text: string; details: string }): Promise<boolean>;
  stop(): void;
}

/**
 * Sends the alerts (PA-517) and the problem reports (PA-519) to one address outside the lab, in the form that Formspree
 * takes and sends on as an email. Whoever knows the address can send false ones, so it is never logged. Alerts go one at
 * a time, in order. Those that wait are lost when the service stops, and its next start says which are still open.
 */
export function startOutside(ctx: ServiceContext, o: { url: string; fetchImpl?: typeof fetch }): Outside {
  const { clock, log } = ctx;
  const fetchImpl = o.fetchImpl ?? fetch;
  const stopped = new AbortController();
  let up = true;
  let last = Promise.resolve();

  async function post(subject: string, message: string): Promise<void> {
    const late = new AbortController();
    const timer = clock.setTimeout(() => late.abort(), SEND_TIMEOUT_MS);
    try {
      const res = await fetchImpl(o.url, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ subject, message }),
        redirect: "error",
        signal: AbortSignal.any([stopped.signal, late.signal]),
      });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`status ${res.status}`);
      // A page is no delivery: a CAPTCHA, or the sign-in of a network.
      if (!res.headers.get("content-type")?.includes("json")) throw Object.assign(new Error("not JSON"), { code: "NOT_JSON" });
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async function arrives(subject: string, message: string): Promise<boolean> {
    try {
      await post(subject, message);
      up = true;
      return true;
    } catch (e) {
      if (stopped.signal.aborted) return false;
      // Once for each outage.
      if (up) log.warn("outside.unreachable", { reason: reasonOf(e) });
      up = false;
      return false;
    }
  }

  async function deliver(text: string, until: number): Promise<void> {
    while (!stopped.signal.aborted) {
      if ((await arrives("IRL Agent: message from the workstation", text)) || clock.now() >= until) return;
      await waitFor(clock, OUTSIDE_RETRY_MS, stopped.signal);
    }
  }

  return {
    alert(text) {
      const until = clock.now() + OUTSIDE_KEPT_MS;
      last = last.then(() => deliver(text, until));
    },
    report: ({ id, text, details }) => arrives(`IRL Agent: report ${id}`, [text, details, "To see who sent it, type /admin in IRL Agent and press p."].join("\n\n")),
    stop: () => stopped.abort(),
  };
}
