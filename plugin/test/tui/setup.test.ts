import { afterEach, expect, mock, setSystemTime, test } from "bun:test";
import { getOwner } from "solid-js";
import { noticeText, UPDATE_DIALOG, updateToast } from "../../src/view/greeting";
import type { ClientState } from "../../src/core/store";
import { DISCARD_TEXT, dialogTextRows, PROFILE_EDITOR, SCROLL_HINT, tooLong } from "../../src/view/profile";
import type { BookingInfo } from "@irl/shared";
import { labDay, labInstant } from "../../src/view/time";
import { at, booking, MIN, NOW, state, status } from "../support/status-fixtures";

// OpenCode's runtime modules are not installed (PA-101): the TUI part's `define` calls return their argument, and JSX
// builds plain objects, since nothing is drawn here.
mock.module("@opencode/plugin/tui", () => ({ Plugin: { define: (p: unknown) => p } }));
mock.module("@opencode/plugin/rpc", () => ({ Rpc: { define: (d: unknown) => d } }));
const jsx = (type: unknown, props: unknown) => ({ type, props });
const runtime = () => ({ jsx, jsxs: jsx, jsxDEV: jsx, Fragment: (p: unknown) => p });
// Bun names the runtime from the nearest configuration, which differs between the root and the plugin folder.
/** The terminal's size, which OpenTUI's hook reports to a dialog. */
const terminal = { width: 80, height: 24 };
mock.module("@opentui/solid", () => ({ useTerminalDimensions: () => () => terminal }));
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
async function drive(opts: { firstDevice?: boolean; answer?: (op: string, input: any) => unknown } = {}) {
  const { default: plugin } = (await import("../../src/tui/index")) as unknown as { default: { setup(ctx: unknown): Promise<() => void> } };
  const handlers = new Map<string, (e: { data: unknown }) => void>();
  const shown = {
    dialogs: 0,
    alerts: [] as unknown[],
    toasts: [] as unknown[],
    cleared: 0,
    renders: [] as Array<() => any>,
    calls: [] as string[],
    sizes: [] as unknown[],
    selects: [] as Array<{ title: string; options: Array<{ value: any }> }>,
    prompts: [] as Array<{ title: string; value?: string }>,
    inputs: [] as Array<{ op: string; input: any }>,
  };
  const screens = new Map<string, (o: { data?: unknown }) => any>();
  const layers: Array<() => { mode?: string; enabled?: boolean | (() => boolean); commands?: Array<{ id?: string; bind?: string | false; run: () => unknown }> }> = [];
  let route: Record<string, unknown> = { type: "home" };
  let model: { providerID: string; modelID: string } | undefined;
  let close: (() => void) | undefined;
  let pick: ((value: unknown) => void) | undefined;
  const ctx = {
    renderer: { keyInput: { prependListener() {}, off() {} } },
    client: {
      rpc: () => ({
        snapshot: () => new Promise(() => {}),
        call: async ({ op, input }: { op: string; input: any }) => {
          shown.calls.push(op);
          shown.inputs.push({ op, input });
          const answer = opts.answer?.(op, input);
          if (answer !== undefined) return answer;
          if (op === "sign_in") return { ok: true, output: { display_name: "Person A", first_device: opts.firstDevice ?? true } };
          if (op === "notice") return { ok: true, output: { notice: "Recorded.", usage_rules: "Rules." } };
          if (op === "projects") return { ok: true, output: { projects: [{ id: 1, name: "Robot arm", active: true }] } };
          if (op === "profile") return { ok: true, output: { accepted: null, current: null } };
          return { ok: true, output: {} };
        },
        events: { on: (name: string, fn: (e: { data: unknown }) => void) => (handlers.set(name, fn), () => {}) },
      }),
    },
    keymap: {
      layer: (factory: (typeof layers)[number]) => void layers.push(factory),
      // As the host's, "modal" while a dialog is on screen.
      mode: { current: () => (close === undefined ? "base" : "modal"), push: () => () => {} },
    },
    ui: {
      slot: () => () => {},
      model: { current: () => model },
      dialog: {
        // As the host's, clearing a dialog runs its close callback, and a new dialog closes the one open.
        show: (render: () => any, onClose?: () => void) => {
          close?.();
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
        alert: (a: unknown) =>
          new Promise<void>((resolve) => {
            close?.();
            shown.alerts.push(a);
            close = resolve;
          }),
        select: (o: { title: string; options: Array<{ value: any }> }) =>
          new Promise((resolve) => {
            close?.();
            shown.selects.push(o);
            close = () => resolve(undefined);
            pick = (v) => ((close = undefined), resolve(v));
          }),
        prompt: (o: { title: string; value?: string }) =>
          new Promise((resolve) => {
            close?.();
            shown.prompts.push(o);
            close = () => resolve(undefined);
            pick = (v) => ((close = undefined), resolve(v));
          }),
      },
      toast: { show: (t: unknown) => void shown.toasts.push(t) },
      router: {
        register: (r: { name: string; render: (o: { data?: unknown }) => any }) => (screens.set(r.name, r.render), () => {}),
        navigate: (d: Record<string, unknown>) => void (route = d.type === "plugin" ? { id: "irl.tui", ...d } : d),
        current: () => route,
      },
    },
    location: { directory: "/work/project" },
  };
  const cleanup = await plugin.setup(ctx);
  return {
    shown,
    send: (s: ClientState) => handlers.get("state")!({ data: s }),
    ask: (kind: string, data: unknown) => handlers.get("ask")!({ data: { kind, data } }),
    layers: () => layers.map((f) => f()),
    /** Runs a palette or slash command, as OpenCode does. */
    command: (id: string) => layers.map((f) => f()).flatMap((l) => l.commands ?? []).find((c) => c.id === id)!.run(),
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
    route: () => route,
    /** Chooses an option of the open select dialog, or answers the open prompt dialog. */
    pick: (value: unknown) => pick!(value),
    /** Draws a registered screen, as the host does for its route. */
    screen: (name: string) => screens.get(name)!({}),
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

test("the slash and palette commands are global, so the palette and the slash list show them in any mode", async () => {
  const d = await drive();
  const commands = d.layers().find((l) => l.commands?.some((c) => c.id === "irl.profile"))!;
  expect(commands.mode).toBe("global");
  expect(commands.commands!.map((c) => c.id)).toEqual(["irl.profile", "irl.memory", "irl.book", "irl.calendar", "irl.queue", "irl.release", "irl.extend", "irl.project"]);
  d.cleanup();
});

const PROFILE = { body: "New.", digest: "d", updated_at: "2026-12-14T19:00:00.000Z", updated_by: "admin", updated_by_device: null };

test("the profile question and the project picker wait for each other, in either order", async () => {
  const d = await drive();
  d.ask("profile", { accepted: null, profile: PROFILE });
  d.ask("project", { directory: "/work/project" });
  expect(d.shown.dialogs).toBe(1);
  expect(d.shown.selects).toEqual([]);
  // "Not now" by Escape: the picker opens next.
  d.escape();
  await Bun.sleep(5);
  expect(d.shown.selects.map((s) => s.title)).toEqual(["Which IRL project is this folder for?"]);

  d.ask("profile", { accepted: null, profile: PROFILE });
  await Bun.sleep(5);
  expect(d.shown.dialogs).toBe(1);
  d.escape();
  await Bun.sleep(5);
  expect(d.shown.dialogs).toBe(2);
  d.cleanup();
});

test("closing the plugin closes an open project picker and opens no waiting question", async () => {
  const d = await drive();
  d.ask("project", { directory: "/work/project" });
  await Bun.sleep(5);
  d.ask("profile", { accepted: null, profile: PROFILE });
  expect(d.shown.selects).toHaveLength(1);
  expect(d.open()).toBe(true);
  d.cleanup();
  expect(d.open()).toBe(false);
  await Bun.sleep(5);
  expect(d.shown.dialogs).toBe(0);
});

test("/profile reads the profile again when another account signs in", async () => {
  const d = await drive();
  d.send(state());
  d.command("irl.profile");
  await Bun.sleep(1);
  expect(d.shown.calls).toEqual(["profile"]);
  d.send(state());
  expect(d.shown.calls).toEqual(["profile"]);
  d.send(state({ account: { userId: 99, displayName: "Person C", role: "staff", limitedUntil: null } }));
  await Bun.sleep(1);
  expect(d.shown.calls).toEqual(["profile", "profile"]);
  d.cleanup();
});

// The screens and dialogs below are read from the elements they build, as the host would draw them.
type El = { type: unknown; props: Record<string, any> };
function find(node: any, pred: (e: El) => boolean): El | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, pred)).find((e) => e !== undefined);
  if (!node || typeof node !== "object" || !("props" in node)) return undefined;
  return pred(node) ? node : (find(node.props.children, pred) ?? find(node.props.fallback, pred));
}
type Driven = Awaited<ReturnType<typeof drive>>;
const REVIEW = "Your profile has changed";
/** The titles of the choice dialogs shown so far. */
const titles = (d: Driven) => d.shown.renders.map((r) => r().props.text?.()?.title).filter((t) => t !== undefined);
/** The lines of `/profile`, or null while the editor is drawn. */
function screenLines(d: Driven): string[] | null {
  const view = d.screen("profile");
  if (view.props.when) return null;
  return find(view.props.fallback, (e) => Array.isArray(e.props.each))!.props.each;
}
/** Draws the editor and gives it a text area holding its initial text, as the host does. */
function editor(d: Driven) {
  const view = d.screen("profile");
  const area = find(view.props.children(() => view.props.when), (e) => e.type === "textarea")!;
  const t = { isDestroyed: false, plainText: area.props.initialValue as string, blurred: 0, focus() {}, blur: () => void t.blurred++, newLine() {} };
  area.props.ref(t);
  return {
    initial: area.props.initialValue as string,
    area: t,
    type(text: string) {
      t.plainText = text;
      area.props.onContentChange();
    },
  };
}
const ACCEPTED = { digest: "d", body: "Same.", updated_at: at(-60 * MIN), updated_by: "self", updated_by_device: "Laptop" };
const CURRENT = { ...ACCEPTED };
const NEWER = { ...ACCEPTED, digest: "new", body: "New." };
/** A driven TUI part whose `profile` operation answers `profile.value`, or waits while `profile.hold` is set. */
async function withProfile(value: { accepted: unknown; current: unknown }) {
  const profile = { value, hold: null as Promise<unknown> | null };
  const d = await drive({
    answer: (op) => {
      if (op !== "profile") return undefined;
      const answer = { ok: true, output: profile.value };
      return profile.hold ? profile.hold.then(() => answer) : answer;
    },
  });
  d.send(state());
  return { d, profile };
}
const settle = () => Bun.sleep(5);
const OTHER = { userId: 99, displayName: "Person C", role: "staff" as const, limitedUntil: null };

