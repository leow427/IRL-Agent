import { ChatCompletion } from "@irl/shared";
import type { Clock } from "./clock";
import { deriveRates, measureChatStream, type StreamMeasurement } from "./stream";

/** Counts and timings of one chat request. Never holds prompt, reply or upstream body text. */
export interface ProxyRecord {
  status: number;
  stream: boolean;
  ttftS: number | null;
  totalS: number;
  maxGapS: number | null;
  promptTokens: number | null;
  cachedTokens: number | null;
  completionTokens: number | null;
  promptTps: number | null;
  decodeTps: number | null;
  finishReason: string | null;
  completed: boolean;
  clientAborted: boolean;
  usageInjected: boolean;
}

/** Status recorded when the client went away before the upstream answered (nginx's convention). */
const CLIENT_CLOSED = 499;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const errorJson = (status: number, message: string) => Response.json({ error: { message } }, { status });

/**
 * A pass-through proxy for `POST /v1/chat/completions` and `GET /v1/models` that records counts and
 * timings of each chat request via `onRecord`. It writes nothing to disk and logs nothing.
 */
export async function startRecordingProxy(opts: {
  upstream: string;
  apiKey: string | null;
  clock: Clock;
  onRecord: (r: ProxyRecord) => void;
  port?: number;
}): Promise<{ url: string; stop(): Promise<void> }> {
  const upstream = opts.upstream.replace(/\/+$/, "");
  const auth: Record<string, string> = opts.apiKey === null ? {} : { authorization: `Bearer ${opts.apiKey}` };

  const modelsRes = await fetch(`${upstream}/v1/models`, { headers: auth });
  if (!modelsRes.ok) throw new Error(`upstream GET /v1/models returned HTTP ${modelsRes.status}`);
  const list: unknown = await modelsRes.json().catch(() => null);
  const first = isObject(list) && Array.isArray(list.data) ? list.data[0] : undefined;
  if (!isObject(first) || typeof first.id !== "string") throw new Error("upstream GET /v1/models listed no model id");
  const modelId = first.id;

  /** Handler and measurement work still running, so that `stop()` returns only after every record is out. */
  const inFlight = new Set<Promise<unknown>>();
  function track<T>(work: Promise<T>): Promise<T> {
    inFlight.add(work);
    void work.finally(() => inFlight.delete(work)).catch(() => {});
    return work;
  }

  async function chat(request: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    if (!isObject(body)) return errorJson(400, "request body is not a JSON object");
    const stream = body.stream === true;
    body.model = modelId;
    let usageInjected = false;
    const so = body.stream_options;
    if (stream && (!isObject(so) || so.include_usage === undefined)) {
      body.stream_options = { ...(isObject(so) ? so : {}), include_usage: true };
      usageInjected = true;
    }

    const upstreamAbort = new AbortController();
    const abortUpstream = () => upstreamAbort.abort();
    request.signal.addEventListener("abort", abortUpstream, { once: true });
    const dispatchedAt = opts.clock.now();
    const emit = (status: number, m: Partial<StreamMeasurement> & { totalMs: number; completed: boolean }) => {
      request.signal.removeEventListener("abort", abortUpstream);
      const usage = m.usage ?? null;
      const rates = deriveRates(usage, m.timings ?? null);
      opts.onRecord({
        status,
        stream,
        ttftS: m.ttftMs == null ? null : m.ttftMs / 1000,
        totalS: m.totalMs / 1000,
        maxGapS: m.maxGapMs == null ? null : m.maxGapMs / 1000,
        promptTokens: usage?.prompt_tokens ?? null,
        cachedTokens: rates.cachedTokens,
        completionTokens: usage?.completion_tokens ?? null,
        promptTps: rates.promptTps,
        decodeTps: rates.decodeTps,
        finishReason: m.finishReason ?? null,
        completed: m.completed,
        clientAborted: request.signal.aborted,
        usageInjected,
      });
    };

    let res: Response;
    try {
      res = await fetch(`${upstream}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify(body),
        signal: upstreamAbort.signal,
      });
    } catch {
      const clientGone = request.signal.aborted;
      emit(clientGone ? CLIENT_CLOSED : 502, { totalMs: opts.clock.now() - dispatchedAt, completed: false });
      return errorJson(clientGone ? CLIENT_CLOSED : 502, "upstream request failed");
    }
    const headers = { "content-type": res.headers.get("content-type") ?? "application/octet-stream" };

    if (!res.ok || !res.body) {
      // The body is passed through untouched and never read into the record.
      const text = await res.arrayBuffer().catch(() => new ArrayBuffer(0));
      emit(res.status, { totalMs: opts.clock.now() - dispatchedAt, completed: false });
      return new Response(text, { status: res.status, headers });
    }

    if (stream) {
      const [toClient, toMeasure] = res.body.tee();
      void track(
        measureChatStream(toMeasure, opts.clock, dispatchedAt).then((m) => {
          void toMeasure.cancel().catch(() => {});
          emit(res.status, m);
        }),
      );
      return new Response(toClient, { status: res.status, headers: { ...headers, "cache-control": "no-cache" } });
    }

    let text: ArrayBuffer;
    try {
      text = await res.arrayBuffer();
    } catch {
      emit(request.signal.aborted ? CLIENT_CLOSED : res.status, { totalMs: opts.clock.now() - dispatchedAt, completed: false });
      return errorJson(502, "upstream reply was cut off");
    }
    const totalMs = opts.clock.now() - dispatchedAt;
    let parsed: ChatCompletion | null = null;
    try {
      const r = ChatCompletion.safeParse(JSON.parse(new TextDecoder().decode(text)));
      if (r.success) parsed = r.data;
    } catch {
      // Not JSON: recorded as not completed.
    }
    emit(res.status, {
      totalMs,
      completed: parsed !== null,
      usage: parsed?.usage ?? null,
      timings: parsed?.timings ?? null,
      finishReason: parsed?.choices[0]?.finish_reason ?? null,
    });
    return new Response(text, { status: res.status, headers });
  }

  async function models(): Promise<Response> {
    try {
      const res = await fetch(`${upstream}/v1/models`, { headers: auth });
      return new Response(await res.arrayBuffer(), { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
    } catch {
      return errorJson(502, "upstream request failed");
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port ?? 0,
    // Long prompts can take far longer than Bun's default idle timeout before the first byte.
    idleTimeout: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/v1/chat/completions" && request.method === "POST") return track(chat(request));
      if (pathname === "/v1/models" && request.method === "GET") return models();
      return errorJson(404, "not found");
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    async stop() {
      await server.stop(true);
      await Promise.allSettled([...inFlight]);
    },
  };
}
