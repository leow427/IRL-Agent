import type { Plugin } from "@opencode/plugin";
import { createIrlApi, IrlApiError } from "../core/api";
import type { Clock } from "../core/clock";
import { createFileStorage } from "../core/file-storage";
import { createLiveStatus } from "../core/live-status";
import { createStore, type ClientState } from "../core/store";
import type { IRL_RPC_CONTRACT } from "../rpc";
import { callOp, type Ops } from "./ops";
import { readOptions } from "./options";

/** The parts of OpenCode's server context the plugin uses, which the fake host implements. */
export type HostContext = Pick<Plugin.Context, "session" | "tool" | "model" | "shell" | "rpc" | "options" | "location" | "app">;

export interface ServerDeps {
  clock: Clock;
  fetch: (req: Request) => Promise<Response>;
  env: Record<string, string | undefined>;
  hostname: string;
  platform: NodeJS.Platform;
  /** The RPC contract as `Rpc.define` returned it, which only `server/index.ts` calls (PA-102). */
  rpc: typeof IRL_RPC_CONTRACT;
}

/** PA-92: setup never waits longer than this for the service. */
export const SETUP_WAIT_MS = 3000;
const IRL_PROVIDER = "irl";
const IRL_MODEL = "irl";

type Limits = NonNullable<ClientState["limits"]>;

/** Settles with the promise's result, or with `undefined` when it has not settled after `ms` on the clock. */
function within<T>(clock: Clock, promise: Promise<T>, ms: number): Promise<{ value: T } | { error: unknown } | undefined> {
  return new Promise((resolve) => {
    const timer = clock.setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => (clock.clearTimeout(timer), resolve({ value })),
      (error: unknown) => (clock.clearTimeout(timer), resolve({ error })),
    );
  });
}

/** The OpenCode adapter of the server part. `server/index.ts` passes the real clock, fetch and environment. */
export function createServerSetup(deps: ServerDeps): (ctx: HostContext) => Promise<() => Promise<void>> {
  return async (ctx) => {
    const options = readOptions(ctx.options);
    // PA-104: the folder and the key are read before the RPC is registered, so the first snapshot is already right.
    const dataDir = deps.env.IRL_DATA_DIR;
    const storage = dataDir ? createFileStorage(dataDir, deps.clock) : null;
    const key = async () => {
      const value = await storage?.get("device");
      return typeof value === "string" ? value : null;
    };
    const hasKey = (await key()) !== null;
    const store = createStore();
    store.update({ service: !dataDir ? "not_started" : hasKey ? "connecting" : "signed_out" });

    const ops: Ops = {};
    const rpc = await ctx.rpc.register(deps.rpc, {
      snapshot: async () => store.get(),
      // The contract's JSON Schema types the input as unknown, so its shape is checked here.
      call: async (request) => {
        const { op, input } = (request ?? {}) as { op?: unknown; input?: unknown };
        return callOp(ops, typeof op === "string" ? op : "", input);
      },
    });
    // An event the TUI part cannot receive is dropped: the next state replaces it.
    store.onChange((state) => void rpc.events.emit("state", state).catch(() => {}));
    if (!dataDir) return () => rpc.dispose();

    const api = createIrlApi({ baseUrl: options.serviceUrl, clientVersion: options.clientVersion, fetch: deps.fetch, key, clock: deps.clock });

    let limits: Limits | null = null;
    /** Stores new limits and has OpenCode run the model transform again. */
    const applyLimits = async (next: Limits) => {
      if (limits?.context === next.context && limits.output === next.output) return;
      limits = next;
      store.update({ limits });
      await ctx.model.reload();
    };
    const loadLimits = () => api.models().then(({ context, output }) => applyLimits({ context, output }));

    let opened = false;
    const live = createLiveStatus({
      api,
      clock: deps.clock,
      onEvent: () => {},
      onStatus: (status, reachable) => store.update({ status, service: reachable ? "ok" : "unreachable" }),
      onRefused: (code) => store.update({ status: null, service: code === "client_too_old" ? "client_too_old" : "signed_out" }),
      // Limits loaded by setup need no second request at the first stream.
      onOpen: () => {
        if (opened || limits === null) loadLimits().catch(() => {});
        opened = true;
      },
    });

    let started = false;
    if (hasKey) {
      const loading = api.models();
      const result = await within(deps.clock, loading, SETUP_WAIT_MS);
      if (result === undefined) {
        // Limits that arrive after setup stopped waiting are applied then.
        loading.then(({ context, output }) => applyLimits({ context, output })).catch(() => {});
        store.update({ service: "unreachable" });
        started = true;
      } else if ("value" in result) {
        limits = { context: result.value.context, output: result.value.output };
        store.update({ service: "ok", limits });
        started = true;
      } else {
        const code = result.error instanceof IrlApiError ? result.error.code : null;
        if (code === "client_too_old") store.update({ service: "client_too_old" });
        else if (code === "account_disabled") store.update({ service: "signed_out" });
        else {
          store.update({ service: "unreachable" });
          started = true;
        }
      }
    }

    // F-11: the first run finds no IRL model, and the editor is synchronous, so it reads limits loaded beforehand.
    const transform = await ctx.model.transform((editor) => {
      if (limits === null) return;
      const { context, output } = limits;
      editor.update(IRL_PROVIDER, IRL_MODEL, (model) => {
        model.limit.context = context;
        model.limit.output = output;
      });
    });

    if (started) live.start();
    return async () => {
      live.stop();
      await transform.dispose();
      await rpc.dispose();
    };
  };
}
