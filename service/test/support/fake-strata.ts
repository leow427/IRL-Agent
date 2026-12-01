export type FakeBehaviour =
  | { kind: "json"; status?: number; body: unknown }
  | { kind: "sse"; events: string[]; delayMs?: number }
  | { kind: "hang" }
  | { kind: "status"; status: number; body?: string };

/**
 * A stand-in for Strata's chat endpoint on loopback, recording each request's headers and body. Smaller than the
 * bench's fake model server, which scripts generated replies and does not record headers.
 */
export async function startFakeStrata(behaviour: FakeBehaviour): Promise<{
  baseUrl: string;
  received: Array<{ headers: Record<string, string>; body: unknown }>;
  aborted(): number;
  stop(): void;
}> {
  const received: Array<{ headers: Record<string, string>; body: unknown }> = [];
  let aborted = 0;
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
          const { events, delayMs = 0 } = behaviour;
          const enc = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            async pull(controller) {
              for (const e of events) {
                if (delayMs > 0) await Bun.sleep(delayMs);
                controller.enqueue(enc.encode(e));
              }
              controller.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "text/event-stream" } });
        }
      }
    },
  });
  return { baseUrl: `http://127.0.0.1:${server.port}`, received, aborted: () => aborted, stop: () => void server.stop(true) };
}