test("a profile question for an account that has signed out since is not shown, and an open one closes", async () => {
  const d = await drive();
  d.send(state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }));
  expect(d.open()).toBe(true);
  d.ask("profile", { accepted: null, profile: PROFILE });
  // Another person signs in, and the card closes: the question waiting for the first person is dropped.
  d.send(state({ account: OTHER }));
  await settle();
  d.send(state({ account: OTHER }));
  expect(titles(d)).not.toContain(REVIEW);

  d.ask("profile", { accepted: null, profile: PROFILE });
  expect(titles(d).at(-1)).toBe(REVIEW);
  expect(d.open()).toBe(true);
  d.send(state());
  expect(d.open()).toBe(false);
  d.cleanup();
});

test("/profile drops a copy read for an account that has signed out since", async () => {
  const { d, profile } = await withProfile({ accepted: ACCEPTED, current: CURRENT });
  let release!: () => void;
  profile.hold = new Promise<void>((r) => (release = () => r()));
  d.command("irl.profile");
  profile.hold = null;
  profile.value = { accepted: null, current: { ...CURRENT, body: "Person C's profile." } };
  d.send(state({ account: OTHER }));
  await settle();
  expect(screenLines(d)).toContain("Your agent receives no profile.");
  profile.value = { accepted: ACCEPTED, current: CURRENT };
  release();
  await settle();
  expect(screenLines(d)).toContain("Your agent receives no profile.");
  expect(screenLines(d)).not.toContain("Same.");
  d.cleanup();
});

