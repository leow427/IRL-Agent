import type { TextareaRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { createSignal, For } from "solid-js";
import { DISCARD_TEXT, PROFILE_EDITOR, PROFILE_LIMIT, SCREEN_TEXT_WIDTH, tooLong } from "../view/profile";
import { wrapText } from "../view/width";
import type { ChoiceSpec } from "./choice";

/** One edit of a profile. `onSave` returns why the text was not saved, or null, which closes the editor. `onClose` runs when it is left without a save. */
export interface TextEdit {
  title: string;
  note?: string;
  body: string;
  onSave(body: string): Promise<string | null>;
  onClose(): void;
}

/**
 * The full-screen text area of a screen (PA-97, PA-221): Ctrl+S saves, and Escape asks before discarding changes. The
 * screen draws `render` while `editing` is not null, gives its keys `save` and `escape`, and lets its own keys pass on.
 * `ask` shows the question. The edit outlives the screen's route, which may be left and drawn again.
 */
export function createTextEditor(ctx: Plugin.Context, ask: (spec: ChoiceSpec) => void) {
  const [editing, setEditing] = createSignal<TextEdit | null>(null);
  let textarea: TextareaRenderable | undefined;
  /** The text being edited, kept here so it survives the route being left and drawn again. */
  let draft = "";
  /** The edit whose save has not answered. */
  let saving: TextEdit | null = null;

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

  return {
    editing,
    open(e: TextEdit) {
      draft = e.body;
      setEditing(e);
    },
    changed: () => text() !== editing()?.body,
    /** Closes the editor without a question, as for a change of account. */
    drop,
    async save(): Promise<void> {
      const e = editing();
      if (e === null || saving === e) return;
      const body = text();
      const error = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
      if (body.length > PROFILE_LIMIT) return error(tooLong(body.length));
      saving = e;
      const refusal = await e.onSave(body).finally(() => void (saving === e && (saving = null)));
      // Left or dropped while its save was open: another edit may be in its place.
      if (editing() !== e) return;
      if (refusal === null) drop();
      else error(refusal);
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
          <For each={e().note === undefined ? [] : wrapText(e().note!, SCREEN_TEXT_WIDTH)}>{(line) => <text>{line}</text>}</For>
          <text>{PROFILE_EDITOR.keys}</text>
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
  };
}

export type TextEditor = ReturnType<typeof createTextEditor>;
