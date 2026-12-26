import { ChatCompletionRequest, ERROR_HTTP_STATUS, hasRemoteImage, PROJECT_HEADER, type ErrorCode } from "@irl/shared";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { TimerId } from "../clock";
import type { ServiceContext } from "../context";
import { ApiError } from "../errors";
import type { AppEnv } from "../http/app";
import { authenticateRequest, SIGN_IN_AGAIN } from "../http/auth";
import { errorResponse } from "../http/errors";
import { getUser } from "../identity/users";
import { activeProjectId } from "../records/projects";
import { recordRequest, type RecordErrorCode, type RequestOutcome, type RequestRecord } from "../records/requests";
import { machineBusyBody } from "../scheduler/refusal";
import { createCompletionAssembler } from "./assemble";
import { createSseMeter, MAX_SSE_LINE_BYTES, meterJsonBody, type MeterResult } from "./meter";
import { buildUpstreamBody } from "./sanitize";

const UNAVAILABLE = "The model is not available right now.";
/** Ends a reply that was cut off, in the form of an engine's own error. The empty line first ends the event before it. */
const CUT_OFF_EVENT = new TextEncoder().encode(`\n\ndata: ${JSON.stringify({ error: { code: "model_unavailable", message: UNAVAILABLE } })}\n\n`);
/** Ends the event before it, should its empty line not have come. */
const END_OF_EVENT = new TextEncoder().encode("\n\n");
/** PA-407: OpenCode waits this long before each of its 10 retries, in place of 2 to 10 seconds. That outlasts a watchdog restart and the load after it. */
const LOADING_RETRY_SECONDS = 45;
/** The client has gone, so nobody reads this; 499 is the "client closed request" convention. */
const CLIENT_CLOSED = 499;

/** POST /v1/chat/completions. checkClientVersion and requireDevice are mounted on /v1/* by createApp. */
export function registerChatRoute(app: Hono<AppEnv>, ctx: ServiceContext): void {
  const logEnd = createFailureLog(ctx);
  app.post(
    "/v1/chat/completions",
    // PA-07: the setting is read per request, so an admin change applies to the next one.
    (c, next) =>
      bodyLimit({
        maxSize: ctx.settings.get("gateway.max_body_bytes"),
        onError: () => errorResponse("request_too_large", "The request body is too large."),
      })(c, next),
    async (c) => {
      let raw: unknown;
      try {
        raw = JSON.parse(await c.req.text());
      } catch (err) {
        if (err instanceof SyntaxError) throw new ApiError("invalid_request", "The request body is not valid JSON.");
        throw err;
      }
      const parsed = ChatCompletionRequest.safeParse(raw);
      // Paths and codes only: issue messages can quote the input.
      if (!parsed.success) {
        throw new ApiError("invalid_request", "Invalid chat completion request.", { issues: parsed.error.issues.map((i) => ({ path: i.path, code: i.code })) });
      }
      if (hasRemoteImage(parsed.data)) throw new ApiError("invalid_request", "Image links are not allowed. Attach the image instead.");
      // requireDevice ran before the body arrived. Checked again with no await before admit(), so a disable or device
      // removal during a slow body cannot start a turn (owner requirement).
      const auth = authenticateRequest(c);
      if (!auth) throw new ApiError("account_disabled", SIGN_IN_AGAIN);
      // Section 11.4 and PA-83: the declared project is recorded only when it names an active one, and never refuses.
      const projectId = activeProjectId(ctx.db, c.req.header(PROJECT_HEADER));
      const signal = c.req.raw.signal;
      const request = { userId: auth.user.id, startedAt: ctx.clock.now(), stream: parsed.data.stream === true, clientVersion: c.var.clientVersion, projectId };
      // A client that has already gone starts no turn.
      if (signal.aborted) {
        save(ctx, { ...request, ...NO_COUNTS, turnId: null, durationMs: 0, busyMs: 0, outcome: "cancelled", errorCode: "client_disconnected", httpStatus: CLIENT_CLOSED });
        return new Response(null, { status: CLIENT_CLOSED });
      }
      const admission = ctx.turns.admit(auth.user.id);
      if (!admission.ok) {
        const { message, details } = machineBusyBody(ctx, admission);
        // PA-20: refusals get a row too, with no turn.
        save(ctx, { ...request, ...NO_COUNTS, turnId: null, durationMs: 0, busyMs: 0, outcome: "refused", errorCode: "machine_busy", httpStatus: ERROR_HTTP_STATUS.machine_busy });
        throw new ApiError("machine_busy", message, details);
      }
      const { upstream_model, request_stream_usage } = ctx.config.engine;
      const body = buildUpstreamBody(parsed.data, {
        upstreamModel: upstream_model,
        maxOutputTokens: ctx.config.model.max_output_tokens,
        requestStreamUsage: request_stream_usage,
      });
      return forwardToEngine(ctx, signal, { ...request, turnId: admission.turn.id }, body, () => authenticateRequest(c) !== null, logEnd);
    },
  );
}

