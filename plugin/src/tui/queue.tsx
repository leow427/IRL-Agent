import type { Plugin } from "@opencode/plugin/tui";
import { isKnown } from "../core/replies";
import type { ClientState } from "../core/store";
import { BOOKING_COPY, releaseText } from "../view/booking";
import { MISMATCH } from "../view/greeting";
import { queueScreen } from "../view/queue";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { createScreenText, registerScreen } from "./screen";

/**
 * `/queue` (S-18, S-19) from the live status, with `j` to join and `l` to leave, and `/release` (S-05, PA-98), which
 * asks first. The status is the signed-in account's own (PA-117). Call it from the top level of setup.
 */
export function createQueueScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null, now: () => number) {
  const error = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  /** Joins or leaves for the account whose status is on screen. */
  const queue = (op: "join_queue" | "leave_queue", applies: (s: NonNullable<ClientState["status"]>) => boolean) => () => {
    const s = state();
    const userId = s?.account?.userId;
    if (!s?.status || userId === undefined || !applies(s.status)) return false;
    void irl.call(op, { user_id: userId }).then((r) => void (r.ok || error(r.message)));
  };
  const text = createScreenText("queue");
  const keys: Plugin.KeymapCommand[] = [
    { id: "irl.queue.down", bind: "down", run: () => text.scrollBy(1) },
    { id: "irl.queue.up", bind: "up", run: () => text.scrollBy(-1) },
    ...text.pageKeys,
    { id: "irl.queue.join", title: "Join the queue", bind: "j", run: queue("join_queue", (s) => s.queue.your_position === null && !s.machine.held_by_you && isKnown(s)) },
    { id: "irl.queue.leave", title: "Leave the queue", bind: "l", run: queue("leave_queue", (s) => s.queue.your_position !== null) },
  ];
  const render = () => text.render({ lines: () => queueScreen(state()?.status ?? null, now(), state()?.service === "mismatch") });
  const screen = registerScreen(ctx, "queue", render, keys);

  return {
    open: () => screen.open(),
    /** "Keep it" is selected first (PA-108). */
    async release(): Promise<void> {
      const status = state()?.status;
      const notRead = `${BOOKING_COPY.notReleased} ${MISMATCH}`;
      if (!status) return error(state()?.service === "mismatch" ? notRead : BOOKING_COPY.holdingUnknown);
      const turn = status.your_turn;
      if (!turn && !isKnown(status)) return error(notRead);
      if (!turn) return ctx.ui.toast.show({ message: BOOKING_COPY.notHolding, variant: "info" });
      const at = scope.account();
      const asked = status.machine.turn?.started_at;
      const pressed = await ask(ctx, choice, scope, releaseText(turn.kind), 1);
      if (pressed !== 0 || at === null || scope.account() !== at) return;
      // The person's own booking may have started meanwhile, and the question was not about it. The service checks it too,
      // but one before `turn_started_at` ends whatever turn there is.
      const now = state()?.status;
      if (now?.your_turn && now.machine.turn?.started_at !== asked) return ctx.ui.toast.show({ message: BOOKING_COPY.otherTurn, variant: "info" });
      const r = await irl.call("release", { user_id: at, turn_started_at: asked });
      if (!r.ok) return error(r.message);
      if (!r.output.released) ctx.ui.toast.show({ message: BOOKING_COPY.notHolding, variant: "info" });
    },
    unregister: screen.unregister,
  };
}
