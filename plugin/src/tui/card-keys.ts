import type { Plugin } from "@opencode/plugin/tui";
import type { RpcOps } from "../rpc-ops";
import type { DialogCard } from "../view/cards";

export type CardKind = DialogCard["type"];
/** A card's identity on screen: its kind, and for a device notice also the device, so each notice is its own card. */
export type CardId = CardKind | `device_notice:${number}`;
export const cardId = (c: DialogCard): CardId => (c.type === "device_notice" ? `device_notice:${c.device.id}` : c.type);
export const kindOf = (id: CardId): CardKind => id.split(":")[0] as CardKind;

/**
 * Each card's buttons, in the order `cardText` gives them: the operation each presses, and the letter for it. PA-108: a
 * letter presses a harmless button, but only selects an irreversible or costly one (`press` false), which Enter then
 * presses, so a stray letter typed as the card opens cannot release a booking or cancel a request. The harmless button
 * is selected when the card opens: the first, or `initial`. Escape closes only the cards that need no answer. A button
 * with `open` runs that slash command's screen in place of an operation. `size` is the dialog's, medium by default.
 */
export const CARD_BUTTONS: Record<
  CardKind,
  { buttons: Array<{ op?: keyof RpcOps; open?: string; letter?: string; press?: boolean }>; escape: boolean; initial?: number; size?: "large" }
> = {
  still_there: { buttons: [{ op: "still_here", letter: "s", press: true }, { op: "release", letter: "r" }], escape: false },
  rejoin: { buttons: [{ op: "rejoin" }, { op: "cancel_hold", letter: "c" }], escape: false },
  here: { buttons: [{ op: "here" }], escape: true },
  offer: { buttons: [{ op: "here" }], escape: true },
  // PA-112: a stray Enter opens /devices and never acknowledges a notice unread. Its line needs a large dialog.
  device_notice: { buttons: [{ op: "ack_device_notices" }, { open: "devices" }], escape: true, initial: 1, size: "large" },
};

export interface CardKeyDeps {
  /** The card on screen, or null. */
  shown(): CardKind | null;
  selected(): number;
  select(i: number): void;
  press(i: number): void;
  /** Closes the card on screen until the state changes. */
  dismiss(): void;
}

/**
 * The cards' key layer (PA-70). A dialog puts OpenCode's keymap in the `modal` mode, so the layer claims that mode, as
 * the host's own dialogs do. Tab and the arrow keys move between buttons and Enter presses the selected one.
 */
export function cardKeyLayer(d: CardKeyDeps): Plugin.KeymapLayer {
  const move = (step: number) => {
    const k = d.shown();
    const n = k === null ? 0 : CARD_BUTTONS[k].buttons.length;
    if (n > 0) d.select((d.selected() + step + n) % n);
  };
  const letter = (l: string) => () => {
    const k = d.shown();
    const i = k === null ? -1 : CARD_BUTTONS[k].buttons.findIndex((b) => b.letter === l);
    if (i < 0) return false;
    if (CARD_BUTTONS[k!].buttons[i]!.press) d.press(i);
    else d.select(i);
  };
  const letters = [...new Set(Object.values(CARD_BUTTONS).flatMap((c) => c.buttons.flatMap((b) => (b.letter ? [b.letter] : []))))];
  return {
    mode: "modal",
    enabled: () => d.shown() !== null,
    priority: 100,
    commands: [
      { id: "irl.card.next", bind: "tab", run: () => move(1) },
      { id: "irl.card.right", bind: "right", run: () => move(1) },
      { id: "irl.card.previous", bind: "shift+tab", run: () => move(-1) },
      { id: "irl.card.left", bind: "left", run: () => move(-1) },
      { id: "irl.card.press", bind: "return", run: () => d.press(d.selected()) },
      {
        id: "irl.card.close",
        bind: "escape",
        run: () => {
          const k = d.shown();
          if (k !== null && CARD_BUTTONS[k].escape) d.dismiss();
        },
      },
      ...letters.map((l) => ({ id: `irl.card.key.${l}`, bind: l, run: letter(l) })),
    ],
  };
}
