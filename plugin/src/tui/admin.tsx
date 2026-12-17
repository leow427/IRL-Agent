import type { Plugin } from "@opencode/plugin/tui";
import { createMemo, For } from "solid-js";
import type { ClientState } from "../core/store";
import type { RpcOps } from "../rpc-ops";
import { adminMenu, PROJECT_NAME_MAX, PROJECT_PROMPTS, projectsView } from "../view/admin";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { createReadScreen, modal } from "./read-screen";
import { registerScreen } from "./screen";

/**
 * `/admin` (section 10.2, PA-85): the menu, from the account's role, which calls nothing, and the Projects screen, with
 * `a` to add, `r` to rename and `x` to archive or restore. The service checks the role on every call (section 8.2).
 * Call it from the top level of setup.
 */
export function createAdminScreens(ctx: Plugin.Context, irl: IrlClient, scope: Scope, state: () => ClientState | null) {
  const toast = (message: string) => ctx.ui.toast.show({ message, variant: "error" });
  const isAdmin = () => state()?.account?.role === "admin";
  let load: () => Promise<void> = async () => {};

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
          bind: "r",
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

  const render = () => {
    const lines = createMemo(() => adminMenu(state()?.account?.role ?? null));
    return (
      <box flexDirection="column" paddingLeft={2} paddingTop={1}>
        <For each={lines()}>{(line) => <text>{line}</text>}</For>
      </box>
    );
  };
  const menu = registerScreen(ctx, "admin", render, [
    { id: "irl.admin.open", title: "Open the Projects screen", bind: "return", run: () => (isAdmin() ? projects.open() : false) },
  ]);
  return {
    open: () => menu.open(),
    account: () => projects.account(),
    unregister: () => (menu.unregister(), projects.unregister()),
  };
}
