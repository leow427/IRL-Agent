import { ErrorBody, MACHINE_BUSY_STATUS, type StatusResponse, type StreamEvent } from "@irl/shared";
import { IrlApiError, type IrlApi } from "./api";
import type { RequestClass } from "./classify";
import type { Clock } from "./clock";
import type { Store } from "./store";

/** PA-63: the wait for one attempt's response headers. */
export const ATTEMPT_TIMEOUT_MS = 900_000;

/** A reply the plugin makes itself, with the service's error envelope (section 7.2). */
export const errorReply = (status: number, code: string, message: string): Response => Response.json({ error: { code, message } }, { status });
/** V-05: 400 is a status OpenCode does not retry. */
const cancelled = (message = "Cancelled while waiting for the machine.") => errorReply(400, "invalid_request", message);
const noAnswer = () => errorReply(400, "model_unavailable", "The lab service did not answer. Try again.");

/**
 * S-13: at the end of a turn the gateway cuts a reply by breaking its stream. When `turnEnded` says so, the stream ends
 * with an error event in place of the network error, in words for the person. OpenCode takes it for a failed reply and
 * retries it as it does after a network error. Only whole lines are passed on, so a line cut short cannot hide it.
 */
function withPlainCut(res: Response, turnEnded: () => boolean): Response {
  if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("text/event-stream")) return res;
  const reader = res.body.getReader();
  let rest = Buffer.alloc(0);
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          c.enqueue(rest);
          return c.close();
        }
        const all = Buffer.concat([rest, value]);
        const end = all.lastIndexOf("\n") + 1;
        rest = all.subarray(end);
        // An empty chunk still has the stream ask for the next one.
        c.enqueue(all.subarray(0, end));
      } catch (e) {
        if (!turnEnded()) return c.error(e);
        c.enqueue(Buffer.from(`\n\ndata: ${JSON.stringify({ error: { message: "Your turn ended before this reply finished.", code: "turn_ended" } })}\n\n`));
        c.close();
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: res.status, headers: res.headers });
}

export interface HoldDeps {
  api: IrlApi;
  clock: Clock;
  store: Store;
  send: (req: Request, signal: AbortSignal) => Promise<Response>;
  attemptTimeoutMs: number;
  /** The device key, read as a request to the service reads it. */
  key: () => Promise<string | null>;
}

export interface HoldController {
  send(req: Request, kind: RequestClass, signal: AbortSignal): Promise<Response>;
  onEvent(e: StreamEvent): void;
  rejoin(): Promise<void>;
  /** Answers every held request as cancelled, with `message` in place of the usual text. */
  cancel(message?: string): Promise<void>;
  /** Runs the fresh-status check now, as after a refused stream or poll. */
  check(): void;
  /** Settles when the last queue leave has an answer, or failed. */
  leaving(): Promise<void>;
}

/** One request, held or being sent. `joined`: it waits in the queue (an instruction, or Rejoin), else it is paused. */
interface Entry {
  url: string;
  method: string;
  headers: Headers;
  body: string;
  signal: AbortSignal;
  joined: boolean;
  resolve(res: Response): void;
  onAbort(): void;
}

/**
 * Every request held in this process (PA-402). Each folder's instance has its own copy of this module, and only
 * `globalThis` is shared. An entry is here exactly while it is held, so an instance that ends leaves nothing behind.
 */
const HELD = Symbol.for("irl.held");
const shared = globalThis as { [HELD]?: Set<Entry> };
const heldAnywhere = (shared[HELD] ??= new Set());

const ending = (code: string | undefined) => code === "client_too_old" || code === "account_disabled";

/** The error code of a refusal or of a refused key or version, read from a copy so the reply stays whole. */
async function codeOf(res: Response): Promise<{ code: string; text: string } | null> {
  if (res.status !== MACHINE_BUSY_STATUS && res.status !== 401 && res.status !== 426) return null;
  try {
    const text = await res.clone().text();
    const parsed = ErrorBody.safeParse(JSON.parse(text));
    return parsed.success ? { code: parsed.data.error.code, text } : null;
  } catch {
    return null;
  }
}

/**
 * S-18, S-25, S-27 and PA-63: the hold of refused IRL requests, by the rules of Task 6. Wakes are decided only from
 * events and from statuses the hold fetches itself after the last refusal or join reply.
 */
