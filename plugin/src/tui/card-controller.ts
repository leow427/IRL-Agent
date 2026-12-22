import { CARD_BUTTONS, type CardId, kindOf } from "./card-keys";

/** What the controller asks of the host: OpenCode's dialog and a timer. */
export interface CardHost {
  /** Shows the card as a dialog. `onClose` runs when the dialog closes for any reason. */
  show(kind: CardId, onClose: () => void): void;
  clear(): void;
  /** Whether the card may open now. One that may not opens at a later `update`. */
  mayOpen(kind: CardId): boolean;
  later(fn: () => void): void;
}

/**
 * Which card is on screen (PA-70). `update` follows the card the state calls for. A card closed by Escape or a press
 * stays closed until the state changes. A card that needs an answer and that the host closes itself comes back. After
 * `dispose`, as at a plugin reload, the card is closed and nothing opens again, so no card is left without its keys.
 */
export function createCardController(host: CardHost, wanted: () => CardId | null) {
  let shown: CardId | null = null;
  let dismissed: CardId | null = null;
  let disposed = false;

  const close = () => {
    if (shown === null) return;
    shown = null;
    host.clear();
  };
  const open = (k: CardId) => {
    if (disposed || !host.mayOpen(k)) return;
    shown = k;
    host.show(k, () => {
      // Closed by the controller itself, which already set `shown`.
      if (shown !== k) return;
      shown = null;
      if (CARD_BUTTONS[kindOf(k)].escape) dismissed = k;
      else host.later(() => !disposed && shown === null && wanted() === k && open(k));
    });
  };

  return {
    shown: () => shown,
    /** The state now calls for card `k`, or for none. */
    update(k: CardId | null) {
      if (disposed) return;
      if (k !== dismissed) dismissed = null;
      if (k === shown) return;
      close();
      if (k !== null && k !== dismissed) open(k);
    },
    /** Closes the card on screen until the state changes. */
    dismiss() {
      dismissed = shown;
      close();
    },
    /** A press of card `k` failed: the card comes back while the state still calls for it. */
    restore(k: CardId) {
      if (dismissed !== k || wanted() !== k) return;
      dismissed = null;
      open(k);
    },
    dispose() {
      disposed = true;
      close();
    },
  };
}