for (const [name, open] of [
  ["a device-notice card", (d: Driven) => d.send(state({ deviceNotices: [{ id: 2, name: "Second laptop", platform: "macOS", enrolled_at: at(0), last_used_at: at(0), limited_until: null }] }))],
  ["a still-there card", (d: Driven) => d.send(state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }))],
  ["the update alert", (d: Driven) => d.send(state({ service: "client_too_old", status: null }))],
  [
    "the sign-in dialog",
    (d: Driven) => {
      d.select({ providerID: "irl", modelID: "irl" });
      d.send(state({ service: "signed_out", account: null, status: null }));
    },
  ],
] as const) {
  test(`a question waits while ${name} is on screen, and opens once it has closed`, async () => {
    const d = await drive();
    open(d);
    expect(d.open()).toBe(true);
    const shown = d.shown.dialogs;
    d.ask("profile", { accepted: null, profile: PROFILE });
    d.ask("project", { directory: "/work/project" });
    await settle();
    expect(d.shown.dialogs).toBe(shown);
    expect(d.shown.selects).toEqual([]);
    d.escape();
    // The next state, or the next second, opens it. The account is the one the question was asked for.
    d.send(state({ account: name === "the sign-in dialog" ? null : state().account }));
    expect(titles(d).at(-1)).toBe(REVIEW);
    d.escape();
    await settle();
    expect(d.shown.selects).toHaveLength(1);
    d.cleanup();
  });
}

test("a question waits while the notice dialog is on screen", async () => {
  const d = await drive();
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(state({ service: "signed_out", account: null, status: null }));
  const form = d.shown.renders[0]!().props.form;
  form.input(0, "0000000");
  await form.enter(0);
  await form.enter(1);
  await Bun.sleep(10);
  expect(d.shown.calls).toEqual(["sign_in", "notice"]);
  d.ask("project", { directory: "/work/project" });
  await settle();
  expect(d.shown.selects).toEqual([]);
  d.escape();
  d.send(state());
  await settle();
  expect(d.shown.selects).toHaveLength(1);
  d.cleanup();
});

test("/profile: Escape goes back, a newer profile is reviewed before an edit, and Not now is selected first", async () => {
  const { d, profile } = await withProfile({ accepted: ACCEPTED, current: NEWER });
  d.command("irl.profile");
  await settle();
  expect(screenLines(d)).toContain("A newer profile is waiting for you to accept it.");
  // `e` shows the change first, with "Not now" selected. "Not now" stays on the screen, with no edit.
  d.key("irl.profile.edit", "e");
  expect(titles(d).at(-1)).toBe(REVIEW);
  expect(d.shown.renders.at(-1)!().props.selected()).toBe(1);
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.calls).not.toContain("accept_profile");
  expect(screenLines(d)).not.toBeNull();
  expect(d.route()).toMatchObject({ name: "profile" });
  // Accepting it opens the editor on the accepted copy.
  d.key("irl.profile.edit", "e");
  d.key("irl.choice.left", "left");
  profile.value = { accepted: NEWER, current: NEWER };
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "accept_profile", input: { digest: "new" } });
  expect(editor(d).initial).toBe("New.");
  d.cleanup();

  const plain = await withProfile({ accepted: ACCEPTED, current: CURRENT });
  plain.d.command("irl.profile");
  await settle();
  // No newer profile: `a` does nothing, and Escape returns to the view the screen was opened from.
  expect(plain.d.key("irl.profile.accept", "a")).toBe(false);
  plain.d.key("irl.profile.back", "escape");
  expect(plain.d.route()).toEqual({ type: "home" });
  plain.d.cleanup();
});

