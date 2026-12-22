import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import "../support/jsx";

const { registerScreen } = await import("../../src/tui/screen");

type Screen = ReturnType<typeof registerScreen>;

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
  const layers: Plugin.KeymapLayer[] = [];
  const ctx = { ui: { router }, keymap: { layer: (f: () => Plugin.KeymapLayer) => void layers.push(f()) } } as unknown as Plugin.Context;
  /** Runs Escape on the screen on top, and returns where it led. */
  const escape = () => {
    const open = layers.filter((l) => (l.enabled as () => boolean)());
    expect(open).toHaveLength(1);
    open[0]!.commands!.find((c) => c.bind === "escape")!.run();
    return live.type === "plugin" ? live.name : live.type;
  };
  return { ctx, live, escape, layer: () => layers[0]! };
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

test("Escape undoes each opening in turn, so two screens opened from each other lead back to the conversation", () => {
  const f = fakeRouter({ type: "session", sessionID: "ses_root" });
  const [menu, list, calendar] = ["menu", "list", "calendar"].map((name) => registerScreen(f.ctx, name, () => null as never)) as [Screen, Screen, Screen];
  for (const [name, other] of [["list", list], ["calendar", calendar]] as const) {
    menu.open();
    other.open();
    menu.open();
    expect([f.escape(), f.escape(), f.escape()]).toEqual([name, "menu", "session"]);
    expect(f.live).toEqual({ type: "session", sessionID: "ses_root" });
  }
  // Left for another conversation without Escape, a screen opened there returns there.
  menu.open();
  list.open();
  f.ctx.ui.router.navigate({ type: "session", sessionID: "ses_other" });
  list.open();
  menu.open();
  expect([f.escape(), f.escape()]).toEqual(["list", "session"]);
  expect(f.live).toEqual({ type: "session", sessionID: "ses_other" });
});
