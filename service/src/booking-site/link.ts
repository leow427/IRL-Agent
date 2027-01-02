import { SITE_POLL_HOLD_MS, SitePollResponse, type SitePollRequest } from "@irl/shared";
import type { Clock } from "../clock";
import type { ServiceContext } from "../context";
import { answerAsk } from "./answer";

/** After a failed poll. */
export const RETRY_MS = 10_000;
/** The site holds a poll for SITE_POLL_HOLD_MS, so one that takes this much longer is lost. */
const POLL_TIMEOUT_MS = SITE_POLL_HOLD_MS + 15_000;
/** The site is a public server, so it gets a fixed share of the workstation: this many questions at once, and then this many a second. */
export const ASK_BURST = 100;
export const ASKS_PER_SECOND = 50;
const MAX_REPLY_BYTES = 65_536;

/** Why a request failed, without its address: a message can quote it. */
export function reasonOf(e: unknown): string {
  if (!(e instanceof Error)) return typeof e;
  if (/^status \d+$/.test(e.message)) return e.message;
  return "code" in e && typeof e.code === "string" ? e.code : e.name;
}

/** Resolves after `ms`, or as soon as `signal` ends the wait. */
export const waitFor = (clock: Clock, ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => (clock.clearTimeout(timer), signal.removeEventListener("abort", done), resolve());
    const timer = clock.setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** The reply's text, or a throw once it is longer than any reply of the site. */
async function readReply(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_REPLY_BYTES) throw new Error("the reply is too long");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * The workstation's side of the booking site (D-62). It makes outgoing requests only: each poll carries the answers to
 * the last questions and waits for the next ones, so nothing on the campus network can be reached from the internet.
 */
export function startBookingSiteLink(ctx: ServiceContext, opts: { url: string; key: string; fetchImpl?: typeof fetch }): { stop(): void } {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const { clock, log } = ctx;
  const stopped = new AbortController();

  const wait = (ms: number) => waitFor(clock, ms, stopped.signal);

  async function poll(answers: SitePollRequest["answers"]): Promise<SitePollResponse["asks"]> {
    const late = new AbortController();
    const timer = clock.setTimeout(() => late.abort(), POLL_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`${opts.url}/workstation`, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.key}`, "content-type": "application/json" },
        body: JSON.stringify({ answers } satisfies SitePollRequest),
        // A redirect could carry the key elsewhere.
        redirect: "error",
        signal: AbortSignal.any([stopped.signal, late.signal]),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`status ${res.status}`);
      }
      return SitePollResponse.parse(JSON.parse(await readReply(res))).asks;
    } finally {
      clock.clearTimeout(timer);
    }
  }

  async function run(): Promise<void> {
    let answers: SitePollRequest["answers"] = [];
    let up: boolean | null = null;
    let budget = ASK_BURST;
    let at = clock.now();
    while (!stopped.signal.aborted) {
      try {
        // Sent once: by the next try nobody waits for them, and one that the site cannot read would stop the link for good.
        const sent = answers;
        answers = [];
        const asks = await poll(sent);
        if (up !== true) log.info("booking_site.connected");
        up = true;
        answers = asks.map(({ id, ask }) => ({ id, answer: answerAsk(ctx, ask) }));
        const now = clock.now();
        // An empty reply counts too, so a site that answers at once with nothing cannot keep this loop busy.
        budget = Math.min(ASK_BURST, budget + (Math.max(0, now - at) / 1000) * ASKS_PER_SECOND) - Math.max(1, asks.length);
        at = now;
        if (budget < 0) await wait((-budget / ASKS_PER_SECOND) * 1000);
      } catch (e) {
        if (stopped.signal.aborted) return;
        // Once for each outage. The code of a failed connection, such as ECONNREFUSED, says more than its name.
        if (up !== false) log.warn("booking_site.unreachable", { reason: reasonOf(e) });
        up = false;
        await wait(RETRY_MS);
      }
    }
  }
  void run();
  return { stop: () => stopped.abort() };
}
