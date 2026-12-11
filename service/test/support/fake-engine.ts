export type FakeBehaviour =
  | { kind: "json"; status?: number; body: unknown }
  /** hold: after the last event the stream stays open, sending nothing, until the request is aborted or finishHeld() is called. */
  | { kind: "sse"; events: string[]; delayMs?: number; hold?: boolean }
  | { kind: "hang" }
  | { kind: "status"; status: number; body?: string };

/**
 * A stand-in for the engine's chat endpoint on loopback, recording each request's headers and body. Smaller than the
 * bench's fake model server, which scripts generated replies and does not record headers.
 */
export async function startFakeEngine(behaviour: FakeBehaviour): Promise<{
  baseUrl: string;
  received: Array<{ headers: Record<string, string>; body: unknown }>;
  aborted(): number;
  /** Sends `data: [DONE]` on every stream held open by `hold` and ends it. */
  finishHeld(): void;
  stop(): void;
}> {
  const received: Array<{ headers: Record<string, string>; body: unknown }> = [];
  let aborted = 0;
  const held = new Set<() => void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/v1/chat/completions" || request.method !== "POST") return new Response(null, { status: 404 });
      request.signal.addEventListener("abort", () => aborted++, { once: true });
      received.push({ headers: Object.fromEntries(request.headers), body: await request.json() });
      switch (behaviour.kind) {
        case "json":
          return Response.json(behaviour.body, { status: behaviour.status ?? 200 });
        case "status":
          return new Response(behaviour.body ?? null, { status: behaviour.status });
        case "hang":
          await new Promise((resolve) => request.signal.addEventListener("abort", resolve, { once: true }));
          return new Response(null, { status: 499 });
        case "sse": {
          const { events, delayMs = 0, hold = false } = behaviour;
          const enc = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              for (const e of events) {
                if (delayMs > 0) await Bun.sleep(delayMs);
                controller.enqueue(enc.encode(e));
              }
              if (hold && !request.signal.aborted) {
                let finished = false;
                await new Promise<void>((resolve) => {
                  const finish = () => {
                    finished = true;
                    resolve();
                  };
                  held.add(finish);
                  request.signal.addEventListener("abort", () => (held.delete(finish), resolve()), { once: true });
                });
                if (finished) controller.enqueue(enc.encode("data: [DONE]\n\n"));
              }
              controller.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "text/event-stream" } });
        }
      }
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    received,
    aborted: () => aborted,
    finishHeld() {
      const all = [...held];
      held.clear();
      for (const finish of all) finish();
    },
    stop: () => void server.stop(true),
  };
}

/** How the engine answers a request: every upstream request streams, so a plain reply arrives as these events. */
export function sseCompletion(content: string, usage: Record<string, number> = { prompt_tokens: 65, completion_tokens: 87 }): FakeBehaviour {
  const head = { id: "chatcmpl-fake", object: "chat.completion.chunk", created: 0, model: "fake-model" };
  const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  return {
    kind: "sse",
    events: [
      ev({ ...head, choices: [{ index: 0, delta: { role: "assistant", content } }] }),
      ev({ ...head, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      ev({ ...head, choices: [], usage }),
      "data: [DONE]\n\n",
    ],
  };
}

/** The non-streamed reply the gateway assembles from sseCompletion(content, usage). */
export const assembledCompletion = (content: string, usage: Record<string, number> = { prompt_tokens: 65, completion_tokens: 87 }) => ({
  id: "chatcmpl-fake",
  object: "chat.completion",
  created: 0,
  model: "fake-model",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
  usage,
});