test("/profile editor: keys pass through, the draft survives reopening, Escape asks, and a save sends the digest", async () => {
  const { d } = await withProfile({ accepted: ACCEPTED, current: CURRENT });
  d.command("irl.profile");
  await settle();
  d.key("irl.profile.edit", "e");
  const first = editor(d);
  expect(first.initial).toBe("Same.");
  // While editing, `a`, `e` and the arrows reach the text area.
  for (const [id, bind] of [["irl.profile.accept", "a"], ["irl.profile.edit", "e"], ["irl.profile.down", "down"]]) expect(d.key(id!, bind!)).toBe(false);
  first.type("Changed.");
  // Opened again from the palette: the edit is kept.
  d.command("irl.profile");
  first.area.isDestroyed = true;
  const again = editor(d);
  expect(again.initial).toBe("Changed.");
  // Escape asks, with "Keep editing" selected, and keeps the edit.
  d.key("irl.profile.back", "escape");
  expect(titles(d).at(-1)).toBe(DISCARD_TEXT.title);
  expect(d.shown.renders.at(-1)!().props.selected()).toBe(1);
  expect(again.area.blurred).toBe(1);
  d.key("irl.choice.press", "return");
  expect(screenLines(d)).toBeNull();
  expect(d.route()).toMatchObject({ name: "profile" });
  // Ctrl+S saves against the digest the edit started from.
  d.key("irl.profile.save", "ctrl+s");
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "save_profile", input: { body: "Changed.", base_digest: "d" } });
  expect(d.shown.toasts).toContainEqual({ message: PROFILE_EDITOR.saved, variant: "success" });
  expect(screenLines(d)).not.toBeNull();
  d.cleanup();
});

test("/profile editor: Escape with changes discards on Discard, with none closes at once, and a long profile is refused", async () => {
  const { d } = await withProfile({ accepted: ACCEPTED, current: CURRENT });
  d.command("irl.profile");
  await settle();
  d.key("irl.profile.edit", "e");
  editor(d).type("Changed.");
  d.key("irl.profile.back", "escape");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  expect(screenLines(d)).not.toBeNull();
  // Nothing changed: no question.
  d.key("irl.profile.edit", "e");
  expect(editor(d).initial).toBe("Same.");
  const dialogs = d.shown.dialogs;
  d.key("irl.profile.back", "escape");
  expect(d.shown.dialogs).toBe(dialogs);
  expect(screenLines(d)).not.toBeNull();
  // PA-81: too long is refused here, with its length.
  d.key("irl.profile.edit", "e");
  editor(d).type("x".repeat(8001));
  d.key("irl.profile.save", "ctrl+s");
  await settle();
  expect(d.shown.toasts).toContainEqual({ message: tooLong(8001), variant: "error" });
  expect(d.shown.calls).not.toContain("save_profile");
  d.cleanup();
});

test("/profile: another account signing in drops the edit and closes its dialog", async () => {
  const { d } = await withProfile({ accepted: ACCEPTED, current: CURRENT });
  d.command("irl.profile");
  await settle();
  d.key("irl.profile.edit", "e");
  editor(d).type("Changed.");
  d.key("irl.profile.back", "escape");
  expect(d.open()).toBe(true);
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  await settle();
  expect(screenLines(d)).not.toBeNull();
  d.key("irl.profile.edit", "e");
  expect(editor(d).initial).toBe("Same.");
  d.cleanup();
});

test("the project picker: a failed list asks nothing and holds no question back, Escape stores nothing, and the palette stores the TUI's folder", async () => {
  let fail = true;
  const d = await drive({ answer: (op) => (op === "projects" && fail ? { ok: false, message: "The lab service cannot be reached." } : undefined) });
  d.ask("project", { directory: "/work/other" });
  d.ask("profile", { accepted: null, profile: PROFILE });
  await settle();
  expect(d.shown.toasts).toContainEqual({ message: "The lab service cannot be reached.", variant: "error" });
  expect(titles(d).at(-1)).toBe(REVIEW);
  d.escape();
  fail = false;
  d.ask("project", { directory: "/work/other" });
  await settle();
  d.escape();
  await settle();
  expect(d.shown.calls).not.toContain("set_project");
  d.command("irl.project");
  await settle();
  d.pick(1);
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "set_project", input: { directory: "/work/project", project_id: 1 } });
  d.cleanup();
});

test("the project list is read before the picker is queued, so a dialog that opened meanwhile is not replaced", async () => {
  let answer!: () => void;
  const d = await drive({
    answer: (op) => (op === "projects" ? new Promise((r) => (answer = () => r({ ok: true, output: { projects: [{ id: 1, name: "Robot arm", active: true }] } }))) : undefined),
  });
  d.ask("project", { directory: "/work/project" });
  await settle();
  // A card opens while the list is on its way.
  d.send(state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }));
  const card = d.shown.dialogs;
  expect(d.open()).toBe(true);
  answer();
  await settle();
  expect(d.shown.selects).toEqual([]);
  expect(d.shown.dialogs).toBe(card);
  expect(d.open()).toBe(true);
  // The card closes: the picker opens at the next state.
  d.escape();
  d.send(state());
  expect(d.shown.selects).toHaveLength(1);
  d.cleanup();
});

