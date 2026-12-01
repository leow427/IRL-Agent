import { ChatCompletionRequest, hasRemoteImage } from "@irl/shared";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ServiceContext } from "../context";
import { ApiError } from "../errors";
import type { AppEnv } from "../http/app";
import { authenticateRequest, SIGN_IN_AGAIN } from "../http/auth";
import { errorResponse } from "../http/errors";
import { getUser } from "../identity/users";
import { machineBusyBody } from "../scheduler/refusal";
import { buildUpstreamBody } from "./sanitize";

const unavailable = () => new ApiError("model_unavailable", "The model is not available right now.");
/** The client has gone, so nobody reads this; 499 is the "client closed request" convention. */
const clientGone = () => new Response(null, { status: 499 });

/** POST /v1/chat/completions. checkClientVersion and requireDevice are mounted on /v1/* by createApp. */
export function registerChatRoute(app: Hono<AppEnv>, ctx: ServiceContext): void {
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
      const admission = ctx.turns.admit(auth.user.id);
      if (!admission.ok) {
        const { message, details } = machineBusyBody(ctx, admission);
        throw new ApiError("machine_busy", message, details);
      }
      const { upstream_model, request_stream_usage } = ctx.config.strata;
      const body = buildUpstreamBody(parsed.data, {
        upstreamModel: upstream_model,
        maxOutputTokens: ctx.config.model.max_output_tokens,
        requestStreamUsage: request_stream_usage,
      });
      return forwardToStrata(ctx, c.req.raw.signal, auth.user.id, body);
    },
  );
}

/** Waits for the upstream slot, checks the turn (A-3), and relays Strata's reply. Task 11 adds streaming and metering. */
async function forwardToStrata(ctx: ServiceContext, signal: AbortSignal, userId: number, body: Record<string, unknown>): Promise<Response> {
  let release: () => void;
  try {
    release = await ctx.upstreamSlot.acquire(signal);
  } catch {
    return clientGone();
  }
  try {
    // The client may have left between the grant and this continuation.
    if (signal.aborted) return clientGone();
    // A-3: the caller must hold the open turn now, which may be a later turn than the one it was admitted under.
    const held = ctx.turns.current();
    if (held?.holderUserId !== userId) throw new ApiError("turn_ended", "Your turn ended before this request started.");
    const upstream = new AbortController();
    let cutOff = false;
    const untrack = ctx.turns.trackInflight(held.id, () => {
      cutOff = true;
      upstream.abort();
    });
    const onClientGone = () => upstream.abort();
    signal.addEventListener("abort", onClientGone, { once: true });
    try {
      const res = await ctx.strata.chat(body, upstream.signal);
      if (res.status === 401 || res.status === 403 || res.status === 429 || res.status >= 500) {
        void res.body?.cancel().catch(() => {});
        // The service's Strata key is wrong, not the client's: never relayed. The status only, no body or key.
        if (res.status === 401 || res.status === 403) ctx.log.error("strata.auth_rejected", { status: res.status });
        throw unavailable();
      }
      // shortcut: the whole reply is read before it is returned, streamed ones too; Task 11 streams them through.
      const bytes = await res.arrayBuffer();
      // Strata's other 4xx replies are relayed unchanged, with its content type and nothing else.
      return new Response(bytes, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (signal.aborted) return clientGone();
      // A disable (PA-21) or, from Phase 2, the end of a turn (S-13) cut the reply off.
      if (cutOff) {
        if (getUser(ctx.db, userId)?.status !== "active") throw new ApiError("account_disabled", SIGN_IN_AGAIN);
        throw new ApiError("turn_ended", "Your turn ended before this reply finished.");
      }
      throw unavailable();
    } finally {
      signal.removeEventListener("abort", onClientGone);
      untrack();
    }
  } finally {
    release();
  }
}
