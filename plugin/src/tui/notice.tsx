import type { NoticeResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import { noticeText } from "../view/greeting";
import { CardView } from "./card";

/**
 * D-16: the notice and the usage rules in one dialog with one button, OK, which Enter presses. `layer` is registered
 * from the top level of setup.
 */
export function createNoticeDialog(ctx: Plugin.Context) {
  const [open, setOpen] = createSignal(false);
  const close = () => {
    if (!open()) return;
    setOpen(false);
    ctx.ui.dialog.clear();
  };
  return {
    show(n: NoticeResponse) {
      setOpen(true);
      ctx.ui.dialog.show(() => <CardView text={() => noticeText(n)} selected={() => 0} />, () => setOpen(false));
      ctx.ui.dialog.set({ size: "medium" });
    },
    layer: (): Plugin.KeymapLayer => ({ mode: "modal", enabled: open, priority: 100, commands: [{ id: "irl.notice.ok", bind: "return", run: close }] }),
    dispose: close,
  };
}
