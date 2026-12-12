import { expect, mock, test } from "bun:test";
import { getOwner } from "solid-js";
import { noticeText, UPDATE_DIALOG, updateToast } from "../../src/view/greeting";
import type { ClientState } from "../../src/core/store";
import { state } from "../support/status-fixtures";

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
  const keyListeners = new Set<unknown>();
  const ctx = {
    renderer: { keyInput: { prependListener: (_e: string, fn: unknown) => void keyListeners.add(fn), off: (_e: string, fn: unknown) => void keyListeners.delete(fn) } },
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
  expect(owners.length).toBeGreaterThanOrEqual(4);
  expect(owners.every((o) => o === null)).toBe(true);
  // D-52: the greeting's key listener is removed with the plugin.
  expect(keyListeners.size).toBe(1);
  cleanup();
  expect(keyListeners.size).toBe(0);
});

/** The TUI part on a fake context whose RPC events the test sends, and what it showed. */
async function drive(opts: { firstDevice?: boolean } = {}) {
  const { default: plugin } = (await import("../../src/tui/index")) as unknown as { default: { setup(ctx: unknown): Promise<() => void> } };
  const handlers = new Map<string, (e: { data: unknown }) => void>();
  const shown = { dialogs: 0, alerts: [] as unknown[], toasts: [] as unknown[], cleared: 0, renders: [] as Array<() => any>, calls: [] as string[], sizes: [] as unknown[] };
  const layers: Array<() => { commands?: Array<{ id?: string; bind?: string | false; run: () => unknown }> }> = [];
  let model: { providerID: string; modelID: string } | undefined;
  let close: (() => void) | undefined;
  const ctx = {
    renderer: { keyInput: { prependListener() {}, off() {} } },
    client: {
      rpc: () => ({
        snapshot: () => new Promise(() => {}),
        call: async ({ op }: { op: string }) => {
          shown.calls.push(op);
          if (op === "sign_in") return { ok: true, output: { display_name: "Person A", first_device: opts.firstDevice ?? true } };
          if (op === "notice") return { ok: true, output: { notice: "Recorded.", usage_rules: "Rules." } };
          return { ok: true, output: {} };
        },
        events: { on: (name: string, fn: (e: { data: unknown }) => void) => (handlers.set(name, fn), () => {}) },
      }),
    },
    keymap: { layer: (factory: (typeof layers)[number]) => void layers.push(factory) },
    ui: {
      slot: () => () => {},
      model: { current: () => model },
      dialog: {
        // As the host's, clearing a dialog runs its close callback.
        show: (render: () => any, onClose?: () => void) => {
          shown.dialogs++;
          shown.renders.push(render);
          close = onClose;
        },
        set: (o: { size?: string }) => void shown.sizes.push(o.size),
        clear: () => {
          shown.cleared++;
          const c = close;
          close = undefined;
          c?.();
        },
        alert: async (a: unknown) => void shown.alerts.push(a),
      },
      toast: { show: (t: unknown) => void shown.toasts.push(t) },
      router: { register: () => () => {}, navigate() {}, current: () => ({ type: "home" }) },
    },
  };
  const cleanup = await plugin.setup(ctx);
  return {
    shown,
    send: (s: ClientState) => handlers.get("state")!({ data: s }),
    select: (m: typeof model) => void (model = m),
    /** Runs the command bound to `bind` in the layer that holds the command `id`. */
    key(id: string, bind: string) {
      const layer = layers.map((f) => f()).find((l) => l.commands?.some((c) => c.id === id))!;
      return layer.commands!.find((c) => c.bind === bind)!.run();
    },
    /** Closes the open dialog as the host's Escape does. */
    escape() {
      const c = close;
      close = undefined;
      c?.();
    },
    /** Whether a dialog is open, as the host's dialog stack holds it. */
    open: () => close !== undefined,
    cleanup,
  };
}

test("client_too_old shows one update dialog, and a newer version one toast, across many states", async () => {
  const d = await drive();
  for (let i = 0; i < 3; i++) d.send(state({ service: "client_too_old", status: null, updateAvailable: "0.4.0" }));
  expect(d.shown.alerts).toEqual([UPDATE_DIALOG]);
  for (let i = 0; i < 3; i++) d.send(state({ updateAvailable: "0.4.0" }));
  expect(d.shown.toasts).toEqual([updateToast("0.4.0")]);
  d.cleanup();
});

test("PA-111: the sign-in dialog opens once when signed out with the IRL model explicitly selected", async () => {
  const d = await drive();
  const signedOut = state({ service: "signed_out", account: null, status: null });
  // No selection yet, or another model: no dialog.
  d.send(signedOut);
  d.select({ providerID: "other", modelID: "other" });
  d.send(signedOut);
  expect(d.shown.dialogs).toBe(0);
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(signedOut);
  d.send(signedOut);
  expect(d.shown.dialogs).toBe(1);
  // Another window signs in: the open dialog closes.
  const cleared = d.shown.cleared;
  d.send(state({ service: "connecting" }));
  expect(d.shown.cleared).toBe(cleared + 1);
  d.send(state());
  expect(d.shown.cleared).toBe(cleared + 1);
  d.cleanup();
});

const signedOut = () => state({ service: "signed_out", account: null, status: null });

test("D-16: a first sign-in is followed by the notice dialog, and closing the plugin closes it", async () => {
  const d = await drive();
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(signedOut());
  // The dialog's view holds the form: the person types an ID, Enter moves to the code line, and Enter submits.
  const form = d.shown.renders[0]!().props.form;
  form.input(0, "0000000");
  await form.enter(0);
  await form.enter(1);
  expect(d.shown.calls).toEqual(["sign_in"]);
  await Bun.sleep(10);
  expect(d.shown.calls).toEqual(["sign_in", "notice"]);
  expect(d.shown.dialogs).toBe(2);
  expect(d.shown.renders[1]!().props.text()).toEqual(noticeText({ notice: "Recorded.", usage_rules: "Rules." }));
  expect(d.open()).toBe(true);
  d.cleanup();
  expect(d.open()).toBe(false);
});

test("closing the plugin closes an open sign-in dialog", async () => {
  const d = await drive();
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(signedOut());
  expect(d.open()).toBe(true);
  d.cleanup();
  expect(d.open()).toBe(false);
});

test("PA-112: the device notice opens large on Open /devices, so Enter acknowledges nothing", async () => {
  const d = await drive();
  const device = { id: 2, name: "Second laptop", platform: "macOS", enrolled_at: "2026-12-14T19:00:00Z", last_used_at: "2026-12-14T19:00:00Z", limited_until: null };
  d.send(state({ deviceNotices: [device] }));
  expect(d.shown.dialogs).toBe(1);
  expect(d.shown.sizes.at(-1)).toBe("large");
  await d.key("irl.card.press", "return");
  await Bun.sleep(1);
  expect(d.shown.calls).toEqual([]);
  d.cleanup();
});

test("a sign-in that is not the account's first shows no notice", async () => {
  const d = await drive({ firstDevice: false });
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(signedOut());
  const form = d.shown.renders[0]!().props.form;
  form.input(0, "0000000");
  await form.enter(0);
  await form.enter(1);
  await Bun.sleep(10);
  expect(d.shown.calls).toEqual(["sign_in"]);
  d.cleanup();
});

test("a sign-in dialog closed by Escape is not opened again by the same signed-out state", async () => {
  const d = await drive();
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(signedOut());
  expect(d.shown.dialogs).toBe(1);
  d.escape();
  d.send(signedOut());
  d.send(signedOut());
  expect(d.shown.dialogs).toBe(1);
  d.cleanup();
});
