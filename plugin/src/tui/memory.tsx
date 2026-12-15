import type { ScrollBoxRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { createMemo, createSignal, For } from "solid-js";
import type { RpcOps } from "../rpc-ops";
import type { CardText } from "../view/cards";
import { MEMORY_DIALOGS, memoryItems, memoryScreen, type MemoryShown } from "../view/memory";
import type { Choice } from "./choice";
import type { IrlClient } from "./client";
import { showChoice } from "./profile";
import { registerScreen } from "./screen";

const SELECTED = "irl-memory-selected";

/**
 * `/memory` (memory design 5.4): the notes of the signed-in account, with keys to edit, delete, clear a project, forget
 * everything and turn memory off. `here` is the TUI's folder. Everything shown and changed belongs to the account the
 * screen read. Call it from the top level of setup, as `registerScreen` needs.
 */
export function createMemoryScreen(ctx: Plugin.Context, irl: IrlClient, choice: Choice, here: () => string) {
  const [shown, setShown] = createSignal<MemoryShown | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal(0);
  let scroll: ScrollBoxRenderable | undefined;
  /** The account the screen shows, so another account never sees or changes this one's notes. */
  let account: number | null | undefined;
  /** Whether a dialog this screen opened is on screen, closed when another account signs in. */
  let dialog = false;
  const items = () => {
    const s = shown();
    return s === null ? [] : memoryItems(s, here());
  };
  const isOpen = () => {
    const route = ctx.ui.router.current();
    return route.type === "plugin" && route.name === "memory";
  };

  /** Reads the notes, and drops what arrives after another account signed in. */
  async function load(): Promise<void> {
    const at = account;
    const r = await irl.call("memory", {});
    if (account !== at) return;
    setFailure(r.ok ? null : r.message);
    if (!r.ok) return;
    setShown(r.output as MemoryShown);
    setSelected((i) => Math.max(0, Math.min(i, items().length - 1)));
  }

  /** Runs one change for the account shown, then reads the notes again. */
  async function change<K extends keyof RpcOps>(op: K, input: RpcOps[K]["input"]): Promise<void> {
    const r = await irl.call(op, input);
    if (!r.ok) ctx.ui.toast.show({ message: r.message, variant: "error" });
    await load();
  }

  /** Asks before a deletion, with the harmless button selected first. */
  function confirm(text: CardText, then: () => void): void {
    dialog = true;
    showChoice(ctx, choice, { text, initial: 1, choose: (button) => void (button === 0 && then()) }, "medium", () => void (dialog = false));
  }

  async function edit(userId: number, item: { section: RpcOps["memory_edit"]["input"]["section"]; folder?: string; text: string }): Promise<void> {
    dialog = true;
    const note = await ctx.ui.dialog.prompt({ ...MEMORY_DIALOGS.edit, value: item.text }).finally(() => void (dialog = false));
    if (note === undefined || note.trim() === item.text || account !== userId) return;
    await change("memory_edit", { user_id: userId, section: item.section, ...(item.folder === undefined ? {} : { folder: item.folder }), old: item.text, note });
  }

  function move(step: number): void {
    const n = items().length;
    if (n === 0) return;
    setSelected((i) => Math.max(0, Math.min(n - 1, i + step)));
    scroll?.scrollChildIntoView(SELECTED);
  }

  // Each key acts on the item selected. A key that does not apply returns false, so it goes on.
  const keys: Plugin.KeymapCommand[] = [
    { id: "irl.memory.down", bind: "down", run: () => move(1) },
    { id: "irl.memory.up", bind: "up", run: () => move(-1) },
    { id: "irl.memory.page_down", bind: "pagedown", run: () => scroll?.scrollBy(1, "viewport") },
    { id: "irl.memory.page_up", bind: "pageup", run: () => scroll?.scrollBy(-1, "viewport") },
    {
      id: "irl.memory.edit",
      title: "Edit the note",
      bind: "e",
      run: () => {
        const s = shown();
        const item = items()[selected()];
        if (s === null || item?.kind !== "note") return false;
        void edit(s.user_id, item);
      },
    },
    {
      id: "irl.memory.delete",
      title: "Delete the note",
      bind: "d",
      run: () => {
        const s = shown();
        const item = items()[selected()];
        if (s === null || item?.kind !== "note") return false;
        const { section, folder, text } = item;
        confirm(MEMORY_DIALOGS.remove(text), () => void change("memory_delete", { user_id: s.user_id, section, ...(folder === undefined ? {} : { folder }), note: text }));
      },
    },
    {
      id: "irl.memory.clear",
      title: "Clear the project's notes",
      bind: "p",
      run: () => {
        const s = shown();
        const item = items()[selected()];
        const folder = item?.kind === "project" ? item.folder : item?.folder;
        if (s === null || folder === undefined) return false;
        confirm(MEMORY_DIALOGS.clear(folder), () => void change("memory_clear_project", { user_id: s.user_id, folder }));
      },
    },
    {
      id: "irl.memory.forget",
      title: "Forget everything",
      bind: "f",
      run: () => {
        const s = shown();
        if (s === null) return false;
        confirm(MEMORY_DIALOGS.forget, () => void change("memory_forget", { user_id: s.user_id }));
      },
    },
    {
      id: "irl.memory.toggle",
      title: "Turn memory on or off",
      bind: "o",
      run: () => {
        const s = shown();
        if (s === null) return false;
        void change("memory_toggle", { user_id: s.user_id, enabled: !s.enabled });
      },
    },
  ];

  const view = () => {
    const f = failure();
    if (f !== null) return { lines: [f, "", "Escape: back"], selectedRow: null };
    const s = shown();
    return s === null ? { lines: [], selectedRow: null } : memoryScreen(s, here(), selected());
  };
  const render = () => {
    // Built once per change and read by every row, so a key press does not build the screen once per line.
    const shownView = createMemo(view);
    return (
      <scrollbox flexGrow={1} ref={(r: ScrollBoxRenderable) => (scroll = r)}>
        <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1}>
          <For each={shownView().lines}>{(line, i) => <text id={i() === shownView().selectedRow ? SELECTED : undefined}>{line}</text>}</For>
        </box>
      </scrollbox>
    );
  };
  const screen = registerScreen(ctx, "memory", render, keys);

  return {
    open() {
      setShown(null);
      setFailure(null);
      setSelected(0);
      screen.open();
      void load();
    },
    /** Run on each state: a change of account closes this screen's dialog, drops its notes, and reads them again. */
    account(userId: number | null) {
      if (userId === account) return;
      account = userId;
      if (dialog) ctx.ui.dialog.clear();
      setShown(null);
      setFailure(null);
      setSelected(0);
      if (isOpen()) void load();
    },
    /** Whether a dialog this screen opened is on screen. */
    isDialogOpen: () => dialog,
    unregister: screen.unregister,
  };
}
