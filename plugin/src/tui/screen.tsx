import type { Plugin } from "@opencode/plugin/tui";
import type { JSX } from "@opentui/solid";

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
): { open(data?: Record<string, any>): void; unregister(): void } {
  const router = ctx.ui.router;
  // Where each opening came from, the newest last: two screens opened from each other must not lead back to each other for good.
  const back: Plugin.Route[] = [];
  const isOpen = () => {
    const route = router.current();
    return route.type === "plugin" && route.name === name;
  };
  const unregister = router.register({ name, render: ({ data }) => render(data) });
  ctx.keymap.layer(() => ({
    enabled: isOpen,
    commands: [{ id: `irl.${name}.back`, title: "Back", bind: "escape", run: () => void (escape() || router.navigate(back.pop() ?? { type: "home" })) }, ...keys],
  }));
  return {
    open(data) {
      // Opening the screen from itself keeps the view it was first opened from.
      // `current()` is the host's live route, which `navigate` changes in place, so a copy is kept.
      if (!isOpen()) back.push({ ...router.current() });
      router.navigate({ type: "plugin", name, data });
    },
    unregister,
  };
}
