import type { ChatCompletionRequest } from "@irl/shared";
import { call, seedDevice, seedUser } from "../../../service/test/support/harness";
import { startTestService } from "../support/service";

type Chat = { body: ChatCompletionRequest; signal: AbortSignal };
const EVENT_STREAM = { headers: { "content-type": "text/event-stream" } };

const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
export const chunk = (delta: object, finish_reason: string | null = null) =>
  data({ id: "chatcmpl-fake", object: "chat.completion.chunk", created: 0, model: "fake-model", choices: [{ index: 0, delta, finish_reason }] });
/** A whole answer of the engine. */
export const reply = (text: string) => new Response(chunk({ role: "assistant", content: text }) + chunk({}, "stop") + "data: [DONE]\n\n", EVENT_STREAM);
/** A call of a tool that asks nothing, so the agent goes on by itself. */
const toolCall = (id: string) =>
  chunk({ role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name: "glob", arguments: JSON.stringify({ pattern: "*.md" }) } }] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n";

/**
 * The real service in memory behind a port of this machine, with a scripted engine in place of the model. It runs on real
 * time, which `later` can move forward. Person B uses OpenCode, and Person A is the other person at the lab.
 *
 * The engine answers a prompt with `ANSWER prompt`, one that holds `use a tool` with a tool call, and a tool's result
 * with `ANSWER tool`.
 */
export function startLab(o: { admin?: boolean; tls?: { key: string; cert: string } } = {}) {
  const t = startTestService({ start: Date.now(), background: true });
  let ahead = 0;
  const ticking = setInterval(() => t.clock.advance(Math.max(0, Date.now() + ahead - t.clock.now())), 20);
  const other = t.user("Person A");
  const user = seedUser(t.ctx, { displayName: "Person B", studentId: "9999999", role: o.admin ? "admin" : "staff" });
  // An admin action needs a device that was enrolled with a code.
  const { key } = seedDevice(t.ctx, user.id, { withCode: o.admin });

  let calls = 0;
  let stopped = false;
  t.ctx.engine = {
    chat: async (body, signal) => {
      const chat = { body: body as ChatCompletionRequest, signal };
      lab.asked.push(chat.body);
      const scripted = lab.engineOnce;
      if (scripted) return (lab.engineOnce = null), scripted(chat);
      const last = chat.body.messages.at(-1)!;
      if (last.role === "tool") lab.toolResults++;
      if (last.role === "tool") return reply("ANSWER tool");
      return JSON.stringify(last).includes("use a tool") ? new Response(toolCall(`call_${++calls}`), EVENT_STREAM) : reply("ANSWER prompt");
    },
  };

  const lab = {
    t,
    user,
    key,
    /** Every request that reached the lab, as "POST /v1/chat/completions". */
    seen: [] as string[],
    /** Every request that the engine received, Person A's too. */
    asked: [] as ChatCompletionRequest[],
    /** How many tool results the engine has answered. */
    toolResults: 0,
    /** The names of the headers of every model request. */
    chatHeaders: new Set<string>(),
    /** What the engine does with its next request, in place of its answer. */
    engineOnce: null as ((chat: Chat) => Response) | null,
    /** What the service answers to every model request, in place of its own answer. */
    refusal: null as (() => Response) | null,
    /** Runs once, before the service gets the next model request, or the next one whose last message has this role. */
    beforeChat: null as { role?: "tool"; run: () => Promise<void> | void } | null,
    /** Changes every status on its way to the client, as a service of a later release would send it. */
    status: null as ((status: any) => unknown) | null,
    /** Accepts requests and answers none. */
    silent: false,
    port: 0,
    count: (request: string) => lab.seen.filter((s) => s === request).length,
    /** Person B's place in the queue, or null. */
    place: () => t.sharing.scheduler.queuePosition(user.id),
    /** Ends Person B's turn and gives the machine to Person A. */
    async take(): Promise<void> {
      t.engine.release(user.id);
      const res = await call(t.app, "POST", "/v1/chat/completions", { key: other.key, body: { model: "irl", stream: true, messages: [{ role: "user", content: "hello" }] } });
      if (res.status !== 200) throw new Error(`Person A did not get the machine: ${res.status} ${await res.text()}`);
      await res.text();
    },
    /** Person A releases the machine. */
    async give(): Promise<void> {
      await call(t.app, "POST", "/api/client/release", { key: other.key });
    },
    /** Moves the service's time forward. */
    later: (ms: number) => void (ahead += ms),
    /** Sends the status to every window again. */
    push: () => t.sharing.scheduler.reconcile({ changed: true }),
    down: () => ((stopped = true), void server.stop(true)),
    up: () => ((stopped = false), void (server = serve(lab.port))),
    stop() {
      clearInterval(ticking);
      server.stop(true);
      t.cleanup();
    },
  };

  /** An event stream whose statuses `lab.status` changes. The service sends each event as one chunk. */
  const changed = (res: Response) => {
    const [encoder, decoder] = [new TextEncoder(), new TextDecoder()];
    const change = (event: string) =>
      lab.status && event.startsWith("event: status\n")
        ? event.replace(/^data: (.*)$/m, (_, json: string) => `data: ${JSON.stringify({ type: "status", status: lab.status!(JSON.parse(json).status) })}`)
        : event;
    return new Response(res.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (c, out) => out.enqueue(encoder.encode(change(decoder.decode(c)))) })), res);
  };
  const serve = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      idleTimeout: 0,
      tls: o.tls,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        lab.seen.push(`${req.method} ${path}`);
        if (lab.silent) return new Promise<Response>(() => {});
        if (path === "/v1/chat/completions") {
          for (const name of req.headers.keys()) lab.chatHeaders.add(name);
          if (lab.refusal) return lab.refusal();
          const body = await req.text();
          const before = lab.beforeChat;
          if (before && (!before.role || JSON.parse(body).messages.at(-1).role === before.role)) {
            lab.beforeChat = null;
            await before.run();
            // It may have stopped the lab, and then the request never arrived.
            if (stopped) return new Response();
          }
          return t.app.fetch(new Request(req.url, { method: "POST", headers: req.headers, body, signal: req.signal }));
        }
        const res = await t.app.fetch(req);
        if (path === "/api/client/events") return changed(res);
        if (path === "/api/client/status" && lab.status) return Response.json(lab.status(await res.json()));
        return res;
      },
    });
  let server = serve(0);
  lab.port = server.port!;
  return lab;
}
export type Lab = ReturnType<typeof startLab>;
