// Run by state-machines.test.ts in a process of its own: a reply ends while the database refuses the write that belongs
// to its end. Prints "alive" when the process goes on and answers the next request.
import { systemClock } from "../../src/clock";
import { createSharingTestContext } from "../support/sharing-harness";

const how = process.argv[2];
const t = createSharingTestContext();
Object.assign(t.ctx, { clock: systemClock });
t.ctx.settings.set("gateway.stall_timeout_seconds", 1, { kind: "setup" });
let engine: ReadableStreamDefaultController<Uint8Array> | null = null;
t.ctx.engine = {
  chat: async (_body, signal) => {
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (engine = c) });
    signal.addEventListener("abort", () => engine?.error(signal.reason), { once: true });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  },
};
const a = t.user("Person A");
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, development: false, fetch: t.app.fetch, error: () => new Response("error", { status: 500 }) });
const client = new AbortController();
const reply = fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
  method: "POST",
  signal: client.signal,
  headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json" },
  body: JSON.stringify({ model: "irl", stream: true, messages: [{ role: "user", content: "hello" }] }),
});
while (engine === null) await Bun.sleep(1);
const send = (text: string) => engine!.enqueue(new TextEncoder().encode(text));
send(": first\n\n");
const reader = (await reply).body!.getReader();
await reader.read();
t.ctx.db.exec("CREATE TRIGGER refuse BEFORE UPDATE OF last_reply_end_at ON turns BEGIN SELECT RAISE(ABORT, 'disk full'); END");
send('data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n');
await reader.read();
if (how === "disconnect") client.abort();
// As in the real service, the module has finished loading when the reply ends: an error that leaves a callback then ends
// the process.
setTimeout(async () => {
  const next = await fetch(`http://127.0.0.1:${server.port}/api/client/status`, { headers: { authorization: `Bearer ${a.key}` } });
  console.log(next.ok ? "alive" : `answered ${next.status}`);
  process.exit(0);
}, 2000);
