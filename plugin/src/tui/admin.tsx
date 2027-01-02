import type { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { ADMIN_SCREENS, type AdminScreenId, adminMenu, PROJECT_NAME_MAX, PROJECT_PROMPTS, projectsView, screenKey, unreadAlerts } from "../view/admin";
import { createAdminAuditScreen } from "./admin-audit";
import { createAdminBookingsScreen } from "./admin-bookings";
import { createAdminDevicesScreen } from "./admin-devices";
import { createAdminHardwareScreen } from "./admin-hardware";
import { createAdminPeopleScreen } from "./admin-people";
import { createAdminReportsScreen } from "./admin-reports";
import { createAdminSettingsScreen } from "./admin-settings";
import { createAdminSystemScreen } from "./admin-system";
import { createAdminUsageScreen } from "./admin-usage";
import { createAdminViewersScreen } from "./admin-viewers";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { createReadScreen } from "./read-screen";
import { createScreenText, modal, registerScreen } from "./screen";

/**
 * `/admin` (section 10.2, PA-85, PA-216): the menu, from the account's role, which calls nothing, and its screens. The
 * Projects screen is here, with `a` to add, `n` to rename and `x` to archive or restore (PA-217). The
 * service checks the role on every call (section 8.2). Call it from the top level of setup.
 */
export function createAdminScreens(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, state: () => ClientState | null) {
  const toast = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  const isAdmin = () => state()?.account?.role === "admin";
  let load: () => Promise<unknown>;

  /** Runs one change for the account shown, then reads the list again, accepted or refused. */
  async function change<K extends "admin_create_project" | "admin_update_project">(op: K, input: RpcOps[K]["input"]): Promise<void> {
    const r = await irl.call(op, input);
    if (!r.ok) toast(r.message);
    await load();
  }

  /** A name from a prompt, or undefined when the prompt was closed, left empty or the account changed. */
  async function name(at: number, prompt: { title: string; description: string; value?: string }): Promise<string | undefined> {
    if (modal(ctx)) return undefined;
    const typed = (await scope.dialog(() => ctx.ui.dialog.prompt(prompt)))?.trim();
    if (!typed || scope.account() !== at) return undefined;
    // The service answers a name too long only with "Invalid request.".
    if ([...typed].length > PROJECT_NAME_MAX) return void toast(PROJECT_PROMPTS.tooLong);
    return typed;
  }

  async function add(at: number): Promise<void> {
    const n = await name(at, PROJECT_PROMPTS.add);
    if (n !== undefined) await change("admin_create_project", { user_id: at, name: n });
  }

  async function rename(at: number, p: { id: number; name: string }): Promise<void> {
    const n = await name(at, { ...PROJECT_PROMPTS.rename, value: p.name });
    if (n !== undefined && n !== p.name) await change("admin_update_project", { user_id: at, id: p.id, name: n });
  }

  const projects = createReadScreen(ctx, irl, scope, {
    name: "admin_projects",
    op: "admin_projects",
    view: (r, selected) => projectsView(r.projects, selected),
    rows: (r) => r.projects.length,
    banner: scope.banner,
    keys: (s) => {
      load = s.load;
      const selected = () => {
        const shown = s.shown();
        const p = shown?.value.projects[s.selected()];
        return shown == null || p === undefined ? null : { at: shown.at, p };
      };
      return [
        {
          id: "irl.admin_projects.add",
          title: "Add a project",
          bind: "a",
          run: () => {
            const shown = s.shown();
            if (shown === null) return false;
            void add(shown.at);
          },
        },
        {
          id: "irl.admin_projects.rename",
          title: "Rename the project",
          bind: "n",
          run: () => {
            const x = selected();
            if (x === null) return false;
            void rename(x.at, x.p);
          },
        },
        {
          id: "irl.admin_projects.archive",
          title: "Archive or restore the project",
          bind: "x",
          run: () => {
            const x = selected();
            if (x === null) return false;
            void change("admin_update_project", { user_id: x.at, id: x.p.id, active: !x.p.active });
          },
        },
      ];
    },
  });

  const system = createAdminSystemScreen(ctx, irl, choice, scope);
  const screens: Partial<Record<AdminScreenId, { open(): void; account(): void; unregister(): void }>> = {
    people: createAdminPeopleScreen(ctx, irl, choice, scope, state),
    devices: createAdminDevicesScreen(ctx, irl, choice, scope, state),
    bookings: createAdminBookingsScreen(ctx, irl, choice, scope, state),
    projects,
    usage: createAdminUsageScreen(ctx, irl, scope),
    hardware: createAdminHardwareScreen(ctx, irl, scope),
    settings: createAdminSettingsScreen(ctx, irl, choice, scope),
    audit: createAdminAuditScreen(ctx, irl, scope, state),
    system,
    viewers: createAdminViewersScreen(ctx, irl, choice, scope, state),
    reports: createAdminReportsScreen(ctx, irl, choice, scope, state),
  };
  const listed = ADMIN_SCREENS.filter((s) => screens[s.id]);
  const registered = new Set(listed.map((s) => s.id));
  const [selected, setSelected] = createSignal(0);
  const text = createScreenText("admin");
  const move = (step: number) => {
    setSelected((i) => Math.max(0, Math.min(listed.length - 1, i + step)));
    text.reveal();
  };
  const open = (id: AdminScreenId) => (isAdmin() ? screens[id]!.open() : false);

  // The menu starts at the third line, after the title and a blank one.
  const render = () =>
    text.render({ lines: () => adminMenu(state()?.account?.role ?? null, registered, selected()), selected: () => selected() + 2, banner: scope.banner });
  const menu = registerScreen(ctx, "admin", render, [
    { id: "irl.admin.open", title: "Open the selected screen", bind: "return", run: () => open(listed[selected()]!.id) },
    { id: "irl.admin.down", bind: "down", run: () => move(1) },
    { id: "irl.admin.up", bind: "up", run: () => move(-1) },
    ...text.pageKeys,
    ...listed.map((s) => ({ id: `irl.admin.${s.id}`, title: `Open the ${s.title} screen`, bind: screenKey(s.id), run: () => open(s.id) })),
  ]);
  return {
    open: () => (setSelected(0), menu.open()),
    account: () => Object.values(screens).forEach((s) => s.account()),
    /** Runs on each state and each second. */
    alerts: () => system.alerts(unreadAlerts(state())),
    unregister: () => (menu.unregister(), Object.values(screens).forEach((s) => s.unregister())),
  };
}
