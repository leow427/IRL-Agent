import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import type { CardText } from "../view/cards";
import { CardView } from "./card";

/**
 * D-16: the notice and the usage rules in one dialog with one button, OK, which Enter presses. `layer` is registered
 * from the top level of setup.
 */
export function createNoticeDialog(ctx: Plugin.Context) {
  const [open, setOpen] = createSignal(false);
  let confirm = () => {};
  const close = () => {
    if (!open()) return;
    setOpen(false);
    ctx.ui.dialog.clear();
  };
  return {
    /** `ok` runs when the person presses OK, and `closed` once the dialog has closed for any reason. */
    show(text: CardText, ok: () => void, closed: () => void) {
      confirm = ok;
      setOpen(true);
      ctx.ui.dialog.show(() => <CardView text={() => text} selected={() => 0} />, () => (setOpen(false), closed()));
      ctx.ui.dialog.set({ size: "medium" });
    },
    /** Closes the dialog if it is open, which confirms nothing. */
    close,
    layer: (): Plugin.KeymapLayer => ({
      mode: "modal",
      enabled: open,
      priority: 100,
      commands: [{ id: "irl.notice.ok", bind: "return", run: () => (close(), confirm()) }],
    }),
  };
}