export function createHoldController(deps: HoldDeps): HoldController {
  const { api, clock, store } = deps;
  const held: Entry[] = [];
  /** Changes at every refusal and join, so a status fetched before one of them is never used. */
  let seq = 0;
  /**
   * Counts the person's turns that ended with a handover, after which the service cuts the replies still running. A
   * broken reply compares it with the count at its start.
   */
  let turnsEnded = 0;
  let joining = 0;
  let checking = false;
  let again = false;
  let leave: Promise<void> = Promise.resolve();

  const waiting = () => held.some((e) => e.joined);
  const publish = () => store.update({ hold: held.length === 0 ? null : { mode: waiting() ? "waiting" : "paused", count: held.length } });

  function take(e: Entry): void {
    const i = held.indexOf(e);
    if (i !== -1) held.splice(i, 1);
    heldAnywhere.delete(e);
    e.signal.removeEventListener("abort", e.onAbort);
  }

  /** Ends every hold with a copy of the service's reply. */
  function endAll(status: number, text: string): void {
    for (const e of [...held]) {
      take(e);
      e.resolve(new Response(text, { status, headers: { "content-type": "application/json" } }));
    }
    publish();
  }
  const endAllWith = (err: IrlApiError) => endAll(err.status, JSON.stringify({ error: { code: err.code, message: err.message } }));

  /** One attempt, bounded by the attempt timeout on the clock. Never throws. */
  async function attempt(e: Entry): Promise<Response> {
    if (e.signal.aborted) return cancelled();
    const ac = new AbortController();
    e.signal.addEventListener("abort", () => ac.abort(), { once: true });
    let timer = 0;
    const timeout = new Promise<Response>((resolve) => {
      timer = clock.setTimeout(() => {
        ac.abort();
        resolve(noAnswer());
      }, deps.attemptTimeoutMs);
    });
    const req = new Request(e.url, { method: e.method, headers: e.headers, body: e.body, signal: ac.signal });
    const before = turnsEnded;
    const sent = (async () => withPlainCut(await deps.send(req, ac.signal), () => turnsEnded !== before))().catch(() => (e.signal.aborted ? cancelled() : noAnswer()));
    try {
      return await Promise.race([sent, timeout]);
    } finally {
      clock.clearTimeout(timer);
    }
  }

  /** Sends one entry and answers it, or holds it again on a refusal. */
  async function run(e: Entry, first: RequestClass | null): Promise<void> {
    const res = await attempt(e);
    const found = await codeOf(res);
    if (ending(found?.code)) {
      endAll(res.status, found!.text);
      return e.resolve(res);
    }
    if (res.status !== MACHINE_BUSY_STATUS || (found?.code !== "machine_busy" && found?.code !== "turn_ended")) return e.resolve(res);
    if (e.signal.aborted) return e.resolve(cancelled());
    // Recorded before any await, so the store shows the hold at once.
    seq++;
    if (first !== null) e.joined = first === "instruction";
    held.push(e);
    heldAnywhere.add(e);
    e.signal.addEventListener("abort", e.onAbort, { once: true });
    publish();
    // A first instruction joins the queue (S-18). A refused resend stays as it was, and its status is fetched again.
    if (first === "instruction") await join();
    else void check();
  }

  async function join(): Promise<void> {
    seq++;
    joining++;
    let wakeNow = false;
    try {
      wakeNow = (await api.joinQueue()).offered;
    } catch (err) {
      if (err instanceof IrlApiError) {
        // Another window's request took the turn: the machine is already this person's.
        if (err.code === "invalid_state" && err.details?.reason === "holder") wakeNow = true;
        else if (ending(err.code)) endAllWith(err);
      }
    }
    joining--;
    seq++;
    if (wakeNow) wake();
    void check();
  }

  /** Fetches the status after the last refusal or join reply, and decides from it alone. One fetch at a time. */
  async function check(): Promise<void> {
    if (held.length === 0) return;
    if (joining > 0 || checking) {
      again = true;
      return;
    }
    checking = true;
    again = false;
    const issued = seq;
    let status: StatusResponse | null = null;
    try {
      status = await api.status();
    } catch (err) {
      if (err instanceof IrlApiError && ending(err.code)) endAllWith(err);
    }
    checking = false;
    if (status !== null && issued === seq) decide(status);
    else if (status !== null) again = true;
    if (again) void check();
  }

  function decide(s: StatusResponse): void {
    const offered = s.machine.offer?.to_you === true;
    // Held or reserved for the person: their turn, or their own booking (an automatic hold wakes for it too, S-27).
    if (s.your_turn !== null || s.machine.reserved?.yours === true || (offered && waiting())) return wake();
    // Lost place: removed for no contact, a /queue leave, or another window's cancel.
    if (waiting() && s.queue.your_position === null && !offered) pause();
  }

  function pause(): void {
    for (const e of held) e.joined = false;
    publish();
  }

  /** Sends every held request again, once per wake. */
  function wake(): void {
    if (held.length === 0) return;
    const batch = [...held];
    for (const e of batch) take(e);
    publish();
    for (const e of batch) void run(e, null);
  }

  /**
   * Leaves the queue, unless a request in another folder still waits in it. The place belongs to the account of the key,
   * so only a request sent with the same key keeps it.
   */
  async function leaveQueue(): Promise<void> {
    const authorization = `Bearer ${await deps.key()}`;
    if (![...heldAnywhere].some((e) => e.joined && e.headers.get("authorization") === authorization)) await api.leaveQueue();
  }

  /** Answers held requests as cancelled, and leaves the queue when no request waits in it any more (S-25). */
  async function cancelEntries(entries: Entry[], message?: string): Promise<void> {
    const wasWaiting = waiting();
    for (const e of entries) {
      take(e);
      e.resolve(cancelled(message));
    }
    publish();
    if (wasWaiting && !waiting()) {
      leave = leaveQueue().catch(() => {});
      await leave;
    }
  }

  return {
    async send(req, kind, signal) {
      const body = await req.clone().text();
      return new Promise<Response>((resolve) => {
        const e: Entry = {
          url: req.url,
          method: req.method,
          headers: new Headers(req.headers),
          body,
          signal,
          joined: false,
          resolve,
          onAbort: () => void cancelEntries([e]),
        };
        void run(e, kind);
      });
    },
    onEvent(e) {
      // Without a grace the person keeps the machine, and nothing is cut.
      if (e.type === "turn_ended" && e.grace_until !== null) turnsEnded++;
      if (held.length === 0) return;
      if (e.type === "status") void check();
      // S-27: an offer wakes only a request waiting in the queue, the person's own turn or booking wakes any.
      else if (e.type === "offer" && waiting()) wake();
      else if (e.type === "turn_started" || e.type === "booking_ready") wake();
      else if (e.type === "queue_removed") pause();
    },
    async rejoin() {
      if (held.length === 0) return;
      for (const e of held) e.joined = true;
      publish();
      await join();
    },
    cancel: (message) => cancelEntries([...held], message),
    check: () => void check(),
    leaving: () => leave,
  };
}