test("the acceptance dialog scrolls the whole change in an area that fits the terminal's height, follows a change of it, and its keys act once", async () => {
  const d = await drive();
  d.send(state());
  const body = Array.from({ length: 15 }, (_, i) => `Line ${i}: ${"word ".repeat(25).trim()}`).join("\n");
  d.ask("profile", { accepted: null, profile: { ...PROFILE, body } });
  const view = d.shown.renders.at(-1)!();
  const text = view.props.text;
  expect(text().lines).toContain(SCROLL_HINT);
  expect(text().scroll.lines).toHaveLength(30);
  expect(text().lines.length + text().scroll.rows).toBeLessThanOrEqual(dialogTextRows(24));
  expect(text().lines.join("\n") + text().scroll.lines.join("\n")).not.toContain("more lines");
  terminal.height = 100;
  expect(text().lines).not.toContain(SCROLL_HINT);
  expect(text().scroll.rows).toBe(30);
  terminal.height = 24;
  expect(text().lines).toContain(SCROLL_HINT);

  // The dialog's area takes the scroll keys. Only the choice's modal layer binds them while it is open.
  const moves: unknown[] = [];
  view.props.scrollRef({ isDestroyed: false, scrollBy: (n: number, unit?: string) => void moves.push([n, unit]), scrollTo: (p: number) => void moves.push(p) });
  const modal = d.layers().filter((l) => l.mode === "modal" && (typeof l.enabled === "function" ? l.enabled() : l.enabled !== false));
  for (const bind of ["up", "down", "pageup", "pagedown", "home", "end", "tab", "return"]) {
    expect(modal.flatMap((l) => l.commands ?? []).filter((c) => c.bind === bind)).toHaveLength(1);
  }
  d.key("irl.choice.down", "down");
  d.key("irl.choice.down", "pagedown");
  d.key("irl.choice.down", "end");
  expect(moves).toEqual([[1, undefined], [1, "viewport"], Number.POSITIVE_INFINITY]);
  d.key("irl.choice.press", "left");
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.calls).toContain("accept_profile");
  d.cleanup();
});

const NOTES = { coding: ["Uses tabs."], conversation: [], projects: { "/work/project": ["Left off at the cancel button."] } };
/** A driven TUI part whose `memory` operation answers `memory.value`. */
async function withMemory() {
  const memory = { value: { user_id: 2, enabled: true, notes: NOTES, problem: null, budgets: { style: 2000, project: 2000 } } as Record<string, any> };
  const d = await drive({ answer: (op) => (op === "memory" ? { ok: true, output: memory.value } : undefined) });
  d.send(state());
  d.command("irl.memory");
  await settle();
  return { d, memory };
}
/** The lines of `/memory`. */
const memoryLines = (d: Driven): string[] => find(d.screen("memory"), (e) => Array.isArray(e.props.each))!.props.each;

test("/memory: the selection moves, e edits in a prompt, and d, p and f ask first with Keep selected", async () => {
  const { d } = await withMemory();
  expect(d.route()).toMatchObject({ name: "memory" });
  expect(memoryLines(d)).toContain("  > Uses tabs.");
  // `e` edits the selected note, from its own text.
  d.key("irl.memory.edit", "e");
  expect(d.shown.prompts.at(-1)).toMatchObject({ title: "Edit the note", value: "Uses tabs." });
  d.pick("Uses 2-space indentation.");
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "memory_edit", input: { user_id: 2, section: "coding", old: "Uses tabs.", note: "Uses 2-space indentation." } });
  // Down selects the project's heading: there is no note to edit or delete, and `p` clears the project.
  d.key("irl.memory.down", "down");
  expect(memoryLines(d)).toContain("> /work/project (this folder)                     30 / 2,000");
  expect(d.key("irl.memory.edit", "e")).toBe(false);
  expect(d.key("irl.memory.delete", "d")).toBe(false);
  d.key("irl.memory.clear", "p");
  expect(titles(d).at(-1)).toBe("Clear this project's notes?");
  expect(d.shown.renders.at(-1)!().props.selected()).toBe(1);
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.calls).not.toContain("memory_clear_project");
  // `d` on the project's note asks, and Delete deletes it with its folder.
  d.key("irl.memory.down", "down");
  d.key("irl.memory.down", "down");
  d.key("irl.memory.delete", "d");
  expect(titles(d).at(-1)).toBe("Delete this note?");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "memory_delete", input: { user_id: 2, section: "project", folder: "/work/project", note: "Left off at the cancel button." } });
  d.key("irl.memory.forget", "f");
  expect(titles(d).at(-1)).toBe("Forget everything?");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "memory_forget", input: { user_id: 2 } });
  d.key("irl.memory.back", "escape");
  expect(d.route()).toEqual({ type: "home" });
  d.cleanup();
});

test("/memory: o turns memory off for the account shown, and another account signing in closes the prompt and reads again", async () => {
  const { d, memory } = await withMemory();
  d.key("irl.memory.toggle", "o");
  // The screen reads the switch again after the change.
  memory.value = { ...memory.value, enabled: false };
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "memory_toggle", input: { user_id: 2, enabled: false } });
  expect(memoryLines(d).at(-1)).toBe("f forget everything   o turn memory on");
  d.key("irl.memory.toggle", "o");
  await settle();
  expect(d.shown.inputs).toContainEqual({ op: "memory_toggle", input: { user_id: 2, enabled: true } });
  d.key("irl.memory.edit", "e");
  expect(d.open()).toBe(true);
  const reads = d.shown.calls.filter((c) => c === "memory").length;
  memory.value = { ...memory.value, user_id: 99, notes: { coding: ["Person C's note."], conversation: [], projects: {} } };
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  await settle();
  expect(d.shown.calls).not.toContain("memory_edit");
  expect(d.shown.calls.filter((c) => c === "memory").length).toBe(reads + 1);
  expect(memoryLines(d)).toContain("  > Person C's note.");
  d.cleanup();
});