const NO_COUNTS = { ttftMs: null, promptTokens: null, completionTokens: null } as const;

/** A failed write loses one record, never the reply that is already on its way. */
function save(ctx: ServiceContext, r: RequestRecord): void {
  try {
    recordRequest(ctx, r);
  } catch (err) {
    ctx.log.error("requests.record_failed", { error_name: err instanceof Error ? err.name : typeof err });
  }
}

/** A request that ended: its outcome's code, the engine's HTTP status if it answered, and the time since the request arrived. */
type LogEnd = (errorCode: RecordErrorCode | null, engineStatus: number | null, durationMs: number) => void;

/**
 * PA-450: one line for each request that the engine failed, with codes and numbers only (D-07). While the model is down
 * only the first is written, because the monitor's `model.unavailable` then says it for all of them. A refused key is
 * always written: it needs a person, and the runbook sends the operator to that line.
 */
function createFailureLog(ctx: ServiceContext): LogEnd {
  let logged: number | null = null;
  return (errorCode, status, durationMs) => {
    if (errorCode !== "model_unavailable" && errorCode !== "stalled" && errorCode !== "cut_off") return;
    // The service's engine key is wrong, not the client's.
    if (status === 401 || status === 403) return ctx.log.error("engine.auth_rejected", { status });
    const { sharing } = ctx;
    // The open outage by its number, so that the next one is logged again even when no request came in between.
    const outage = sharing && !sharing.model.available() ? sharing.ledger.outages(-Infinity, Infinity).find((o) => o.kind === "model" && o.endedAt === null)?.id : undefined;
    if (outage !== undefined && outage === logged) return;
    logged = outage ?? null;
    ctx.log.warn("engine.request_failed", { error_code: errorCode, status, duration_ms: durationMs });
  };
}

/** Why the gateway stopped an upstream request: the client left, abortInflight cut it off, or the engine stalled. */
type Cause = "client" | "cut" | "stall";

type Pending = Pick<RequestRecord, "userId" | "turnId" | "startedAt" | "stream" | "clientVersion" | "projectId">;

/**
 * Waits for the upstream slot, checks the turn (A-3), and relays the engine's reply: to a streaming client chunk by chunk
 * as it arrives, to a plain client assembled into one completion, and a non-stream reply once read in full. The slot, the in-flight registration and the stall timer are held until
 * the reply ends, errors or is cancelled, and `end` then releases them and writes the request record, exactly once.
 */
