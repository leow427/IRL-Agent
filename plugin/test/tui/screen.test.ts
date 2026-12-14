import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { registerScreen } from "../../src/tui/screen";

/** A router like OpenCode's: `current()` is one live object that `navigate` changes in place. */
function fakeRouter(start: Plugin.Route) {
  const live: Record<string, unknown> = { ...start };
  const router = {
    register: () => () => {},
    navigate(d: Plugin.Destination) {
      for (const k of Object.keys(live)) delete live[k];
      Object.assign(live, d.type === "plugin" ? { id: "irl.tui", ...d } : d);
    },
    current: () => live as Plugin.Route,
  };
  let layer: Plugin.KeymapLayer | null = null;
  const ctx = { ui: { router }, keymap: { layer: (f: () => Plugin.KeymapLayer) => void (layer = f()) } } as unknown as Plugin.Context;
  return { ctx, live, layer: () => layer! };
}

test("PA-71: Escape on a screen returns to the view it was opened from", () => {
  const f = fakeRouter({ type: "session", sessionID: "ses_root" });
  const screen = registerScreen(f.ctx, "irl-test", () => null as never);
  screen.open();
  expect(f.live).toMatchObject({ type: "plugin", name: "irl-test" });
  // Opening it again from itself keeps the first view.
  screen.open({ page: 2 });
  const enabled = f.layer().enabled as () => boolean;
  expect(enabled()).toBe(true);
  f.layer().commands!.find((c) => c.bind === "escape")!.run();
  expect(f.live).toEqual({ type: "session", sessionID: "ses_root" });
  expect(enabled()).toBe(false);
});

test("a screen that handles Escape itself stays open", () => {
  const f = fakeRouter({ type: "home" });
  let editing = true;
  const screen = registerScreen(f.ctx, "irl-test", () => null as never, [], () => (editing ? ((editing = false), true) : false));
  screen.open();
  const escape = f.layer().commands!.find((c) => c.bind === "escape")!;
  escape.run();
  expect(f.live).toMatchObject({ type: "plugin", name: "irl-test" });
  escape.run();
  expect(f.live).toEqual({ type: "home" });
});
