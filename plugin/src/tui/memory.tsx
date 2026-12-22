import type { Plugin } from "@opencode/plugin/tui";
import type { RpcOps } from "../rpc-ops";
import type { CardText } from "../view/cards";
import { MEMORY_DIALOGS, memoryItems, memoryScreen } from "../view/memory";
import { ask } from "./book";
import type { Scope } from "./booking-scope";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { createReadScreen } from "./read-screen";
import { modal } from "./screen";

/**
 * `/memory` (memory design 5.4): the notes of the signed-in account, with keys to edit, delete, clear a project, forget
 * everything and turn memory off. `here` is the TUI's folder. Everything shown and changed belongs to the account the
 * screen read. Call it from the top level of setup, as `registerScreen` needs.
 */
export function createMemoryScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, scope: Scope, here: () => string) {
  /** Runs one change for the account shown, then reads the notes again. */
  async function change<K extends keyof RpcOps>(op: K, input: RpcOps[K]["input"]): Promise<void> {
    const r = await irl.call(op, input);
    if (!r.ok) ctx.ui.toast.show({ message: r.message, variant: "error" });
    await screen.load();
  }

  /** Asks before a deletion, with the harmless button selected first. */
  async function confirm(text: CardText, then: () => Promise<void>): Promise<void> {
    const at = scope.account();
    if ((await ask(ctx, choice, scope, text, 1)) === 0 && scope.account() === at) await then();
  }

  async function edit(userId: number, item: { section: RpcOps["memory_edit"]["input"]["section"]; folder?: string; text: string }): Promise<void> {
    if (modal(ctx)) return;
    const note = await scope.dialog(() => ctx.ui.dialog.prompt({ ...MEMORY_DIALOGS.edit, value: item.text }));
    if (note === undefined || note.trim() === item.text || scope.account() !== userId) return;
    await change("memory_edit", { user_id: userId, section: item.section, ...(item.folder === undefined ? {} : { folder: item.folder }), old: item.text, note });
  }

  const screen = createReadScreen(ctx, irl, scope, {
    name: "memory",
    op: "memory",
    view: (s, selected) => memoryScreen(s, here(), selected),
    rows: (s) => memoryItems(s, here()).length,
    keys: ({ shown, selected }) => {
      const selectedItem = () => {
        const s = shown()?.value;
        return s && memoryItems(s, here())[selected()];
      };
      // Each key acts on the item selected. A key that does not apply returns false, so it goes on.
      return [
        {
          id: "irl.memory.edit",
          title: "Edit the note",
          bind: "e",
          run: () => {
            const s = shown()?.value;
            const item = selectedItem();
            if (s === undefined || item?.kind !== "note") return false;
            void edit(s.user_id, item);
          },
        },
        {
          id: "irl.memory.delete",
          title: "Delete the note",
          bind: "d",
          run: () => {
            const s = shown()?.value;
            const item = selectedItem();
            if (s === undefined || item?.kind !== "note") return false;
            const { section, folder, text } = item;
            void confirm(MEMORY_DIALOGS.remove(text), () => change("memory_delete", { user_id: s.user_id, section, ...(folder === undefined ? {} : { folder }), note: text }));
          },
        },
        {
          id: "irl.memory.clear",
          title: "Clear the project's notes",
          bind: "p",
          run: () => {
            const s = shown()?.value;
            const item = selectedItem();
            const folder = item?.kind === "project" ? item.folder : item?.folder;
            if (s === undefined || folder === undefined) return false;
            void confirm(MEMORY_DIALOGS.clear(folder), () => change("memory_clear_project", { user_id: s.user_id, folder }));
          },
        },
        {
          id: "irl.memory.forget",
          title: "Forget everything",
          bind: "f",
          run: () => {
            const s = shown()?.value;
            if (s === undefined) return false;
            void confirm(MEMORY_DIALOGS.forget(), () => change("memory_forget", { user_id: s.user_id }));
          },
        },
        {
          id: "irl.memory.toggle",
          title: "Turn memory on or off",
          bind: "o",
          run: () => {
            const s = shown()?.value;
            if (s === undefined) return false;
            void change("memory_toggle", { user_id: s.user_id, enabled: !s.enabled });
          },
        },
      ];
    },
  });
  return screen;
}
