import { expect, mock, test } from "bun:test";
import { getOwner } from "solid-js";

// OpenCode's runtime modules are not installed (PA-101): the TUI part's `define` calls return their argument, and JSX
// builds plain objects, since nothing is drawn here.
mock.module("@opencode/plugin/tui", () => ({ Plugin: { define: (p: unknown) => p } }));
mock.module("@opencode/plugin/rpc", () => ({ Rpc: { define: (d: unknown) => d } }));
const jsx = (type: unknown, props: unknown) => ({ type, props });
const runtime = () => ({ jsx, jsxs: jsx, jsxDEV: jsx, Fragment: (p: unknown) => p });
// Bun names the runtime from the nearest configuration, which differs between the root and the plugin folder.
for (const source of ["@opentui/solid", "react"]) {
  mock.module(`${source}/jsx-runtime`, runtime);
  mock.module(`${source}/jsx-dev-runtime`, runtime);
}

test("every key layer is created with no Solid owner, as OpenCode runs setup, so it falls back to the host's", async () => {
  const { default: plugin } = (await import("../../src/tui/index")) as unknown as { default: { setup(ctx: unknown): Promise<() => void> } };
  const owners: unknown[] = [];
  const ctx = {
    client: {
      rpc: () => ({
        snapshot: () => new Promise(() => {}),
        call: async () => ({ ok: true, output: {} }),
        events: { on: () => () => {} },
      }),
    },
    keymap: { layer: () => void owners.push(getOwner()) },
    ui: {
      slot: () => () => {},
      model: { current: () => undefined },
      dialog: { show() {}, set() {}, clear() {} },
      toast: { show() {} },
      router: { register: () => () => {}, navigate() {}, current: () => ({ type: "home" }) },
    },
  };
  expect(getOwner()).toBeNull();
  const cleanup = await plugin.setup(ctx);
  expect(owners.length).toBeGreaterThanOrEqual(2);
  expect(owners.every((o) => o === null)).toBe(true);
  cleanup();
});
