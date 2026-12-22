import { Rpc } from "@opencode/plugin/rpc";
import type { Plugin } from "@opencode/plugin/tui";
import type { ToastEvent } from "../core/notify";
import type { ClientState, InstanceState } from "../core/store";
import { IRL_RPC_CONTRACT } from "../rpc";
import type { CallResult, RpcOps } from "../rpc-ops";

export type AskEvent = { kind: "project" | "profile" | "notice" | "sign_in"; data: Record<string, unknown> };

/** Every instance reports one event of the service within this time. The same event later is a new one. */
const SAME_EVENT_MS = 60_000;

/**
 * The TUI part's side of the plugin's RPC (PA-88). The TUI part defines the contract itself (PA-102), and the types of
 * the events' data come from the server part's declarations.
 *
 * OpenCode runs the server part once per folder open in the window, each with its own state and its own held requests
 * (PA-402). The window shows one instance's state, and calls that instance: the one with a paused request, else the one
 * with a waiting request, else the launch folder's.
 */
export function createIrlClient(ctx: Plugin.Context) {
  const rpc = ctx.client.rpc(Rpc.define(IRL_RPC_CONTRACT));
  // Not `ctx.location`, which follows the session on screen and is undefined when that session's folder is gone.
  const home = ctx.data.location.default().directory;
  const at = (folder: string) => ({ location: { directory: folder } });
  /** The last state of each folder's newest instance. */
  const states = new Map<string, InstanceState>();
  let shown = home;

  /** The instance to show. The one on screen stays while its request is held like the others'. */
  function choose(): string {
    for (const mode of ["paused", "waiting"]) {
      const holds = [...states].filter(([, s]) => s.hold?.mode === mode).map(([folder]) => folder);
      if (holds.length > 0) return holds.includes(shown) ? shown : holds[0]!;
    }
    return states.has(home) ? home : [...states.keys()][0]!;
  }
  function take(folder: string, state: InstanceState): ClientState {
    // At "Reload configuration" OpenCode keeps the old instance until its step ends, and calls no longer reach it.
    if (state.instance >= (states.get(folder)?.instance ?? 0)) states.set(folder, state);
    shown = choose();
    const s = states.get(shown)!;
    // PA-90: the first request in any folder ends the greeting, which only its own instance knows.
    const greeted = [...states.values()].some((o) => o.greeting === null && o.account !== null && o.account.userId === s.account?.userId);
    return greeted && s.greeting !== null ? { ...s, greeting: null } : s;
  }

  /** The last toast shown for each event of the service. */
  const toasted = new Map<string, { instance: number; at: number }>();
  /** Whether another instance already had this event's toast shown. */
  function repeated({ id, instance }: NonNullable<ToastEvent["event"]>): boolean {
    const last = toasted.get(id);
    if (last && last.instance !== instance && Date.now() - last.at < SAME_EVENT_MS) return true;
    toasted.set(id, { instance, at: Date.now() });
    return false;
  }

  return {
    /** The folder whose instance's state is shown. */
    folder: () => shown,
    /** Runs one operation in the instance shown, or in that of `folder`. A failure to reach it is a result too, so a button press never throws. */
    async call<K extends keyof RpcOps>(op: K, input: RpcOps[K]["input"], folder = shown): Promise<CallResult<RpcOps[K]["output"]>> {
      try {
        return (await rpc.call({ op, input }, at(folder))) as CallResult<RpcOps[K]["output"]>;
      } catch {
        return { ok: false, code: "internal_error", message: "The IRL plugin did not answer. Try again." };
      }
    },
    /** Runs `fn` with the state to show, at each state of any instance. */
    onState(fn: (s: ClientState) => void, signal: AbortSignal): void {
      rpc.events.on("state", (e) => fn(take(e.location?.directory ?? home, e.data as unknown as InstanceState)), { signal });
      // Read after subscribing, and used only if no newer state of the launch folder has arrived meanwhile.
      rpc.snapshot({}, at(home)).then(
        (s) => void (states.has(home) || signal.aborted || fn(take(home, s as InstanceState))),
        () => {},
      );
    },
    onToast(fn: (t: Omit<ToastEvent, "event">) => void, signal: AbortSignal): void {
      rpc.events.on(
        "toast",
        (e) => {
          const { event, ...toast } = e.data as unknown as ToastEvent;
          if (event === undefined || !repeated(event)) fn(toast);
        },
        { signal },
      );
    },
    onAsk: (fn: (a: AskEvent) => void, signal: AbortSignal) => rpc.events.on("ask", (e) => fn(e.data as unknown as AskEvent), { signal }),
  };
}

export type IrlClient = ReturnType<typeof createIrlClient>;
