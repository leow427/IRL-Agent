import type { AdminSystemResponse, SecurityEventListResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin/tui";
import { accountNames } from "../view/admin";
import { systemView } from "../view/system";
import { adminListScreen, read } from "./admin-list";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";

type Data = { system: AdminSystemResponse; events: SecurityEventListResponse["events"] | string; names: Map<number, string> | null };

/** The System screen of `/admin` (section 13.5). Only the summary has to be read: the view says when the events or the names were not. */
export const createAdminSystemScreen = (ctx: Plugin.Context, irl: IrlClient, scope: Scope) =>
  adminListScreen<Data, number>(ctx, scope, {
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
    actions: [],
  });