test("/memory: closing the plugin closes an open edit prompt, and nothing is saved", async () => {
  const { d } = await withMemory();
  d.key("irl.memory.edit", "e");
  expect(d.open()).toBe(true);
  d.cleanup();
  expect(d.open()).toBe(false);
  await settle();
  expect(d.shown.calls).not.toContain("memory_edit");
});

/** Waits for a condition the TUI part reaches through its own promises. */
async function until(cond: () => boolean): Promise<void> {
  while (!cond()) await Bun.sleep(1);
}
const LAB = "America/Chicago";
const RULES = { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5 };
afterEach(() => void setSystemTime());
/**
 * A driven TUI part whose calendar and own bookings answer `data`, signed in as Person B (account 2), on Monday 14 at
 * 1:45 PM lab time. `hold.calendar`, when set, is awaited before the calendar answers, and `answer` answers first.
 */
async function withBookings(own: BookingInfo[] = [], answer: (op: string, input: any) => unknown = () => undefined) {
  setSystemTime(new Date(NOW));
  const data = { cal: { bookings: own, blocks: [], time_zone: LAB, rules: RULES }, own: { bookings: own, cap: [] } };
  const hold: { calendar?: Promise<void> } = {};
  const d = await drive({
    answer: (op, input) => {
      const first = answer(op, input);
      if (first !== undefined) return first;
      if (op === "calendar") return (hold.calendar ?? Promise.resolve()).then(() => ({ ok: true, output: data.cal }));
      if (op === "own_bookings") return { ok: true, output: data.own };
      if (op === "release") return { ok: true, output: { released: true } };
      if (op === "book") return { ok: true, output: { booking: booking(9, "Person B", input.start_at, input.end_at, { yours: true }) } };
      return undefined;
    },
  });
  d.send(state());
  return { d, data, hold };
}
const lines = (d: Driven, name: string): string[] => find(d.screen(name), (e) => Array.isArray(e.props.each))!.props.each;
const inputs = (d: Driven, op: string) => d.shown.inputs.filter((i) => i.op === op).map((i) => i.input);
/** Monday 14, 11 PM to midnight on the lab's clock: Person B's own booking, upcoming at the fixed time. */
const ownToday = () => {
  const day = labDay(NOW, LAB);
  return booking(5, "Person B", new Date(labInstant(day, 23 * 60, LAB)).toISOString(), new Date(labInstant(day, 23 * 60 + 60, LAB)).toISOString(), { yours: true });
};

test("/book: the day, start, end and project are chosen, the confirmation books for the account shown, and c cancels after asking", async () => {
  const { d } = await withBookings([ownToday()]);
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  const [daySelect] = d.shown.selects as Array<{ title: string; options: Array<{ value: any }> }>;
  expect(daySelect!.title).toBe("Book which day?");
  // Tomorrow is free all day at any time of the test, and today's own booking does not touch it.
  d.pick(daySelect!.options[1]!.value);
  await until(() => d.shown.selects.length === 2);
  const starts = (d.shown.selects[1] as unknown as { title: string; options: Array<{ value: number }> });
  expect(starts.title).toBe("Start at");
  const start = starts.options[0]!.value;
  d.pick(start);
  await until(() => d.shown.selects.length === 3);
  const ends = d.shown.selects[2] as unknown as { title: string; options: Array<{ value: number; description: string }> };
  expect(ends.options[1]).toMatchObject({ value: start + 30 * MIN, description: "0:30" });
  d.pick(start + 30 * MIN);
  await until(() => d.shown.selects.length === 4);
  expect(d.shown.selects[3]!.title).toBe("For which project?");
  d.pick({ id: 1, name: "Robot arm", active: true });
  await until(() => titles(d).at(-1) === "Book the machine");
  expect(d.shown.renders.at(-1)!().props.text().lines.join(" ")).toContain("for Robot arm? This uses 0:30 of your 5:00 left that day.");
  // Book is selected first: the booking can be cancelled.
  d.key("irl.choice.press", "return");
  await until(() => inputs(d, "book").length === 1);
  expect(inputs(d, "book")).toEqual([{ user_id: 2, start_at: new Date(start).toISOString(), end_at: new Date(start + 30 * MIN).toISOString(), project_id: 1 }]);
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toMatchObject({ variant: "success" });
  // The upcoming booking is listed, and c asks with Keep it selected.
  await until(() => lines(d, "book").some((l) => l.startsWith(">")));
  d.key("irl.book.cancel", "c");
  expect(titles(d).at(-1)).toBe("Cancel this booking?");
  expect(d.shown.renders.at(-1)!().props.selected()).toBe(1);
  d.key("irl.choice.press", "return");
  await Promise.resolve();
  d.key("irl.book.cancel", "c");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => inputs(d, "cancel_booking").length === 1);
  expect(inputs(d, "cancel_booking")).toEqual([{ user_id: 2, id: 5 }]);
  d.key("irl.book.back", "escape");
  expect(d.route()).toEqual({ type: "home" });
  d.cleanup();
});

