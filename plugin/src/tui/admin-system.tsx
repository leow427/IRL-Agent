import type { AdminSystemResponse, SecurityEventListResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { accountNames } from "../view/admin";
import { BACKUP_REASONS, systemView } from "../view/system";
import { createListActions } from "./admin-actions";
import { adminListScreen, type ListCtx, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";

type Data = { system: AdminSystemResponse; events: SecurityEventListResponse["events"] | string; names: Map<number, string> | null };

/**
 * The System screen of `/admin` (section 13.5). Only the summary has to be read: the view says when the events or the
 * names were not. `b` runs a backup once they are set up (PA-323).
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

  const list = adminListScreen<Data, number>(ctx, scope, {
    name: "admin_system",
    title: "System",
    async load() {
      const [system, events, users] = await Promise.all([read(irl, "admin_system", {}), read(irl, "admin_security_events", { limit: 10 }), read(irl, "admin_users", {})]);
      if (!system.ok) return system;
      return {
        ok: true,
        value: {
          system: system.value,
          events: events.ok ? events.value.events : events.message,
          names: users.ok ? accountNames(users.value.users.map((u) => [u.id, u.display_name])) : null,
        },
      };
    },
    view: (d) => ({ header: systemView(d.system, d.events, d.names), rows: [] }),
    actions: [{ id: "backup", key: "b", label: "back up now", when: (d) => d.system.backup.state !== "not_set_up", run: (c) => once(() => backUp(c)) }],
  });
  return { open: list.open, account: () => (reset(), list.account()), unregister: list.unregister };
}
