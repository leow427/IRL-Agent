import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { sseCompletion } from "../../../service/test/support/fake-engine";
import { createFileStorage } from "../../src/core/file-storage";
import type { ClientState } from "../../src/core/store";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "./fake-host";
import { startTestService, TEST_CLIENT_VERSION } from "./service";

export const BASE = "http://127.0.0.1:8787";
export const CHAT = "/v1/chat/completions";
export const IRL: Plugin.ModelRef = { id: "irl", providerID: "irl" };
export const OTHER: Plugin.ModelRef = { id: "other", providerID: "other" };
export const DIR = "/work/project";

/**
 * The real service with an engine that answers at once and Person B, whose key and account are stored in a temporary
 * data folder, and every request the plugin sends. `net.down` makes every request to a path fail as a network error,
 * and `net.hang` leaves it unanswered. Each of `cuts` ends one event stream, as a dropped connection does.
 * `cleanups` collects what the test's `afterEach` runs.
 */
export async function pluginService(cleanups: Array<() => Promise<void> | void>) {
  const t = startTestService();
  cleanups.push(() => t.cleanup());
  const completion = (sseCompletion("hi") as { events: string[] }).events.join("");
  t.ctx.engine = { chat: async () => new Response(completion, { headers: { "content-type": "text/event-stream" } }) };
  const b = t.user("Person B");
  const dataDir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const storage = createFileStorage(dataDir, t.clock);
  await storage.set("device", b.key);
  await storage.set("account", { userId: b.user.id, displayName: "Person B", role: "staff" });
  const sent: Array<{ method: string; path: string; headers: Record<string, string> }> = [];
  const net = { down: new Set<string>(), hang: new Set<string>() };
  const cuts: Array<() => void> = [];
  const fetch = async (req: Request) => {
    const path = new URL(req.url).pathname;
    sent.push({ method: req.method, path, headers: Object.fromEntries(req.headers) });
    if (net.down.has(path)) throw new TypeError("network down");
    if (net.hang.has(path)) return new Promise<Response>(() => {});
    const res = await t.app.fetch(req);
    if (path !== "/api/client/events" || !res.body) return res;
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const ac = new AbortController();
    cuts.push(() => ac.abort());
    res.body.pipeTo(pipe.writable, { signal: ac.signal }).catch(() => {});
    return new Response(pipe.readable, res);
  };
  return { t, b, dataDir, storage, sent, net, fetch, cuts };
}

export type PluginService = Awaited<ReturnType<typeof pluginService>>;

/** One TUI window's server part on the service's data folder, with a root session and a subagent's session in `DIR`. */
export async function pluginWindow(
  s: PluginService,
  cleanups: Array<() => Promise<void> | void>,
  o: { env?: Record<string, string>; location?: Plugin.Location } = {},
) {
  const location = { directory: DIR };
  const host = createFakeHost({
    options: { service_url: BASE, client_version: TEST_CLIENT_VERSION },
    location: o.location,
    sessions: [
      { id: "ses_root", location },
      { id: "ses_child", parentID: "ses_root", location },
      { id: "ses_other", location: { directory: "/work/other" } },
    ],
  });
  const cleanup = await createServerSetup({ clock: s.t.clock, fetch: s.fetch, env: { IRL_DATA_DIR: s.dataDir, ...o.env }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT })(
    host.ctx,
  );
  cleanups.push(cleanup);
  const snapshot = () => host.rpcCall("irl", "snapshot", {}) as Promise<ClientState>;
  const call = (op: string, input: unknown) => host.rpcCall("irl", "call", { op, input }) as Promise<{ ok: boolean; output?: any; code?: string; message?: string; details?: Record<string, unknown> }>;
  /** Fires an IRL model request in `sessionID` and returns the headers the chat request reached the service with. */
  const request = async (sessionID = "ses_root") => {
    const event: Plugin.SessionHttpRequest = {
      sessionID,
      agent: "build",
      model: IRL,
      kind: "primary",
      request: new Request(`${BASE}${CHAT}`, { method: "POST", body: JSON.stringify({ model: "irl", messages: [{ role: "user", content: "hello" }] }) }),
    };
    const before = s.sent.length;
    await host.fireSession("http.request", event);
    expect200(event.response);
    return s.sent.slice(before).find((r) => r.path === CHAT)!.headers;
  };
  /**
   * Fires the `context` hook, or that of another request kind, as OpenCode does before a model call, and returns the
   * system parts after it. As in OpenCode, the part that holds its instructions has `metadata`.
   */
  const context = async (
    sessionID = "ses_root",
    model = IRL,
    o: { kind?: "context" | "compaction" | "generate"; system?: Plugin.SystemPart[]; messages?: Plugin.SessionRequestMessage[]; options?: Record<string, unknown> } = {},
  ) => {
    const system = o.system ?? [{ type: "text" as const, text: "You are OpenCode.", metadata: { experimental: { instructions: [] } } }];
    const event: Plugin.SessionContext = { sessionID, agent: "build", model, system, messages: o.messages ?? [], options: o.options ?? {}, tools: {} };
    await host.fireSession(o.kind ?? "context", event);
    return event.system.map((p) => p.text);
  };
  const asks = (kind: string) => host.rpcEvents().filter((e) => e.name === "ask" && (e.data as { kind: string }).kind === kind).map((e) => (e.data as { data: any }).data);
  return { host, snapshot, call, request, context, asks, cleanup };
}

function expect200(res: Response | undefined): void {
  if (res?.status !== 200) throw new Error(`the IRL request was answered with ${res?.status}`);
}