test("/book: another account signing in closes the open question, books nothing and reads the list again", async () => {
  const { d } = await withBookings();
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  const reads = inputs(d, "own_bookings").length;
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  await until(() => inputs(d, "own_bookings").length > reads);
  expect(d.shown.selects.length).toBe(1);
  expect(inputs(d, "book")).toEqual([]);
  d.cleanup();
});

test("/calendar: the cursor moves, ] and [ change the week, Enter shows the hour, b books from it and c cancels one's own", async () => {
  const { d } = await withBookings([ownToday()]);
  d.command("irl.calendar");
  await until(() => lines(d, "calendar").length > 0);
  expect(lines(d, "calendar")[0]).toContain(`times in the lab's zone, ${LAB}`);
  const first = inputs(d, "calendar").at(-1);
  d.key("irl.calendar.next", "]");
  await until(() => inputs(d, "calendar").at(-1)?.from !== first.from);
  expect(Date.parse(inputs(d, "calendar").at(-1).from) - Date.parse(first.from)).toBeGreaterThan(6 * 24 * 60 * MIN);
  d.key("irl.calendar.previous", "[");
  await until(() => inputs(d, "calendar").at(-1).from === first.from);
  // The screen opens on 1 PM, the lab's hour. The bottom row of today, 7 PM, then Enter.
  for (let i = 0; i < 6; i++) d.key("irl.calendar.down", "down");
  for (let i = 0; i < 6; i++) d.key("irl.calendar.left", "left");
  await until(() => lines(d, "calendar").some((l) => l.startsWith("7 PM [")));
  d.key("irl.calendar.details", "return");
  expect(d.shown.alerts.at(-1)).toMatchObject({ title: expect.stringContaining(", 7 PM"), message: "Nothing is booked in this hour." });
  d.escape();
  // c finds no booking of the person's in this hour, so the key goes on.
  expect(d.key("irl.calendar.cancel", "c")).toBe(false);
  // b asks for the start at once, with the cursor's day, tomorrow, which has starts at any time of the test.
  d.key("irl.calendar.right", "right");
  d.key("irl.calendar.book", "b");
  await until(() => d.shown.selects.length === 1);
  expect(d.shown.selects[0]!.title).toBe("Start at");
  d.escape();
  await Promise.resolve();
  expect(inputs(d, "book")).toEqual([]);
  d.cleanup();
});

test("/queue joins and leaves for the account shown, /release asks with Keep it selected, and /extend needs a running booking", async () => {
  const { d } = await withBookings();
  d.command("irl.queue");
  expect(lines(d, "queue").at(-1)).toBe("j: join the queue · Escape: back");
  expect(d.key("irl.queue.leave", "l")).toBe(false);
  d.key("irl.queue.join", "j");
  expect(inputs(d, "join_queue")).toEqual([{ user_id: 2 }]);
  // j does nothing while the person holds the machine.
  d.send(state({ status: status({ machine: { state: "held", held_by_you: true, holder: { display_name: "Person B" }, phase: "walk_up" } }) }));
  expect(d.key("irl.queue.join", "j")).toBe(false);
  d.send(state({ status: status({ queue: { entries: [{ position: 1, display_name: "Person B", you: true, offered: false }], your_position: 1 } }) }));
  expect(lines(d, "queue")).toContain("  1. Person B (you)");
  // In line, j does nothing and l leaves.
  expect(d.key("irl.queue.join", "j")).toBe(false);
  d.key("irl.queue.leave", "l");
  expect(inputs(d, "leave_queue")).toEqual([{ user_id: 2 }]);
  // /release without a turn says so, and with a booked turn asks first.
  d.command("irl.release");
  expect(d.shown.toasts.at(-1)).toEqual({ message: "You do not hold the machine.", variant: "info" });
  d.send(state({ status: status({ your_turn: { kind: "booked", ends_at: at(60 * MIN), limit_at: null, quiet_release_at: null, still_here: false } }) }));
  d.command("irl.release");
  expect(titles(d).at(-1)).toBe("End your turn now?");
  expect(d.shown.renders.at(-1)!().props.text().lines).toEqual(["The rest of your booking is freed."]);
  expect(d.shown.renders.at(-1)!().props.selected()).toBe(1);
  d.key("irl.choice.press", "return");
  await Promise.resolve();
  expect(d.shown.calls).not.toContain("release");
  d.command("irl.release");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => d.shown.calls.includes("release"));
  expect(inputs(d, "release")).toEqual([{ user_id: 2 }]);
  d.command("irl.extend");
  await until(() => d.shown.toasts.length === 2);
  expect(d.shown.toasts.at(-1)).toEqual({ message: "You have no booking running to extend.", variant: "info" });
  d.cleanup();
});

