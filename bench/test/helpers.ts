import type { FakeClock } from "../src/measure/clock";

/** A fetch that advances `clock` by `delayMs()` before a streamed chat reply returns, like a server that holds its headers until the first token. */
export function slowStreams(clock: FakeClock, delayMs: () => number): typeof fetch {
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      if (typeof init?.body === "string" && (JSON.parse(init.body) as { stream?: boolean }).stream === true) clock.advance(delayMs());
      return res;
    },
    { preconnect: fetch.preconnect },
  );
}

/** A fetch that serves one model, and answers every chat with `usage` and `content` and no timings. */
export function scriptedFetch(usage: Record<string, number>, content: string): typeof fetch {
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/v1/models")) return Response.json({ data: [{ id: "m" }] });
      const stream = (JSON.parse(String(init?.body)) as { stream?: boolean }).stream === true;
      if (!stream) return Response.json({ choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage });
      const events = [{ choices: [{ index: 0, delta: { content }, finish_reason: "stop" }] }, { choices: [], usage }];
      return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    },
    { preconnect: fetch.preconnect },
  );
}
