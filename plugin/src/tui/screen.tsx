import type { ScrollBoxRenderable } from "@opentui/core";
import type { Plugin } from "@opencode/plugin/tui";
import { type JSX, useTerminalDimensions } from "@opentui/solid";
import { createEffect, createMemo, For, on } from "solid-js";

/** Whether a dialog is on screen: a question opens only when none is (PA-146). */
export const modal = (ctx: Plugin.Context) => ctx.keymap.mode.current() === "modal";

/**
 * Registers an IRL screen as a route with its own key layer (PA-71). A plugin route has no Escape key of its own
 * (F-10), so the layer's Escape returns to the view the person came from, unless `escape` handles it and returns true.
 * `keys` are the screen's other keys. Call it from the top level of setup, with no Solid owner, as OpenCode's keymap
 * needs for a layer.
 */
export function registerScreen(
  ctx: Plugin.Context,
  name: string,
  render: (data?: Record<string, any>) => JSX.Element,
  keys: readonly Plugin.KeymapCommand[] = [],
  escape: () => boolean = () => false,
): { open(data?: Record<string, any>): void; isOpen(): boolean; close(): void; unregister(): void } {
  const router = ctx.ui.router;
  // Where each opening came from, the newest last: two screens opened from each other must not lead back to each other for good.
  const back: Plugin.Route[] = [];
  const isOpen = () => {
    const route = router.current();
    return route.type === "plugin" && route.name === name;
  };
  const leave = () => router.navigate(back.pop() ?? { type: "home" });
  const unregister = router.register({ name, render: ({ data }) => render(data) });
  ctx.keymap.layer(() => ({
    enabled: isOpen,
    commands: [{ id: `irl.${name}.back`, title: "Back", bind: "escape", run: () => void (escape() || leave()) }, ...keys],
  }));
  return {
    open(data) {
      // Opening the screen from itself keeps the view it was first opened from.
      // `current()` is the host's live route, which `navigate` changes in place, so a copy is kept.
      if (!isOpen()) back.push({ ...router.current() });
      router.navigate({ type: "plugin", name, data });
    },
    isOpen,
    /** Goes back as Escape does, if the screen is on screen. */
    close: () => void (isOpen() && leave()),
    unregister,
  };
}

/** Below this many rows a screen gives up its blank lines and its title, so that rows are left for its text. */
const TIGHT_ROWS = 16;

/**
 * The text of a screen at any height of the terminal: the lines after the last blank one, its keys, stay at the bottom,
 * and the rest scrolls between them and the first `top` lines, with the line `selected` kept in view (PA-424).
 */
export function createScreenText(name: string) {
  const SELECTED = `irl-${name}-selected`;
  let scroll: ScrollBoxRenderable | undefined;
  const reveal = () => scroll?.scrollChildIntoView(SELECTED);
  const scrollBy = (n: number, unit?: "viewport") => void scroll?.scrollBy(n, unit);
  return {
    scrollBy,
    reveal,
    pageKeys: [
      { id: `irl.${name}.page_down`, bind: "pagedown", run: () => scrollBy(1, "viewport") },
      { id: `irl.${name}.page_up`, bind: "pageup", run: () => scrollBy(-1, "viewport") },
    ] satisfies Plugin.KeymapCommand[],
    render(o: { lines: () => string[]; selected?: () => number | null; top?: () => number; banner?: () => string }) {
      const terminal = useTerminalDimensions();
      const tight = () => terminal().height < TIGHT_ROWS;
      // Built once per change and read by every row.
      const parts = createMemo(() => {
        const lines = o.lines();
        const top = o.top?.() ?? 0;
        const end = lines.lastIndexOf("");
        const keys = end < 0 ? lines.length : end;
        return { from: top, top: lines.slice(tight() ? Math.max(0, top - 1) : 0, top), rows: lines.slice(top, keys), foot: lines.slice(tight() ? keys + 1 : keys) };
      });
      const selected = createMemo(() => (o.selected?.() ?? -1) - parts().from);
      createEffect(on(selected, reveal));
      return (
        // One column on the right: the scroll bar takes the column after the gap that follows the text (O-1).
        <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={1} paddingTop={o.banner || tight() ? 0 : 1}>
          <box flexDirection="column" flexShrink={0}>
            {o.banner && <text>{o.banner()}</text>}
            <For each={parts().top}>{(line) => <text>{line}</text>}</For>
          </box>
          <scrollbox flexGrow={1} onSizeChange={reveal} ref={(r: ScrollBoxRenderable) => (scroll = r)}>
            <For each={parts().rows}>{(line, i) => <text id={i() === selected() ? SELECTED : undefined}>{line}</text>}</For>
          </scrollbox>
          <box flexDirection="column" flexShrink={0}>
            <For each={parts().foot}>{(line) => <text>{line}</text>}</For>
          </box>
        </box>
      );
    },
  };
}
