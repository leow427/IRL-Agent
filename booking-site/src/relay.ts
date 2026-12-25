import { MAX_SITE_ASKS, SITE_POLL_HOLD_MS, type SiteAnswer, type SiteAsk, type SitePollRequest, type SitePollResponse } from "@irl/shared";
import type { Clock, TimerId } from "../../service/src/clock";

/** How long a person's request waits for the workstation. */
export const ANSWER_WAIT_MS = 10_000;
/** Between two polls the workstation is away for a moment. After longer than this it is offline. */
export const POLL_GAP_MS = 15_000;

/** `offline`: the workstation never got the question. `no_answer`: it did, so it may have acted on it. */
export type Asked = SiteAnswer | { type: "offline" } | { type: "no_answer" };
type Asks = SitePollResponse["asks"];

/**
 * Holds people's questions until the workstation's next poll, and its answers until the person's request gets them
 * (D-62). Nothing is stored: a restart of the site loses only the requests of that moment.
 */
export function createRelay(clock: Clock) {
  const open = new Map<string, { ask: SiteAsk; sent: boolean; settle(a: Asked): void }>();
  let waiting: ((asks: Asks) => void) | null = null;
  let lastSeen = -Infinity;

  function unsent(): Asks {
    const asks = [...open].filter(([, q]) => !q.sent).slice(0, MAX_SITE_ASKS);
    for (const [, q] of asks) q.sent = true;
    return asks.map(([id, { ask }]) => ({ id, ask }));
  }

  return {
    ask(ask: SiteAsk): Promise<Asked> {
      const online = waiting !== null || clock.now() - lastSeen < POLL_GAP_MS;
      if (!online || open.size >= MAX_SITE_ASKS) return Promise.resolve({ type: "offline" });
      return new Promise((resolve) => {
        const id = crypto.randomUUID();
        const settle = (a: Asked) => {
          clock.clearTimeout(timer);
          // A question nobody waits for any more is never handed over.
          open.delete(id);
          resolve(a);
        };
        const question = { ask, sent: false, settle };
        const timer: TimerId = clock.setTimeout(() => settle({ type: question.sent ? "no_answer" : "offline" }), ANSWER_WAIT_MS);
        open.set(id, question);
        waiting?.(unsent());
      });
    },

    /** One poll of the workstation. It is held until there is a question, for SITE_POLL_HOLD_MS at most, or until `gone`. */
    poll(answers: SitePollRequest["answers"], gone: AbortSignal): Promise<Asks> {
      for (const { id, answer } of answers) open.get(id)?.settle(answer);
      // The workstation has one poll at a time, so an older one is what a lost connection left behind.
      waiting?.([]);
      lastSeen = clock.now();
      if (gone.aborted) return Promise.resolve([]);
      // Each poll carries the answers to all questions of the one before, so what is still open was lost on the way. Only
      // what does no harm when it is done twice is asked again: the workstation may have acted on the rest.
      for (const q of open.values()) if (q.ask.type === "view" || q.ask.type === "sign_out") q.sent = false;
      const asks = unsent();
      if (asks.length > 0) return Promise.resolve(asks);
      return new Promise((resolve) => {
        const finish = (found: Asks) => {
          clock.clearTimeout(timer);
          gone.removeEventListener("abort", end);
          waiting = null;
          lastSeen = clock.now();
          resolve(found);
        };
        const end = () => finish([]);
        const timer = clock.setTimeout(end, SITE_POLL_HOLD_MS);
        gone.addEventListener("abort", end);
        waiting = finish;
      });
    },
  };
}
export type Relay = ReturnType<typeof createRelay>;
