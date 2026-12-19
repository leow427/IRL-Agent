import type { AdminUsageResponse, UsageDays } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { adminUsageView, USAGE_WINDOWS } from "../view/admin-usage";
import { adminListScreen, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";

const FIRST: UsageDays = 30;

/**
 * The Usage screen of `/admin` (section 10.3): the figures of the last 30 days, and `w` for the next window. The days
 * shown are those of the answer, so a window still being read is not named over another's figures. Call it from the top
 * level of setup.
 */
export function createAdminUsageScreen(ctx: Plugin.Context, irl: IrlClient, scope: Scope) {
  /** The window asked for. */
  let days = FIRST;
  const list = adminListScreen<AdminUsageResponse, number>(ctx, scope, {
    name: "admin_usage",
    title: "Usage",
    load: () => read(irl, "admin_usage", { days }),
    view: (u) => ({ header: adminUsageView(u), rows: [] }),
    actions: [
      {
        id: "window",
        key: "w",
        label: "next window",
        run: (c) => {
          days = USAGE_WINDOWS[(USAGE_WINDOWS.indexOf(days) + 1) % USAGE_WINDOWS.length]!;
          void c.reload({ top: true });
        },
      },
    ],
  });
  const reset = () => void (days = FIRST);
  return {
    open: () => (reset(), list.open()),
    account: () => (reset(), list.account()),
    unregister: list.unregister,
  };
}
