import { ErrorBody, MACHINE_BUSY_STATUS } from "@irl/shared";
import { connectionError, IrlApiError, isUnreachable, proxyError, type IrlApi } from "./api";
import type { RequestClass } from "./classify";
import { within, type Clock } from "./clock";
import { isKnown, type StatusResponse, type StreamEvent } from "./replies";
import type { Store } from "./store";

/**
 * PA-63: the wait for one attempt's response headers. Longer than a full reply ahead of it (131,072 tokens at 67 per second,
 * about 1,956 s) and 300 s for its own first byte. Only a backstop: PA-405 notices a service that has gone.
 */
export const ATTEMPT_TIMEOUT_MS = 3_600_000;
/** PA-405: an attempt with no reply headers asks for the status this often, to notice a service that has gone. */
export const HEADERS_CHECK_MS = 10_000;
/** PA-405: how long the check before a request may take while the service is known to be away. */
export const AWAY_CHECK_MS = 1000;
/** PA-431: a check of held requests whose status fetch failed runs again after this time, and so does a lost join. */
export const CHECK_RETRY_MS = 10_000;

/** A reply the plugin makes itself, with the service's error envelope (section 7.2). */
export const errorReply = (status: number, code: string, message: string): Response => Response.json({ error: { code, message } }, { status });
/** V-05: 400 is a status OpenCode does not retry. */
const cancelled = (message = "Cancelled while waiting for the machine.") => errorReply(400, "invalid_request", message);
const noAnswer = () => errorReply(400, "model_unavailable", "The lab service did not answer. Try again.");
/** PA-404: OpenCode retries a 503 for about 80 seconds, and shows its message from the first failure on. */
const away = (e: IrlApiError) => errorReply(503, "model_unavailable", e.message);

/**
 * S-13: at the end of a turn the gateway cuts a reply by breaking its stream. When `turnEnded` says so, the stream ends
 * with an error event in place of the network error, in words for the person. OpenCode takes it for a failed reply and
 * retries it as it does after a network error. Only whole lines are passed on, so a line cut short cannot hide it.
 * `endMissed` asks the service whether the turn ended with no event to tell of it, once a reply that `turnEnded` knows
 * nothing about breaks before it is complete.
 * `cut` runs when the reply ends in any way after the turn ended. `broken` runs when the stream fails for any other reason
 * before the reply is complete. OpenCode closes every reply at `[DONE]`, while the next read still waits, so a stream
 * that its reader closed is not a broken one.
 */
function withPlainCut(res: Response, turnEnded: () => boolean, endMissed: () => Promise<boolean>, cut: () => void, broken: (e: unknown) => void): Response {
  if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("text/event-stream")) return res;
  const reader = res.body.getReader();
  let rest = Buffer.alloc(0);
  let closed = false;
  let complete = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { done, value } = await reader.read();
        if (closed) return;
        if (done) {
          if (turnEnded()) cut();
          c.enqueue(rest);
          return c.close();
        }
        const all = Buffer.concat([rest, value]);
        const end = all.lastIndexOf("\n") + 1;
        rest = all.subarray(end);
        // An empty chunk still has the stream ask for the next one.
        const lines = all.subarray(0, end);
        complete ||= /^data: ?\[DONE\]/m.test(lines.toString());
        c.enqueue(lines);
      } catch (e) {
        if (closed) return;
        const ended = turnEnded() || (!complete && (await endMissed()));
        if (closed) return;
        if (!ended) {
          if (!complete) broken(e);
          return c.error(e);
        }
        cut();
        c.enqueue(Buffer.from(`\n\ndata: ${JSON.stringify({ error: { message: "Your turn ended before this reply finished.", code: "turn_ended" } })}\n\n`));
        c.close();
      }
    },
    cancel(reason) {
      closed = true;
      if (turnEnded()) cut();
      return reader.cancel(reason);
    },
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
  /** Told of a model request that failed, with a code for the failure log (PA-408). */
  failed: (code: string) => void;
  /** The instance's folder. The newest instance of a folder holds the requests of the earlier ones (PA-443). */
  folder: string;
}

