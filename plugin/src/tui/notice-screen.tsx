import type { Plugin } from "@opencode/plugin/tui";
import { noticeScreen } from "../view/greeting";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { createReadScreen } from "./read-screen";

/** `/notice` (section 11.4): the notice and the usage rules, read from the service. Call it from the top level of setup. */
export const createNoticeScreen = (ctx: Plugin.Context, irl: IrlClient, scope: Scope) =>
  createReadScreen(ctx, irl, scope, { name: "notice", op: "notice", view: noticeScreen });
