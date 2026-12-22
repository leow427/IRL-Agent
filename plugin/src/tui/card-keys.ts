import type { Plugin } from "@opencode/plugin/tui";
import type { RpcOps } from "../rpc-ops";
import type { DialogCard } from "../view/cards";

export type CardKind = DialogCard["type"];
/**
 * A card's identity on screen: its kind, for a device notice also the device, so each notice is its own card, and for
 * Rejoin also the folder whose request is held, so answering one folder's card does not hide another's (PA-402).
 */
export type CardId = CardKind | `device_notice:${number}` | `rejoin:${string}`;
export const cardId = (c: DialogCard, folder: string): CardId =>
  c.type === "device_notice" ? `device_notice:${c.device.id}` : c.type === "rejoin" ? `rejoin:${folder}` : c.type;
export const kindOf = (id: CardId): CardKind => id.split(":")[0] as CardKind;

/**
 * Each card's buttons, in the order `cardText` gives them, and the operation each presses. No button has a letter
 * (PA-401): a person may be typing a prompt when a card opens. The harmless button is selected then, the first or
 * `initial`, so a stray Enter cannot release a booking or cancel a request. Escape closes only the cards that need no
 * answer. A button with `open` runs that slash command's screen in place of an operation. `size` is the dialog's, medium
 * by default.
 */
export const CARD_BUTTONS: Record<
  CardKind,
  { buttons: Array<{ op?: keyof RpcOps; open?: string }>; escape: boolean; initial?: number; size?: "large" }
> = {
  still_there: { buttons: [{ op: "still_here" }, { op: "release" }], escape: false },
  rejoin: { buttons: [{ op: "rejoin" }, { op: "cancel_hold" }], escape: false },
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
    ],
  };
}