export interface HoldController {
  /**
   * `retryAs` sets what OpenCode's retry of this request counts as, when that is no longer `kind`: an instruction once the
   * person rejoined it, and automatic once their turn ended during its reply (S-27). The next request with the
   * same `source`, a session and a kind of request, is OpenCode's retry of this one, unless `ended` came first.
   */
  send(req: Request, kind: RequestClass, signal: AbortSignal, retryAs: (kind: RequestClass) => void, source: string): Promise<Response>;
  /** The run of the source ended, so OpenCode sends none of its failed requests again. */
  ended(source: string): void;
  onEvent(e: StreamEvent): void;
  rejoin(): Promise<void>;
  /** Answers every held request as cancelled, with `message` in place of the usual text. */
  cancel(message?: string): Promise<void>;
  /** Runs the fresh-status check now, as after a refused stream or poll. */
  check(): void;
  /** `/queue`: leaves at once. A join that follows waits for the answer (PA-456). */
  leaveQueue(): ReturnType<IrlApi["leaveQueue"]>;
  /** Settles when no request is being sent any more, and the last queue leave has an answer, or failed. */
  leaving(): Promise<void>;
  /** Ends the instance: what it holds goes to the newest one left in the folder, or is cancelled when there is none. */
  dispose(): void;
}

/**
 * One request, held or being sent. `joined`: it waits in the queue (an instruction, or Rejoin), or was woken from there,
 * else it is paused or was never refused.
 */
interface Entry {
  url: string;
  method: string;
  headers: Headers;
  body: string;
  signal: AbortSignal;
  joined: boolean;
  /** A cancelled request left the queue place to this one, which gives it up when it is answered without using it. */
  owes?: boolean;
  /** Its join of the queue got no answer, so it has no place yet and joins again. */
  lost?: boolean;
  source: string;
  retryAs(kind: RequestClass): void;
  resolve(res: Response): void;
  onAbort(): void;
}

/**
 * Every request of this process without its answer (PA-402). Each folder's instance has its own copy of this module, and
 * only `globalThis` is shared. An entry is here exactly until it is answered, so an instance that ends leaves nothing
 * behind.
 */
const OPEN = Symbol.for("irl.open");
/** Settles when every queue leave sent by this process has its answer. */
const LEAVING = Symbol.for("irl.leaving");
const shared = globalThis as { [OPEN]?: Set<Entry>; [LEAVING]?: Promise<void> };
const openAnywhere = (shared[OPEN] ??= new Set());

/** What instances of one folder pass to each other. */
interface Holder {
  /** Holds a refused request. `first` is its class at its first refusal. */
  keep(e: Entry, first: RequestClass | null): void;
  /** Moves every held request to another instance. */
  handTo(other: Holder): void;
  /** Takes over held requests. `joins` settles when the joins sent for them have their answers. */
  adopt(entries: Entry[], joins: Promise<unknown>): void;
}
/**
 * The living instances of each folder, the newest last. At "Reload configuration" OpenCode builds a new one and keeps an
 * old one until its step ends, but the window reaches only the new one (PA-443). At a second one it ends the newest first.
 */
