import type { Plugin } from "@opencode/plugin/tui";
import type { CardText } from "../view/cards";
import type { SignalFactory } from "./signal";

/** A dialog with buttons that asks one question. `initial` is the button selected first, the harmless one (PA-108). */
export interface ChoiceSpec {
  text: CardText;
  initial?: number;
  choose(button: number): void;
}

/**
 * The state of the one choice dialog on screen: which question and which button is selected. Escape is the host's: it
 * closes the dialog, which chooses nothing. `clear` closes the dialog on screen.
 */
export function createChoice(d: { createSignal: SignalFactory; clear(): void }) {
  const [spec, setSpec] = d.createSignal<ChoiceSpec | null>(null);
  const [selected, setSelected] = d.createSignal(0);
  return {
    spec,
    selected,
    open(s: ChoiceSpec) {
      setSpec(s);
      setSelected(s.initial ?? 0);
    },
    /** The dialog closed, by Escape, by another dialog or after a press. */
    closed: () => setSpec(null),
    move(step: number) {
      const n = spec()?.text.buttons.length ?? 0;
      if (n > 0) setSelected((selected() + step + n) % n);
    },
    /** Presses the selected button once: the dialog closes first, then the choice runs. */
    press() {
      const s = spec();
      if (s === null) return;
      const i = selected();
      setSpec(null);
      d.clear();
      s.choose(i);
    },
  };
}

export type Choice = ReturnType<typeof createChoice>;

/** The choice dialog's keys, in the `modal` mode a dialog puts the keymap in: Tab and the arrows move, Enter presses. */
export function choiceKeyLayer(c: Choice): Plugin.KeymapLayer {
  return {
    mode: "modal",
    enabled: () => c.spec() !== null,
    priority: 100,
    commands: [
      { id: "irl.choice.next", bind: "tab", run: () => c.move(1) },
      { id: "irl.choice.right", bind: "right", run: () => c.move(1) },
      { id: "irl.choice.previous", bind: "shift+tab", run: () => c.move(-1) },
      { id: "irl.choice.left", bind: "left", run: () => c.move(-1) },
      { id: "irl.choice.press", bind: "return", run: () => c.press() },
    ],
  };
}
