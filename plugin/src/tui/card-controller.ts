import { CARD_BUTTONS, type CardKind } from "./card-keys";

/** What the controller asks of the host: OpenCode's dialog and a timer. */
export interface CardHost {
  /** Shows the card as a dialog. `onClose` runs when the dialog closes for any reason. */
  show(kind: CardKind, onClose: () => void): void;
  clear(): void;
  later(fn: () => void): void;
}

/**
 * Which card is on screen (PA-70). `update` follows the card the state calls for. A card closed by Escape or a press
 * stays closed until the state changes. A card that needs an answer and that the host closes itself comes back. After
 * `dispose`, as at a plugin reload, the card is closed and nothing opens again, so no card is left without its keys.
 */
export function createCardController(host: CardHost, wanted: () => CardKind | null) {
  let shown: CardKind | null = null;
  let dismissed: CardKind | null = null;
  let disposed = false;

  const close = () => {
    if (shown === null) return;
    shown = null;
    host.clear();
  };
  const open = (k: CardKind) => {
    if (disposed) return;
    shown = k;
    host.show(k, () => {
      // Closed by the controller itself, which already set `shown`.
      if (shown !== k) return;
      shown = null;
      if (CARD_BUTTONS[k].escape) dismissed = k;
      else host.later(() => !disposed && shown === null && wanted() === k && open(k));
    });
  };

  return {
    shown: () => shown,
    /** The state now calls for card `k`, or for none. */
    update(k: CardKind | null) {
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
    restore(k: CardKind) {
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
