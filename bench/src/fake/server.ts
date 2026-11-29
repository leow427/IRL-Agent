import type { ChatCompletion, ChatCompletionChunk, Timings, Usage } from "@irl/shared";

/** A lenient view of a chat request, so that OpenCode's real requests are accepted. Unknown fields are kept. */
export type IncomingChatRequest = {
  model: string;
  messages: unknown[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
  tools?: { function?: { name?: string; parameters?: unknown } }[];
};

export type FakeReply =
  | {
      kind: "text";
      content: string;
      reasoning?: string;
      promptTokens?: number;
      cachedTokens?: number;
      chunkCount?: number;
      chunkDelayMs?: number;
      finishReason?: "stop" | "length";
    }
  | { kind: "toolCall"; name: string; arguments: string }
  | { kind: "error"; status: number; body: unknown }
  | { kind: "stall"; chunksBeforeStall: number };

export type FakeScript = (req: IncomingChatRequest, index: number) => FakeReply;

export interface FakeServerOptions {
  script: FakeScript;
  apiKey?: string;
  usageWithoutIncludeOption?: boolean;
  simulateNoCancel?: boolean;
  /** Keep accepted requests in memory for `requests()`. Default true; false keeps nothing and only counts. */
  keepRequests?: boolean;
  port?: number;
}

export interface FakeServer {
  url: string;
  requestCount(): number;
  requests(): IncomingChatRequest[];
  active(): number;
  abortedCount(): number;
  chunksSentAfterAbort(): number;
  stop(): Promise<void>;
}

/** `ceil(total characters of all string message contents / 4)`. */
export function approxPromptTokens(req: IncomingChatRequest): number {
  let chars = 0;
  for (const m of req.messages) {
    if (isObject(m) && typeof m.content === "string") chars += m.content.length;
  }
  return Math.ceil(chars / 4);
}

const MODEL_ID = "fake-model";

type Delta = NonNullable<ChatCompletionChunk["choices"][number]>["delta"];

/** One unit of generated output: a stream delta, plus what it adds to the non-streamed message. */
type Piece = { delta: Delta };

type Plan = {
  pieces: Piece[];
  delayMs: number;
  /** Stop after the pieces and wait for an abort or `stop()`. */
  stall: boolean;
  finishReason: string;
  promptTokens: number;
  cachedTokens: number;
  toolCall?: { id: string; name: string; arguments: string };
};

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseIncoming(v: unknown): IncomingChatRequest | null {
  if (!isObject(v) || typeof v.model !== "string" || !Array.isArray(v.messages)) return null;
  if (v.stream !== undefined && typeof v.stream !== "boolean") return null;
  if (v.stream_options !== undefined && !isObject(v.stream_options)) return null;
  if (v.tools !== undefined && !Array.isArray(v.tools)) return null;
  return v as IncomingChatRequest;
}

/** Split `text` into `count` near-equal nonempty pieces. */
function splitText(text: string, count: number): string[] {
  if (text === "") return [];
  const n = Math.max(1, Math.min(Math.floor(count), text.length));
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(text.slice(Math.floor((i * text.length) / n), Math.floor(((i + 1) * text.length) / n)));
  return out;
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

export async function startFakeModelServer(opts: FakeServerOptions): Promise<FakeServer> {
  const keep = opts.keepRequests ?? true;
  const received: IncomingChatRequest[] = [];
  let count = 0;
  let active = 0;
  let aborted = 0;
  let sentAfterAbort = 0;
  let stopping = false;
  const stopWaiters = new Set<() => void>();
  const inFlight = new Set<Promise<void>>();

  function planFor(reply: Exclude<FakeReply, { kind: "error" }>, req: IncomingChatRequest, index: number): Plan {
    const promptTokens = (reply.kind === "text" ? reply.promptTokens : undefined) ?? approxPromptTokens(req);
    const cachedTokens = (reply.kind === "text" ? reply.cachedTokens : undefined) ?? 0;
    const base = { promptTokens, cachedTokens, delayMs: 0, stall: false, finishReason: "stop" };
    switch (reply.kind) {
      case "text": {
        const count = reply.chunkCount ?? 4;
        const pieces: Piece[] = [
          ...splitText(reply.reasoning ?? "", count).map((t) => ({ delta: { reasoning_content: t } })),
          ...splitText(reply.content, count).map((t) => ({ delta: { content: t } })),
        ];
        return { ...base, pieces, delayMs: reply.chunkDelayMs ?? 0, finishReason: reply.finishReason ?? "stop" };
      }
      case "toolCall": {
        const id = `call_${index}`;
        const pieces: Piece[] = [
          { delta: { tool_calls: [{ index: 0, id, type: "function", function: { name: reply.name, arguments: "" } }] } },
          { delta: { tool_calls: [{ index: 0, function: { arguments: reply.arguments } }] } },
        ];
        return { ...base, pieces, finishReason: "tool_calls", toolCall: { id, name: reply.name, arguments: reply.arguments } };
      }
      case "stall": {
        const pieces = Array.from({ length: Math.max(0, reply.chunksBeforeStall) }, () => ({ delta: { content: "x" } }));
        return { ...base, pieces, stall: true };
      }
    }
  }

  /**
   * Runs one generation: emits each piece with the configured delay, honouring client aborts
   * (unless `simulateNoCancel`) and `stop()`. Resolves to the emission timings when it ran to the end,
   * or `null` when it was cut short.
   */
  async function generate(plan: Plan, signal: AbortSignal, markAborted: () => void, emit: (p: Piece) => void) {
    const cancelled = () => stopping || (signal.aborted && !opts.simulateNoCancel);
    const t0 = performance.now();
    let tFirst: number | null = null;
    let emitted = 0;
    for (const piece of plan.pieces) {
      if (emitted > 0 || plan.delayMs > 0) await Bun.sleep(plan.delayMs);
      if (cancelled()) return null;
      if (signal.aborted) {
        markAborted();
        sentAfterAbort++;
      } else {
        emit(piece);
      }
      tFirst ??= performance.now();
      emitted++;
    }
    if (plan.stall) {
      await new Promise<void>((resolve) => {
        if (cancelled()) return resolve();
        const done = () => {
          stopWaiters.delete(done);
          resolve();
        };
        stopWaiters.add(done);
        if (!opts.simulateNoCancel) signal.addEventListener("abort", done, { once: true });
      });
      return null;
    }
    if (cancelled()) return null;
    const tEnd = performance.now();
    return { promptMs: (tFirst ?? tEnd) - t0, predictedMs: tFirst === null ? 0 : tEnd - tFirst, emitted };
  }

  function accounting(plan: Plan, t: { promptMs: number; predictedMs: number; emitted: number }): { usage: Usage; timings: Timings } {
    const usage: Usage = {
      prompt_tokens: plan.promptTokens,
      completion_tokens: t.emitted,
      total_tokens: plan.promptTokens + t.emitted,
      prompt_tokens_details: { cached_tokens: plan.cachedTokens },
    };
    const timings: Timings = {
      prompt_n: plan.promptTokens - plan.cachedTokens,
      prompt_ms: t.promptMs,
      cache_n: plan.cachedTokens,
      predicted_n: t.emitted,
      predicted_ms: t.predictedMs,
    };
    if (t.predictedMs > 0) timings.predicted_per_second = t.emitted / (t.predictedMs / 1000);
    return { usage, timings };
  }

  /** Counts the request as active until `work` settles, and lets `stop()` wait for it. */
  function track(work: Promise<void>): void {
    active++;
    const p = work.finally(() => {
      active--;
      inFlight.delete(p);
    });
    inFlight.add(p);
  }

  async function chat(request: Request): Promise<Response> {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return json({ error: { message: "request body is not JSON" } }, 400);
    }
    const req = parseIncoming(raw);
    if (!req) return json({ error: { message: "request is not a chat completion request" } }, 400);
    const index = count++;
    if (keep) received.push(req);
    const reply = opts.script(req, index);
    if (reply.kind === "error") {
      if (typeof reply.body === "string") return new Response(reply.body, { status: reply.status, headers: { "content-type": "text/plain" } });
      return json(reply.body, reply.status);
    }

    const plan = planFor(reply, req, index);
    const signal = request.signal;
    let counted = false;
    const markAborted = () => {
      if (!counted) {
        counted = true;
        aborted++;
      }
    };
    signal.addEventListener("abort", markAborted, { once: true });
    const id = `chatcmpl-fake-${index}`;
    const created = Math.floor(Date.now() / 1000);

    if (!req.stream) {
      let content = "";
      let reasoning = "";
      const work = generate(plan, signal, markAborted, (p) => {
        content += p.delta.content ?? "";
        reasoning += p.delta.reasoning_content ?? "";
      });
      track(work.then(() => undefined));
      const t = await work;
      if (!t) return new Response(null, { status: 499 });
      const message: ChatCompletion["choices"][number]["message"] = { role: "assistant", content: plan.toolCall ? null : content };
      if (reasoning !== "") message.reasoning_content = reasoning;
      if (plan.toolCall) {
        message.tool_calls = [{ id: plan.toolCall.id, type: "function", function: { name: plan.toolCall.name, arguments: plan.toolCall.arguments } }];
      }
      const body: ChatCompletion & Record<string, unknown> = {
        id,
        object: "chat.completion",
        created,
        model: req.model,
        choices: [{ index: 0, message, finish_reason: plan.finishReason }],
        ...accounting(plan, t),
      };
      return json(body);
    }

    const includeUsage = req.stream_options?.include_usage === true || opts.usageWithoutIncludeOption === true;
    const encoder = new TextEncoder();
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (chunk: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`));
          } catch {
            closed = true;
          }
        };
        const frame = (choices: ChatCompletionChunk["choices"], extra: Partial<ChatCompletionChunk> = {}) => ({
          id,
          object: "chat.completion.chunk",
          created,
          model: req.model,
          choices,
          ...extra,
        });
        let first = true;
        const work = generate(plan, signal, markAborted, (p) => {
          const delta = first ? { role: "assistant", ...p.delta } : p.delta;
          first = false;
          send(frame([{ index: 0, delta, finish_reason: null }]));
        }).then((t) => {
          if (t) {
            const { usage, timings } = accounting(plan, t);
            if (includeUsage) {
              send(frame([{ index: 0, delta: {}, finish_reason: plan.finishReason }]));
              send(frame([], { usage, timings }));
            } else {
              send(frame([{ index: 0, delta: {}, finish_reason: plan.finishReason }], { timings }));
            }
            send("[DONE]");
          }
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              // The client has already gone.
            }
          }
        });
        track(work);
      },
      cancel() {
        closed = true;
        markAborted();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: opts.port ?? 0,
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/health" && request.method === "GET") return json({ status: "ok" });
      if (pathname.startsWith("/v1/") && opts.apiKey !== undefined && request.headers.get("authorization") !== `Bearer ${opts.apiKey}`) {
        return json({ error: { message: "invalid api key" } }, 401);
      }
      if (pathname === "/v1/chat/completions" && request.method === "POST") return chat(request);
      if (pathname === "/v1/models" && request.method === "GET") return json({ object: "list", data: [{ id: MODEL_ID, object: "model" }] });
      if (pathname === "/v1/telemetry" && request.method === "GET") return json({ work: { active } });
      return json({ error: { message: "not found" } }, 404);
    },
  });

  return {
    url: `http://127.0.0.1:${server.port}`,
    requestCount: () => count,
    requests: () => [...received],
    active: () => active,
    abortedCount: () => aborted,
    chunksSentAfterAbort: () => sentAfterAbort,
    async stop() {
      stopping = true;
      for (const wake of [...stopWaiters]) wake();
      await Promise.all([...inFlight]);
      await server.stop(true);
    },
  };
}
