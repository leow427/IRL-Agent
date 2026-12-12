import type { NoticeResponse } from "@irl/shared";
import { Plugin } from "@opencode/plugin/tui";
import { createRoot, createSignal } from "solid-js";
import { systemClock } from "../core/clock";
import type { ClientState } from "../core/store";
import { UPDATE_DIALOG } from "../view/greeting";
import { statusLine } from "../view/status-line";
import { showCards } from "./card";
import { cardKeyLayer } from "./card-keys";
import { type AskEvent, createIrlClient } from "./client";
import { COMMANDS } from "./commands";
import { claimGreeting } from "./greeting";
import { createGreetingPlayer } from "./greeting-player";
import { createNoticeDialog } from "./notice";
import { createReactions } from "./reactions";
import { showSignIn } from "./sign-in";
import { createSignInForm, signInKeyLayer } from "./sign-in-form";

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
  const tick = setInterval(() => (setNow(Date.now()), reactNow()), 1000);

  irl.onState((s) => (setState(s), reactNow()), events.signal);
  irl.onToast((t) => ctx.ui.toast.show(t), events.signal);
  irl.onAsk((a) => asks[a.kind]?.(a.data), events.signal);
  // Read after subscribing, and used only if no newer state has arrived meanwhile.
  irl.snapshot().then(
    (s) => void (state() === null && (setState(s), reactNow())),
    () => {},
  );

  // The shipped configuration selects the IRL model, so no selection counts as the IRL model.
  const modelIsIrl = () => {
    const model = ctx.ui.model.current();
    return !model || model.providerID === "irl";
  };
  const line = () => {
    const s = state();
    if (s === null) return "";
    return statusLine(s, { modelIsIrl: modelIsIrl(), modelLabel: ctx.ui.model.current()?.modelID ?? "" }, now());
  };

  // D-52: any key finishes the greeting. The listener runs before the keymap's, which may stop a key it uses.
  const greeting = createGreetingPlayer(systemClock, createSignal);
  const finishGreeting = () => greeting.finish();
  ctx.renderer.keyInput.prependListener("keypress", finishGreeting);
  const greetingVisible = () => state()?.greeting != null && modelIsIrl();

  const notice = createNoticeDialog(ctx);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const form = createSignInForm({
    createSignal,
    submit: (input) => irl.call("sign_in", input),
    done: (output) => {
      ctx.ui.dialog.clear();
      if (!output.first_device) return;
      // D-16: the notice follows the first greeting, once it is typed out.
      noticeTimer = setTimeout(
        async () => {
          const result = await irl.call("notice", {});
          if (result.ok) notice.show(result.output as NoticeResponse);
        },
        state()?.greeting?.typing ? 1000 : 0,
      );
    },
  });
  asks.sign_in = () => showSignIn(ctx, form);
  const react = createReactions({
    alert: () => void ctx.ui.dialog.alert(UPDATE_DIALOG),
    toast: (t) => ctx.ui.toast.show(t),
    signIn: () => showSignIn(ctx, form),
    // PA-111: another window signed in, or this one did.
    closeSignIn: () => form.isOpen() && ctx.ui.dialog.clear(),
    greet: (text, typing) => greeting.play(text, typing),
  });
  // Run on each state and each second, which also sees a change of the selected model.
  const reactNow = () => {
    react(state(), ctx.ui.model.current());
    cards.update();
  };

  const cards = createRoot((disposeRoot) => {
    const shown = showCards(ctx, irl, state, now, (id) => run[id]?.());
    // A plugin reload does not clear plugin dialogs: the open card is closed with its keys.
    return { keys: shown.keys, update: shown.update, dispose: () => (shown.dispose(), disposeRoot()) };
  });
  // Key layers are created here, with no Solid owner, so OpenCode attaches them to its own.
  ctx.keymap.layer(() => cardKeyLayer(cards.keys));
  ctx.keymap.layer(() => signInKeyLayer(form));
  ctx.keymap.layer(notice.layer);
  const unclaimGreeting = claimGreeting(ctx, greeting.line, greetingVisible);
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
    unclaimGreeting();
    cards.dispose();
    ctx.renderer.keyInput.off("keypress", finishGreeting);
    greeting.dispose();
    clearTimeout(noticeTimer);
    notice.dispose();
    if (form.isOpen()) ctx.ui.dialog.clear();
  };
}

export default Plugin.define({ id: "irl.tui", setup });
