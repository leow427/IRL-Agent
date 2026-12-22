import type { Alert, SecurityEventListResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import type { AdminSystemResponse } from "../core/replies";
import { accountNames } from "../view/admin";
import { BACKUP_REASONS, systemView } from "../view/system";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListCtx, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { modal } from "./read-screen";

type Data = { system: AdminSystemResponse; events: SecurityEventListResponse["events"] | string; names: Map<number, string> | null; alerts: Alert[] | string };

/** The ids of the open alerts on screen that no admin has read. */
const unread = ({ alerts }: Data): number[] =>
  typeof alerts === "string" ? [] : alerts.filter((a) => a.cleared_at === null && a.acknowledged_at === null).map((a) => a.id);

/**
 * The System screen of `/admin` (section 13.5). Only the summary has to be read: the view says when the events, the
 * names or the alerts were not. `a` marks the alerts shown read (PA-330), and `b` runs a backup once they are set up (PA-323).
 */
export function createAdminSystemScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope) {
  const { once, change, reset } = createListActions(ctx, irl, choice, scope);

  async function backUp(c: ListCtx<Data, number>): Promise<void> {
    ctx.ui.toast.show({ message: "The backup is running. This can take a few minutes.", variant: "info" });
    const r = await change(c, "admin_run_backup", { user_id: c.at });
    if (r === null) return;
    if (r.ok) ctx.ui.toast.show({ message: `Backup finished: ${r.file}.`, variant: "success" });
    else c.say(`The backup failed: ${BACKUP_REASONS[r.error]}.`);
  }

  /** The unread count at the last read for it, so that only a rise reads again. */
  let seen = 0;

  // Without the banner: the alerts it points to are here.
  const list = adminListScreen<Data, number>(ctx, { ...scope, banner: () => "" }, {
    name: "admin_system",
    title: "System",
    async load() {
      const [system, events, users, alerts] = await Promise.all([
        read(irl, "admin_system", {}),
        read(irl, "admin_security_events", { limit: 10 }),
        read(irl, "admin_users", {}),
        read(irl, "admin_alerts", {}),
      ]);
      if (!system.ok) return system;
      return {
        ok: true,
        value: {
          system: system.value,
          events: events.ok ? events.value.events : events.message,
          names: users.ok ? accountNames(users.value.users.map((u) => [u.id, u.display_name])) : null,
          alerts: alerts.ok ? alerts.value.alerts : alerts.message,
        },
      };
    },
    view: (d) => ({ header: systemView(d.system, d.events, d.names, d.alerts), rows: [] }),
    actions: [
      {
        id: "read",
        key: "a",
        label: "mark alerts read",
        when: (d) => unread(d).length > 0,
        // Not `once`: it works while a backup runs, and a second press marks nothing twice.
        run: (c) => (modal(ctx) ? false : void change(c, "admin_ack_alerts", { user_id: c.at, ids: unread(c.data) })),
      },
      { id: "backup", key: "b", label: "back up now", when: (d) => !["not_set_up", "unknown"].includes(d.system.backup.state), run: (c) => once(() => backUp(c)) },
    ],
  });
  return {
    open: list.open,
    account: () => (reset(), list.account()),
    /** Runs on each state and each second with the unread count, and reads again once when it rises on screen. */
    alerts(n: number): void {
      // A read under way may have missed the new alert, so the next call tries again.
      if (n > seen && list.isOpen() && !list.refresh()) return;
      seen = n;
    },
    unregister: list.unregister,
  };
}
