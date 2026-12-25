import type { Plugin } from "@opencode/plugin/tui";
import type { RpcOps } from "../rpc-ops";
import { choiceTextWidth } from "../view/profile";
import { DISPLAY_NAME_MAX, PEOPLE_COPY } from "../view/people";
import { wrapText } from "../view/width";
import type { ListCtx } from "./admin-list";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./screen";

type Ctx = ListCtx<any, any>;

/** What the actions of an admin list share: one at a time, for the account shown, and no dialog over another or over another screen. */
export function createListActions(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope) {
  let running: object | null = null;
  const busy = () => running !== null || modal(ctx);

  /** What was typed, or undefined when the prompt was closed, left empty or the account changed. */
  async function typed(c: Ctx, prompt: { title: string; description: string; value?: string }): Promise<string | undefined> {
    if (modal(ctx) || !c.isOpen()) return undefined;
    const text = (await scope.dialog(() => ctx.ui.dialog.prompt(prompt)))?.trim();
    return text && scope.account() === c.at ? text : undefined;
  }

  /** A display name that was typed, as `typed`. One too long is refused with a toast. */
  async function name(c: Ctx, prompt: { title: string; description: string; value?: string }): Promise<string | undefined> {
    const text = await typed(c, prompt);
    // The service answers a name too long only with "Invalid request.".
    if (text !== undefined && text.length > DISPLAY_NAME_MAX) return void c.say(PEOPLE_COPY.tooLong);
    return text;
  }

  return {
    /** Whether an action runs or a dialog is open, so that no other action may start. */
    busy,
    /** Runs an action until its last request answers. False when `busy`, so its key passes on. */
    once(action: () => Promise<void>): void | false {
      if (busy()) return false;
      const mine = (running = {});
      void action().finally(() => void (running === mine && (running = null)));
    },
    /** Runs one change and reads the list again, accepted or refused. Null when it was refused or the account changed. */
    async change<K extends keyof RpcOps>(c: Ctx, op: K, input: RpcOps[K]["input"]): Promise<RpcOps[K]["output"] | null> {
      const r = await irl.call(op, input);
      if (scope.account() !== c.at) return null;
      if (!r.ok) c.say(r.message);
      void c.reload();
      return r.ok ? r.output : null;
    },
    /** Asks with the button that is not `yes` selected, if the admin has not left the list. A list of `text` is drawn as its lines. */
    async confirmed(c: Ctx, title: string, text: string | string[], buttons: string[], yes: 0 | 1 = 0): Promise<boolean> {
      if (!c.isOpen()) return false;
      const lines = typeof text === "string" ? wrapText(text, choiceTextWidth()) : text;
      const pressed = await ask(ctx, choice, scope, { title, lines, buttons }, 1 - yes);
      return pressed === yes && scope.account() === c.at;
    },
    typed,
    name,
    /** Another account does not wait for the action of the one before. */
    reset: () => void (running = null),
  };
}