const LIVING = Symbol.for("irl.living");
const living = ((globalThis as { [LIVING]?: Map<string, Holder[]> })[LIVING] ??= new Map());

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
  /** The start of the turn that last sent the held requests while the machine was in an unknown phase or state (PA-423). */
  let tried: string | null = null;
  let joining = 0;
  let checking = false;
  let retry: number | null = null;
  /** The next try of a join that was lost. */
  let joinAgain: number | null = null;
  /** How often the person has left with /queue. */
  let leaves = 0;
  let again = false;
  let leave: Promise<void> = Promise.resolve();
  /** Settles when every join sent so far has its answer. */
  let joins: Promise<unknown> = Promise.resolve();
  /** Every request being sent, until it is answered or held again. */
  const running = new Set<Promise<void>>();
  /** The sources whose request came from the queue and got a 5xx: the place stays for OpenCode's retry (PA-456). */
  const keepsPlace = new Set<string>();
  /**
   * The sources whose reply broke while the service could not say whether it had cut it, with the time the reply ran, on
   * the service's clock. The retry asks again.
   */
  const unsure = new Map<string, { from: number; to: number }>();

  const waiting = () => held.some((e) => e.joined);
  const publish = () => store.update({ hold: held.length === 0 ? null : { mode: waiting() ? "waiting" : "paused", count: held.length } });

  function take(e: Entry): void {
    const i = held.indexOf(e);
    if (i !== -1) held.splice(i, 1);
    e.signal.removeEventListener("abort", e.onAbort);
  }

  function answer(e: Entry, res: Response): void {
    openAnywhere.delete(e);
    if (e.joined) e.retryAs("instruction");
    e.resolve(res);
  }

  /** Ends every hold with a copy of the service's reply. */
  function endAll(status: number, text: string): void {
    for (const e of [...held]) {
      take(e);
      answer(e, new Response(text, { status, headers: { "content-type": "application/json" } }));
    }
    publish();
  }
  const endAllWith = (err: IrlApiError) => endAll(err.status, JSON.stringify({ error: { code: err.code, message: err.message } }));

  /** Null when the service answers a status request at all, else why it does not. */
  async function whyAway(ms: number): Promise<IrlApiError | null> {
    const r = await within(clock, api.status(), ms);
    if (r === undefined) return connectionError(null);
    return "error" in r && isUnreachable(r.error) ? r.error : null;
  }

  const serviceNow = () => clock.now() + store.get().clockOffset;
  /**
   * Whether the person's turn ended between the two times, from the status alone, or null when there is none. A turn that
   * ended only after the reply broke did not cut it, and neither did one after which the person kept the machine.
   */
  async function turnEndedIn({ from, to }: { from: number; to: number }): Promise<boolean | null> {
    const r = await within(clock, api.status(), AWAY_CHECK_MS);
    if (r === undefined || "error" in r) return null;
    const last = r.value.your_last_turn;
    if (r.value.your_turn !== null || last === null) return false;
    const at = Date.parse(last.ended_at);
    return from <= at && at <= to;
  }

  /** One attempt, bounded by the attempt timeout on the clock. Never throws. */
  async function attempt(e: Entry): Promise<Response> {
    if (e.signal.aborted) return cancelled();
    // PA-405: away from the lab a connection can wait for a minute or more, so the person hears of it first.
    const { service } = store.get();
    // `connecting`: a start with kept limits does not wait, so nothing is known yet (PA-440).
    const why = service === "unreachable" || service === "certificate" || service === "connecting" ? await whyAway(AWAY_CHECK_MS) : null;
    if (e.signal.aborted) return cancelled();
    if (why) return away(why);
    const ac = new AbortController();
    // Settles at once, so an exit need not wait for the connection to end.
    const aborted = new Promise<Response>((resolve) => e.signal.addEventListener("abort", () => (ac.abort(), resolve(cancelled())), { once: true }));
    let timer = 0;
    const timeout = new Promise<Response>((resolve) => {
      timer = clock.setTimeout(() => {
        ac.abort();
        deps.failed("timeout");
        resolve(noAnswer());
      }, deps.attemptTimeoutMs);
    });
    let over = false;
    let check = 0;
    const gone = new Promise<Response>((resolve) => {
      const look = async () => {
        const why = await whyAway(HEADERS_CHECK_MS);
        // The reply may have begun meanwhile, and an abort would cut it.
        if (over) return;
        if (why === null) return void (check = clock.setTimeout(look, HEADERS_CHECK_MS));
        resolve(away(why));
        ac.abort();
      };
      check = clock.setTimeout(look, HEADERS_CHECK_MS);
    });
    const req = new Request(e.url, { method: e.method, headers: e.headers, body: e.body, signal: ac.signal });
    const before = turnsEnded;
    const from = serviceNow();
    const endMissed = async () => {
      if (e.signal.aborted) return false;
      const ran = { from, to: serviceNow() };
      const ended = await turnEndedIn(ran);
      if (ended === null) unsure.set(e.source, ran);
      return ended === true;
    };
    const failure = (err: IrlApiError) => (deps.failed(err.reason), away(err));
    const sent = (async () => {
      const res = await deps.send(req, ac.signal);
      const proxy = await proxyError(res);
      if (proxy) return failure(proxy);
      if (res.status >= 500) deps.failed(`http_${res.status}`);
      const broken = (err: unknown) => !e.signal.aborted && deps.failed(connectionError(err).reason);
      return withPlainCut(res, () => turnsEnded !== before, endMissed, () => e.retryAs("automatic"), broken);
    })().catch((err) => (e.signal.aborted ? cancelled() : ac.signal.aborted ? noAnswer() : failure(connectionError(err))));
    try {
      return await Promise.race([sent, timeout, gone, aborted]);
    } finally {
      over = true;
      clock.clearTimeout(timer);
      clock.clearTimeout(check);
    }
  }

  /** Sends one entry and answers it, or holds it again on a refusal. */
  function run(e: Entry, first: RequestClass | null): void {
    const sending = sendOne(e, first).finally(() => running.delete(sending));
    running.add(sending);
  }
  async function sendOne(e: Entry, first: RequestClass | null): Promise<void> {
    const res = await attempt(e);
    const found = await codeOf(res);
    if (ending(found?.code)) {
      endAll(res.status, found!.text);
      return answer(e, res);
    }
    const refused = res.status === MACHINE_BUSY_STATUS && (found?.code === "machine_busy" || found?.code === "turn_ended");
    if (!refused || e.signal.aborted) {
      answer(e, refused ? cancelled() : res);
      // PA-406: a request woken by an offer still has its place in the queue until the service admits it. One
      // that another left the place to gives it up (PA-456), but OpenCode sends it again after a 5xx and then needs it.
      if (e.joined && (e.signal.aborted || (e.owes && res.status < 500))) void leaveIfUnused();
      else if (e.joined && res.status >= 500) keepsPlace.add(e.source);
      return;
    }
    (living.get(deps.folder)?.at(-1) ?? self).keep(e, first);
  }

  /** Puts requests among the held ones, before any await, so the store shows the hold at once. */
  function add(entries: Entry[]): void {
    seq++;
    for (const e of entries) {
      e.onAbort = () => void cancelEntries([e]);
      held.push(e);
      e.signal.addEventListener("abort", e.onAbort, { once: true });
    }
    publish();
  }

  const self: Holder = {
    keep(e, first) {
      if (first !== null) e.joined = first === "instruction";
      add([e]);
      // A first instruction joins the queue (S-18). A refused resend stays as it was, and its status is fetched again.
      if (first === "instruction") void join();
      else void check();
    },
    handTo(other) {
      if (held.length === 0) return;
      const entries = [...held];
      for (const e of entries) take(e);
      publish();
      other.adopt(entries, joins);
    },
    adopt(entries, sent) {
      add(entries);
      // A status read before the service has handled a join would show no place in the queue.
      joining++;
      joins = Promise.allSettled([joins, sent]);
      void joins.then(() => (joining--, check()));
    },
  };

  async function join(): Promise<void> {
    seq++;
    joining++;
    if (joinAgain !== null) clock.clearTimeout(joinAgain);
    joinAgain = null;
    // Another instance may hold these by the time of the answer (PA-443).
    const mine = held.filter((e) => e.joined);
    const before = leaves;
    let lost = false;
    let wakeNow = false;
    try {
      // PA-456: a leave still on its way could otherwise take the new place.
      const sent = Promise.resolve(shared[LEAVING]).then(() => api.joinQueue());
      joins = Promise.allSettled([joins, sent]);
      wakeNow = (await sent).offered;
    } catch (err) {
      lost = !(err instanceof IrlApiError) || err.status === 0 || err.status >= 500;
      if (err instanceof IrlApiError) {
        // Another window's request took the turn: the machine is already this person's.
        if (err.code === "invalid_state" && err.details?.reason === "holder") wakeNow = true;
        else if (ending(err.code)) endAllWith(err);
      }
    }
    // A person who left with /queue meanwhile does not want the place any more.
    for (const e of mine) e.lost = lost && leaves === before;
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
    if (retry !== null) clock.clearTimeout(retry);
    retry = null;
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
    // No later event may come: a machine free for the night changes once, when paused agents may resume.
    else if (held.length > 0) retry = clock.setTimeout(() => void check(), CHECK_RETRY_MS);
    if (again) void check();
  }

  function decide(s: StatusResponse): void {
    const offered = s.machine.offer?.to_you === true;
    // Held or reserved for the person: their turn, or their own booking (an automatic hold wakes for it too, S-27). Or free
    // for so long that any agent may go on: the service counts that, once for every window and person (PA-431).
    // PA-423: a phase or state of a later release may give a booking or an offer another meaning, so then only the
    // person's turn or the service's event sends the request. It is sent once in a turn: that phase may refuse its own
    // holder, and each refusal reads the status again.
    if (isKnown(s)) {
      if (s.your_turn !== null || s.machine.reserved?.yours === true || (offered && waiting()) || s.machine.agents_may_resume) return wake();
    } else if (s.your_turn !== null) {
      const turn = s.machine.turn?.started_at ?? "";
      if (turn !== tried) return void ((tried = turn), wake());
    }
    // Lost place: removed for no contact, a /queue leave, or another window's cancel.
    if (waiting() && s.queue.your_position === null && !offered) return noPlace();
    // The service had handled a join whose answer was lost.
    for (const e of held) e.lost = false;
  }

  /** The person waits and has no place. One whose join was lost never had it, and joins again after a while. */
  function noPlace(): void {
    const lost = () => held.some((e) => e.joined && e.lost);
    if (!lost()) return pause();
    joinAgain ??= clock.setTimeout(() => {
      joinAgain = null;
      if (lost()) void join();
    }, CHECK_RETRY_MS);
  }

  function pause(): void {
    for (const e of held) e.joined = false;
    publish();
  }

  /** Sends every held request again, once per wake. */
  function wake(): void {
    if (held.length === 0) return;
    const batch = [...held];
    for (const e of batch) {
      take(e);
      // The wake uses the place. A request cancelled after it can leave one again.
      e.owes = false;
    }
    publish();
    for (const e of batch) run(e, null);
  }

  function leaveQueue(): ReturnType<IrlApi["leaveQueue"]> {
    const before = shared[LEAVING];
    const sent = api.leaveQueue();
    shared[LEAVING] = sent.then(() => {}, () => {}).then(() => before);
    return sent;
  }

  /**
   * Leaves the queue, unless a request in any folder still waits in it or was woken from it. The place belongs to the
   * account of the key, so only a request sent with the same key keeps it. A join still on its way is waited for, because
   * the service could otherwise handle it after the leave (PA-406).
   */
  function leaveIfUnused(): Promise<void> {
    const leaving = async () => {
      await joins;
      const authorization = `Bearer ${await deps.key()}`;
      const users = [...openAnywhere].filter((e) => e.joined && e.headers.get("authorization") === authorization);
      for (const e of users) e.owes = true;
      if (users.length > 0) return;
      await leaveQueue();
    };
    return (leave = leaving().catch(() => {}));
  }

  /** Answers held requests as cancelled, and leaves the queue when no request waits in it any more (S-25). */
  async function cancelEntries(entries: Entry[], message?: string): Promise<void> {
    const wasWaiting = entries.some((e) => e.joined);
    for (const e of entries) {
      take(e);
      answer(e, cancelled(message));
    }
    publish();
    if (wasWaiting) await leaveIfUnused();
  }

  living.get(deps.folder)?.at(-1)?.handTo(self);
  living.set(deps.folder, [...(living.get(deps.folder) ?? []), self]);

  return {
    async send(req, kind, signal, retryAs, source) {
      const body = await req.clone().text();
      const ran = unsure.get(source);
      const ended = ran ? await turnEndedIn(ran) : null;
      if (ended !== null) unsure.delete(source);
      if (ended) retryAs((kind = "automatic"));
      return new Promise<Response>((resolve) => {
        const e: Entry = {
          url: req.url,
          method: req.method,
          headers: new Headers(req.headers),
          body,
          signal,
          // A retry of a request from the queue still has its place.
          joined: keepsPlace.delete(source),
          source,
          retryAs,
          resolve,
          // Set each time the request is held.
          onAbort: () => {},
        };
        openAnywhere.add(e);
        run(e, kind);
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
      else if (e.type === "queue_removed" && joining === 0) noPlace();
    },
    ended(source) {
      unsure.delete(source);
      if (keepsPlace.delete(source)) void leaveIfUnused();
    },
    async rejoin() {
      if (held.length === 0) return;
      for (const e of held) e.joined = true;
      publish();
      await join();
    },
    cancel: (message) => cancelEntries([...held], message),
    check: () => void check(),
    leaveQueue() {
      // The person gives up waiting, so a lost join is not tried again.
      leaves++;
      for (const e of held) e.lost = false;
      return leaveQueue();
    },
    async leaving() {
      await Promise.all(running);
      await leave;
    },
    dispose() {
      const left = (living.get(deps.folder) ?? []).filter((h: Holder) => h !== self);
      if (left.length > 0) living.set(deps.folder, left);
      else living.delete(deps.folder);
      const next = left.at(-1);
      // An older instance that still lives runs the step that waits for the reply.
      if (next) self.handTo(next);
      else if (held.length > 0) void cancelEntries([...held]);
      else if (keepsPlace.size > 0) void leaveIfUnused();
    },
  };
}
