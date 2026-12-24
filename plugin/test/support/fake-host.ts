import type { Plugin } from "@opencode/plugin";
import { flush } from "../../../service/test/support/wait";

type Ctx = Plugin.Context;
type SessionInfo = Plugin.SessionInfo;
type ModelInfo = Plugin.ModelInfo;
type ListedTool = Plugin.ListedTool;

/** The parts of OpenCode's server context the plugin uses, from the local declarations of the 2.5.1 API (PA-101). */
export type FakeHostContext = Pick<Ctx, "session" | "tool" | "model" | "shell" | "permission" | "rpc" | "options" | "location" | "app" | "event">;

type Hook = { domain: "session" | "tool" | "shell" | "permission"; name: string; callback: (event: any) => Promise<void> | void; providerID?: string };

export interface FakeHostOptions {
  options?: Ctx["options"];
  location?: Ctx["location"];
  sessions?: SessionInfo[];
  models?: ModelInfo[];
}

/**
 * A fake of OpenCode's server context. Hooks, transforms and RPC handlers are recorded, and the helpers fire them the
 * way the host does: a session hook scoped to a provider runs only for events whose `model.providerID` matches.
 */
export function createFakeHost(opts: FakeHostOptions = {}) {
  let hooks: Hook[] = [];
  let toolTransforms: Array<(editor: Plugin.ToolEditor) => void> = [];
  let modelTransforms: Array<(editor: Plugin.ModelEditor) => void> = [];
  const sessions = new Map((opts.sessions ?? []).map((s) => [s.id, s]));
  const rpcs: Array<{ id: string; handlers: Record<string, (input: any, context: any) => Promise<unknown>> }> = [];
  const rpcEvents: Array<{ id: string; name: string; data: unknown }> = [];
  let models: ModelInfo[] = structuredClone(opts.models ?? []);
  let reloads = 0;
  const asked: Plugin.PermissionAssert[] = [];
  let refusal: Error | null = null;
  const subscribers = new Set<{ types?: readonly string[]; push(e: Plugin.OpenCodeEvent): void }>();

  const registration = (remove: () => void): Plugin.Registration => ({ dispose: async () => remove() });
  const addHook = (domain: Hook["domain"], name: string, callback: Hook["callback"], providerID?: string) => {
    const hook = { domain, name, callback, providerID };
    hooks.push(hook);
    return Promise.resolve(registration(() => void (hooks = hooks.filter((h) => h !== hook))));
  };

  const ctx: FakeHostContext = {
    app: { name: "opencode", version: "2.5.1", channel: "latest" },
    location: opts.location ?? { directory: "/work/project", project: { id: "project", directory: "/work/project", canonical: "/work/project" } },
    options: opts.options ?? {},
    session: {
      hook: ((name: string, callback: Hook["callback"], options?: Plugin.ModelHookOptions) => addHook("session", name, callback, options?.providerID)) as Ctx["session"]["hook"],
      get: async ({ sessionID }) => {
        const s = sessions.get(sessionID);
        if (!s) throw new Error("Session not found");
        return s;
      },
    },
    tool: {
      transform: async (callback) => {
        toolTransforms.push(callback);
        return registration(() => void (toolTransforms = toolTransforms.filter((t) => t !== callback)));
      },
      hook: ((name: string, callback: Hook["callback"]) => addHook("tool", name, callback)) as Ctx["tool"]["hook"],
    },
    model: {
      transform: async (callback) => {
        modelTransforms.push(callback);
        return registration(() => void (modelTransforms = modelTransforms.filter((t) => t !== callback)));
      },
      reload: async () => void reloads++,
    },
    event: {
      // Registers when the first event is asked for, as a `for await` loop does at once, and ends when the signal aborts.
      subscribe: ((options: Plugin.SubscribeOptions = {}) =>
        (async function* () {
          const queue: Plugin.OpenCodeEvent[] = [];
          let wake = () => {};
          const sub = { types: options.types, push: (e: Plugin.OpenCodeEvent) => (queue.push(e), wake()) };
          subscribers.add(sub);
          const onAbort = () => wake();
          options.signal?.addEventListener("abort", onAbort);
          try {
            while (!options.signal?.aborted) {
              if (queue.length > 0) yield queue.shift()!;
              else await new Promise<void>((resolve) => (wake = resolve));
            }
          } finally {
            subscribers.delete(sub);
            options.signal?.removeEventListener("abort", onAbort);
          }
        })()) as Ctx["event"]["subscribe"],
    },
    shell: { hook: ((name: string, callback: Hook["callback"]) => addHook("shell", name, callback)) as Ctx["shell"]["hook"] },
    permission: {
      hook: ((name: string, callback: Hook["callback"]) => addHook("permission", name, callback)) as Ctx["permission"]["hook"],
      assert: async (input) => {
        asked.push(input);
        if (refusal) throw refusal;
      },
    },
    rpc: {
      register: (async (definition: { id: string }, handlers: Record<string, (input: any, context: any) => Promise<unknown>>) => {
        const entry = { id: definition.id, handlers };
        rpcs.push(entry);
        return {
          dispose: async () => void rpcs.splice(rpcs.indexOf(entry), 1),
          events: { emit: async (name: string, data: unknown) => void rpcEvents.push({ id: definition.id, name, data }) },
        };
      }) as Ctx["rpc"]["register"],
    },
  };

  async function fire(domain: Hook["domain"], name: string, event: any): Promise<void> {
    const providerID: string | undefined = event?.model?.providerID;
    for (const h of hooks.filter((h) => h.domain === domain && h.name === name)) {
      if (h.providerID !== undefined && h.providerID !== providerID) continue;
      await h.callback(event);
    }
  }

  return {
    ctx,
    /**
     * Runs the session hooks named `name` in registration order, and scoped hooks only for their provider. A prompt that
     * is not for OpenCode's queue is also delivered, as an idle session does it at once.
     */
    async fireSession<N extends keyof Plugin.SessionHooks>(name: N, event: Plugin.SessionHooks[N]) {
      await fire("session", name, event);
      if (name !== "prompt") return;
      const { sessionID, messageID, delivery } = event as Plugin.SessionPrompt;
      if (delivery === "steer") await this.inbox("delivered", sessionID, messageID);
    },
    /** Publishes what happened to a prompt in the inbox, and waits until the subscribers have read it. */
    async inbox(what: "delivered" | "cancelled", sessionID: string, inboxID: string) {
      this.emitEvent({ id: "evt_inbox", created: 0, type: `session.inbox.${what}`, durable: { aggregateID: sessionID, seq: 1, version: 1 }, data: { sessionID, inboxID } });
      await flush();
    },
    fireTool: <N extends keyof Plugin.ToolHooks>(name: N, event: Plugin.ToolHooks[N]) => fire("tool", name, event),
    fireShell: (name: "create.before", event: Plugin.ShellCreateBefore) => fire("shell", name, event),
    /** The tools after every registered transform, starting from `base`, with the tools the plugin added. */
    tools(base: ListedTool[] = []): Array<ListedTool | (Plugin.ToolInfo & { id: string })> {
      const list = new Map<string, ListedTool | (Plugin.ToolInfo & { id: string })>(base.map((t) => [t.id, t]));
      const editor: Plugin.ToolEditor = {
        list: () => [...list.values()],
        get: (id) => list.get(id),
        namespace: () => {},
        add: (tool) => void list.set(tool.name, { ...(tool as Plugin.ToolInfo), id: tool.name }),
        update: (id, update) => {
          const t = list.get(id);
          if (t) {
            const copy = { ...t };
            update(copy);
            list.set(id, copy);
          }
        },
        remove: (id) => void list.delete(id),
      };
      for (const t of toolTransforms) t(editor);
      return [...list.values()];
    },
    /** Runs every model transform over the host's models, as the host does at startup and on each reload. */
    applyModels(): ModelInfo[] {
      const key = (p: string, m: string) => `${p}/${m}`;
      const byKey = new Map(models.map((m) => [key(m.providerID, m.id), m]));
      const editor: Plugin.ModelEditor = {
        list: (providerID) => [...byKey.values()].filter((m) => providerID === undefined || m.providerID === providerID),
        get: (p, m) => byKey.get(key(p, m)),
        update: (p, m, update) => {
          const model = byKey.get(key(p, m));
          if (model) update(model);
        },
        remove: (p, m) => void byKey.delete(key(p, m)),
      };
      for (const t of modelTransforms) t(editor);
      models = [...byKey.values()];
      return models;
    },
    /** Makes models available, as a provider becoming available does (F-11). */
    setModels: (next: ModelInfo[]) => void (models = structuredClone(next)),
    reloads: () => reloads,
    /** The effect that the plugin leaves on a permission OpenCode has evaluated. */
    async evaluate(event: Omit<Plugin.PermissionEvaluation, "sessionID">) {
      const evaluation = { sessionID: "ses_1", ...event };
      await fire("permission", "evaluate", evaluation);
      return evaluation.effect;
    },
    /** The permissions that the plugin asked for. */
    asked: () => asked,
    /** Every later permission is refused with this error. */
    refuse: (error: Error) => void (refusal = error),
    addSession: (s: SessionInfo) => void sessions.set(s.id, s),
    /** Calls a registered RPC method as the TUI part would. */
    async rpcCall(id: string, method: string, input: unknown): Promise<unknown> {
      const handler = rpcs.find((r) => r.id === id)?.handlers[method];
      if (!handler) throw new Error(`no RPC method ${id}.${method}`);
      const error = (type: string, message: string, data?: unknown) => ({ type, message, data });
      return handler(input, { signal: new AbortController().signal, error });
    },
    rpcEvents: () => rpcEvents,
    /** Delivers a server event to every subscription whose types include it. */
    emitEvent(e: Plugin.OpenCodeEvent) {
      for (const sub of subscribers) if (!sub.types || sub.types.includes(e.type)) sub.push(e);
    },
    subscriptions: () => subscribers.size,
    hookCount: (domain: Hook["domain"], name: string) => hooks.filter((h) => h.domain === domain && h.name === name).length,
  };
}

export type FakeHost = ReturnType<typeof createFakeHost>;
