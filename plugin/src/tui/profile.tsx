import type { ScrollBoxRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { ProfileResponse } from "../core/replies";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import type { CardText } from "../view/cards";
import { acceptanceText, PROFILE_EDITOR, PROFILE_LIMIT, profileScreen, profileWaits, tooLong } from "../view/profile";
import { CardView } from "./card";
import type { Choice, ChoiceSpec } from "./choice";
import type { IrlClient } from "./client";
import { registerScreen } from "./screen";
import { createTextEditor } from "./text-editor";

/**
 * Shows a question as a custom dialog, with the keys of `choiceKeyLayer`. `closed` runs when the dialog closes. `fit`,
 * if given, draws the text for the terminal's height in rows, so a long text scrolls and keeps its buttons on screen.
 */
export function showChoice(
  ctx: Plugin.Context,
  choice: Choice,
  spec: ChoiceSpec,
  size: "medium" | "large" = "medium",
  closed = () => {},
  fit?: (rows: number) => CardText,
): void {
  // The host closes the dialog on screen first, which closes a choice already open, so this one opens after it.
  ctx.ui.dialog.show(
    () => {
      const terminal = useTerminalDimensions();
      return <CardView text={() => (fit ? fit(terminal().height) : spec.text)} selected={choice.selected} scrollRef={choice.attach} />;
    },
    () => (choice.closed(), closed()),
  );
  ctx.ui.dialog.set({ size });
  choice.open(spec);
}

type Shown = RpcOps["profile"]["output"];
/** What the review shows: the accepted body, and the changed profile with its digest and who changed it. */
type ProfileAsk = { accepted: string | null; profile: ProfileResponse };

/**
 * `/profile` (section 9.7) and the acceptance of a changed profile (PA-82). The screen shows the accepted profile, `a`
 * reviews a newer one, and `e` edits in a full-screen text area (PA-97), where Ctrl+S saves and Escape asks before
 * discarding changes. A save counts as accepting, so a newer profile is reviewed before it can be edited. Everything
 * shown belongs to the signed-in account. Call it from the top level of setup, as `registerScreen` needs.
 */
export function createProfileScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, state: () => ClientState | null) {
  const [shown, setShown] = createSignal<Shown | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  let scroll: ScrollBoxRenderable | undefined;
  /** The account the screen shows, so another account never sees or accepts this one's profile. */
  let account: number | null | undefined;
  /** Whether a dialog this screen opened is on screen, closed when another account signs in. */
  let dialog = false;
  const tz = () => state()?.status?.time_zone ?? null;
  const error = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  const isOpen = () => {
    const route = ctx.ui.router.current();
    return route.type === "plugin" && route.name === "profile";
  };

  /** Reads the profile, and drops a copy that arrives after another account signed in. */
  async function load(): Promise<void> {
    const at = account;
    const r = await irl.call("profile", {});
    if (account !== at) return;
    setFailure(r.ok ? null : r.message);
    if (r.ok) setShown(r.output as Shown);
  }

  function show(spec: ChoiceSpec, size: "medium" | "large", closed = () => {}, fit?: (rows: number) => CardText): void {
    dialog = true;
    showChoice(ctx, choice, spec, size, () => ((dialog = false), closed()), fit);
  }

  const editor = createTextEditor(ctx, (spec) => show(spec, "medium"));
  const { editing } = editor;

  /** Section 9.7: shows the change and asks the person to accept it. "Not now" is selected first. */
  function review(ask: ProfileAsk, done?: () => void, accepted = () => {}): void {
    const choose = async (button: number) => {
      if (button !== 0) return;
      const r = await irl.call("accept_profile", { digest: ask.profile.digest });
      if (!r.ok) return error(r.message);
      if (isOpen()) await load();
      accepted();
    };
    const zone = tz();
    show({ text: acceptanceText(ask.accepted, ask.profile, zone), initial: 1, choose }, "large", done, (rows) =>
      acceptanceText(ask.accepted, ask.profile, zone, rows),
    );
  }
  const waits = (s: Shown) => profileWaits(s.accepted?.body ?? null, s.current);
  const askOf = (s: Shown): ProfileAsk => ({ accepted: s.accepted?.body ?? null, profile: s.current! });

  function startEditing(): void {
    const current = shown()?.current;
    if (!current) return;
    const at = account;
    editor.open({
      title: PROFILE_EDITOR.title,
      body: current.body,
      async onSave(body) {
        if (body.length > PROFILE_LIMIT) return tooLong(body.length);
        const r = await irl.call("save_profile", { body, base_digest: current.digest });
        if (account !== at) return null;
        // Saved or refused, the screen behind the editor shows the service's copy again, so `e` starts from it.
        void load();
        if (!r.ok) return r.message;
        ctx.ui.toast.show({ message: PROFILE_EDITOR.saved, variant: "success" });
        return null;
      },
      onClose: () => void load(),
    });
  }

  // A key that does not apply returns false, so the text area still receives it.
  const keys: Plugin.KeymapCommand[] = [
    {
      id: "irl.profile.accept",
      title: "Review and accept the newer profile",
      bind: "a",
      run: () => {
        const s = shown();
        if (editing() !== null || !s || !waits(s)) return false;
        review(askOf(s));
      },
    },
    {
      id: "irl.profile.edit",
      title: "Edit the profile",
      bind: "e",
      run: () => {
        const s = shown();
        if (editing() !== null || !s?.current) return false;
        // A newer profile is reviewed first, and edited once accepted. "Not now" stays on the screen.
        if (waits(s)) return review(askOf(s), undefined, () => void (shown() && !waits(shown()!) && startEditing()));
        startEditing();
      },
    },
    { id: "irl.profile.save", title: "Save the profile", bind: "ctrl+s", run: () => (editing() === null ? false : void editor.save()) },
    { id: "irl.profile.down", bind: "down", run: () => (editing() === null ? scroll?.scrollBy(1) : false) },
    { id: "irl.profile.up", bind: "up", run: () => (editing() === null ? scroll?.scrollBy(-1) : false) },
    { id: "irl.profile.page_down", bind: "pagedown", run: () => (editing() === null ? scroll?.scrollBy(1, "viewport") : false) },
    { id: "irl.profile.page_up", bind: "pageup", run: () => (editing() === null ? scroll?.scrollBy(-1, "viewport") : false) },
  ];

  const lines = () => {
    const f = failure();
    if (f !== null) return [f, "", "Escape: back"];
    const s = shown();
    return s === null ? [] : profileScreen({ accepted: s.accepted, current: s.current, tz: tz() });
  };
  const render = () => (
    <Show
      when={editing()}
      fallback={
        <scrollbox flexGrow={1} ref={(r: ScrollBoxRenderable) => (scroll = r)}>
          <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1}>
            <For each={lines()}>{(line) => <text>{line}</text>}</For>
          </box>
        </scrollbox>
      }
    >
      {(e) => editor.render(e)}
    </Show>
  );
  const screen = registerScreen(ctx, "profile", render, keys, editor.escape);

  return {
    open() {
      // Opened again while editing, as from the palette: the edit is kept.
      if (editing() !== null) return screen.open();
      setShown(null);
      setFailure(null);
      screen.open();
      void load();
    },
    review,
    /** The newer profile that waits for acceptance now, null when none does, or undefined when it cannot be read. */
    async newer(): Promise<ProfileAsk | null | undefined> {
      const r = await irl.call("profile", { asking: true });
      const s = r.ok ? (r.output as Shown) : null;
      if (!s?.current) return undefined;
      return waits(s) ? askOf(s) : null;
    },
    /**
     * Run on each state: a change of account closes this screen's dialog and drops its copy and an edit in progress,
     * and reads it again.
     */
    account(userId: number | null) {
      if (userId === account) return;
      account = userId;
      if (dialog) ctx.ui.dialog.clear();
      editor.drop();
      setShown(null);
      setFailure(null);
      if (isOpen()) void load();
    },
    unregister: screen.unregister,
  };
}
