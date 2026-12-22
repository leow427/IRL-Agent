import type { Plugin } from "@opencode/plugin/tui";
import type { ClientState } from "../core/store";
import { choiceTextWidth } from "../view/profile";
import { SAVE_COPY, usageFileName, usageView } from "../view/usage";
import { wrapText } from "../view/width";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { createReadScreen } from "./read-screen";
import { modal } from "./screen";

/**
 * `/records` (section 10.1): the person's own records, in the lab's time zone. `s` saves them to a file in a folder the
 * person confirms, the TUI's folder by default, never over a file (PA-96). Call it from the top level of setup.
 */
export function createUsageScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null, now: () => number) {
  const tz = () => state()?.status?.time_zone ?? null;
  const toast = (message: string, variant: "success" | "error") => ctx.ui.toast.show({ message, variant });

  async function save(at: number): Promise<void> {
    if (modal(ctx)) return;
    const typed = await scope.dialog(() => ctx.ui.dialog.prompt({ ...SAVE_COPY.folder, value: ctx.location?.directory ?? "" }));
    const folder = typed?.trim();
    if (!folder || scope.account() !== at) return;
    const path = `${folder.replace(/[\\/]+$/, "")}/${usageFileName(now(), tz() ?? "UTC")}`;
    const pressed = await ask(ctx, choice, scope, { title: SAVE_COPY.title, lines: wrapText(SAVE_COPY.question(path), choiceTextWidth()), buttons: [...SAVE_COPY.buttons] }, 0);
    if (pressed !== 0 || scope.account() !== at) return;
    const r = await irl.call("save_usage", { user_id: at, folder });
    if (!r.ok) return toast(r.message, "error");
    toast(SAVE_COPY.saved((r.output as { path: string }).path), "success");
  }

  return createReadScreen(ctx, irl, scope, {
    name: "records",
    op: "usage",
    view: (u) => usageView(u, tz(), now()),
    keys: ({ shown }) => [
      {
        id: "irl.records.save",
        title: "Save your records to a file",
        bind: "s",
        run: () => {
          const s = shown();
          if (s === null) return false;
          void save(s.at);
        },
      },
    ],
  });
}
