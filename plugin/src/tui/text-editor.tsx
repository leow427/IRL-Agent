import type { TextareaRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import type { JSX } from "@opentui/solid";
import { createSignal, For, Show } from "solid-js";
import { DISCARD_TEXT, PROFILE_EDITOR, screenTextWidth } from "../view/profile";
import { wrapText } from "../view/width";
import type { Choice, ChoiceSpec } from "./choice";

/** One edit of a profile or of a setting's text. `onSave` returns why the text was not saved, or null, which closes the editor unless more was typed meanwhile. `onClose` runs when it is left without a save. */
export interface TextEdit {
  title: string;
  note?: string;
  /** What Ctrl+S and Escape do, when they do not save an edit. */
  keys?: string;
  body: string;
  onSave(body: string): Promise<string | null>;
  onClose(): void;
}

/** A save this soon after a refusal is the habit of pressing twice, not an answer to it (PA-426). */
const REFUSED_MS = 1000;

/**
 * The full-screen text area of a screen (PA-97, PA-217, PA-221): Ctrl+S saves, and Escape asks before discarding changes. The
 * screen draws itself with `over`, and takes its keys from `keys` and `escape`. `ask` shows the question, with `choice`. The edit outlives the screen's route, which may be left and drawn again.
 */
export function createTextEditor(ctx: Plugin.Context, choice: Choice, ask: (spec: ChoiceSpec) => void) {
  const [editing, setEditing] = createSignal<TextEdit | null>(null);
  let textarea: TextareaRenderable | undefined;
  /** The text being edited, kept here so it survives the route being left and drawn again. */
  let draft = "";
  /** The edit whose save has not answered. */
  let saving: TextEdit | null = null;
  /** The edit refused last, and when. */
  let refused: { e: TextEdit; at: number } | null = null;

  const text = () => (textarea && !textarea.isDestroyed ? textarea.plainText : draft);
  const drop = () => {
    setEditing(null);
    draft = "";
  };
  function leave(e: TextEdit): void {
    // It may have been saved or dropped while the question was open.
    if (editing() !== e) return;
    drop();
    e.onClose();
  }

  const editor = {
    editing,
    /** `typed` is the text to start with, when it is not the saved one. */
    open(e: TextEdit, typed = e.body) {
      draft = typed;
      setEditing(e);
    },
    changed: () => text() !== editing()?.body,
    /** Closes the editor without a question, as for a change of account. */
    drop,
    async save(): Promise<void> {
      const e = editing();
      if (e === null || saving === e || (refused?.e === e && performance.now() - refused.at < REFUSED_MS)) return;
      const body = text();
      saving = e;
      const refusal = await e.onSave(body).finally(() => void (saving === e && (saving = null)));
      // Left or dropped while its save was open: another edit may be in its place.
      if (editing() !== e) return;
      if (refusal === null) {
        // What was typed while the save was open is not in it, and stays as an edit of the text saved.
        if (text() !== body) return (e.body = body), ctx.ui.toast.show({ message: PROFILE_EDITOR.typedSince, variant: "info" });
        // Escape may have asked meanwhile whether to discard what is saved now.
        if (choice.spec()?.text === DISCARD_TEXT) ctx.ui.dialog.clear();
        return drop();
      }
      refused = { e, at: performance.now() };
      ctx.ui.toast.show({ message: refusal, variant: "error" });
    },
    /** Escape while editing closes the editor, after asking when there are unsaved changes. */
    escape(): boolean {
      const e = editing();
      if (e === null) return false;
      if (text() === e.body) return leave(e), true;
      ask({ text: DISCARD_TEXT, initial: 1, choose: (button) => void (button === 0 && leave(e)) });
      // Keys go to the dialog. The host gives the text area its focus back when the dialog closes.
      if (textarea && !textarea.isDestroyed) textarea.blur();
      return true;
    },
    render: (e: () => TextEdit) => (
      <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1}>
        {/* A long text would squeeze these lines to no height. */}
        <box flexDirection="column" flexShrink={0}>
          <text>{e().title}</text>
          <For each={e().note === undefined ? [] : wrapText(e().note!, screenTextWidth())}>{(line) => <text>{line}</text>}</For>
          <text>{e().keys ?? PROFILE_EDITOR.keys}</text>
          <text> </text>
        </box>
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
    ),
    /** Draws the text area in place of `screen` while it edits. */
    over: (screen: () => JSX.Element) => (): JSX.Element => (
      <Show when={editing()} fallback={screen()}>
        {(e) => editor.render(e)}
      </Show>
    ),
    /** The keys of the screen `name`, which pass on to the text area while it edits, and Ctrl+S, which saves. */
    keys: (name: string, keys: Plugin.KeymapCommand[]): Plugin.KeymapCommand[] => [
      ...keys.map((k) => ({ ...k, run: () => (editing() === null ? k.run() : false) })),
      { id: `irl.${name}.save`, title: "save", bind: "ctrl+s", run: () => (editing() === null ? false : void editor.save()) },
    ],
  };
  return editor;
}

export type TextEditor = ReturnType<typeof createTextEditor>;
