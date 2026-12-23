import type { Plugin } from "@opencode/plugin/tui";
import type { ClientState } from "../core/store";
import { BROWSER_COPY } from "../view/browser";
import { choiceTextWidth } from "../view/profile";
import { wrapText } from "../view/width";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./screen";

/**
 * `/browser` (D-62): shows the address of the booking page with a code that signs in one browser, once. With browsers
 * signed in already it asks first, and can sign them all out, which ends the sign-in of a lost phone.
 */
export function createBrowserCommand(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null, now: () => number) {
  const toast = (message: string, variant: "error" | "success" = "error") => ctx.ui.toast.show({ message, variant });

  async function open(): Promise<void> {
    const at = scope.account();
    const page = await irl.call("browsers", {});
    if (!page.ok) return toast(page.message);
    const { url, signed_in } = page.output;
    if (url === null) return toast(BROWSER_COPY.notSetUp);
    if (at === null || scope.account() !== at || modal(ctx)) return;
    if (signed_in > 0) {
      const text = { title: BROWSER_COPY.title, lines: wrapText(BROWSER_COPY.signedIn(signed_in), choiceTextWidth()), buttons: [...BROWSER_COPY.buttons(signed_in)] };
      const pressed = await ask(ctx, choice, scope, text, 0);
      if (pressed === undefined || scope.account() !== at) return;
      if (pressed === 1) {
        const out = await irl.call("sign_out_browsers", { user_id: at });
        return out.ok ? toast(BROWSER_COPY.signedOut(out.output.signed_out), "success") : toast(out.message);
      }
    }
    const r = await irl.call("browser_code", { user_id: at });
    if (!r.ok) return toast(r.message);
    if (scope.account() !== at || modal(ctx)) return;
    const { code, expires_at } = r.output;
    const message = BROWSER_COPY.code(url, code, Date.parse(expires_at), state()?.status?.time_zone ?? null, now());
    await scope.dialog(() => ctx.ui.dialog.alert({ title: BROWSER_COPY.title, message }));
  }
  let running = false;
  return () => {
    if (running) return;
    running = true;
    void open().finally(() => (running = false));
  };
}
