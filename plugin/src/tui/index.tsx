import { Plugin } from "@opencode/plugin/tui";
import { createRoot, createSignal } from "solid-js";
import type { ClientState } from "../core/store";
import { statusLine } from "../view/status-line";
import { showCards } from "./card";
import { cardKeyLayer } from "./card-keys";
import { type AskEvent, createIrlClient } from "./client";
import { COMMANDS } from "./commands";

/** What each slash command opens. The tasks that add screens fill it, with `registerScreen` from `./screen`. */
const run: Record<string, () => void> = {};
/** What each question from the server part opens. The tasks that add the dialogs fill it. */
const asks: Partial<Record<AskEvent["kind"], (data: AskEvent["data"]) => void>> = {};

/**
 * The TUI part. It does not receive the plugin's options (F-9): it reads the client state from the server part over
 * the RPC and sends button presses back over it.
 */
async function setup(ctx: Plugin.Context): Promise<Plugin.Cleanup> {
  const irl = createIrlClient(ctx);
  const events = new AbortController();
  const [state, setState] = createSignal<ClientState | null>(null);
  // Countdowns move every second.
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 1000);

  irl.onState(setState, events.signal);
  irl.onToast((t) => ctx.ui.toast.show(t), events.signal);
  irl.onAsk((a) => asks[a.kind]?.(a.data), events.signal);
  // Read after subscribing, and used only if no newer state has arrived meanwhile.
  irl.snapshot().then(
    (s) => void (state() === null && setState(s)),
    () => {},
  );

  const line = () => {
    const s = state();
    if (s === null) return "";
    // The shipped configuration selects the IRL model, so no selection counts as the IRL model.
    const model = ctx.ui.model.current();
    return statusLine(s, { modelIsIrl: !model || model.providerID === "irl", modelLabel: model?.modelID ?? "" }, now());
  };

  const cards = createRoot((disposeRoot) => {
    const shown = showCards(ctx, irl, state, now);
    // A plugin reload does not clear plugin dialogs: the open card is closed with its keys.
    return { keys: shown.keys, dispose: () => (shown.dispose(), disposeRoot()) };
  });
  // Key layers are created here, with no Solid owner, so OpenCode attaches them to its own.
  ctx.keymap.layer(() => cardKeyLayer(cards.keys));
  // PA-68: a full-width row at the bottom of every screen, under OpenCode's own footer (F-6).
  const unslot = ctx.ui.slot({
    append: "app",
    render: () => (
      <box paddingLeft={2}>
        <text>{line()}</text>
      </box>
    ),
  });
  ctx.keymap.layer(() => ({
    commands: COMMANDS.map((c) => ({ id: `irl.${c.id}`, title: c.title, palette: true, slash: { name: c.slash }, run: () => run[c.id]?.() })),
  }));

  return () => {
    clearInterval(tick);
    events.abort();
    unslot();
    cards.dispose();
  };
}

export default Plugin.define({ id: "irl.tui", setup });
