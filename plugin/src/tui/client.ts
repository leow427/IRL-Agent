import { Rpc } from "@opencode/plugin/rpc";
import type { Plugin } from "@opencode/plugin/tui";
import type { ToastEvent } from "../core/notify";
import type { ClientState } from "../core/store";
import { IRL_RPC_CONTRACT } from "../rpc";
import type { CallResult, RpcOps } from "../rpc-ops";

export type AskEvent = { kind: "project" | "profile" | "notice" | "sign_in" | "update_needed"; data: Record<string, unknown> };

/**
 * The TUI part's side of the plugin's RPC (PA-88). The TUI part defines the contract itself (PA-102), and the types of
 * the events' data come from the server part's declarations.
 */
export function createIrlClient(ctx: Plugin.Context) {
  const rpc = ctx.client.rpc(Rpc.define(IRL_RPC_CONTRACT));
  return {
    snapshot: async () => (await rpc.snapshot({})) as ClientState,
    /** Runs one operation. A failure to reach the server part is a result too, so a button press never throws. */
    async call<K extends keyof RpcOps>(op: K, input: RpcOps[K]["input"]): Promise<CallResult> {
      try {
        return (await rpc.call({ op, input })) as CallResult;
      } catch {
        return { ok: false, code: "internal_error", message: "The IRL plugin did not answer. Try again." };
      }
    },
    onState: (fn: (s: ClientState) => void, signal: AbortSignal) => rpc.events.on("state", (e) => fn(e.data as unknown as ClientState), { signal }),
    onToast: (fn: (t: ToastEvent) => void, signal: AbortSignal) => rpc.events.on("toast", (e) => fn(e.data as unknown as ToastEvent), { signal }),
    onAsk: (fn: (a: AskEvent) => void, signal: AbortSignal) => rpc.events.on("ask", (e) => fn(e.data as unknown as AskEvent), { signal }),
  };
}

export type IrlClient = ReturnType<typeof createIrlClient>;
