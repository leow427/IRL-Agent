import type { ScrollBoxRenderable, TextareaRenderable } from "@opentui/core";
import type { ProfileResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { useTerminalDimensions } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import type { CardText } from "../view/cards";
import { acceptanceText, DISCARD_TEXT, PROFILE_EDITOR, PROFILE_LIMIT, profileScreen, profileWaits, tooLong } from "../view/profile";
import { CardView } from "./card";
import type { Choice, ChoiceSpec } from "./choice";
import type { IrlClient } from "./client";
import { registerScreen } from "./screen";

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
  /** The copy being edited, whose digest the save sends as `base_digest`, or null on the screen. */
  const [editing, setEditing] = createSignal<{ body: string; digest: string } | null>(null);
  let scroll: ScrollBoxRenderable | undefined;
  let textarea: TextareaRenderable | undefined;
  /** The text being edited, kept here so it survives the route being left and drawn again. */
  let draft = "";
  let saving = false;
  /** The account the screen shows, so another account never sees or accepts this one's profile. */
  let account: number | null | undefined;
  /** Whether a dialog this screen opened is on screen, closed when another account signs in. */
  let dialog = false;
  const tz = () => state()?.status?.time_zone ?? "UTC";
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

  const text = () => (textarea && !textarea.isDestroyed ? textarea.plainText : draft);
  /** Back to the screen, which reads the profile again, so a copy changed elsewhere is not edited again. */
  function closeEditor(): void {
    setEditing(null);
    draft = "";
    void load();
  }

  function show(spec: ChoiceSpec, size: "medium" | "large", closed = () => {}, fit?: (rows: number) => CardText): void {
    dialog = true;
    showChoice(ctx, choice, spec, size, () => ((dialog = false), closed()), fit);
  }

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
    draft = current.body;
    setEditing({ body: current.body, digest: current.digest });
  }

  async function save(): Promise<void> {
    const e = editing();
    if (e === null || saving) return;
    const body = text();
    if (body.length > PROFILE_LIMIT) return error(tooLong(body.length));
    saving = true;
    const r = await irl.call("save_profile", { body, base_digest: e.digest }).finally(() => void (saving = false));
    if (!r.ok) {
      error(r.message);
      // The screen behind the editor shows the service's copy again, for `e` after Escape.
      return void load();
    }
    ctx.ui.toast.show({ message: PROFILE_EDITOR.saved, variant: "success" });
    closeEditor();
  }

  /** Escape while editing returns to the screen, after asking when there are unsaved changes. */
  function stopEditing(): boolean {
    const e = editing();
    if (e === null) return false;
    if (text() === e.body) return closeEditor(), true;
    show({ text: DISCARD_TEXT, initial: 1, choose: (button) => void (button === 0 && closeEditor()) }, "medium");
    // Keys go to the dialog. The host gives the text area its focus back when the dialog closes.
    if (textarea && !textarea.isDestroyed) textarea.blur();
    return true;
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
    { id: "irl.profile.save", title: "Save the profile", bind: "ctrl+s", run: () => (editing() === null ? false : void save()) },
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
      {(e) => (
        <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1}>
          <text>{PROFILE_EDITOR.title}</text>
          <text>{PROFILE_EDITOR.keys}</text>
          <text> </text>
          <textarea
            flexGrow={1}
            initialValue={draft}
            ref={(r: TextareaRenderable) => {
              textarea = r;
              // The host focuses its own field as a route opens, so the text area takes focus a moment later.
              setTimeout(() => !r.isDestroyed && r.focus(), 1);
            }}
            onContentChange={() => void (textarea && (draft = textarea.plainText))}
            // Enter starts a new line: the host's Enter submits a text area.
            onSubmit={() => void textarea?.newLine()}
          />
        </box>
      )}
    </Show>
  );
  const screen = registerScreen(ctx, "profile", render, keys, stopEditing);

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
      setEditing(null);
      draft = "";
      setShown(null);
      setFailure(null);
      if (isOpen()) void load();
    },
    unregister: screen.unregister,
  };
}