test("/book and /release open no question over a dialog that opened while they read, and closing the plugin closes a booking select", async () => {
  const { d, hold } = await withBookings();
  let release!: () => void;
  hold.calendar = new Promise((r) => (release = r));
  d.command("irl.book");
  // A card opens while the calendar is read.
  d.send(state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }));
  expect(d.open()).toBe(true);
  const dialogs = d.shown.dialogs;
  release();
  await until(() => lines(d, "book").length > 0);
  await settle();
  expect(d.shown.selects).toEqual([]);
  expect(d.shown.dialogs).toBe(dialogs);
  expect(d.open()).toBe(true);
  // /release with the card on screen asks nothing either.
  d.send(state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }], your_turn: { kind: "booked", ends_at: at(60 * MIN), limit_at: null, quiet_release_at: null, still_here: false } }) }));
  d.command("irl.release");
  await settle();
  expect(d.shown.dialogs).toBe(dialogs);
  // With no dialog on screen, b asks, and closing the plugin closes the select.
  d.escape();
  d.send(state());
  hold.calendar = undefined;
  d.key("irl.book.new", "b");
  await until(() => d.shown.selects.length === 1);
  d.cleanup();
  expect(d.open()).toBe(false);
});

test("/book reads the list again after a refusal, and /extend shows the service's refusal while signed out", async () => {
  const refused = { ok: false, code: "booking_refused", message: "That time overlaps another booking." };
  const { d } = await withBookings([], (op) => (op === "book" ? refused : undefined));
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  d.pick(d.shown.selects[0]!.options[1]!.value);
  await until(() => d.shown.selects.length === 2);
  const start = d.shown.selects[1]!.options[0]!.value as number;
  d.pick(start);
  await until(() => d.shown.selects.length === 3);
  d.pick(start + 15 * MIN);
  await until(() => d.shown.selects.length === 4);
  d.pick(null);
  await until(() => titles(d).at(-1) === "Book the machine");
  const reads = inputs(d, "own_bookings").length;
  d.key("irl.choice.press", "return");
  await until(() => inputs(d, "own_bookings").length > reads);
  expect(d.shown.toasts.at(-1)).toEqual({ message: refused.message, variant: "error" });
  d.cleanup();

  const signedOut = { ok: false, code: "invalid_state", message: "Sign in to IRL Agent to see the lab's bookings and queue." };
  const { d: e } = await withBookings([], (op) => (op === "calendar" || op === "own_bookings" ? signedOut : undefined));
  e.send(state({ account: null, service: "signed_out", status: null }));
  e.command("irl.extend");
  await until(() => e.shown.toasts.length === 1);
  expect(e.shown.toasts[0]).toEqual({ message: signedOut.message, variant: "error" });
  e.cleanup();
});

test("/calendar opens on the lab's hour at night and moves its rows, so a night booking can be reached", async () => {
  const { d } = await withBookings([ownToday()]);
  // 10 PM on Monday 14, lab time.
  setSystemTime(new Date("2026-12-15T04:00:00Z"));
  d.command("irl.calendar");
  await until(() => lines(d, "calendar").some((l) => l.startsWith("10 PM[")));
  expect(lines(d, "calendar")[3]!.startsWith("11 AM")).toBe(true);
  d.key("irl.calendar.down", "down");
  await until(() => lines(d, "calendar").some((l) => l.startsWith("11 PM[you")));
  d.key("irl.calendar.cancel", "c");
  expect(titles(d).at(-1)).toBe("Cancel this booking?");
  d.escape();
  // Down on the bottom row moves the rows by an hour, up to 12 PM to 11 PM.
  d.key("irl.calendar.down", "down");
  await until(() => lines(d, "calendar")[3]!.startsWith("12 PM"));
  d.key("irl.calendar.down", "down");
  expect(lines(d, "calendar")[3]!.startsWith("12 PM")).toBe(true);
  for (let i = 0; i < 24; i++) d.key("irl.calendar.up", "up");
  await until(() => lines(d, "calendar")[3]!.startsWith("12 AM["));
  d.cleanup();
});

test("the booking flow reads 14 days of the calendar, and an account change while it reads shows the new person nothing of the old", async () => {
  const { d, hold } = await withBookings();
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  const read = inputs(d, "calendar").find((i) => i.from !== undefined)!;
  expect(Date.parse(read.to) - Date.parse(read.from)).toBe(14 * 24 * 60 * MIN);
  d.escape();
  let release!: () => void;
  hold.calendar = new Promise((r) => (release = r));
  d.key("irl.book.new", "b");
  d.send(state({ account: OTHER }));
  release();
  await until(() => inputs(d, "own_bookings").length >= 4);
  await settle();
  expect(d.shown.selects.length).toBe(1);
  d.cleanup();
});

test("a refused cancel and a refused extension read the list again", async () => {
  const running = booking(7, "Person B", "2026-12-14T19:00:00Z", "2026-12-14T20:00:00Z", { yours: true, state: "active" });
  const refusal = (op: string) => (op === "cancel_booking" || op === "extend" ? { ok: false, code: "booking_refused", message: "No." } : undefined);
  const { d } = await withBookings([running], refusal);
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  d.escape();
  await until(() => lines(d, "book").some((l) => l.startsWith(">")));
  let reads = inputs(d, "own_bookings").length;
  d.key("irl.book.cancel", "c");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => inputs(d, "own_bookings").length > reads);
  expect(d.shown.toasts.at(-1)).toEqual({ message: "No.", variant: "error" });
  reads = inputs(d, "own_bookings").length;
  d.command("irl.extend");
  await until(() => d.shown.selects.length === 2);
  expect(d.shown.selects[1]!.title).toBe("Extend your booking until");
  d.pick(d.shown.selects[1]!.options[0]!.value);
  await until(() => inputs(d, "extend").length === 1);
  await until(() => inputs(d, "own_bookings").length > reads + 1);
  d.cleanup();
});
