import type { ScrollBoxRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { createMemo, createSignal, For } from "solid-js";
import type { RpcOps } from "../rpc-ops";
import type { Scope } from "./booking-scope";
import type { IrlClient } from "./client";
import { registerScreen } from "./screen";

type ReadOp = "usage" | "devices" | "notice" | "admin_projects";
/** What a screen read, and the account it was read for. */
export type Shown<T> = { at: number; value: T };

/**
 * A screen that shows what one operation reads for the account `scope` shows (PA-117): a reply that arrives after the
 * account changed is dropped, and a change of account drops what was read and reads again. With `rows`, Up and Down
 * move a selection that `view` marks with `>` at the start of its line, otherwise they scroll. `keys` are the screen's
 * own keys. Call it from the top level of setup, as `registerScreen` needs.
 */
export function createReadScreen<K extends ReadOp>(
  ctx: Plugin.Context,
  irl: IrlClient,
  scope: Scope,
  o: {
    name: string;
    op: K;
    view(value: RpcOps[K]["output"], selected: number): string[];
    /** Drawn in the blank line at the top, so that it moves nothing. */
    banner?: () => string;
    rows?(value: RpcOps[K]["output"]): number;
    keys?(s: { shown: () => Shown<RpcOps[K]["output"]> | null; selected: () => number; load: () => Promise<void> }): Plugin.KeymapCommand[];
  },
) {
  type T = RpcOps[K]["output"];
  const [shown, setShown] = createSignal<Shown<T> | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal(0);
  const SELECTED = `irl-${o.name}-selected`;
  let scroll: ScrollBoxRenderable | undefined;
  const isOpen = () => {
    const route = ctx.ui.router.current();
    return route.type === "plugin" && route.name === o.name;
  };

  async function load(): Promise<void> {
    const at = scope.account();
    const r = await irl.call(o.op, {} as RpcOps[K]["input"]);
    if (scope.account() !== at) return;
    setFailure(r.ok ? null : r.message);
    // With no account known yet, the state that names it reads again.
    if (!r.ok || at === null) return;
    const value = r.output as T;
    setShown({ at, value });
    setSelected((i) => Math.max(0, Math.min(i, (o.rows?.(value) ?? 1) - 1)));
  }

  function move(step: number): void {
    const s = shown();
    if (!o.rows) return void scroll?.scrollBy(step);
    const n = s === null ? 0 : o.rows(s.value);
    if (n === 0) return;
    setSelected((i) => Math.max(0, Math.min(n - 1, i + step)));
    scroll?.scrollChildIntoView(SELECTED);
  }

  const keys: Plugin.KeymapCommand[] = [
    { id: `irl.${o.name}.down`, bind: "down", run: () => move(1) },
    { id: `irl.${o.name}.up`, bind: "up", run: () => move(-1) },
    { id: `irl.${o.name}.page_down`, bind: "pagedown", run: () => scroll?.scrollBy(1, "viewport") },
    { id: `irl.${o.name}.page_up`, bind: "pageup", run: () => scroll?.scrollBy(-1, "viewport") },
    ...(o.keys?.({ shown, selected, load }) ?? []),
  ];
  const view = () => {
    const f = failure();
    if (f !== null) return [f, "", "Escape: back"];
    const s = shown();
    return s === null ? [] : o.view(s.value, selected());
  };
  const render = () => {
    // Built once per change and read by every row.
    const lines = createMemo(view);
    return (
      <scrollbox flexGrow={1} ref={(r: ScrollBoxRenderable) => (scroll = r)}>
        <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={o.banner ? 0 : 1}>
          {o.banner && <text>{o.banner()}</text>}
          <For each={lines()}>{(line) => <text id={o.rows && line.startsWith(">") ? SELECTED : undefined}>{line}</text>}</For>
        </box>
      </scrollbox>
    );
  };
  const screen = registerScreen(ctx, o.name, render, keys);
  const reset = () => (setShown(null), setFailure(null), setSelected(0));
  return {
    open() {
      reset();
      screen.open();
      void load();
    },
    /** A change of account drops what was read and reads again, if the screen is on screen. */
    account() {
      reset();
      if (isOpen()) void load();
    },
    unregister: screen.unregister,
  };
}

/** Whether a dialog is on screen: a question opens only when none is (PA-146). */
export const modal = (ctx: Plugin.Context) => ctx.keymap.mode.current() === "modal";