async function forwardToEngine(
  ctx: ServiceContext,
  signal: AbortSignal,
  r: Pending,
  body: Record<string, unknown>,
  keyWorks: () => boolean,
  logEnd: LogEnd,
): Promise<Response> {
  let turnId = r.turnId;
  let metered: MeterResult = { firstTokenAt: null, promptTokens: null, completionTokens: null };
  let dispatchedAt: number | null = null;
  let engineStatus: number | null = null;
  const cleanups: Array<() => void> = [];
  let ended = false;
  const failed = (event: string, err: unknown) => ctx.log.error(event, { error_name: err instanceof Error ? err.name : typeof err });
  const end = (outcome: RequestOutcome, errorCode: RecordErrorCode | null, httpStatus: number) => {
    if (ended) return;
    ended = true;
    // Every cleanup runs even if one throws (an inflight_drained listener). Logged, not rethrown: the end can come from a
    // timer or an abort listener, where an error would end the process.
    for (const f of cleanups) {
      try {
        f();
      } catch (e) {
        failed("requests.cleanup_failed", e);
      }
    }
    const now = ctx.clock.now();
    // Never negative, even when the clock was set back meanwhile.
    const between = (from: number, to: number) => Math.max(0, to - from);
    const durationMs = between(r.startedAt, now);
    const ttftMs = metered.firstTokenAt === null || dispatchedAt === null ? null : between(dispatchedAt, metered.firstTokenAt);
    // busy_ms is machine time: from dispatch to the engine until the reply ends, nothing for a request that never reached it.
    const busyMs = dispatchedAt === null ? 0 : between(dispatchedAt, now);
    save(ctx, { ...r, turnId, durationMs, busyMs, ttftMs, promptTokens: metered.promptTokens, completionTokens: metered.completionTokens, outcome, errorCode, httpStatus });
    logEnd(errorCode, engineStatus, durationMs);
  };
  const fail = (code: ErrorCode, message: string, outcome: RequestOutcome, errorCode: RecordErrorCode = code): ApiError => {
    end(outcome, errorCode, ERROR_HTTP_STATUS[code]);
    // Before the first probe the state is null, and a short failure then recovers sooner without the header.
    const loading = code === "model_unavailable" && (ctx.sharing?.model.engine() ?? "loaded") !== "loaded";
    return new ApiError(code, message, loading ? { retry_after_seconds: LOADING_RETRY_SECONDS } : undefined);
  };
  const clientGone = () => {
    end("cancelled", "client_disconnected", CLIENT_CLOSED);
    return new Response(null, { status: CLIENT_CLOSED });
  };

  // recordRequest in finally (plan): an unexpected throw still frees the slot and writes a row.
  try {
    try {
      cleanups.push(await ctx.upstreamSlot.acquire(signal));
    } catch {
      return clientGone();
    }
    // The client may have left between the grant and this continuation.
    if (signal.aborted) return clientGone();
    // The account or the device can be gone after a long wait, as after a slow body.
    if (!keyWorks()) {
      turnId = null;
      throw fail("account_disabled", SIGN_IN_AGAIN, "refused");
    }
    // A-3: the caller must hold the open turn now, which may be a later turn than the one it was admitted under.
    const held = ctx.turns.current();
    if (held?.holderUserId !== r.userId) {
      turnId = null;
      throw fail("turn_ended", "Your turn ended before this request started.", "refused");
    }
    turnId = held.id;

    const upstream = new AbortController();
    // Any way the request ends stops the engine; after a body that completed it is a no-op.
    cleanups.push(() => upstream.abort());
    // Declared wide: TypeScript would otherwise keep it narrowed to null across the awaits that set it.
    let cause = null as Cause | null;
    // What else a stop must do in the current phase: cancel the body being read, or fail the client's stream. While the
    // engine has not answered, a client that left is recorded at once: at a stop of the service nothing runs later.
    let onStop = () => {
      if (cause === "client") clientGone();
    };
    const stop = (why: Cause) => {
      if (cause || ended) return;
      cause = why;
      // Called by timers and abort listeners, where an error would end the process.
      try {
        upstream.abort();
        onStop();
      } catch (e) {
        failed("requests.stop_failed", e);
        end("error", "internal_error", engineStatus ?? ERROR_HTTP_STATUS.internal_error);
      }
    };
    cleanups.push(ctx.turns.trackInflight(held.id, () => stop("cut")));
    const onClientGone = () => stop("client");
    signal.addEventListener("abort", onClientGone, { once: true });
    cleanups.push(() => signal.removeEventListener("abort", onClientGone));
    // PA-06 (amended), read per request: the first-byte timeout runs from dispatch until the engine's first body chunk
    // (headers alone do not count), then every chunk restarts the stall timeout.
    const firstByteMs = ctx.settings.get("gateway.first_byte_timeout_seconds") * 1000;
    const stallMs = ctx.settings.get("gateway.stall_timeout_seconds") * 1000;
    let timer: TimerId | null = null;
    /** Whether the client has yet to take the last chunk. Then nothing is read from the engine, so the silence is the client's. */
    let clientBehind = () => false;
    const arm = (ms: number) => {
      if (timer !== null) ctx.clock.clearTimeout(timer);
      timer = ctx.clock.setTimeout(() => stop(clientBehind() ? "client" : "stall"), ms);
    };
    const armStall = () => arm(stallMs);
    cleanups.push(() => {
      if (timer !== null) ctx.clock.clearTimeout(timer);
    });

    /** The record for a stop after the reply started: the client already has its status. */
    const stopRecord = (): [RequestOutcome, RecordErrorCode] => {
      if (cause === "client") return ["cancelled", "client_disconnected"];
      if (cause === "cut") return ["cancelled", cutCode()];
      return ["error", "stalled"];
    };
    // A disable (PA-21) or, from Phase 2, the end of a turn (S-13) cut the reply off.
    const cutCode = () => (getUser(ctx.db, r.userId)?.status !== "active" ? "account_disabled" : "turn_ended");
    /** The answer for a request that stopped or failed before any of the engine's reply reached the client. */
    const stopped = (): Response => {
      if (cause === "client") return clientGone();
      if (cause === "cut") {
        const code = cutCode();
        throw fail(code, code === "account_disabled" ? SIGN_IN_AGAIN : "Your turn ended before this reply finished.", "cancelled");
      }
      throw fail("model_unavailable", UNAVAILABLE, "error", cause === "stall" ? "stalled" : "model_unavailable");
    };

    let res: Response;
    try {
      dispatchedAt = ctx.clock.now();
      arm(firstByteMs);
      res = await ctx.engine.chat(body, upstream.signal);
    } catch {
      return stopped();
    }
    engineStatus = res.status;
    if (cause || res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
      void res.body?.cancel().catch(() => {});
      if (cause) return stopped();
      throw fail("model_unavailable", UNAVAILABLE, "error");
    }
    const contentType = res.headers.get("content-type") ?? "application/json";
    const isEventStream = contentType.includes("text/event-stream");
    const reader = res.body?.getReader();

    if (r.stream && res.ok && reader) {
      const meter = createSseMeter();
      let client!: ReadableStreamDefaultController<Uint8Array>;
      let started = false;
      /** The start of a line whose end has not come yet. OpenCode gives up on a reply with half an event, so it is not sent. */
      let rest = Buffer.alloc(0);
      clientBehind = () => (client.desiredSize ?? 1) <= 0;
      const finish = (outcome: RequestOutcome, errorCode: RecordErrorCode | null) => {
        metered = meter.result();
        end(outcome, errorCode, res.status);
      };
      /**
       * PA-449: tells the client that the engine failed, because OpenCode reads a broken stream as a lost network. An error of
       * the engine's own has already told it.
       */
      const tellCutOff = () => {
        client.enqueue(meter.failed() ? END_OF_EVENT : CUT_OFF_EVENT);
        client.close();
      };
      /** PA-449: ends a reply that was already whole when the engine broke off or went silent, as a success. False if it was not. */
      const endWhole = () => {
        const [whole, told] = [meter.complete(), meter.failed()];
        meter.end(ctx.clock.now());
        // The last line, if its newline did not come: the engine's own error, or below the one that made the reply whole.
        if (!told && meter.failed()) client.enqueue(rest);
        if (!meter.complete() || meter.failed()) return false;
        finish("ok", null);
        // After the line that made it whole the rest is half an event.
        if (!whole) client.enqueue(rest);
        client.close();
        return true;
      };
      /**
       * PA-15 and PA-457: a reply that stalled or broke never looks complete. Once the person's turn has ended without going on, the
       * stream breaks, by which the plugin knows that end (S-13). A reply of another type has no place for an event.
       */
      const failClient = () => {
        if (isEventStream && ctx.turns.current()?.holderUserId === r.userId) tellCutOff();
        else client.error(new Error("The model stopped answering."));
      };
      onStop = () => {
        void reader.cancel().catch(() => {});
        if (cause === "stall" && endWhole()) return;
        try {
          finish(...stopRecord());
        } finally {
          try {
            if (cause === "stall") failClient();
            else client.error(new Error("The reply was cut off."));
          } catch {
            // Already closed by the client's cancel.
          }
        }
      };
      const out = new ReadableStream<Uint8Array>({
        start: (c) => void (client = c),
        pull: async function pull(c) {
          let chunk: Awaited<ReturnType<typeof reader.read>>;
          try {
            // The engine's silence counts from here, not from a chunk that the client took its time to read.
            if (started) armStall();
            chunk = await reader.read();
          } catch {
            if (ended || endWhole()) return;
            finish("error", "model_unavailable");
            failClient();
            return;
          }
          if (ended) return;
          try {
            if (chunk.done) {
              meter.end(ctx.clock.now());
              // PA-449: neither a finish reason nor [DONE], so the client must not take the part for the whole. A reply of
              // another type has no such sign to miss.
              if (isEventStream && !meter.failed() && !meter.complete()) {
                finish("error", "cut_off");
                return tellCutOff();
              }
              // The bytes went through unchanged; an error the engine reported in the stream makes the record an error.
              if (meter.failed()) finish("error", "model_unavailable");
              else finish("ok", null);
              if (rest.length > 0) c.enqueue(rest);
              c.close();
              return;
            }
            started = true;
            meter.push(chunk.value, ctx.clock.now());
            armStall();
            if (!isEventStream) return c.enqueue(chunk.value);
            const all = Buffer.concat([rest, chunk.value]);
            let end = all.lastIndexOf("\n") + 1;
            if (all.length - end > MAX_SSE_LINE_BYTES) end = all.length;
            rest = all.subarray(end);
            if (end === 0) return pull(c);
            c.enqueue(all.subarray(0, end));
          } catch {
            // Anything that throws here would otherwise hold the slot until the stall timer fired.
            upstream.abort();
            void reader.cancel().catch(() => {});
            try {
              finish("error", "model_unavailable");
            } finally {
              c.error(new Error("The model stopped answering."));
            }
          }
        },
        cancel: () => stop("client"),
      });
      return new Response(out, { status: res.status, headers: { "content-type": contentType, "cache-control": "no-cache" } });
    }

    // A plain client's reply arrives as a stream and is assembled into one completion in memory (D-07: never logged
    // or stored). A relayed 4xx, or a 2xx that is not an event stream, is read in full and relayed as it is.
    const assembler = res.ok && isEventStream ? createCompletionAssembler() : null;
    const meter = assembler ? createSseMeter((e) => assembler.push(e)) : null;
    const chunks: Uint8Array[] = [];
    onStop = () => void reader?.cancel().catch(() => {});
    let broke = false;
    try {
      for (;;) {
        const chunk = await reader?.read();
        if (cause || !chunk || chunk.done) break;
        if (meter) meter.push(chunk.value, ctx.clock.now());
        else chunks.push(chunk.value);
        armStall();
      }
    } catch {
      broke = true;
    }
    meter?.end(ctx.clock.now());
    // PA-449: a reply that was already whole when the engine broke off or went silent is a success.
    const whole = meter !== null && meter.complete() && !meter.failed() && (cause === null || cause === "stall");
    if ((broke || cause) && !whole) return stopped();
    if (assembler && meter) {
      metered = meter.result();
      const reply = assembler.result();
      if (!meter.failed() && !meter.complete()) throw fail("model_unavailable", UNAVAILABLE, "error", "cut_off");
      // An error the engine reported in the stream, or a stream with no choice, is not a reply (the message is not kept).
      if (meter.failed() || reply.choices.length === 0) throw fail("model_unavailable", UNAVAILABLE, "error");
      end("ok", null, 200);
      return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
    }
    const bytes = Buffer.concat(chunks);
    if (res.ok) {
      try {
        metered = { firstTokenAt: null, ...meterJsonBody(JSON.parse(bytes.toString("utf8"))) };
      } catch {
        // Not JSON: relayed as it is, with no counts.
      }
      end("ok", null, res.status);
    } else {
      end("error", "upstream_rejected", res.status);
    }
    // The engine's other 4xx replies are relayed unchanged, with its content type and nothing else.
    return new Response(bytes, { status: res.status, headers: { "content-type": contentType } });
  } catch (err) {
    if (!ended) end("error", "internal_error", ERROR_HTTP_STATUS.internal_error);
    throw err;
  }
}
