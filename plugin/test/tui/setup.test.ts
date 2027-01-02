import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { BoxRenderable, TextRenderable } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { getOwner } from "solid-js";
import { noticeText, RECORDS_TITLE, UPDATE_DIALOG, updateToast } from "../../src/view/greeting";
import type { ClientState } from "../../src/core/store";
import { SETTINGS, type SettingKey } from "../../../service/src/settings";
import { settingsCatalog } from "../../../service/src/settings-info";
import { BOOKING_COPY } from "../../src/view/booking";
import { changedElsewhere, DISCARD_TEXT, dialogTextRows, PROFILE_CHANGED, PROFILE_EDITOR, SCROLL_HINT, tooLong } from "../../src/view/profile";
import type { AdminReport, Alert } from "@irl/shared";
import type { BookingInfo } from "../../src/core/replies";
import { labDay, labInstant } from "../../src/view/time";
import { REPORT_COPY, REPORT_LIMIT } from "../../src/view/reports";
import { widthOf } from "../../src/view/width";
import { terminal } from "../support/jsx";
import { at, booking, holder, MIN, NOW, state, status } from "../support/status-fixtures";
import { usage as usageFixture } from "../support/usage-fixture";

// OpenCode's runtime modules are not installed (PA-101): the TUI part's `define` calls return their argument.
mock.module("@opencode/plugin/tui", () => ({ Plugin: { define: (p: unknown) => p } }));
mock.module("@opencode/plugin/rpc", () => ({ Rpc: { define: (d: unknown) => d } }));

test("every key layer is created with no Solid owner, as OpenCode runs setup, so it falls back to the host's", async () => {
  const { default: plugin } = (await import("../../src/tui/index")) as unknown as { default: { setup(ctx: unknown): Promise<() => void> } };
  const owners: unknown[] = [];
  const keyListeners = new Set<unknown>();
  const ctx = {
    renderer: {
      width: 80,
      on() {},
      off() {},
      keyInput: { prependListener: (_e: string, fn: unknown) => void keyListeners.add(fn), off: (_e: string, fn: unknown) => void keyListeners.delete(fn) },
    },
    client: {
      rpc: () => ({
        snapshot: () => new Promise(() => {}),
        call: async () => ({ ok: true, output: {} }),
        events: { on: () => () => {} },
      }),
    },
    data: { location: { default: () => ({ directory: "/work/project" }) } },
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
async function drive(opts: { firstDevice?: boolean; answer?: (op: string, input: any) => unknown; snapshot?: Promise<ClientState>; gone?: boolean } = {}) {
  const { default: plugin } = (await import("../../src/tui/index")) as unknown as { default: { setup(ctx: unknown): Promise<() => void> } };
  const handlers = new Map<string, (e: { data: unknown; location?: { directory: string } }) => void>();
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
    /** The folder whose instance each call went to. */
    folders: [] as Array<string | undefined>,
  };
  const screens = new Map<string, (o: { data?: unknown }) => any>();
  const layers: Array<() => { mode?: string; enabled?: boolean | (() => boolean); commands?: Array<{ id?: string; bind?: string | false; run: () => unknown }> }> = [];
  const slots: Array<{ append?: string; render: () => any }> = [];
  let route: Record<string, unknown> = { type: "home" };
  let model: { providerID: string; modelID: string } | undefined;
  let close: (() => void) | undefined;
  let pick: ((value: unknown) => void) | undefined;
  let composer = "";
  let running = false;
  let time: { busy?: number; idle?: number } = {};
  /** What the `profile` operation answers: the last profile asked about, waiting, until the test changes it. */
  let profile: { accepted: unknown; current: unknown } = { accepted: null, current: null };
  /** The renderer's listeners of a new terminal size. */
  const resized = new Set<(width: number, height: number) => void>();
  const ctx = {
    renderer: {
      get width() {
        return terminal.width;
      },
      on: (_e: string, fn: (width: number, height: number) => void) => void resized.add(fn),
      off: (_e: string, fn: (width: number, height: number) => void) => void resized.delete(fn),
      keyInput: { prependListener() {}, off() {} },
      get currentFocusedEditor() {
        return { plainText: composer };
      },
    },
    data: { location: { default: () => ({ directory: "/work/project" }) }, session: { status: () => (running ? "running" : "idle"), get: () => ({ time }) } },
    client: {
      rpc: () => ({
        snapshot: async () => ({ ...(await (opts.snapshot ?? new Promise<ClientState>(() => {}))), instance: 1 }),
        call: async ({ op, input }: { op: string; input: any }, o?: { location?: { directory?: string } }) => {
          shown.calls.push(op);
          shown.folders.push(o?.location?.directory);
          shown.inputs.push({ op, input });
          const answer = opts.answer?.(op, input);
          if (answer !== undefined) return answer;
          if (op === "sign_in") return { ok: true, output: { display_name: "Person A", first_device: opts.firstDevice ?? true } };
          if (op === "notice") return { ok: true, output: { notice: "Recorded.", usage_rules: "Rules." } };
          if (op === "projects") return { ok: true, output: { projects: [{ id: 1, name: "Robot arm", active: true }] } };
          if (op === "profile") return { ok: true, output: profile };
          return { ok: true, output: {} };
        },
        events: { on: (name: string, fn: (e: { data: unknown; location?: { directory: string } }) => void) => (handlers.set(name, fn), () => {}) },
      }),
    },
    keymap: {
      layer: (factory: (typeof layers)[number]) => void layers.push(factory),
      // As the host's, "modal" while a dialog is on screen.
      mode: { current: () => (close === undefined ? "base" : "modal"), push: () => () => {} },
    },
    ui: {
      slot: (claim: (typeof slots)[number]) => (slots.push(claim), () => {}),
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
    // OpenCode has none while the session on screen has a folder that is gone.
    location: opts.gone ? undefined : { directory: "/work/project" },
  };
  const cleanup = await plugin.setup(ctx);
  return {
    shown,
    /** A state from the instance of `directory`, or an event that names none. A later `instance` was built later. */
    send: (s: ClientState, directory?: string, instance = 1) => handlers.get("state")!({ data: { ...s, instance }, ...(directory && { location: { directory } }) }),
    /** A toast from the server part, as for a booking an admin cancelled. */
    toast: (t: unknown) => handlers.get("toast")!({ data: t }),
    ask(kind: string, data: any) {
      if (kind === "profile") profile = { accepted: data.accepted === null ? null : { body: data.accepted }, current: data.profile };
      handlers.get("ask")!({ data: { kind, data } });
    },
    /** The profile is accepted or edited elsewhere. */
    setProfile: (p: typeof profile) => void (profile = p),
    /** OpenCode's own times of the session's last work and last rest. */
    times: (t: typeof time) => void (time = t),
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
    /** Shows a conversation whose agent works or is idle, with `text` in the composer. */
    session(agent: "running" | "idle", text = "") {
      route = { type: "session", sessionID: "ses_root" };
      running = agent === "running";
      composer = text;
    },
    /** Draws what the plugin appends to a slot of the host. */
    appended: (name: string) => slots.find((s) => s.append === name)!.render(),
    /** Chooses an option of the open select dialog, or answers the open prompt dialog. */
    pick: (value: unknown) => pick!(value),
    /** Draws a registered screen, as the host does for its route. */
    screen: (name: string) => screens.get(name)!({}),
    /** Gives the terminal another width, as OpenTUI's renderer reports it. */
    resize(width: number) {
      terminal.width = width;
      for (const fn of resized) fn(width, terminal.height);
    },
    /** Whether the plugin still listens for a new terminal size. */
    listensForSize: () => resized.size > 0,
    cleanup,
  };
}

test("PA-68: the status line keeps its height under a conversation longer than the screen", async () => {
  const d = await drive();
  d.send(state());
  const row = d.appended("app");
  d.cleanup();
  const line = row.props.children.props.children as string;
  expect(line).toStartWith("IRL · ");
  // A 78-column line fits on one row at 80 columns, and wraps onto a second in a narrower window.
  for (const [width, content, height] of [[80, line, 1], [60, "IRL ".repeat(19), 2]] as const) {
    const { renderer, renderOnce } = await createTestRenderer({ width, height: 24 });
    const { children: _, ...style } = row.props;
    const app = new BoxRenderable(renderer, { width, height: 24 });
    const session = new BoxRenderable(renderer, { flexGrow: 1 });
    session.add(new BoxRenderable(renderer, { height: 200, flexShrink: 0 }));
    const status = new BoxRenderable(renderer, style);
    status.add(new TextRenderable(renderer, { content }));
    app.add(session);
    app.add(status);
    renderer.root.add(app);
    await renderOnce();
    expect({ y: status.y, height: status.height }).toEqual({ y: 24 - height, height });
    renderer.destroy();
  }
});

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

/** The account that `drive` signs in. */
const SIGNED_IN = { userId: 2, displayName: "Person A", role: "staff" as const, limitedUntil: null };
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
  d.send(state({ account: SIGNED_IN, noticeDue: true }));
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
  const d = await drive({ answer: (op) => (op === "devices" ? { ok: true, output: { devices: [], require_code: { enabled: false, enforced_by_role: false } } } : undefined) });
  const device = { id: 2, name: "Second laptop", platform: "macOS", enrolled_at: "2026-12-14T19:00:00Z", last_used_at: "2026-12-14T19:00:00Z", limited_until: null };
  d.send(state({ deviceNotices: [device] }));
  expect(d.shown.dialogs).toBe(1);
  expect(d.shown.sizes.at(-1)).toBe("large");
  await d.key("irl.card.press", "return");
  await Bun.sleep(1);
  // Enter opens /devices, which reads the device list, and acknowledges nothing.
  expect(d.route()).toMatchObject({ name: "devices" });
  expect(d.shown.calls).toEqual(["devices"]);
  d.cleanup();
});

test("a sign-in that is not the account's first shows the notice under its own title", async () => {
  for (const noticeDue of [true, false]) {
    const d = await drive({ firstDevice: false });
    await signIn(d);
    d.send(state({ account: SIGNED_IN, noticeDue }));
    await Bun.sleep(10);
    expect(d.shown.calls).toEqual(noticeDue ? ["sign_in", "notice"] : ["sign_in"]);
    expect(titles(d)).toEqual(noticeDue ? [RECORDS_TITLE] : []);
    d.cleanup();
  }
});

test("another account after a first sign-in gets the notice under its own title", async () => {
  const d = await drive();
  await signIn(d);
  d.send(state({ account: OTHER, noticeDue: true }));
  await settle();
  expect(titles(d)).toEqual([RECORDS_TITLE]);
  d.cleanup();
});

test("a notice due again after OK is not shown again in the same run", async () => {
  const d = await drive();
  d.send(state({ noticeDue: true }));
  await settle();
  d.key("irl.choice.press", "return");
  d.send(state());
  await settle();
  d.send(state({ noticeDue: true }));
  await settle();
  expect(titles(d)).toEqual([RECORDS_TITLE]);
  expect(d.open()).toBe(false);
  d.cleanup();
});

/** A driven TUI part whose first read of the notice waits until `release`. */
async function withHeldNotice() {
  let release!: () => void;
  let held: Promise<void> | null = new Promise<void>((r) => (release = r));
  const d = await drive({
    answer: (op) => {
      if (op !== "notice" || held === null) return undefined;
      const wait = held;
      held = null;
      return wait.then(() => ({ ok: true, output: { notice: "Recorded.", usage_rules: "Rules." } }));
    },
  });
  d.send(state({ noticeDue: true }));
  expect(d.shown.calls).toEqual(["notice"]);
  return { d, release };
}

test("a card that opens while the notice is read stays, and the notice follows once it has closed", async () => {
  const { d, release } = await withHeldNotice();
  const card = state({ noticeDue: true, status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) });
  d.send(card);
  expect(d.shown.dialogs).toBe(1);
  release();
  await settle();
  d.send(card);
  await settle();
  expect(d.shown.dialogs).toBe(1);
  expect(titles(d)).not.toContain(RECORDS_TITLE);
  d.send(state({ noticeDue: true }));
  await settle();
  d.send(state({ noticeDue: true }));
  await settle();
  expect(d.shown.dialogs).toBe(2);
  expect(titles(d).at(-1)).toBe(RECORDS_TITLE);
  d.cleanup();
});

test("a sign-out while the notice is read shows nothing, and the next account confirms its own", async () => {
  const { d, release } = await withHeldNotice();
  d.send(signedOut());
  release();
  await settle();
  expect(d.shown.dialogs).toBe(0);
  d.send(state({ account: OTHER, noticeDue: true }));
  await settle();
  expect(titles(d)).toEqual([RECORDS_TITLE]);
  d.key("irl.choice.press", "return");
  expect(d.shown.inputs.filter((i) => i.op === "notice_seen")).toEqual([{ op: "notice_seen", input: { user_id: 99, notice: "Recorded." } }]);
  d.cleanup();
});

/** Signs in through the dialog of a signed-out client. */
async function signIn(d: Driven) {
  d.select({ providerID: "irl", modelID: "irl" });
  d.send(signedOut());
  const form = d.shown.renders[0]!().props.form;
  form.input(0, "0000000");
  await form.enter(0);
  await form.enter(1);
}

test("the notice shows once after a first sign-in, with the welcome title", async () => {
  const d = await drive();
  await signIn(d);
  const greeted = state({ account: SIGNED_IN, noticeDue: true, greeting: { text: "Hello, Person A", typing: true } });
  d.send(greeted);
  await settle();
  // The greeting is typed out first.
  expect(titles(d)).toEqual([]);
  await until(() => titles(d).length === 1);
  d.send(greeted);
  await settle();
  expect(d.shown.renders.at(-1)!().props.text().title).toBe("Welcome to IRL Agent");
  d.key("irl.choice.press", "return");
  expect(d.open()).toBe(false);
  d.send(greeted);
  await settle();
  d.send(state({ account: SIGNED_IN }));
  await settle();
  expect(titles(d)).toEqual(["Welcome to IRL Agent"]);
  expect(d.shown.inputs.filter((i) => i.op === "notice_seen")).toEqual([{ op: "notice_seen", input: { user_id: 2, notice: "Recorded." } }]);
  d.cleanup();
});

test("a person who saw the old text sees the new one under its own title, and not over a request or a typed prompt", async () => {
  const d = await drive();
  const due = (over: Partial<ClientState> = {}) => d.send(state({ noticeDue: true, ...over }));
  due({ hold: { mode: "waiting", count: 1 } });
  await settle();
  d.session("running");
  due();
  await settle();
  d.session("idle", "half a prompt");
  due();
  await settle();
  d.session("idle");
  // Nor while the service cannot be reached.
  due({ service: "unreachable" });
  await settle();
  expect(d.shown.calls).toEqual([]);
  due();
  await settle();
  expect(titles(d)).toEqual([RECORDS_TITLE]);
  // Escape confirms nothing, and the notice does not come back in this run.
  d.escape();
  due();
  await settle();
  expect(titles(d)).toEqual([RECORDS_TITLE]);
  expect(d.shown.calls).toEqual(["notice"]);
  d.cleanup();
});

test("a prompt typed while the notice is read keeps it waiting, and it then shows once", async () => {
  let release!: () => void;
  let held: Promise<void> | null = new Promise<void>((r) => (release = r));
  const d = await drive({ answer: (op) => (op === "notice" && held ? held.then(() => ({ ok: true, output: { notice: "Recorded.", usage_rules: "Rules." } })) : undefined) });
  d.send(state({ noticeDue: true }));
  d.session("idle", "half a prompt");
  release();
  held = null;
  await settle();
  expect(titles(d)).toEqual([]);
  d.session("idle");
  for (let i = 0; i < 3; i++) (d.send(state({ noticeDue: true })), await settle());
  d.escape();
  for (let i = 0; i < 3; i++) (d.send(state({ noticeDue: true })), await settle());
  expect(titles(d)).toEqual([RECORDS_TITLE]);
  d.cleanup();
});

test("a card that opens over the notice brings it back once the card has closed", async () => {
  const d = await drive();
  d.send(state({ noticeDue: true }));
  await settle();
  d.send(state({ noticeDue: true, status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }));
  await settle();
  expect(d.shown.calls).not.toContain("notice_seen");
  d.send(state({ noticeDue: true }));
  await settle();
  d.send(state({ noticeDue: true }));
  await settle();
  expect(d.shown.renders.at(-1)!().props.text().title).toBe(RECORDS_TITLE);
  expect(d.open()).toBe(true);
  d.cleanup();
});

test("the notice closes when the account changes or another window confirmed it, and the next account gets its own", async () => {
  const d = await drive();
  d.send(state({ noticeDue: true }));
  await settle();
  expect(d.open()).toBe(true);
  // As a new key does: no account until the service names it.
  d.send(state({ service: "connecting", account: null, status: null }));
  expect(d.open()).toBe(false);
  d.send(state({ account: OTHER, noticeDue: true }));
  await settle();
  expect(d.open()).toBe(true);
  expect(titles(d)).toEqual([RECORDS_TITLE, RECORDS_TITLE]);
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  expect(d.shown.calls).toEqual(["notice", "notice"]);
  d.cleanup();
});

test("a notice confirmed in another window since it became due, or one that cannot be read, is not shown", async () => {
  for (const answer of [{ ok: true, output: { notice: "Recorded.", usage_rules: "Rules.", due: false } }, { ok: false, code: "network", message: "No answer." }]) {
    const d = await drive({ answer: (op) => (op === "notice" ? answer : undefined) });
    d.send(state({ noticeDue: true }));
    await settle();
    expect(d.shown.inputs).toEqual([{ op: "notice", input: { asking: true } }]);
    expect(d.shown.dialogs).toBe(0);
    // It holds no other question back.
    d.ask("project", { directory: "/work/project" });
    await settle();
    expect(d.shown.selects).toHaveLength(1);
    d.cleanup();
  }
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
  expect(commands.commands!.map((c) => c.id)).toEqual(["irl.profile", "irl.memory", "irl.book", "irl.browser", "irl.calendar", "irl.queue", "irl.release", "irl.extend", "irl.records", "irl.devices", "irl.notice", "irl.report", "irl.admin", "irl.project"]);
  d.cleanup();
});

const PROFILE = { body: "New.", digest: "d", updated_at: "2026-12-14T19:00:00.000Z", updated_by: "admin", updated_by_device: null };

test("the profile question and the project picker wait for each other, in either order", async () => {
  const d = await drive();
  d.ask("profile", { accepted: null, profile: PROFILE });
  d.ask("project", { directory: "/work/project" });
  await settle();
  expect(d.shown.dialogs).toBe(1);
  expect(d.shown.selects).toEqual([]);
  // "Not now" by Escape: the picker opens next.
  d.escape();
  await Bun.sleep(5);
  expect(d.shown.selects.map((s) => s.title)).toEqual(["Which IRL project is this folder for?"]);

  d.ask("profile", { accepted: null, profile: { ...PROFILE, digest: "d2" } });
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
/** Every line a screen draws, from its top to its keys. */
function drawnLines(node: any): string[] {
  if (Array.isArray(node)) return node.flatMap(drawnLines);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  if (Array.isArray(node.props.each)) return node.props.each;
  // A screen with a text editor draws its text while nothing is edited.
  return drawnLines(typeof node.props.children === "function" ? node.props.fallback : node.props.children);
}
type Driven = Awaited<ReturnType<typeof drive>>;
const REVIEW = "Your profile has changed";
/** The words of the button that Enter presses in the question on screen. */
const chosen = (d: Driven): string => {
  const { text, selected } = d.shown.renders.at(-1)!().props;
  return text().buttons[selected()];
};
/** The titles of the choice dialogs shown so far. */
const titles = (d: Driven) => d.shown.renders.map((r) => r().props.text?.()?.title).filter((t) => t !== undefined);
/** The lines of `/profile`, or null while the editor is drawn. */
function screenLines(d: Driven): string[] | null {
  const view = d.screen("profile");
  if (view.props.when) return null;
  return drawnLines(view.props.fallback);
}
/** Draws the editor and gives it a text area holding its initial text, as the host does. */
function editor(d: Driven, name = "profile") {
  const view = d.screen(name);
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
  // Another person signs in, and the card closes: the question waiting for the first person is dropped, and it does not
  // mark the other person's profile as asked about.
  d.send(state({ account: OTHER }));
  await settle();
  d.send(state({ account: OTHER }));
  await settle();
  expect(titles(d)).not.toContain(REVIEW);
  expect(d.shown.calls).not.toContain("profile");

  d.ask("profile", { accepted: null, profile: PROFILE });
  await settle();
  expect(titles(d).at(-1)).toBe(REVIEW);
  expect(d.open()).toBe(true);
  d.send(state());
  expect(d.open()).toBe(false);
  // That close was no answer: the question comes again once that person is back.
  await settle();
  d.send(state({ account: OTHER }));
  d.ask("profile", { accepted: null, profile: PROFILE });
  await settle();
  expect(titles(d).filter((t) => t === REVIEW)).toHaveLength(2);
  d.cleanup();
});

test("/profile and its question say that their times are in UTC while there is no status", async () => {
  const { d } = await withProfile({ accepted: ACCEPTED, current: NEWER });
  d.send(state({ service: "unreachable", status: null }));
  d.command("irl.profile");
  await settle();
  expect(screenLines(d)!.join(" ")).toContain("M UTC.");
  d.key("irl.profile.accept", "a");
  expect(d.shown.renders.at(-1)!().props.text().lines.join(" ")).toContain("M UTC.");
  d.send(state());
  expect(screenLines(d)!.join(" ")).not.toContain("UTC");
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
    await settle();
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
  d.send(state({ noticeDue: true }));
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

test("the project question waits while a request waits, the agent works or the composer holds text, and the palette's opens at once", async () => {
  const d = await drive();
  const open = () => d.shown.selects.length;
  d.session("running");
  d.send(state());
  d.ask("project", { directory: "/work/other" });
  await until(() => d.shown.calls.includes("projects"));
  await Bun.sleep(0);
  d.send(state({ hold: { mode: "waiting", count: 1 } }));
  expect(open()).toBe(0);
  // Another conversation is on screen while the request still waits.
  d.session("idle");
  d.send(state({ hold: { mode: "waiting", count: 1 } }));
  expect(open()).toBe(0);
  d.session("running");
  d.send(state());
  expect(open()).toBe(0);
  d.session("idle", "the next message");
  d.send(state());
  expect(open()).toBe(0);
  d.session("idle");
  d.send(state());
  expect(open()).toBe(1);
  d.escape();

  // The person's own command does not wait, and the folder is then not asked about a second time.
  d.session("running", "the next message");
  d.ask("project", { directory: "/work/project" });
  d.command("irl.project");
  await until(() => open() === 2);
  d.pick(1);
  await until(() => d.shown.calls.includes("set_project"));
  d.session("idle");
  await Bun.sleep(5);
  d.send(state());
  expect(open()).toBe(2);
  d.cleanup();
});

test("the profile question waits while a request waits, the agent works or the composer holds text", async () => {
  const d = await drive();
  let change = 0;
  const ask = () => d.ask("profile", { accepted: null, profile: { ...PROFILE, digest: `d${change++}` } });
  for (const busy of [() => d.send(state({ hold: { mode: "waiting", count: 1 } })), () => (d.session("running"), d.send(state())), () => (d.session("idle", "the next message"), d.send(state()))]) {
    d.session("idle");
    const before = titles(d).length;
    busy();
    ask();
    await settle();
    expect(titles(d)).toHaveLength(before);
    d.session("idle");
    d.send(state());
    await settle();
    expect(titles(d)).toHaveLength(before + 1);
    d.escape();
    await settle();
  }
  d.cleanup();
});

test("a question waits while the session's times say it works, before its status does", async () => {
  const d = await drive();
  d.send(state());
  d.session("idle");
  d.times({ busy: 2, idle: 1 });
  d.ask("profile", { accepted: null, profile: PROFILE });
  d.ask("project", { directory: "/work/project" });
  await settle();
  d.send(state());
  await settle();
  expect(d.open()).toBe(false);
  d.times({ busy: 2, idle: 3 });
  d.send(state());
  await settle();
  expect(titles(d)).toEqual([REVIEW]);
  d.cleanup();
});

/** The added lines of the review on screen. */
const added = (d: Driven) => {
  const t = d.shown.renders.at(-1)!().props.text();
  return [...t.lines, ...(t.scroll?.lines ?? [])].filter((l: string) => l.startsWith("+ "));
};

test("a waiting profile question is dropped once no newer profile waits: an edit while the request is held, in a second window, or an accept elsewhere", async () => {
  const d = await drive();
  d.send(state({ hold: { mode: "waiting", count: 1 } }));
  d.ask("profile", { accepted: "Old.", profile: PROFILE });
  d.ask("project", { directory: "/work/project" });
  d.setProfile({ accepted: { body: "Edited." }, current: { ...PROFILE, body: "Edited.", digest: "e" } });
  await settle();
  d.send(state());
  await settle();
  expect(titles(d)).not.toContain(REVIEW);
  // The question behind it still opens.
  expect(d.shown.selects).toHaveLength(1);
  d.cleanup();
});

test("two changes that both wait open one dialog, with the newest text", async () => {
  const d = await drive();
  d.session("idle", "the next message");
  d.send(state());
  d.ask("profile", { accepted: null, profile: PROFILE });
  d.ask("profile", { accepted: null, profile: { ...PROFILE, body: "Newest.", digest: "d2" } });
  d.session("idle");
  for (let i = 0; i < 3; i++) {
    d.send(state());
    await settle();
    d.escape();
    await settle();
    if (i === 0) expect(added(d)).toEqual(["+ Newest."]);
  }
  expect(titles(d)).toEqual([REVIEW]);
  d.cleanup();
});

test("PA-402: a profile change put off in one folder is not asked about again by another folder's instance", async () => {
  const d = await drive();
  d.send(state());
  const ask = async (profile: typeof PROFILE) => {
    d.ask("profile", { accepted: null, profile });
    await settle();
    const opened = d.open();
    d.escape();
    await settle();
    return opened;
  };
  expect(await ask(PROFILE)).toBe(true);
  expect(await ask(PROFILE)).toBe(false);
  expect(await ask({ ...PROFILE, digest: "d2" })).toBe(true);
  // A card that closes the question answers nothing, so the other folder's question about the same change still opens.
  d.ask("profile", { accepted: null, profile: { ...PROFILE, digest: "d3" } });
  await settle();
  d.send(state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }));
  await settle();
  const before = titles(d).filter((t) => t === REVIEW).length;
  d.ask("profile", { accepted: null, profile: { ...PROFILE, digest: "d3" } });
  d.send(state());
  await settle();
  expect(titles(d).filter((t) => t === REVIEW)).toHaveLength(before + 1);
  // One answer is enough for both.
  d.escape();
  await settle();
  d.send(state());
  await settle();
  expect(titles(d).filter((t) => t === REVIEW)).toHaveLength(before + 1);
  d.cleanup();
});

test("a profile that cannot be read holds no question back, and is asked about after the person's next message", async () => {
  const d = await drive();
  d.session("running");
  d.send(state());
  d.ask("profile", { accepted: null, profile: PROFILE });
  d.setProfile({ accepted: null, current: null });
  d.ask("project", { directory: "/work/project" });
  await settle();
  d.session("idle");
  d.send(state());
  await settle();
  expect(d.shown.selects).toHaveLength(1);
  d.escape();
  await settle();
  d.setProfile({ accepted: null, current: PROFILE });
  d.send(state());
  await settle();
  expect(d.shown.calls.filter((c) => c === "profile")).toHaveLength(1);
  d.session("running");
  d.send(state());
  d.session("idle");
  d.send(state());
  await settle();
  expect(titles(d)).toEqual([REVIEW]);
  d.cleanup();
});

test("the profile question does not open over a card or a message that came while it read the profile", async () => {
  const card = state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) });
  for (const come of [(d: Driven) => d.send(card), (d: Driven) => d.session("idle", "the next message"), (d: Driven) => d.cleanup()]) {
    let answer = () => {};
    const output = { accepted: null, current: PROFILE };
    const d = await drive({ answer: (op) => (op === "profile" ? new Promise((r) => (answer = () => r({ ok: true, output }))) : undefined) });
    d.send(state());
    d.ask("profile", { accepted: null, profile: PROFILE });
    come(d);
    const before = d.open();
    answer();
    await settle();
    expect(titles(d)).not.toContain(REVIEW);
    expect(d.open()).toBe(before);
    if (d.shown.cleared > 0) continue;
    // Once the card is closed or the composer is empty, the question opens.
    d.session("idle");
    d.escape();
    d.send(state());
    answer();
    await settle();
    expect(titles(d).filter((t) => t === REVIEW)).toHaveLength(1);
    expect(d.shown.inputs.filter((i) => i.op === "profile").map((i) => i.input)).toEqual([{ asking: true }, { asking: true }]);
    d.cleanup();
  }
});

test("a card that opens over the profile or the project question brings it back once closed, and Escape does not", async () => {
  const d = await drive();
  const CARD = state({ status: status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) });
  const opened = { profile: () => titles(d).filter((t) => t === REVIEW).length, project: () => d.shown.selects.length };
  d.send(state());
  for (const [kind, data] of [["profile", { accepted: null, profile: PROFILE }], ["project", { directory: "/work/project" }]] as const) {
    d.ask(kind, data);
    await settle();
    expect(opened[kind]()).toBe(1);
    d.send(CARD);
    await settle();
    expect(opened[kind]()).toBe(1);
    // The card closes: the question is back, until the person closes it.
    d.send(state());
    await settle();
    expect(opened[kind]()).toBe(2);
    expect(d.open()).toBe(true);
    d.escape();
    await settle();
    d.send(state());
    expect(opened[kind]()).toBe(2);
    expect(d.open()).toBe(false);
  }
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
  await settle();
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
const memoryLines = (d: Driven): string[] => drawnLines(d.screen("memory"));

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
  expect(memoryLines(d).at(-1)).toBe("f forget everything   o turn memory on   r refresh");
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
const RULES = { step_minutes: 15, lead_minutes: 30, horizon_days: 7, daily_cap_minutes: 300, quiet_release_minutes: 30, still_there_lead_minutes: 5, no_show_minutes: 7 };
afterEach(() => void setSystemTime());
/** A second passes for the text editor, which ignores a save right after a refusal. */
let passed = 0;
const elapsed = performance.now.bind(performance);
spyOn(performance, "now").mockImplementation(() => elapsed() + passed);
const readRefusal = () => void (passed += 1000);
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
const lines = (d: Driven, name: string): string[] => drawnLines(d.screen(name));
/** Whether a screen shows what it read, or why it could not. */
const loaded = (d: Driven, name: string) => lines(d, name)[0] !== "Loading…";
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
  expect(d.shown.renders.at(-1)!().props.text().lines.join(" ")).toContain(
    "for Robot arm? This uses 30 minutes of your 5 hours left that day. When it starts, send a prompt or press I'm here within 7 minutes, or you lose it.",
  );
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
  expect(chosen(d)).toBe("Keep it");
  d.key("irl.choice.press", "return");
  await Promise.resolve();
  d.key("irl.book.cancel", "c");
  d.key("irl.choice.left", "left");
  expect(chosen(d)).toBe("Cancel the booking");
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
  await until(() => loaded(d, "calendar"));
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
  // With no status nobody knows, so it does not say that the turn is over.
  d.send(state({ service: "unreachable", status: null }));
  d.command("irl.release");
  expect(d.shown.toasts.at(-1)).toEqual({
    message: "The lab service cannot be reached, or you are not signed in. Your turn, if you have one, has not been released.",
    variant: "error",
  });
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
  await until(() => d.shown.toasts.length === 3);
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
  await until(() => loaded(d, "book"));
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

test("/extend names the person who has the time after the booking", async () => {
  const mine = booking(5, "Person B", new Date(NOW - 45 * MIN).toISOString(), new Date(NOW + 15 * MIN).toISOString(), { yours: true, state: "active" });
  const { d, data } = await withBookings([mine]);
  data.cal.bookings = [mine, booking(6, "Person A", mine.end_at, new Date(NOW + 75 * MIN).toISOString())];
  d.command("irl.extend");
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: "Your booking cannot be extended: Person A has booked the time after it.", variant: "info" });
  d.cleanup();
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

test("/calendar in a 50-column terminal draws no line wider than the screen's 46 columns of text", async () => {
  const { d } = await withBookings([ownToday()]);
  terminal.width = 50;
  try {
    d.command("irl.calendar");
    await until(() => loaded(d, "calendar"));
    for (const l of lines(d, "calendar")) expect(widthOf(l)).toBeLessThanOrEqual(46);
  } finally {
    terminal.width = 80;
    d.cleanup();
  }
});

test("F-1: in a 50-column terminal, /book and its question fit the screen's 45 and the dialog's 44 columns, and closing the plugin stops following the size", async () => {
  const { d } = await withBookings([{ ...ownToday(), project: { id: 1, name: "P".repeat(80) } }]);
  try {
    d.resize(50);
    d.command("irl.book");
    await until(() => d.shown.selects.length === 1);
    d.escape();
    await until(() => lines(d, "book").some((l) => l.startsWith(">")));
    for (const l of lines(d, "book")) expect(widthOf(l)).toBeLessThanOrEqual(45);
    expect(lines(d, "book").find((l) => l.startsWith(">"))).toEndWith("P…");
    d.key("irl.book.cancel", "c");
    expect(titles(d).at(-1)).toBe("Cancel this booking?");
    const question: string[] = d.shown.renders.at(-1)!().props.text().lines;
    for (const l of question) expect(widthOf(l)).toBeLessThanOrEqual(44);
    d.escape();
  } finally {
    d.resize(80);
    d.cleanup();
  }
  expect(d.listensForSize()).toBe(false);
});

test("O-5: an open /book list is read again when the lab's status changes, and not when only its clock moves", async () => {
  const { d } = await withBookings([ownToday()]);
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  d.escape();
  await until(() => lines(d, "book").some((l) => l.startsWith(">")));
  const reads = inputs(d, "own_bookings").length;
  d.send(state({ status: status({ now: at(MIN) }) }));
  await Bun.sleep(5);
  expect(inputs(d, "own_bookings").length).toBe(reads);
  // An admin cancelled the next booking: the status names none.
  const day = labDay(NOW, LAB);
  const next = { id: 6, owner: { display_name: "Person B" }, yours: true, start_at: new Date(labInstant(day, 22 * 60, LAB)).toISOString(), end_at: new Date(labInstant(day, 23 * 60, LAB)).toISOString() };
  d.send(state({ status: status({ next_booking: next }) }));
  await until(() => inputs(d, "own_bookings").length === reads + 1);
  d.send(state({ status: status({ next_booking: null }) }));
  await until(() => inputs(d, "own_bookings").length === reads + 2);
  d.cleanup();
});

test("O-5: an open /book list is read again when an admin cancels a booking that the status does not name", async () => {
  const { d } = await withBookings([ownToday()]);
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  d.escape();
  await until(() => lines(d, "book").some((l) => l.startsWith(">")));
  const reads = inputs(d, "own_bookings").length;
  d.toast({ message: "An admin cancelled your booking on Mon 14, 11:00 PM.", variant: "warning" });
  await until(() => inputs(d, "own_bookings").length === reads + 1);
  expect(d.shown.toasts.at(-1)).toMatchObject({ variant: "warning" });
  d.cleanup();
});

test("F-1: a resize while /book is open draws its lines again at the new width", async () => {
  const { d } = await withBookings([{ ...ownToday(), project: { id: 1, name: "P".repeat(80) } }]);
  try {
    d.command("irl.book");
    await until(() => d.shown.selects.length === 1);
    d.escape();
    await until(() => lines(d, "book").some((l) => l.startsWith(">")));
    const row = () => lines(d, "book").find((l) => l.startsWith(">"))!;
    expect(widthOf(row())).toBe(75);
    d.resize(50);
    expect(widthOf(row())).toBe(45);
    d.resize(80);
    expect(widthOf(row())).toBe(75);
  } finally {
    d.resize(80);
    d.cleanup();
  }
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
  await settle();
  let release!: () => void;
  hold.calendar = new Promise((r) => (release = r));
  d.key("irl.book.new", "b");
  d.send(state({ account: OTHER }));
  release();
  await until(() => inputs(d, "own_bookings").length === 3);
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

/** A driven TUI part signed in as Person B (account 2) at the fixed time, whose records operations answer from `data`. */
async function withRecords(role: "staff" | "admin" = "staff", answer: (op: string, input: any) => unknown = () => undefined) {
  setSystemTime(new Date(NOW));
  const data = {
    devices: {
      devices: [
        { id: 1, name: "Test laptop", platform: "macOS", enrolled_at: at(-60 * MIN), last_used_at: at(0), limited_until: null, current: true },
        { id: 2, name: "Second laptop", platform: "Linux", enrolled_at: at(-60 * MIN), last_used_at: at(0), limited_until: null, current: false },
      ],
      require_code: { enabled: false, enforced_by_role: false },
    },
    projects: [{ id: 1, name: "Robot arm", active: true }],
  };
  const d = await drive({
    answer: (op, input) => {
      const first = answer(op, input);
      if (first !== undefined) return first;
      if (op === "usage") return { ok: true, output: usageFixture() };
      if (op === "save_usage") return { ok: true, output: { path: `${input.folder}/irl-usage-2026-12-14.json` } };
      if (op === "devices") return { ok: true, output: data.devices };
      if (op === "issue_code") return { ok: true, output: { code: "123456", expires_at: at(10 * MIN) } };
      if (op === "admin_projects") return { ok: true, output: { projects: data.projects } };
      return undefined;
    },
  });
  d.send(state({ account: { userId: 2, displayName: "Person B", role, limitedUntil: null } }));
  return { d, data };
}

test("/records: s asks for the folder, the TUI's by default, then asks to save to the file, and saves for the account shown", async () => {
  const { d } = await withRecords();
  d.command("irl.records");
  await until(() => loaded(d, "records"));
  expect(lines(d, "records")).toContain("  A keyed hash of your student ID is stored. No one can see it.");
  d.key("irl.records.save", "s");
  await until(() => d.shown.prompts.length === 1);
  expect(d.shown.prompts[0]).toMatchObject({ title: "Save your records in which folder?", value: "/work/project" });
  d.pick("/work/records/");
  await until(() => titles(d).length === 1);
  expect(d.shown.renders.at(-1)!().props.text()).toEqual({
    title: "Save your records",
    lines: ["Save your records to", "/work/records/irl-usage-2026-12-14.json?"],
    buttons: ["Save", "Not now"],
  });
  expect(d.shown.calls).not.toContain("save_usage");
  d.key("irl.choice.press", "return");
  await until(() => d.shown.calls.includes("save_usage"));
  expect(inputs(d, "save_usage")).toEqual([{ user_id: 2, folder: "/work/records/" }]);
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: "Your records are saved to /work/records//irl-usage-2026-12-14.json.", variant: "success" });
  // Not now saves nothing.
  d.key("irl.records.save", "s");
  await until(() => d.shown.prompts.length === 2);
  d.pick("/work/records");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.right", "right");
  d.key("irl.choice.press", "return");
  await settle();
  expect(inputs(d, "save_usage").length).toBe(1);
  d.cleanup();
});

test("/devices: d asks with Keep it selected and removes for the account shown, c turns the code on, g shows the code once", async () => {
  const { d } = await withRecords();
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  expect(lines(d, "devices")[4]).toBe("> Test laptop · macOS · this device");
  d.key("irl.devices.down", "down");
  expect(lines(d, "devices")[6]).toBe("> Second laptop · Linux");
  d.key("irl.devices.remove", "d");
  await until(() => titles(d).length === 1);
  expect(titles(d)).toEqual(["Remove this device?"]);
  expect(chosen(d)).toBe("Keep it");
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.calls).not.toContain("remove_device");
  d.key("irl.devices.remove", "d");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.left", "left");
  expect(chosen(d)).toBe("Remove");
  d.key("irl.choice.press", "return");
  await until(() => d.shown.calls.includes("remove_device"));
  expect(inputs(d, "remove_device")).toEqual([{ user_id: 2, id: 2 }]);
  // The list is read again after each change.
  await until(() => d.shown.calls.filter((c) => c === "devices").length === 2);
  d.key("irl.devices.code", "c");
  await until(() => d.shown.calls.filter((c) => c === "devices").length === 3);
  expect(inputs(d, "set_require_code")).toEqual([{ user_id: 2, enabled: true }]);
  d.key("irl.devices.generate", "g");
  await until(() => d.shown.alerts.length === 1);
  expect(d.shown.alerts[0]).toEqual({ title: "One-time code", message: "Code 123456, valid until 1:55 PM. Enter it on the new laptop." });
  // No code is asked for while a dialog is on screen.
  d.key("irl.devices.generate", "g");
  await settle();
  expect(inputs(d, "issue_code")).toEqual([{ user_id: 2 }]);
  d.cleanup();
});

const BROWSERS = { url: "https://book.example.org", signed_in: 0 };
const browserAnswers = (page: { url: string | null; signed_in: number }) => (op: string) => {
  if (op === "browsers") return { ok: true, output: page };
  if (op === "browser_code") return { ok: true, output: { code: "ABCD-1234", expires_at: at(10 * MIN) } };
  if (op === "sign_out_browsers") return { ok: true, output: { signed_out: page.signed_in } };
  return undefined;
};

test("/browser shows the page's address with a code, once", async () => {
  const { d } = await withRecords("staff", browserAnswers(BROWSERS));
  d.command("irl.browser");
  await until(() => d.shown.alerts.length === 1);
  expect(d.shown.alerts[0]).toEqual({
    title: "Book in a browser",
    message: "Open https://book.example.org on your phone or a computer and sign in with your student ID or the code ABCD-1234. The code works once, until 1:55 PM.",
  });
  expect(inputs(d, "browser_code")).toEqual([{ user_id: 2 }]);
  d.cleanup();
});

test("/browser asks first when browsers are signed in, and can sign them out", async () => {
  const { d } = await withRecords("staff", browserAnswers({ ...BROWSERS, signed_in: 2 }));
  d.command("irl.browser");
  await until(() => titles(d).length === 1);
  expect(d.shown.renders.at(-1)!().props.text()).toMatchObject({ title: "Book in a browser", buttons: ["Sign in another", "Sign them out"] });
  expect(chosen(d)).toBe("Sign in another");
  d.key("irl.choice.right", "right");
  d.key("irl.choice.press", "return");
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: "2 browsers signed out.", variant: "success" });
  expect(inputs(d, "sign_out_browsers")).toEqual([{ user_id: 2 }]);
  expect(d.shown.calls).not.toContain("browser_code");
  // The first button makes a code for one more.
  d.command("irl.browser");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.press", "return");
  await until(() => d.shown.alerts.length === 1);
  expect((d.shown.alerts[0] as { message: string }).message).toContain("ABCD-1234");
  d.cleanup();
});

test("/browser says so when the page is not set up, and shows a refusal in the service's words", async () => {
  const none = await withRecords("staff", browserAnswers({ url: null, signed_in: 0 }));
  none.d.command("irl.browser");
  await until(() => none.d.shown.toasts.length === 1);
  expect(none.d.shown.toasts[0]).toEqual({ message: "The booking page is not set up yet. Use /book here.", variant: "error" });
  expect(none.d.shown.calls).not.toContain("browser_code");
  none.d.cleanup();
  const limited = { ok: false, code: "restricted_device", message: "This device has limited rights for its first 24 hours." };
  const { d } = await withRecords("staff", (op) => (op === "browser_code" ? limited : browserAnswers(BROWSERS)(op)));
  d.command("irl.browser");
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: limited.message, variant: "error" });
  expect(d.shown.alerts).toEqual([]);
  d.cleanup();
});

test("/devices: a refusal is shown in the service's words and the list read again, and another account closes the question and reads again", async () => {
  const { d } = await withRecords("staff", (op) => (op === "set_require_code" ? { ok: false, code: "restricted_device", message: "This device has limited rights for its first 24 hours." } : undefined));
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.code", "c");
  await until(() => d.shown.calls.filter((c) => c === "devices").length === 2);
  expect(d.shown.toasts).toEqual([{ message: "This device has limited rights for its first 24 hours.", variant: "error" }]);
  d.key("irl.devices.remove", "d");
  await until(() => d.open());
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  await until(() => d.shown.calls.filter((c) => c === "devices").length === 3);
  expect(d.shown.calls).not.toContain("remove_device");
  d.cleanup();
});

test("/notice shows the notice and the usage rules, and /admin for a staff account explains and calls nothing", async () => {
  const { d } = await withRecords();
  d.command("irl.notice");
  await until(() => loaded(d, "notice"));
  expect(lines(d, "notice")).toEqual(["The notice and the usage rules", "", "Recorded.", "", "Rules.", "", "Memory notes stay on this laptop. See /memory.", "", "r: refresh · Escape: back"]);
  d.command("irl.admin");
  expect(lines(d, "admin")[0]).toBe("Only admins can open the admin screens.");
  expect(d.key("irl.admin.open", "return")).toBe(false);
  // Signed out, the menu says so, and Enter opens nothing either.
  d.send(state({ account: null, service: "signed_out", status: null }));
  expect(lines(d, "admin")[0]).toBe("Sign in to IRL Agent to open the admin screens.");
  expect(d.key("irl.admin.open", "return")).toBe(false);
  await settle();
  expect(d.shown.calls.filter((c) => c.startsWith("admin_"))).toEqual([]);
  d.cleanup();
});

test("/admin for an admin opens Projects, where a adds, n renames and x archives for the account shown", async () => {
  const { d } = await withRecords("admin");
  d.command("irl.admin");
  expect(lines(d, "admin")).toContain("  4  Projects");
  d.key("irl.admin.open", "4");
  await until(() => loaded(d, "admin_projects"));
  expect(lines(d, "admin_projects")[2]).toBe("> Robot arm · active");
  d.key("irl.admin_projects.add", "a");
  await until(() => d.shown.prompts.length === 1);
  d.pick("  Drone  ");
  await until(() => d.shown.calls.includes("admin_create_project"));
  expect(inputs(d, "admin_create_project")).toEqual([{ user_id: 2, name: "Drone" }]);
  d.key("irl.admin_projects.rename", "n");
  await until(() => d.shown.prompts.length === 2);
  expect(d.shown.prompts[1]).toMatchObject({ title: "Rename the project", value: "Robot arm" });
  d.pick("W".repeat(61));
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: "A project name holds at most 60 characters.", variant: "error" });
  d.key("irl.admin_projects.rename", "n");
  await until(() => d.shown.prompts.length === 3);
  d.pick("Robot arm 2");
  await until(() => inputs(d, "admin_update_project").length === 1);
  d.key("irl.admin_projects.archive", "x");
  await until(() => inputs(d, "admin_update_project").length === 2);
  expect(inputs(d, "admin_update_project")).toEqual([
    { user_id: 2, id: 1, name: "Robot arm 2" },
    { user_id: 2, id: 1, active: false },
  ]);
  // Escape goes back to the menu.
  d.key("irl.admin_projects.back", "escape");
  expect(d.route()).toMatchObject({ name: "admin" });
  d.cleanup();
});

const ADMIN_B = { userId: 2, displayName: "Person B", role: "admin" as const, limitedUntil: null };
const OTHER_ADMIN = { ...OTHER, role: "admin" as const };
const CARD = () => status({ cards: [{ type: "still_there", release_at: at(5 * MIN) }] });
const count = (d: Driven, op: string) => d.shown.calls.filter((c) => c === op).length;

test("PA-117: a records screen drops a reply that arrives after another account signed in", async () => {
  let release!: () => void;
  const late = new Promise<void>((r) => (release = r));
  let reads = 0;
  const own = (name: string) => ({ ok: true, output: { devices: [{ id: 1, name, platform: "macOS", enrolled_at: at(0), last_used_at: at(0), limited_until: null, current: true }], require_code: { enabled: false, enforced_by_role: false } } });
  const { d } = await withRecords("staff", (op) => (op === "devices" ? (++reads === 1 ? late.then(() => own("Person B's laptop")) : own("Person C's laptop")) : undefined));
  d.command("irl.devices");
  d.send(state({ account: OTHER }));
  await until(() => loaded(d, "devices"));
  release();
  await settle();
  expect(lines(d, "devices")[4]).toBe("> Person C's laptop · macOS · this device");
  d.cleanup();
});

test("records dialogs: an account change closes the save prompt and the code alert, and a code read for the old account is not shown", async () => {
  let release!: () => void;
  const { d } = await withRecords("staff", (op) => (op === "issue_code" ? new Promise((r) => (release = () => r({ ok: true, output: { code: "654321", expires_at: at(10 * MIN) } }))) : undefined));
  d.command("irl.records");
  await until(() => loaded(d, "records"));
  d.key("irl.records.save", "s");
  await until(() => d.open());
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  d.send(state());
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.generate", "g");
  await until(() => release !== undefined);
  d.send(state({ account: OTHER }));
  release();
  await settle();
  expect(d.shown.alerts).toEqual([]);
  // The alert itself closes when the account changes.
  d.send(state());
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.generate", "g");
  release();
  await until(() => d.shown.alerts.length === 1);
  expect(d.open()).toBe(true);
  d.send(state({ account: OTHER }));
  expect(d.open()).toBe(false);
  d.cleanup();
});

test("records dialogs: an answer given just before another account signs in changes nothing", async () => {
  const { d } = await withRecords("admin");
  d.send(state({ account: ADMIN_B }));
  // The save prompt answered, then the account changes: no question follows.
  d.command("irl.records");
  await until(() => loaded(d, "records"));
  d.key("irl.records.save", "s");
  await until(() => d.shown.prompts.length === 1);
  d.pick("/work/records");
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(titles(d)).toEqual([]);
  // The save question answered, then the account changes: nothing is saved.
  d.send(state({ account: ADMIN_B }));
  await until(() => loaded(d, "records"));
  d.key("irl.records.save", "s");
  await until(() => d.shown.prompts.length === 2);
  d.pick("/work/records");
  await until(() => titles(d).length === 1);
  d.key("irl.choice.press", "return");
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(d.shown.calls).not.toContain("save_usage");
  // Remove pressed, then the account changes: nothing is removed.
  d.send(state({ account: ADMIN_B }));
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.remove", "d");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(d.shown.calls).not.toContain("remove_device");
  // A project name given, then the account changes: nothing is added.
  d.send(state({ account: ADMIN_B }));
  d.command("irl.admin");
  d.key("irl.admin.open", "4");
  await until(() => loaded(d, "admin_projects"));
  d.key("irl.admin_projects.add", "a");
  await until(() => d.shown.prompts.length === 3);
  d.pick("Drone");
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(d.shown.calls).not.toContain("admin_create_project");
  d.cleanup();
});

test("PA-146: s, a and n open no prompt over another dialog, and closing the plugin closes an open save prompt", async () => {
  const { d } = await withRecords("admin");
  d.send(state({ account: ADMIN_B }));
  d.command("irl.records");
  await until(() => loaded(d, "records"));
  d.command("irl.admin");
  d.key("irl.admin.open", "4");
  await until(() => loaded(d, "admin_projects"));
  d.send(state({ account: ADMIN_B, status: CARD() }));
  expect(d.open()).toBe(true);
  const dialogs = d.shown.dialogs;
  d.key("irl.records.save", "s");
  d.key("irl.admin_projects.add", "a");
  d.key("irl.admin_projects.rename", "n");
  await settle();
  expect(d.shown.prompts).toEqual([]);
  expect(d.shown.dialogs).toBe(dialogs);
  d.escape();
  d.send(state({ account: ADMIN_B }));
  d.key("irl.records.save", "s");
  await until(() => d.shown.prompts.length === 1);
  d.cleanup();
  expect(d.open()).toBe(false);
});

test("c turns the code off, x restores an archived project, and another account reads Projects again", async () => {
  const { d, data } = await withRecords("admin");
  d.send(state({ account: ADMIN_B }));
  data.devices.require_code.enabled = true;
  data.projects = [{ id: 1, name: "Robot arm", active: false }];
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.code", "c");
  await until(() => inputs(d, "set_require_code").length === 1);
  expect(inputs(d, "set_require_code")).toEqual([{ user_id: 2, enabled: false }]);
  d.command("irl.admin");
  d.key("irl.admin.open", "4");
  await until(() => loaded(d, "admin_projects"));
  d.key("irl.admin_projects.archive", "x");
  await until(() => inputs(d, "admin_update_project").length === 1);
  expect(inputs(d, "admin_update_project")).toEqual([{ user_id: 2, id: 1, active: true }]);
  await until(() => count(d, "admin_projects") === 2);
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => count(d, "admin_projects") === 3);
  d.cleanup();
});

test("/records shows nothing of Person B once Person C signs in, and reads Person C's records", async () => {
  let reads = 0;
  const { d } = await withRecords("staff", (op) =>
    op === "usage" ? { ok: true, output: ++reads === 1 ? usageFixture() : usageFixture({ account: { ...usageFixture().account, id: 99, display_name: "Person C" } }) } : undefined,
  );
  d.command("irl.records");
  await until(() => loaded(d, "records"));
  expect(lines(d, "records")).toContain("  Person B · staff · since 2026-12-01");
  d.send(state({ account: OTHER }));
  await until(() => reads === 2);
  await until(() => loaded(d, "records"));
  expect(lines(d, "records")).toContain("  Person C · staff · since 2026-12-01");
  expect(lines(d, "records").join("\n")).not.toContain("Person B");
  d.cleanup();
});

test("a refused read shows the service's words on each records screen", async () => {
  const refused = (op: string) => ["usage", "devices", "notice", "admin_projects"].includes(op);
  const { d } = await withRecords("admin", (op) => (refused(op) ? { ok: false, code: "invalid_state", message: `Refused: ${op}.` } : undefined));
  for (const [command, screen, op] of [
    ["irl.records", "records", "usage"],
    ["irl.devices", "devices", "devices"],
    ["irl.notice", "notice", "notice"],
  ] as const) {
    d.command(command);
    await until(() => loaded(d, screen));
    expect(lines(d, screen)).toEqual([`Refused: ${op}.`, "", "r: refresh · Escape: back"]);
  }
  d.command("irl.admin");
  d.key("irl.admin.open", "4");
  await until(() => loaded(d, "admin_projects"));
  expect(lines(d, "admin_projects")).toEqual(["Refused: admin_projects.", "", "r: refresh · Escape: back"]);
  d.cleanup();
});

test("PA-146: a code that arrives while a card is on screen is not shown over it", async () => {
  let release!: () => void;
  const { d } = await withRecords("staff", (op) => (op === "issue_code" ? new Promise((r) => (release = () => r({ ok: true, output: { code: "654321", expires_at: at(10 * MIN) } }))) : undefined));
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.generate", "g");
  await until(() => release !== undefined);
  d.send(state({ status: CARD() }));
  expect(d.open()).toBe(true);
  const dialogs = d.shown.dialogs;
  release();
  await settle();
  expect(d.shown.alerts).toEqual([]);
  expect(d.shown.dialogs).toBe(dialogs);
  d.cleanup();
});

const DEVICE = (id: number, user: number, person: string, name: string) => ({
  id,
  name,
  platform: "macOS",
  enrolled_at: at(-60 * MIN),
  last_used_at: at(0),
  limited_until: null,
  user_id: user,
  user_display_name: person,
});
/** Every line an admin list draws: what stays above its rows, the rows, and what stays below them. */
function listLines(d: Driven, name: string): string[] {
  const out: string[] = [];
  const walk = (e: any): void => {
    if (Array.isArray(e)) return e.forEach(walk);
    if (Array.isArray(e?.props?.each)) return void out.push(...e.props.each);
    if (e?.props?.fallback && !e.props.when) return walk(e.props.fallback);
    if (e?.props?.children) walk(e.props.children);
  };
  walk(d.screen(name));
  return out;
}
const marked = (d: Driven, name = "admin_devices") => listLines(d, name).filter((l) => l.startsWith(">")).map((l) => l.replace(/ {2,}/g, " "));

/** Person B, an admin, on the Devices screen with three devices of two people. `fail` answers the next reads. */
async function withAdminDevices(answer: (op: string, input: any) => unknown = () => undefined) {
  const data = {
    devices: [DEVICE(1, 2, "Person B", "Laptop B"), DEVICE(2, 3, "Person C", "Laptop C"), DEVICE(3, 3, "Person C", "Desktop C")],
    fail: null as { ok: false; code: string; message: string } | null,
  };
  const { d } = await withRecords("admin", (op, input) => {
    const first = answer(op, input);
    if (first !== undefined) return first;
    if (op === "admin_devices") return data.fail ?? { ok: true, output: { devices: [...data.devices], now: at(0), current_device_id: 1 } };
    if (op === "admin_remove_device") return { ok: true, output: { signed_out: false } };
    return undefined;
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "2");
  await until(() => marked(d).length > 0);
  return { d, data };
}

test("the /admin menu opens the selected screen with Enter, and any screen with its number", async () => {
  const { d } = await withRecords("admin");
  d.command("irl.admin");
  expect(lines(d, "admin")).toContain("> 1  People");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 1  People");
  for (let i = 0; i < 11; i++) d.key("irl.admin.open", "down");
  expect(lines(d, "admin")).toContain("> p  Problem reports");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 0  Viewers");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 9  System");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 8  Audit log");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 7  Settings");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 6  Hardware");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 5  Usage");
  d.key("irl.admin.open", "up");
  expect(lines(d, "admin")).toContain("> 4  Projects");
  d.key("irl.admin.open", "return");
  expect(d.route()).toMatchObject({ name: "admin_projects" });
  d.key("irl.admin_projects.back", "escape");
  d.key("irl.admin.open", "2");
  expect(d.route()).toMatchObject({ name: "admin_devices" });
  // A staff account's menu opens nothing.
  d.send(state());
  d.command("irl.admin");
  for (const key of ["1", "2", "3", "4", "return"]) expect(d.key("irl.admin.open", key)).toBe(false);
  d.cleanup();
});

test("PA-217: r reads Projects again", async () => {
  const { d } = await withRecords("admin");
  d.command("irl.admin");
  d.key("irl.admin.open", "4");
  await until(() => loaded(d, "admin_projects"));
  d.key("irl.admin_projects.refresh", "r");
  await until(() => count(d, "admin_projects") === 2);
  d.cleanup();
});

test("an admin list keeps its data and selection when a refresh fails, and drops both when the account changes", async () => {
  const { d, data } = await withAdminDevices();
  expect(marked(d)).toEqual(["> Person B Laptop B macOS this device"]);
  d.key("irl.admin_devices.down", "down");
  expect(marked(d)).toEqual(["> Person C Laptop C macOS"]);
  data.fail = { ok: false, code: "network", message: "The IRL service cannot be reached." };
  d.key("irl.admin_devices.refresh", "r");
  await until(() => listLines(d, "admin_devices").includes("Could not reach the lab service. Press r to try again."));
  expect(marked(d)).toEqual(["> Person C Laptop C macOS"]);
  // Another failure is written in the service's words.
  data.fail = { ok: false, code: "forbidden", message: "No." };
  d.key("irl.admin_devices.refresh", "r");
  await until(() => listLines(d, "admin_devices").includes("No."));
  // A read that succeeds clears the message, and the selection stays on its row although the rows moved.
  data.fail = null;
  data.devices = [DEVICE(7, 5, "Person A", "Laptop A"), ...data.devices];
  d.key("irl.admin_devices.refresh", "r");
  await until(() => listLines(d, "admin_devices").join("\n").includes("Laptop A"));
  expect(listLines(d, "admin_devices")).not.toContain("No.");
  expect(marked(d)).toEqual(["> Person C Laptop C macOS"]);
  // Another account: what was read is gone at once, and is read again for it.
  const reads = count(d, "admin_devices");
  d.send(state({ account: OTHER_ADMIN }));
  expect(marked(d)).toEqual([]);
  expect(listLines(d, "admin_devices").join("\n")).not.toContain("Laptop");
  await until(() => marked(d).length > 0);
  expect(count(d, "admin_devices")).toBe(reads + 1);
  expect(marked(d)).toEqual(["> Person A Laptop A macOS"]);
  d.cleanup();
});

test("an admin list keeps the first row selected when a refresh puts a row above it, and the next row once it is gone", async () => {
  const { d, data } = await withAdminDevices();
  data.devices = [DEVICE(7, 5, "Person A", "Laptop A"), ...data.devices];
  d.key("irl.admin_devices.refresh", "r");
  await until(() => listLines(d, "admin_devices").join("\n").includes("Laptop A"));
  expect(marked(d)).toEqual(["> Person B Laptop B macOS this device"]);
  data.devices = data.devices.filter((x) => x.id !== 1);
  d.key("irl.admin_devices.refresh", "r");
  await until(() => !listLines(d, "admin_devices").join("\n").includes("Laptop B"));
  expect(marked(d)).toEqual(["> Person C Laptop C macOS"]);
  // Page keys move the selection to the ends.
  d.key("irl.admin_devices.page_down", "pagedown");
  expect(marked(d)).toEqual(["> Person C Desktop C macOS"]);
  d.key("irl.admin_devices.page_up", "pageup");
  expect(marked(d)).toEqual(["> Person A Laptop A macOS"]);
  d.cleanup();
});

test("PA-117: an admin list drops a reply read for an earlier account, and an older reply that arrives after a newer one", async () => {
  const replies: Array<(devices: unknown[]) => void> = [];
  const { d } = await withRecords("admin", (op) =>
    op === "admin_devices" ? new Promise((r) => replies.push((devices) => r({ ok: true, output: { devices, now: at(0), current_device_id: 1 } }))) : undefined,
  );
  d.command("irl.admin");
  d.key("irl.admin.open", "2");
  await until(() => replies.length === 1);
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => replies.length === 2);
  replies[0]!([DEVICE(1, 2, "Person B", "Laptop B")]);
  await settle();
  expect(marked(d)).toEqual([]);
  d.key("irl.admin_devices.refresh", "r");
  await until(() => replies.length === 3);
  replies[2]!([DEVICE(3, 3, "Person C", "Newer")]);
  await until(() => marked(d).length > 0);
  replies[1]!([DEVICE(3, 3, "Person C", "Older")]);
  await settle();
  expect(marked(d)).toEqual(["> Person C Newer macOS"]);
  // The same when the account changes behind another screen, where the list starts no read of its own.
  d.key("irl.admin_devices.refresh", "r");
  await until(() => replies.length === 4);
  d.command("irl.admin");
  expect(d.route()).toMatchObject({ name: "admin" });
  d.send(state({ account: ADMIN_B }));
  replies[3]!([DEVICE(1, 2, "Person B", "Laptop B")]);
  await settle();
  d.key("irl.admin.back", "escape");
  expect(d.route()).toMatchObject({ name: "admin_devices" });
  expect(replies.length).toBe(4);
  expect(marked(d)).toEqual([]);
  d.cleanup();
});

test("Devices: x asks with Keep it selected and removes for the account shown, and a refusal is a toast and a new read", async () => {
  let refuse = false;
  const { d } = await withAdminDevices((op) => (op === "admin_remove_device" && refuse ? { ok: false, code: "not_found", message: "Device not found." } : undefined));
  d.key("irl.admin_devices.remove", "x");
  await until(() => titles(d).length === 1);
  const text = () => d.shown.renders.at(-1)!().props.text();
  expect(text().lines.join(" ")).toBe("This is the device you are using. Removing it signs you out here, and you must enroll it again.");
  expect(chosen(d)).toBe("Keep it");
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.calls).not.toContain("admin_remove_device");
  // Enter's menu lists the row's actions with their keys, and runs the one chosen for the row it opened on.
  d.key("irl.admin_devices.down", "down");
  d.key("irl.admin_devices.enter", "return");
  await until(() => d.shown.selects.length === 1);
  expect(d.shown.selects[0]!.options.map((o: any) => o.title)).toEqual(["x: remove the device"]);
  d.pick(d.shown.selects[0]!.options[0]!.value);
  await until(() => titles(d).length === 2);
  expect(text().lines.join(" ")).toBe("Remove Laptop C of Person C? It stops working at once, and Person C must enroll it again to use it.");
  d.key("irl.choice.left", "left");
  expect(chosen(d)).toBe("Remove");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_devices") === 2);
  expect(inputs(d, "admin_remove_device")).toEqual([{ user_id: 2, id: 2 }]);
  expect(d.shown.toasts).toEqual([]);
  refuse = true;
  d.key("irl.admin_devices.remove", "x");
  await until(() => titles(d).length === 3);
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_devices") === 3);
  expect(d.shown.toasts).toEqual([{ message: "Device not found.", variant: "error" }]);
  d.cleanup();
});

test("Devices: f filters by person with Everyone first, and another account or a new visit shows everyone again", async () => {
  const { d } = await withAdminDevices();
  d.key("irl.admin_devices.filter", "f");
  await until(() => d.shown.selects.length === 1);
  expect(d.shown.selects[0]!.options as unknown[]).toEqual([
    { title: "Everyone", value: null },
    { title: "Person B", value: 2 },
    { title: "Person C", value: 3 },
  ]);
  d.pick(3);
  await until(() => listLines(d, "admin_devices").join("\n").includes("2 devices of Person C"));
  expect(marked(d)).toEqual(["> Person C Laptop C macOS"]);
  expect(listLines(d, "admin_devices").join("\n")).not.toContain("Laptop B");
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => marked(d).length > 0);
  expect(listLines(d, "admin_devices").join("\n")).toContain("3 devices");
  // Opened again from the menu after a filter: everyone.
  d.key("irl.admin_devices.filter", "f");
  await until(() => d.shown.selects.length === 2);
  d.pick(3);
  await until(() => listLines(d, "admin_devices").join("\n").includes("2 devices of Person C"));
  d.key("irl.admin_devices.back", "escape");
  d.key("irl.admin.open", "2");
  await until(() => marked(d).length > 0);
  expect(listLines(d, "admin_devices").join("\n")).toContain("3 devices");
  d.cleanup();
});

test("an admin list opens no dialog over another, an account change closes its dialog, and an answer given before it changes nothing", async () => {
  const { d } = await withAdminDevices();
  d.send(state({ account: ADMIN_B, status: CARD() }));
  expect(d.open()).toBe(true);
  const dialogs = d.shown.dialogs;
  for (const [id, key] of [["filter", "f"], ["remove", "x"], ["enter", "return"]] as const) d.key(`irl.admin_devices.${id}`, key);
  await settle();
  expect(d.shown.selects).toEqual([]);
  expect(d.shown.dialogs).toBe(dialogs);
  d.escape();
  d.send(state({ account: ADMIN_B }));
  d.key("irl.admin_devices.enter", "return");
  await until(() => d.shown.selects.length === 1);
  d.send(state({ account: OTHER_ADMIN }));
  expect(d.open()).toBe(false);
  d.send(state({ account: ADMIN_B }));
  await until(() => marked(d).length > 0);
  const asked = titles(d).length;
  d.key("irl.admin_devices.enter", "return");
  await until(() => d.shown.selects.length === 2);
  d.pick(d.shown.selects[1]!.options[0]!.value);
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(titles(d).length).toBe(asked);
  d.send(state({ account: ADMIN_B }));
  await until(() => marked(d).length > 0);
  d.key("irl.admin_devices.remove", "x");
  await until(() => titles(d).length === asked + 1);
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(d.shown.calls).not.toContain("admin_remove_device");
  d.cleanup();
});

test("an admin list with nothing read takes only refresh and Escape, and shows why", async () => {
  const { d } = await withRecords("admin", (op) => (op === "admin_devices" ? { ok: false, code: "forbidden", message: "Admins only." } : undefined));
  d.command("irl.admin");
  d.key("irl.admin.open", "2");
  await until(() => listLines(d, "admin_devices").includes("Admins only."));
  for (const [id, key] of [["filter", "f"], ["remove", "x"], ["enter", "return"]] as const) expect(d.key(`irl.admin_devices.${id}`, key)).toBe(false);
  expect(listLines(d, "admin_devices")).toEqual(["Devices", "", "", "Admins only.", "", "r: refresh · Escape: back"]);
  // The message goes with the account, before the next read answers.
  d.send(state({ account: OTHER_ADMIN }));
  expect(listLines(d, "admin_devices")).not.toContain("Admins only.");
  d.cleanup();
});

test("an admin list skips headings, follows keys that are objects, scrolls the moved-to row into view, and hands Enter over", async () => {
  const { adminListScreen } = await import("../../src/tui/admin-list");
  type Key = { kind: "booking" | "block"; id: number };
  let route: Record<string, unknown> = { type: "home" };
  let layer!: { commands: Array<{ bind: string; run: () => unknown }> };
  let render!: (o: object) => any;
  const ctx = {
    ui: { router: { register: (r: { render: typeof render }) => ((render = r.render), () => {}), navigate: (r: typeof route) => void (route = { ...r }), current: () => route } },
    keymap: { layer: (f: () => typeof layer) => void (layer = f()), mode: { current: () => "base" } },
  };
  const entered: unknown[] = [];
  let ids = [1, 2, 3];
  let reads = 0;
  let gate: Promise<void> | undefined;
  let down = false;
  const list = adminListScreen<number[], Key>(ctx as never, { account: () => 2, banner: () => "" } as never, {
    name: "admin_test",
    title: "Test",
    load: async () => (reads++, await gate, down ? { ok: false, message: "Down." } : { ok: true, value: ids }),
    // A fresh object per call, as a view builds its rows.
    view: (data, selected) => ({
      header: ["Header"],
      rows: data.length === 0 ? [] : [{ key: null, lines: ["Heading"] }, ...data.map((id) => ({ key: { kind: "block" as const, id }, lines: [`Row ${id}`, "  more"] }))],
      detail: selected === null ? [] : [`Detail ${selected.id}`],
    }),
    actions: [
      { id: "add", key: "a", label: "add", run: () => false },
      { id: "page", key: "]", label: "next page", run: (c) => void c.reload({ top: true }) },
    ],
    enter: { label: "edit", run: (c) => void entered.push(c.selected) },
  });
  const drawn = () => listLines({ screen: () => render({}) } as never, "");
  const press = (bind: string) => layer.commands.find((c) => c.bind === bind)!.run();
  const scrolled: unknown[] = [];
  const area = find(render({}), (e) => e.type === "scrollbox")!;
  area.props.ref({ viewport: { height: 10 }, scrollChildIntoView: (id: string, o?: object) => scrolled.push([id, o]), scrollBy: (n: number, unit?: string) => scrolled.push([n, unit]) });
  list.open();
  await settle();
  expect(drawn()).toEqual([
    "Test",
    "",
    "Header",
    "  Heading",
    "> Row 1",
    "    more",
    "  Row 2",
    "    more",
    "  Row 3",
    "    more",
    "",
    "Detail 1",
    "",
    "Up and Down: select · Enter: edit · a: add · ]: next page · r: refresh",
    "Escape: back",
  ]);
  press("down");
  press("down");
  press("up");
  // A row that fits moves the rows no further than it must.
  expect(scrolled.splice(0)).toEqual(Array(3).fill(["irl-admin_test-selected", undefined]));
  // The row's own node holds all of it, however many lines it has. `admin-list-frames.test.ts` draws it.
  expect(find(render({}), (e) => e.props.id === "irl-admin_test-row")!.props.children.props.each).toEqual(["> Row 2", "    more"]);
  expect(drawn()).toContain("Detail 2");
  press("return");
  expect(entered).toEqual([{ kind: "block", id: 2 }]);
  expect(press("a")).toBe(false);
  ids = [0, 1, 2, 3];
  press("r");
  await settle();
  expect(drawn()).toContain("> Row 2");
  // Another page replaces every row, so it starts at its first, even when it holds the selected key.
  press("]");
  await settle();
  expect(drawn()).toContain("> Row 0");
  // A page that could not be read still starts at its first row once it is, and the read after it keeps the selection.
  press("down");
  down = true;
  press("]");
  await settle();
  expect(drawn()).toContain("Down.");
  expect(drawn()).toContain("> Row 1");
  down = false;
  press("r");
  await settle();
  expect(drawn()).toContain("> Row 0");
  press("down");
  press("r");
  await settle();
  expect(drawn()).toContain("> Row 1");
  // So does one that a newer read overtakes.
  press("]");
  press("r");
  await settle();
  expect(drawn()).toContain("> Row 0");
  // A view without rows scrolls.
  ids = [];
  scrolled.length = 0;
  press("r");
  await settle();
  expect(drawn()).toEqual(["Test", "", "Header", "", "Up and Down: scroll · a: add · ]: next page · r: refresh · Escape: back"]);
  press("down");
  press("pageup");
  expect(scrolled).toEqual([[1, undefined], [-1, "viewport"]]);
  // A timer's refresh reads only on screen, and never over a read that has not answered.
  const before = reads;
  let answer!: () => void;
  gate = new Promise((r) => (answer = r));
  list.refresh();
  list.refresh();
  expect(reads).toBe(before + 1);
  answer();
  await settle();
  list.refresh();
  expect(reads).toBe(before + 2);
  await settle();
  route = { type: "home" };
  list.refresh();
  expect(reads).toBe(before + 2);
});

test("Devices: ages and limits follow the service's clock, and without a status the times are in UTC and an own device may be this one", async () => {
  const limited = { ...DEVICE(1, 2, "Person B", "Laptop B"), limited_until: at(60 * MIN) };
  let now = at(0);
  const { d } = await withRecords("admin", (op) =>
    op === "admin_devices" ? { ok: true, output: { devices: [limited, DEVICE(2, 3, "Person C", "Laptop C")], now, current_device_id: null } } : undefined,
  );
  d.command("irl.admin");
  d.key("irl.admin.open", "2");
  await until(() => marked(d).length > 0);
  const shown = () => listLines(d, "admin_devices").join("\n");
  expect(shown()).toContain("limited until 2:45 PM");
  // The service's clock is past the limit. The laptop's is not, nor is the status, which is as old as the last change.
  now = at(61 * MIN);
  d.key("irl.admin_devices.refresh", "r");
  await until(() => !shown().includes("limited until"));
  d.send(state({ account: ADMIN_B, service: "client_too_old", status: null }));
  d.escape();
  expect(shown()).toContain("Times are in UTC.");
  expect(shown()).not.toContain("the lab's zone");
  const question = () => d.shown.renders.at(-1)!().props.text().lines.join(" ");
  d.key("irl.admin_devices.remove", "x");
  await until(() => titles(d).length === 1);
  expect(question()).toContain("It may be the device you are using.");
  d.escape();
  await settle();
  d.key("irl.admin_devices.down", "down");
  d.key("irl.admin_devices.remove", "x");
  await until(() => titles(d).length === 2);
  expect(question()).not.toContain("It may be");
  d.cleanup();
});

test("Devices: with no device the keys name no row's action, and a person picked just before another account signs in filters nothing", async () => {
  const { d, data } = await withAdminDevices();
  d.key("irl.admin_devices.filter", "f");
  await until(() => d.shown.selects.length === 1);
  d.pick(3);
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => marked(d).length > 0);
  expect(listLines(d, "admin_devices")).toContain("3 devices");
  data.devices = [];
  d.key("irl.admin_devices.refresh", "r");
  await until(() => listLines(d, "admin_devices").includes("No devices are enrolled."));
  expect(listLines(d, "admin_devices").at(-1)).toBe("Up and Down: scroll · f: filter by person · r: refresh · Escape: back");
  expect(d.key("irl.admin_devices.remove", "x")).toBe(false);
  d.cleanup();
});

const AUDIT = (id: number) => ({ id, at: at(0), actor_kind: "user", actor_user_id: 2, actor_device_id: 1, action: "device.removed", target_kind: "device", target_id: String(id), details: { user_id: 3 }, prev_hash: "", hash: "" });

/** Person B, an admin, on the Audit log screen of five entries in pages of two. `gone` fails the next pages. */
async function withAudit() {
  const data = {
    gone: false,
    usersGone: false,
    chain: { ok: true, checked: 5 } as object,
    /** With a list here, each page or check waits in it until the test answers it. */
    pages: null as Array<() => void> | null,
    checks: null as Array<(chain: object) => void> | null,
  };
  const { d } = await withRecords("admin", (op, input) => {
    if (op === "admin_users" && data.usersGone) return { ok: false, code: "forbidden", message: "No people." };
    if (op === "admin_users") return { ok: true, output: { users: [{ id: 3, display_name: "Person C" }, { id: 2, display_name: "Person B" }] } };
    const { checks, pages } = data;
    if (op === "admin_verify_audit") return checks === null ? { ok: true, output: data.chain } : new Promise((r) => checks.push((output) => r({ ok: true, output })));
    if (op !== "admin_audit") return undefined;
    if (data.gone) return { ok: false, code: "network", message: "Gone." };
    const entries = [5, 4, 3, 2, 1].filter((id) => id < (input.before_id ?? 6)).slice(0, 2).map(AUDIT);
    const last = entries.at(-1)!.id;
    const reply = { ok: true, output: { entries, next_after_id: null, next_before_id: last > 1 ? last : null, labels: {} } };
    return pages === null ? reply : new Promise((r) => pages.push(() => r(reply)));
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "8");
  await until(() => marked(d, "admin_audit").length > 0);
  const on = (id: number) => marked(d, "admin_audit")[0]?.endsWith(`device ${id}.`);
  return { d, data, on, text: () => listLines(d, "admin_audit").join("\n"), press: (id: string, key: string) => d.key(`irl.admin_audit.${id}`, key) };
}

test("Audit log: ] and [ page through older and newer entries, each from its first, and only opening and r verify the log", async () => {
  const { d, data, on, text, press } = await withAudit();
  expect(inputs(d, "admin_audit")).toEqual([{ order: "desc", limit: 50 }]);
  expect(marked(d, "admin_audit")).toEqual(["> 2026-12-14 1:45 PM Person B removed Person C's device 5."]);
  expect(text()).toContain("Audit log: intact, 5 entries checked.");
  expect(press("newer", "[")).toBe(false);
  press("down", "down");
  press("older", "]");
  // Pressed again before the page arrives, it asks for nothing more.
  press("older", "]");
  await until(() => on(3) === true);
  expect(inputs(d, "admin_audit").slice(1)).toEqual([{ order: "desc", limit: 50, before_id: 4 }]);
  // A page that cannot be read leaves this one, and r asks for it again.
  data.gone = true;
  press("older", "]");
  await until(() => text().includes("Could not reach the lab service."));
  expect(on(3)).toBe(true);
  data.gone = false;
  expect(count(d, "admin_verify_audit")).toBe(1);
  press("refresh", "r");
  await until(() => on(1) === true);
  expect(count(d, "admin_verify_audit")).toBe(2);
  expect(press("older", "]")).toBe(false);
  const asked = count(d, "admin_audit");
  press("newer", "[");
  // Pressed again before the page arrives, it asks for nothing more either.
  press("newer", "[");
  await until(() => on(3) === true);
  expect(count(d, "admin_audit")).toBe(asked + 1);
  press("newer", "[");
  await until(() => on(5) === true);
  expect(inputs(d, "admin_audit").at(-1)).toEqual({ order: "desc", limit: 50 });
  expect(count(d, "admin_verify_audit")).toBe(2);
  expect(text()).toContain("Audit log: intact, 5 entries checked.");
  d.cleanup();
});

test("Audit log: f and u filter from the newest entry, c clears both, and another account or a new visit starts without them", async () => {
  const { d, on, text, press } = await withAudit();
  expect(press("clear", "c")).toBe(false);
  press("older", "]");
  await until(() => on(3) === true);
  press("filter", "f");
  await until(() => d.shown.selects.length === 1);
  expect(d.shown.selects[0]!.options.slice(0, 3) as unknown[]).toEqual([
    { title: "Everything", value: null },
    { title: "People and roles", value: "user." },
    { title: "Devices", value: "device." },
  ]);
  d.pick("device.");
  await until(() => text().includes("Showing Devices, newest first."));
  expect(on(5)).toBe(true);
  press("person", "u");
  await until(() => d.shown.selects.length === 2);
  expect(d.shown.selects[1]!.options as unknown[]).toEqual([
    { title: "Everyone", value: null },
    { title: "Person B", value: 2 },
    { title: "Person C", value: 3 },
  ]);
  d.pick(3);
  await until(() => text().includes("Showing Devices, about Person C, newest first."));
  expect(inputs(d, "admin_audit").at(-1)).toEqual({ order: "desc", limit: 50, action: "device.", id: 3 });
  press("older", "]");
  await until(() => on(3) === true);
  expect(inputs(d, "admin_audit").at(-1)).toEqual({ order: "desc", limit: 50, action: "device.", id: 3, before_id: 4 });
  press("clear", "c");
  await until(() => text().includes("Showing everything, newest first."));
  expect(inputs(d, "admin_audit").at(-1)).toEqual({ order: "desc", limit: 50 });
  for (const again of [() => d.send(state({ account: OTHER_ADMIN })), () => (press("back", "escape"), d.key("irl.admin.open", "8"))]) {
    press("filter", "f");
    await settle();
    d.pick("device.");
    await until(() => text().includes("Showing Devices"));
    again();
    await until(() => text().includes("Showing everything"));
    expect(inputs(d, "admin_audit").at(-1)).toEqual({ order: "desc", limit: 50 });
  }
  d.cleanup();
});

test("Audit log: a filter chosen just before another account signs in reads nothing with it", async () => {
  const { d, press } = await withAudit();
  press("filter", "f");
  await until(() => d.shown.selects.length === 1);
  d.pick("device.");
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => marked(d, "admin_audit").length > 0);
  await settle();
  expect(inputs(d, "admin_audit")).toEqual(Array(2).fill({ order: "desc", limit: 50 }));
  d.cleanup();
});

test("Audit log: a check that finds the log broken is shown although the page cannot be read, and kept by the pages after it", async () => {
  const { d, data, on, press, text } = await withAudit();
  const said = () => text().replace(/\s+/g, " ");
  data.gone = true;
  data.chain = { ok: false, broken_at_id: 4 };
  press("refresh", "r");
  await until(() => said().includes("Press r to try again. Audit log: broken at entry 4."));
  // The page still shown says so too, and goes on saying so when the next one cannot be read either.
  expect(said()).toContain("Audit log Audit log: broken at entry 4.");
  expect(said()).not.toContain("intact");
  press("older", "]");
  await until(() => count(d, "admin_audit") === 3);
  await settle();
  expect(said()).toContain("Audit log Audit log: broken at entry 4.");
  expect(said()).not.toContain("intact");
  data.gone = false;
  press("refresh", "r");
  await until(() => on(3) === true);
  press("newer", "[");
  await until(() => on(5) === true);
  press("older", "]");
  await until(() => on(3) === true);
  expect(said()).toContain("Audit log: broken at entry 4.");
  expect(said()).not.toContain("intact");
  expect(count(d, "admin_verify_audit")).toBe(3);
  d.cleanup();
});

test("Audit log: what r's check found is shown although a newer page's own check has not answered", async () => {
  const { d, data, press, text } = await withAudit();
  data.checks = [];
  press("refresh", "r");
  await until(() => data.checks!.length === 1);
  press("older", "]");
  await until(() => data.checks!.length === 2);
  data.checks[0]!({ ok: false, broken_at_id: 4 });
  await settle();
  expect(text()).toContain("broken at entry 4");
  expect(text()).not.toContain("intact");
  d.cleanup();
});

test("Audit log: another account or a new visit shows no earlier result, not even one that answers late", async () => {
  for (const again of ["account", "visit"]) {
    const { d, data, press, text } = await withAudit();
    data.checks = [];
    press("refresh", "r");
    await until(() => data.checks!.length === 1);
    if (again === "account") d.send(state({ account: OTHER_ADMIN }));
    else (press("back", "escape"), d.key("irl.admin.open", "8"));
    expect(text()).not.toContain("intact");
    await until(() => data.checks!.length === 2);
    data.checks[0]!({ ok: false, broken_at_id: 4 });
    await settle();
    expect(text()).not.toMatch(/intact|broken/);
    data.checks[1]!({ ok: true, checked: 5 });
    await until(() => marked(d, "admin_audit").length > 0);
    expect(text()).toContain("intact");
    d.cleanup();
  }
});

test("Audit log: f and u open no dialog over another", async () => {
  const { d, press } = await withAudit();
  d.send(state({ account: ADMIN_B, status: CARD() }));
  expect(d.open()).toBe(true);
  const dialogs = d.shown.dialogs;
  expect([press("filter", "f"), press("person", "u")]).toEqual([false, false]);
  await settle();
  expect(d.shown.selects).toEqual([]);
  expect(d.shown.dialogs).toBe(dialogs);
  expect(d.open()).toBe(true);
  d.cleanup();
});

test("Devices and Audit log: the person filters tell two people with one name apart", async () => {
  const { d, data } = await withAdminDevices((op) => {
    if (op === "admin_users") return { ok: true, output: { users: [2, 12].map((id) => ({ id, display_name: "Person B" })) } };
    if (op === "admin_verify_audit") return { ok: true, output: { ok: true, checked: 1 } };
    if (op === "admin_audit") return { ok: true, output: { entries: [AUDIT(1)], next_after_id: null, next_before_id: null, labels: {} } };
    return undefined;
  });
  const options = () => d.shown.selects.at(-1)!.options.map((o: any) => o.title);
  data.devices = [DEVICE(1, 2, "Person B", "Laptop B"), DEVICE(2, 12, "Person B", "Laptop C")];
  d.key("irl.admin_devices.refresh", "r");
  await until(() => listLines(d, "admin_devices").includes("2 devices"));
  d.key("irl.admin_devices.filter", "f");
  await until(() => d.shown.selects.length === 1);
  expect(options()).toEqual(["Everyone", "Person B (account 12)", "Person B (account 2)"]);
  d.escape();
  d.key("irl.admin_devices.back", "escape");
  d.key("irl.admin.open", "8");
  await until(() => marked(d, "admin_audit").length > 0);
  d.key("irl.admin_audit.person", "u");
  await until(() => d.shown.selects.length === 2);
  expect(options()).toEqual(["Everyone", "Person B (account 12)", "Person B (account 2)"]);
  d.pick(12);
  await until(() => listLines(d, "admin_audit").join(" ").includes("about Person B (account 12), newest first."));
  d.cleanup();
});

test("Audit log: the check is said when only the people cannot be read", async () => {
  const { d, data, press, text } = await withAudit();
  data.usersGone = true;
  data.chain = { ok: false, broken_at_id: 4 };
  press("refresh", "r");
  await until(() => text().replace(/\s+/g, " ").includes("No people. Audit log: broken at entry 4."));
  d.cleanup();
});

test("Audit log: a page asked for before r's check answers checks again, and an older check never replaces a newer one", async () => {
  const INTACT = { ok: true, checked: 5 };
  const BROKEN = { ok: false, broken_at_id: 4 };
  // What answers for the second page, in turn: r's check, the page's own check, and the page.
  for (const order of ["old new page", "page old new", "page new old", "new page old", "new old page"]) {
    const { d, data, on, press, text } = await withAudit();
    data.checks = [];
    data.pages = [];
    press("refresh", "r");
    await until(() => data.checks!.length === 1 && data.pages!.length === 1);
    press("older", "]");
    await until(() => data.checks!.length === 2 && data.pages!.length === 2);
    data.pages[0]!();
    for (const step of order.split(" ")) {
      if (step === "page") data.pages[1]!();
      else data.checks[step === "old" ? 0 : 1]!(step === "old" ? INTACT : BROKEN);
      await settle();
    }
    expect([order, on(3), text().includes("broken at entry 4")]).toEqual([order, true, true]);
    // The page after it keeps the newest result, and checks nothing.
    data.pages = null;
    press("older", "]");
    await until(() => on(1) === true);
    expect([order, text().includes("broken at entry 4"), data.checks.length]).toEqual([order, true, 2]);
    d.cleanup();
  }
});

const PERSON = (id: number, name: string, over: object = {}) => ({
  id,
  display_name: name,
  role: "staff",
  status: "active",
  require_code: { enabled: false, enforced_by_role: false },
  created_at: at(-60 * MIN),
  disabled_at: null,
  device_count: 1,
  ...over,
});
const PROFILE_C = { body: "Same.", digest: "d", updated_at: at(-60 * MIN), updated_by: "self", updated_by_device: "Laptop" };
const REFUSED = { ok: false, code: "admin_minimum", message: "At least two admin accounts must remain." };

/** Person B, an admin, on the People screen with Person C, staff, and Person D, disabled. `answer` goes first. */
async function withPeople(answer: (op: string, input: any) => unknown = () => undefined) {
  const data = { users: [PERSON(2, "Person B", { role: "admin" }), PERSON(3, "Person C"), PERSON(4, "Person D", { status: "disabled", disabled_at: at(0) })] };
  const { d } = await withRecords("admin", (op, input) => {
    const first = answer(op, input);
    if (first !== undefined) return first;
    if (op === "admin_users") return { ok: true, output: { users: [...data.users] } };
    if (op === "admin_devices") return { ok: true, output: { devices: [DEVICE(1, 2, "Person B", "Laptop B")], now: at(0), current_device_id: 1 } };
    if (op === "admin_create_user") return { ok: true, output: { user: PERSON(9, input.display_name, { role: input.role }) } };
    if (op === "admin_issue_code") return { ok: true, output: { code: "ABCD1234", expires_at: at(10 * MIN) } };
    if (op === "admin_profile") return { ok: true, output: PROFILE_C };
    return undefined;
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "return");
  await until(() => marked(d, "admin_people").length > 0);
  return {
    d,
    data,
    press: (id: string, key: string) => d.key(`irl.admin_people.${id}`, key),
    text: () => listLines(d, "admin_people").join("\n"),
    /** The text of the question on screen, on one line, and its buttons. */
    question: () => d.shown.renders.at(-1)!().props.text() as { title: string; lines: string[]; buttons: string[] },
  };
}
const asked = (q: { lines: string[] }) => q.lines.join(" ");

test("People: a asks for the name, the student ID and the role, sends them once, and offers a code to an admin only", async () => {
  const { d, press, text, question } = await withPeople();
  expect(marked(d, "admin_people")).toEqual(["> Person B (you) admin active 1 2026-12-14 no"]);
  expect(text()).toContain("Person B was added on 2026-12-14.");
  const add = async (n: number, role: string) => {
    press("add", "a");
    await until(() => d.shown.prompts.length === 2 * n - 1);
    d.pick("  Person E ");
    await until(() => d.shown.prompts.length === 2 * n);
    d.pick(" 0000001 ");
    await until(() => d.shown.selects.length === n);
    expect(d.shown.selects[n - 1]!.options as unknown[]).toEqual([{ title: "Staff", value: "staff" }, { title: "Admin", value: "admin" }]);
    d.pick(role);
    await until(() => count(d, "admin_create_user") === n);
    await settle();
  };
  await add(1, "staff");
  expect(d.shown.prompts.map((p) => p.title)).toEqual(["Add a person", "Their student ID"]);
  expect(inputs(d, "admin_create_user")).toEqual([{ user_id: 2, display_name: "Person E", student_id: "0000001", role: "staff" }]);
  expect(titles(d)).toEqual([]);
  expect(count(d, "admin_users")).toBe(2);
  // An admin: the offer, with "Not now" selected first.
  await add(2, "admin");
  expect(asked(question())).toBe("Issue a one-time code for Person E now? An admin's devices must be enrolled with one.");
  d.key("irl.choice.press", "return");
  await settle();
  expect(count(d, "admin_issue_code")).toBe(0);
  await add(3, "admin");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => d.shown.alerts.length === 1);
  expect(inputs(d, "admin_issue_code")).toEqual([{ user_id: 2, id: 9 }]);
  expect(d.shown.alerts[0]).toEqual({ title: "One-time code", message: "One-time code for Person E: ABCD1234. It works once, until 1:55 PM. Give it to them in person." });
  d.escape();
  // Neither stays on the screen.
  expect(text()).not.toMatch(/ABCD1234|0000001/);
  d.cleanup();
});

test("People: an empty answer, a name too long or another account signing in at any step adds nobody", async () => {
  const { d, press } = await withPeople();
  const prompts = async () => {
    const n = d.shown.prompts.length;
    press("add", "a");
    await until(() => d.shown.prompts.length === n + 1);
  };
  await prompts();
  d.pick("  ");
  await settle();
  await prompts();
  d.pick("W".repeat(81));
  await settle();
  expect(d.shown.toasts).toEqual([{ message: "A name holds at most 80 characters.", variant: "error" }]);
  await prompts();
  d.pick("Person E");
  await until(() => d.shown.prompts.length === 4);
  d.pick("");
  await settle();
  expect(d.shown.selects).toEqual([]);
  // The account changes just after each answer.
  for (let step = 0; step < 3; step++) {
    const [n, selects] = [d.shown.prompts.length, d.shown.selects.length];
    press("add", "a");
    await until(() => d.shown.prompts.length === n + 1);
    d.pick("Person E");
    if (step > 0) {
      await until(() => d.shown.prompts.length === n + 2);
      d.pick("0000001");
    }
    if (step > 1) {
      await until(() => d.shown.selects.length === selects + 1);
      d.pick("staff");
    }
    d.send(state({ account: OTHER_ADMIN }));
    await settle();
    expect(d.open()).toBe(false);
    d.send(state({ account: ADMIN_B }));
    await until(() => marked(d, "admin_people").length > 0);
  }
  expect(d.shown.calls).not.toContain("admin_create_user");
  d.cleanup();
});

test("People: n renames from the current name, and o and x ask first with the harmless button selected", async () => {
  let refuse = false;
  const { d, press, question } = await withPeople((op) => (refuse && op === "admin_disable_user" ? REFUSED : undefined));
  press("down", "down");
  press("rename", "n");
  await until(() => d.shown.prompts.length === 1);
  expect(d.shown.prompts[0]).toMatchObject({ title: "Rename the person", value: "Person C" });
  d.pick("Person C");
  await settle();
  expect(d.shown.calls).not.toContain("admin_update_user");
  press("rename", "n");
  await until(() => d.shown.prompts.length === 2);
  d.pick("W".repeat(81));
  await until(() => d.shown.toasts.length === 1);
  press("rename", "n");
  await until(() => d.shown.prompts.length === 3);
  d.pick(" Person F ");
  await until(() => count(d, "admin_users") === 2);
  expect(inputs(d, "admin_update_user")).toEqual([{ user_id: 2, id: 3, display_name: "Person F" }]);
  // Enter on the button selected first changes nothing.
  for (const [id, key, title, keep] of [["role", "o", "Change the role?", "Keep it"], ["disable", "x", "Disable this person?", "Keep Person C"]] as const) {
    const n = titles(d).length;
    press(id, key);
    await until(() => titles(d).length === n + 1);
    expect([question().title, chosen(d)]).toEqual([title, keep]);
    d.key("irl.choice.press", "return");
    await settle();
  }
  expect(question().buttons).toEqual(["Keep Person C", "Disable Person C"]);
  expect(count(d, "admin_update_user")).toBe(1);
  expect(d.shown.calls).not.toContain("admin_disable_user");
  press("role", "o");
  await until(() => titles(d).length === 3);
  expect(asked(question())).toBe("Make Person C an admin? Their devices are removed and their unused codes are cancelled. They enroll again with a one-time code.");
  d.key("irl.choice.left", "left");
  expect(chosen(d)).toBe("Change it");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_update_user") === 2);
  expect(inputs(d, "admin_update_user")[1]).toEqual({ user_id: 2, id: 3, role: "admin" });
  await settle();
  // A refusal is a toast in the service's words, and the list is read again.
  refuse = true;
  const reads = count(d, "admin_users");
  press("disable", "x");
  await until(() => titles(d).length === 4);
  expect(asked(question())).toStartWith("Disable Person C? This cannot be undone.");
  d.key("irl.choice.right", "right");
  expect(chosen(d)).toBe("Disable Person C");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_users") === reads + 1);
  expect(inputs(d, "admin_disable_user")).toEqual([{ user_id: 2, id: 3 }]);
  expect(d.shown.toasts.at(-1)).toEqual({ message: REFUSED.message, variant: "error" });
  await settle();
  // An admin is offered the staff role.
  press("up", "up");
  press("role", "o");
  await until(() => titles(d).length === 5);
  expect(asked(question())).toBe("Make Person B staff? They keep their devices and lose the admin screens.");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_update_user") === 3);
  expect(inputs(d, "admin_update_user")[2]).toEqual({ user_id: 2, id: 2, role: "staff" });
  d.cleanup();
});

test("People: i sends a corrected student ID once, says that it was saved, and keeps it nowhere", async () => {
  let refuse = false;
  const { d, press, text } = await withPeople((op) =>
    op !== "admin_update_user" ? undefined : refuse ? { ok: false, code: "student_id_in_use", message: "An active account already has this student ID." } : { ok: true, output: { user: PERSON(3, "Person C") } },
  );
  press("down", "down");
  press("student_id", "i");
  await until(() => d.shown.prompts.length === 1);
  // The field starts empty: the client does not have the stored ID.
  expect(d.shown.prompts[0] as unknown).toEqual({
    title: "Correct the student ID",
    description: "The right student ID of Person C, 5 to 12 digits. The stored one cannot be shown. Their devices stay. Their unused codes are cancelled, and browsers that signed in with a student ID are signed out.",
  });
  // While the prompt is open no key of the list acts.
  press("disable", "x");
  d.pick(" 0000001 ");
  await until(() => d.shown.toasts.length === 1);
  expect(inputs(d, "admin_update_user")).toEqual([{ user_id: 2, id: 3, student_id: "0000001" }]);
  expect(d.shown.toasts[0]).toEqual({ message: "Saved. Person C signs in on a new laptop with this student ID.", variant: "success" });
  expect(titles(d)).toEqual([]);
  await settle();
  refuse = true;
  press("student_id", "i");
  await until(() => d.shown.prompts.length === 2);
  d.pick("0000001");
  await until(() => d.shown.toasts.length === 2);
  expect(d.shown.toasts[1]).toEqual({ message: "An active account already has this student ID.", variant: "error" });
  await settle();
  // An empty answer, and one given just before another account signs in, change nobody.
  for (const answer of ["  ", "0000001"]) {
    const n = d.shown.prompts.length;
    press("student_id", "i");
    await until(() => d.shown.prompts.length === n + 1);
    d.pick(answer);
    if (answer !== "  ") d.send(state({ account: OTHER_ADMIN }));
    await settle();
  }
  expect(count(d, "admin_update_user")).toBe(2);
  expect(text() + JSON.stringify(d.shown.toasts)).not.toContain("0000001");
  d.cleanup();
});

test("People: an answer given just before another account signs in changes nobody", async () => {
  const { d, press } = await withPeople();
  for (const [id, key] of [["rename", "n"], ["role", "o"], ["disable", "x"]] as const) {
    const n = titles(d).length + d.shown.prompts.length;
    press(id, key);
    await until(() => titles(d).length + d.shown.prompts.length === n + 1);
    if (id === "rename") d.pick("Person F");
    else {
      d.key("irl.choice.left", "left");
      d.key("irl.choice.press", "return");
    }
    d.send(state({ account: OTHER_ADMIN }));
    await settle();
    d.send(state({ account: ADMIN_B }));
    await until(() => marked(d, "admin_people").length > 0);
  }
  expect(d.shown.calls.filter((c) => c === "admin_update_user" || c === "admin_disable_user")).toEqual([]);
  d.cleanup();
});

test("People: a disabled person takes no action, and the screen says to add them again", async () => {
  const { d, press, text } = await withPeople();
  press("page_down", "pagedown");
  expect(marked(d, "admin_people")).toEqual(["> Person D staff disabled 0 - -"]);
  expect(text()).toContain("Disabled on 2026-12-14.");
  const before = d.shown.calls.length;
  for (const [id, key] of [["rename", "n"], ["student_id", "i"], ["role", "o"], ["code", "c"], ["profile", "p"], ["disable", "x"]] as const) press(id, key);
  await settle();
  const message = "This account is disabled, which cannot be undone. To give them access again, add them as a new person.";
  expect(d.shown.toasts).toEqual(Array(6).fill({ message, variant: "error" }));
  expect(d.shown.calls.length).toBe(before);
  expect(d.open()).toBe(false);
  expect(d.route()).toMatchObject({ name: "admin_people" });
  d.cleanup();
});

test("People: two people with one name are told apart in every question, code and profile", async () => {
  const { d, data, press, question } = await withPeople();
  data.users = [PERSON(2, "Person B", { role: "admin" }), PERSON(3, "Person C"), PERSON(12, "Person C")];
  press("refresh", "r");
  await until(() => listLines(d, "admin_people").join("\n").includes("(account 12)"));
  press("page_down", "pagedown");
  press("disable", "x");
  await until(() => titles(d).length === 1);
  expect(asked(question())).toStartWith("Disable Person C (account 12)?");
  d.escape();
  await settle();
  press("role", "o");
  await until(() => titles(d).length === 2);
  expect(asked(question())).toStartWith("Make Person C (account 12) an admin?");
  d.escape();
  await settle();
  press("code", "c");
  await until(() => d.shown.alerts.length === 1);
  expect((d.shown.alerts[0] as { message: string }).message).toStartWith("One-time code for Person C (account 12): ABCD1234.");
  expect(inputs(d, "admin_issue_code")).toEqual([{ user_id: 2, id: 12 }]);
  d.escape();
  await settle();
  // A person added with a name that is taken.
  press("add", "a");
  await until(() => d.shown.prompts.length === 1);
  d.pick("Person B");
  await until(() => d.shown.prompts.length === 2);
  d.pick("0000001");
  await until(() => d.shown.selects.length === 1);
  d.pick("admin");
  await until(() => titles(d).length === 3);
  expect(asked(question())).toStartWith("Issue a one-time code for Person B (account 9) now?");
  d.escape();
  await settle();
  press("profile", "p");
  await until(() => listLines(d, "admin_profile").includes("The profile of Person C (account 12)."));
  expect(inputs(d, "admin_profile")).toEqual([{ id: 12 }]);
  d.cleanup();
});

test("People: a second key press while an action runs does nothing, and a code for another account's screen is not shown", async () => {
  const replies: Array<(r: unknown) => void> = [];
  const { d, press } = await withPeople((op) => (op === "admin_issue_code" ? new Promise((r) => replies.push(r)) : undefined));
  const CODE = { ok: true, output: { code: "ABCD1234", expires_at: at(10 * MIN) } };
  press("code", "c");
  expect([press("code", "c"), press("add", "a"), press("disable", "x")]).toEqual([false, false, false]);
  await until(() => replies.length === 1);
  await settle();
  expect(replies.length).toBe(1);
  expect(d.open()).toBe(false);
  // Another account is not kept waiting by it, and sees nothing of it.
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => marked(d, "admin_people").length > 0);
  press("code", "c");
  await until(() => replies.length === 2);
  replies[0]!(CODE);
  await settle();
  expect(d.shown.alerts).toEqual([]);
  // The answer to the earlier one does not let a second press through either.
  expect(press("code", "c")).toBe(false);
  // A card that opened meanwhile stays, and the code is said to be lost.
  d.send(state({ account: OTHER_ADMIN, status: CARD() }));
  expect(d.open()).toBe(true);
  replies[1]!(CODE);
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.alerts).toEqual([]);
  expect((d.shown.toasts[0] as { message: string }).message).toStartWith("The one-time code was not shown");
  // No action opens a dialog over the card.
  const dialogs = d.shown.dialogs;
  for (const [id, key] of [["add", "a"], ["rename", "n"], ["role", "o"], ["code", "c"], ["profile", "p"], ["disable", "x"]] as const) expect([id, press(id, key)]).toEqual([id, false]);
  await settle();
  expect([d.shown.dialogs, d.shown.prompts.length, replies.length]).toEqual([dialogs, 0, 2]);
  d.cleanup();
});

/** The People screen with Person C's profile open. */
async function withPersonProfile(answer: (op: string, input: any) => unknown = () => undefined) {
  const p = await withPeople(answer);
  p.press("down", "down");
  p.press("profile", "p");
  await until(() => listLines(p.d, "admin_profile").includes("Same."));
  return {
    ...p,
    on: (id: string, key: string) => p.d.key(`irl.admin_profile.${id}`, key),
    lines: () => listLines(p.d, "admin_profile"),
    editing: () => p.d.screen("admin_profile").props.when?.title ?? null,
  };
}
const ASKED = "Person C is asked to accept your change before their agent uses it.";

test("a person's profile is read-only until e, and a save carries the digest shown and says that the person is asked", async () => {
  const { d, on, lines, editing } = await withPersonProfile();
  expect(lines()).toEqual(["Profile", "", "The profile of Person C.", "Last changed by the person on 2026-12-14 12:45 PM.", "", "Same.", "", "Up and Down: scroll · e: edit · r: refresh · Escape: back"]);
  expect(on("save", "ctrl+s")).toBe(false);
  on("edit", "e");
  expect(editing()).toBe("Edit the profile of Person C");
  const first = editor(d, "admin_profile");
  expect(first.initial).toBe("Same.");
  const view = d.screen("admin_profile");
  expect(JSON.stringify(view.props.children(() => view.props.when))).toContain(ASKED);
  // While editing, the screen's own keys reach the text area.
  for (const [id, key] of [["edit", "e"], ["refresh", "r"], ["down", "down"], ["up", "up"], ["page_down", "pagedown"], ["page_up", "pageup"], ["enter", "return"]] as const) expect([id, on(id, key)]).toEqual([id, false]);
  first.type("Changed.");
  on("save", "ctrl+s");
  // A second press while it is saved sends nothing more.
  on("save", "ctrl+s");
  await until(() => editing() === null);
  expect(inputs(d, "admin_put_profile")).toEqual([{ user_id: 2, id: 3, body: "Changed.", base_digest: "d" }]);
  expect(d.shown.toasts).toEqual([{ message: `Saved. ${ASKED}`, variant: "success" }]);
  expect(count(d, "admin_profile")).toBe(2);
  // Nothing changed: nothing is sent, and nobody is said to be asked.
  on("edit", "e");
  editor(d, "admin_profile");
  on("save", "ctrl+s");
  await until(() => editing() === null);
  expect(count(d, "admin_put_profile")).toBe(1);
  expect(d.shown.toasts.length).toBe(1);
  on("back", "escape");
  expect(d.route()).toMatchObject({ name: "admin_people" });
  d.cleanup();
});

test("PA-426: a refused save says who changed the profile and keeps the admin's text until they leave it", async () => {
  const { d, on, lines, editing } = await withPersonProfile((op) => (op === "admin_put_profile" ? { ok: false, code: "invalid_state", message: "The profile changed since it was read.", details: { reason: "profile_changed" } } : undefined));
  on("edit", "e");
  const area = editor(d, "admin_profile");
  area.type("x".repeat(8001));
  on("save", "ctrl+s");
  await settle();
  expect(d.shown.toasts).toEqual([{ message: tooLong(8001), variant: "error" }]);
  expect(d.shown.calls).not.toContain("admin_put_profile");
  area.type("Changed.");
  readRefusal();
  on("save", "ctrl+s");
  await until(() => d.shown.toasts.length === 2);
  expect(d.shown.toasts[1]).toEqual({ message: changedElsewhere("Last changed by the person on 2026-12-14 12:45 PM."), variant: "error" });
  // The screen behind reads the newer profile.
  expect(count(d, "admin_profile")).toBe(2);
  expect(editing()).not.toBeNull();
  // Left for the People screen and opened again, the text is still there.
  d.command("irl.admin");
  area.area.isDestroyed = true;
  d.key("irl.admin.back", "escape");
  expect(editor(d, "admin_profile").initial).toBe("Changed.");
  // Escape asks with "Keep editing" first, then discards.
  on("back", "escape");
  await until(() => titles(d).length === 1);
  expect(titles(d)).toEqual([DISCARD_TEXT.title]);
  d.key("irl.choice.press", "return");
  await settle();
  expect(editing()).not.toBeNull();
  // Escape on the question discards nothing either.
  on("back", "escape");
  await until(() => titles(d).length === 2);
  d.escape();
  await settle();
  expect(editing()).not.toBeNull();
  on("back", "escape");
  await until(() => titles(d).length === 3);
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => editing() === null);
  expect(lines()).toContain("The profile of Person C.");
  expect(d.route()).toMatchObject({ name: "admin_profile" });
  d.cleanup();
});

test("a person's profile: another admin signing in sees neither it nor the edit, and a save that answers late tells them nothing", async () => {
  let reply!: (r: unknown) => void;
  const { d, on, lines, editing, press } = await withPersonProfile((op) => (op === "admin_put_profile" ? new Promise((r) => (reply = r)) : undefined));
  on("edit", "e");
  editor(d, "admin_profile").type("Changed.");
  on("save", "ctrl+s");
  await until(() => reply !== undefined);
  on("back", "escape");
  await until(() => d.open());
  d.send(state({ account: OTHER_ADMIN }));
  expect(d.open()).toBe(false);
  expect(editing()).toBeNull();
  await until(() => lines().includes("Open a profile from the People screen."));
  expect(lines().join("\n")).not.toContain("Person C");
  expect(on("edit", "e")).toBe(false);
  // Their own edit is open when the earlier save answers, and stays.
  on("back", "escape");
  press("refresh", "r");
  await until(() => marked(d, "admin_people").length > 0);
  press("down", "down");
  press("profile", "p");
  await until(() => lines().includes("Same."));
  on("edit", "e");
  reply({ ok: true, output: PROFILE_C });
  await settle();
  expect(editing()).not.toBeNull();
  expect(d.shown.toasts).toEqual([]);
  expect(count(d, "admin_profile")).toBe(2);
  d.cleanup();
});

test("a person's profile: a reply for the person opened before is dropped, and an unsaved edit is kept when another person is opened", async () => {
  const replies: Array<() => void> = [];
  let hold = false;
  const { d, on, lines, editing, press } = await withPersonProfile((op, input) => {
    if (op !== "admin_profile") return undefined;
    const answer = { ok: true, output: { ...PROFILE_C, body: input.id === 2 ? "Own." : "Same." } };
    return hold ? new Promise((r) => replies.push(() => r(answer))) : answer;
  });
  hold = true;
  on("refresh", "r");
  await until(() => replies.length === 1);
  on("back", "escape");
  press("up", "up");
  press("profile", "p");
  await until(() => replies.length === 2);
  expect(lines().join("\n")).not.toContain("Same.");
  replies[1]!();
  await until(() => lines().includes("Own."));
  replies[0]!();
  await settle();
  expect(lines()).toContain("The profile of Person B.");
  expect(lines()).toContain("Own.");
  hold = false;
  // An edit left unsaved through the palette comes back, whoever is opened.
  on("edit", "e");
  editor(d, "admin_profile").type("Changed.");
  d.command("irl.admin");
  d.key("irl.admin.open", "1");
  await until(() => marked(d, "admin_people").length > 0);
  press("down", "down");
  press("profile", "p");
  expect(editing()).toBe("Edit the profile of Person B");
  expect(editor(d, "admin_profile").initial).toBe("Changed.");
  expect(d.shown.toasts).toEqual([{ message: "Your changes to the profile of Person B are not saved yet. Save or discard them first.", variant: "error" }]);
  // With nothing changed in it, it gives way.
  editor(d, "admin_profile").type("Own.");
  d.command("irl.admin");
  d.key("irl.admin.open", "1");
  await until(() => marked(d, "admin_people").length > 0);
  press("down", "down");
  press("profile", "p");
  expect(editing()).toBeNull();
  await until(() => lines().includes("Same."));
  expect(lines()).toContain("The profile of Person C.");
  d.cleanup();
});

test("a person's profile that cannot be read says why, and e edits nothing", async () => {
  let down = false;
  const { d, on, lines } = await withPersonProfile((op) => (down && op === "admin_profile" ? { ok: false, code: "not_found", message: "Account not found." } : undefined));
  down = true;
  on("back", "escape");
  d.key("irl.admin_people.profile", "p");
  await until(() => lines().includes("Account not found."));
  expect(lines().join("\n")).not.toContain("Same.");
  expect(on("edit", "e")).toBe(false);
  d.cleanup();
});

test("a person's profile: e opens no editor under a dialog", async () => {
  const { d, on, editing } = await withPersonProfile();
  d.send(state({ account: ADMIN_B, status: CARD() }));
  expect(d.open()).toBe(true);
  expect(on("edit", "e")).toBe(false);
  expect(editing()).toBeNull();
  d.cleanup();
});

test("a person's profile: a save that answers after its edit was discarded shows the saved text", async () => {
  let reply!: () => void;
  let body = "Same.";
  const { d, on, lines, editing } = await withPersonProfile((op, input) => {
    if (op === "admin_profile") return { ok: true, output: { ...PROFILE_C, body } };
    if (op === "admin_put_profile") return new Promise((r) => (reply = () => ((body = input.body), r({ ok: true, output: PROFILE_C }))));
    return undefined;
  });
  on("edit", "e");
  editor(d, "admin_profile").type("Changed.");
  on("save", "ctrl+s");
  await until(() => reply !== undefined);
  on("back", "escape");
  await until(() => d.open());
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => editing() === null);
  reply();
  await until(() => lines().includes("Changed."));
  expect(d.shown.toasts).toEqual([{ message: `Saved. ${ASKED}`, variant: "success" }]);
  d.cleanup();
});

test("People: a card that opens between the steps of adding a person is not replaced, and adds nobody", async () => {
  const { d, press } = await withPeople();
  for (let step = 0; step < 2; step++) {
    const n = d.shown.prompts.length;
    press("add", "a");
    await until(() => d.shown.prompts.length === n + 1);
    d.pick("Person E");
    if (step === 1) {
      await until(() => d.shown.prompts.length === n + 2);
      d.pick("0000001");
    }
    d.send(state({ account: ADMIN_B, status: CARD() }));
    await settle();
    expect([step, d.open(), d.shown.prompts.length, d.shown.selects.length]).toEqual([step, true, n + 1 + step, 0]);
    d.send(state({ account: ADMIN_B }));
    if (d.open()) d.escape();
    await settle();
  }
  expect(d.shown.calls).not.toContain("admin_create_user");
  d.cleanup();
});

test("People: a read of which one half fails keeps the list and says why", async () => {
  let down = "";
  const { d, press, text } = await withPeople((op) => (op === down ? { ok: false, code: "forbidden", message: `No ${op}.` } : undefined));
  for (down of ["admin_users", "admin_devices"]) {
    press("refresh", "r");
    await until(() => text().includes(`No ${down}.`));
    expect(marked(d, "admin_people")).toEqual(["> Person B (you) admin active 1 2026-12-14 no"]);
  }
  d.cleanup();
});

test("/profile: a save that answers after another account signed in closes no edit of theirs and tells them nothing", async () => {
  let reply!: (r: unknown) => void;
  const d = await drive({
    answer: (op) =>
      op === "save_profile" ? new Promise((r) => (reply = r)) : op === "profile" ? { ok: true, output: { accepted: ACCEPTED, current: CURRENT } } : undefined,
  });
  for (const answer of [{ ok: true, output: CURRENT }, { ok: false, code: "invalid_state", message: "No." }]) {
    d.send(state());
    d.command("irl.profile");
    await settle();
    d.key("irl.profile.edit", "e");
    editor(d).type("Changed.");
    d.key("irl.profile.save", "ctrl+s");
    await settle();
    d.send(state({ account: OTHER }));
    await settle();
    d.key("irl.profile.edit", "e");
    const reads = count(d, "profile");
    reply(answer);
    await settle();
    expect(screenLines(d)).toBeNull();
    expect(d.shown.toasts).toEqual([]);
    expect(count(d, "profile")).toBe(reads);
  }
  d.cleanup();
});

test("/profile and a person's profile read again after the editor is left or saved, and Enter starts a new line", async () => {
  const own = (await withProfile({ accepted: ACCEPTED, current: CURRENT })).d;
  own.command("irl.profile");
  await settle();
  const { d, on } = await withPersonProfile();
  const screens = [
    { d: own, name: "profile", op: "profile", key: (id: string, k: string) => own.key(`irl.profile.${id}`, k) },
    { d, name: "admin_profile", op: "admin_profile", key: on },
  ];
  for (const s of screens) {
    let reads = count(s.d, s.op);
    s.key("edit", "e");
    const e = editor(s.d, s.name);
    let lines = 0;
    e.area.newLine = () => void lines++;
    const view = s.d.screen(s.name);
    const area = find(view.props.children(() => view.props.when), (x) => x.type === "textarea")!;
    area.props.ref(e.area);
    area.props.onSubmit();
    expect(lines).toBe(1);
    s.key("back", "escape");
    await settle();
    expect([s.name, count(s.d, s.op)]).toEqual([s.name, ++reads]);
    s.key("edit", "e");
    editor(s.d, s.name).type("Changed.");
    s.key("save", "ctrl+s");
    await settle();
    expect([s.name, count(s.d, s.op)]).toEqual([s.name, ++reads]);
    s.d.cleanup();
  }
});

const BOOKED = (id: number, owner: number, name: string, start: number, end: number, over: object = {}) => ({ ...booking(id, name, at(start), at(end)), owner_user_id: owner, charged_ms: 0, ...over });
const HOUR = 60 * MIN;
const TURN_OF_C = { id: 4, holder_user_id: 3, holder_display_name: "Person C", kind: "walk_up", started_at: at(-HOUR) };
const BLOCK_7 = { id: 7, start_at: at(26 * HOUR), end_at: at(28 * HOUR), removed_at: null as string | null };

/** Person B, an admin, on the Bookings screen with two bookings, the second one over, and a block. `answer` goes first. */
async function withAdminBookings(answer: (op: string, input: any) => unknown = () => undefined) {
  const data = {
    users: [PERSON(2, "Person B", { role: "admin" }), PERSON(3, "Person C")],
    bookings: [BOOKED(1, 3, "Person C", HOUR, 2 * HOUR), BOOKED(2, 2, "Person B", 3 * HOUR, 4 * HOUR, { state: "cancelled", end_reason: "owner" })],
    turn: null as object | null,
    now: at(0),
    maintenance: { mode: false, blocks: [BLOCK_7] },
  };
  const { d } = await withRecords("admin", (op, input) => {
    const first = answer(op, input);
    if (first !== undefined) return first;
    if (op === "admin_users") return { ok: true, output: { users: [...data.users] } };
    if (op === "admin_bookings") return { ok: true, output: { bookings: [...data.bookings] } };
    if (op === "admin_current_turn") return { ok: true, output: { turn: data.turn, now: data.now, time_zone: LAB } };
    if (op === "admin_maintenance") return { ok: true, output: { ...data.maintenance } };
    if (op === "admin_add_block") return { ok: true, output: { block: BLOCK_7, cancelled_booking_ids: [1, 5] } };
    return undefined;
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "3");
  await until(() => marked(d, "admin_bookings").length > 0);
  return {
    d,
    data,
    press: (id: string, key: string) => d.key(`irl.admin_bookings.${id}`, key),
    text: () => listLines(d, "admin_bookings").join("\n"),
    question: () => d.shown.renders.at(-1)!().props.text() as { title: string; lines: string[]; buttons: string[] },
    /** Presses the first button, which is not the one selected. */
    yes: () => {
      expect(chosen(d)).toMatch(/^(Keep it|Not now)$/);
      d.key("irl.choice.left", "left");
      expect(chosen(d)).not.toMatch(/^(Keep it|Not now)$/);
      d.key("irl.choice.press", "return");
    },
    changes: () => d.shown.inputs.filter((i) => /admin_(cancel|end|set|add|remove)_/.test(i.op)),
  };
}
const BOOKING_CHANGES = [["cancel", "x"], ["end_turn", "e"], ["mode", "m"], ["block", "b"]] as const;

test("Bookings: the days follow the service's clock, and [ and ] move them by a week from the first row", async () => {
  const { d, data, press, text } = await withAdminBookings();
  const days = (from: string, to: string) => ({ from: `${from}T06:00:00.000Z`, to: `${to}T06:00:00.000Z` });
  expect(inputs(d, "admin_bookings")).toEqual([days("2026-12-13", "2026-12-22")]);
  expect(text()).toContain("Bookings from 2026-12-13 to 2026-12-21");
  expect(marked(d, "admin_bookings")).toEqual(["> Mon 14 2:45 PM to 3:45 PM Person C"]);
  press("down", "down");
  press("later", "]");
  // Not before the days asked for are shown.
  expect([press("later", "]"), press("earlier", "[")]).toEqual([false, false]);
  await until(() => text().includes("Bookings from 2026-12-20 to 2026-12-28"));
  expect(inputs(d, "admin_bookings")[1]).toEqual(days("2026-12-20", "2026-12-29"));
  expect(marked(d, "admin_bookings")).toEqual(["> Mon 14 2:45 PM to 3:45 PM Person C"]);
  press("earlier", "[");
  await until(() => text().includes("Bookings from 2026-12-13"));
  press("earlier", "[");
  await until(() => text().includes("Bookings from 2026-12-06"));
  // The laptop's clock and an old status are days behind the service's. A new visit starts at this week again.
  data.now = at(3 * 24 * HOUR);
  d.key("irl.admin_bookings.back", "escape");
  d.key("irl.admin.open", "3");
  await until(() => text().includes("Bookings from 2026-12-16"));
  press("earlier", "[");
  await until(() => text().includes("Bookings from 2026-12-09"));
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => text().includes("Bookings from 2026-12-16"));
  d.cleanup();
});

test("Bookings: x asks with Keep it selected, then cancels the booking or removes the block for the account shown", async () => {
  let refuse = false;
  const ENDED = { ok: false, code: "invalid_state", message: "This booking can no longer be cancelled." };
  const { d, data, press, question, yes, changes } = await withAdminBookings((op) => (refuse && op === "admin_cancel_booking" ? ENDED : undefined));
  press("cancel", "x");
  await until(() => titles(d).length === 1);
  expect(question()).toMatchObject({ title: "Cancel this booking?", buttons: ["Cancel the booking", "Keep it"] });
  expect(asked(question())).toStartWith("Cancel Person C's booking on Mon 14, 2:45 PM to 3:45 PM?");
  d.key("irl.choice.press", "return");
  await settle();
  expect(changes()).toEqual([]);
  // Review Focus 3: a refusal is a toast in the service's words, and the list is read again.
  refuse = true;
  press("cancel", "x");
  await until(() => titles(d).length === 2);
  const reads = count(d, "admin_maintenance");
  yes();
  await until(() => count(d, "admin_maintenance") === reads + 1);
  expect(changes()).toEqual([{ op: "admin_cancel_booking", input: { user_id: 2, id: 1 } }]);
  expect(d.shown.toasts).toEqual([{ message: ENDED.message, variant: "error" }]);
  await settle();
  // One that is over asks nothing, nor does a removed block.
  press("down", "down");
  press("cancel", "x");
  expect(d.shown.toasts.at(-1)).toMatchObject({ message: "This booking has ended or was cancelled, so there is nothing to cancel." });
  press("down", "down");
  expect(marked(d, "admin_bookings")).toEqual(["> Tue 15 3:45 PM to 5:45 PM planned"]);
  press("cancel", "x");
  await until(() => titles(d).length === 3);
  expect(question()).toMatchObject({ title: "Remove this block?", buttons: ["Remove the block", "Keep it"] });
  data.maintenance.blocks = [{ ...BLOCK_7, removed_at: at(0) }];
  yes();
  await until(() => marked(d, "admin_bookings").join().endsWith("removed"));
  expect(changes().slice(1)).toEqual([{ op: "admin_remove_block", input: { user_id: 2, id: 7 } }]);
  press("cancel", "x");
  await settle();
  expect(d.shown.toasts.at(-1)).toMatchObject({ message: "This block is already removed." });
  expect([titles(d).length, changes().length]).toEqual([3, 2]);
  d.cleanup();
});

test("Bookings: e asks about the holder it has just read, and ends that turn only", async () => {
  const GONE = { ok: false, code: "invalid_state", message: "That turn is no longer current." };
  const { d, data, press, question, yes, changes } = await withAdminBookings((op) => (op === "admin_end_turn" ? GONE : undefined));
  press("end_turn", "e");
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: "No one holds the machine.", variant: "info" });
  expect(d.open()).toBe(false);
  data.turn = TURN_OF_C;
  press("end_turn", "e");
  await until(() => titles(d).length === 1);
  expect(question()).toMatchObject({ title: "End this turn?", buttons: ["End the turn", "Keep it"] });
  expect(asked(question())).toStartWith("End Person C's walk-up turn, held since 12:45 PM?");
  expect(asked(question())).toEndWith("An unattended agent is not stopped: if nobody waits, it takes the machine again.");
  // It changes hands while the question is open.
  data.turn = { ...TURN_OF_C, id: 5, holder_user_id: 2, holder_display_name: "Person B" };
  const reads = count(d, "admin_bookings");
  yes();
  await until(() => count(d, "admin_bookings") === reads + 1);
  expect(changes()).toEqual([{ op: "admin_end_turn", input: { user_id: 2, turn_id: 4 } }]);
  expect(d.shown.toasts.at(-1)).toEqual({ message: GONE.message, variant: "error" });
  d.cleanup();
});

test("Bookings: with several open turns e asks which one first, and ends the turn picked", async () => {
  const TURN_OF_B = { ...TURN_OF_C, id: 5, holder_user_id: 2, holder_display_name: "Person B", kind: "booked" };
  let turns = [TURN_OF_C, TURN_OF_B];
  const { d, press, text, question, yes, changes } = await withAdminBookings((op) =>
    op === "admin_current_turn" ? { ok: true, output: { turn: turns[0], turns, now: at(0), time_zone: LAB } } : undefined,
  );
  const holders = [holder("Person C", { started_at: at(-HOUR) }), holder("Person B", { kind: "booked" })];
  d.send(state({ account: ADMIN_B, status: status({ machine: { capacity: 4, holders } }) }));
  await until(() => text().includes("Now: 2 of 4 seats in use: Person C,"));
  press("end_turn", "e");
  await until(() => d.shown.selects.length === 1);
  const select = d.shown.selects[0] as { title: string; options: Array<{ title: string; value: unknown }> };
  expect([select.title, ...select.options.map((o) => o.title)]).toEqual(["End which turn?", "Person C, walk-up turn since 12:45 PM", "Person B, booked turn since 12:45 PM"]);
  // Closing the select ends nothing.
  d.escape();
  await settle();
  expect([titles(d), changes()]).toEqual([[], []]);
  press("end_turn", "e");
  await until(() => d.shown.selects.length === 2);
  d.pick((d.shown.selects[1] as typeof select).options[1]!.value);
  await until(() => titles(d).length === 1);
  expect(asked(question())).toStartWith("End Person B's booked turn");
  expect(asked(question())).toContain("their seat passes on");
  yes();
  await until(() => changes().length === 1);
  expect(changes()).toEqual([{ op: "admin_end_turn", input: { user_id: 2, turn_id: 5 } }]);
  await settle();
  // One open turn: straight to the question.
  turns = [TURN_OF_B];
  press("end_turn", "e");
  await until(() => titles(d).length === 2);
  expect(d.shown.selects).toHaveLength(2);
  // The other questions follow the seats too.
  d.escape();
  await settle();
  press("mode", "m");
  await until(() => titles(d).length === 3);
  expect(asked(question())).toContain("Every current turn ends");
  d.cleanup();
});

test("Bookings: e and b say why they could not read, and ask nothing", async () => {
  let down = "";
  const { d, press } = await withAdminBookings((op) => (op === down ? { ok: false, code: "forbidden", message: `No ${op}.` } : undefined));
  down = "admin_current_turn";
  for (const [id, key] of [["end_turn", "e"], ["block", "b"]] as const) {
    const n = d.shown.toasts.length;
    press(id, key);
    await until(() => d.shown.toasts.length === n + 1);
    expect(d.shown.toasts.at(-1)).toEqual({ message: "No admin_current_turn.", variant: "error" });
    await settle();
  }
  // Without the bookings it would cancel, a block is not asked about.
  down = "admin_bookings";
  press("block", "b");
  for (const [i, value] of ["2026-12-15", Date.parse("2026-12-15T15:00:00Z"), Date.parse("2026-12-15T16:00:00Z")].entries()) {
    await until(() => d.shown.selects.length === i + 1);
    d.pick(value);
  }
  await until(() => d.shown.toasts.length === 3);
  await settle();
  expect([d.open(), titles(d)]).toEqual([false, []]);
  expect(d.shown.calls).not.toContain("admin_add_block");
  d.cleanup();
});

test("Bookings: m turns maintenance mode on and off after asking", async () => {
  const { d, data, press, text, question, yes, changes } = await withAdminBookings();
  press("mode", "m");
  await until(() => titles(d).length === 1);
  expect(question().buttons).toEqual(["Turn it on", "Not now"]);
  expect(asked(question())).toStartWith("Turn maintenance mode on?");
  data.maintenance.mode = true;
  yes();
  await until(() => text().includes("Maintenance mode: on."));
  press("mode", "m");
  await until(() => titles(d).length === 2);
  expect(question().buttons).toEqual(["Turn it off", "Not now"]);
  d.key("irl.choice.press", "return");
  await settle();
  press("mode", "m");
  await until(() => titles(d).length === 3);
  yes();
  await until(() => changes().length === 2);
  expect(changes().map((c) => c.input)).toEqual([{ user_id: 2, on: true }, { user_id: 2, on: false }]);
  d.cleanup();
});

test("Bookings: b asks for the day, the start and the end, shows what it would cancel, and reports what it did", async () => {
  const { d, data, press, question, yes, changes } = await withAdminBookings();
  // The choices follow the service's clock at the key press, not the laptop's, an old status or the last read.
  data.now = "2026-12-16T15:07:30.000Z";
  data.bookings = [BOOKED(8, 3, "Person C", 45 * HOUR, 46 * HOUR), BOOKED(9, 2, "Person B", 45 * HOUR, 46 * HOUR, { state: "cancelled" })];
  press("block", "b");
  await until(() => d.shown.selects.length === 1);
  const options = () => d.shown.selects.at(-1)!.options as Array<{ title: string; value: unknown }>;
  expect([d.shown.selects[0]!.title, options().length, options()[0]]).toEqual(["Block out which day?", 14, { title: "Wed 16", value: "2026-12-16" }]);
  d.pick("2026-12-16");
  await until(() => d.shown.selects.length === 2);
  expect(options().slice(0, 2)).toEqual([{ title: "Now", value: "now" }, { title: "9:15 AM", value: Date.parse("2026-12-16T15:15:00Z") }]);
  d.pick("now");
  await until(() => d.shown.selects.length === 3);
  const end = Date.parse("2026-12-16T18:00:00Z");
  expect(options()[0]!.title).toBe("9:15 AM");
  d.pick(end);
  await until(() => titles(d).length === 1);
  expect(inputs(d, "admin_bookings").at(-1)).toEqual({ from: "2026-12-16T15:07:00.000Z", to: "2026-12-16T18:00:00.000Z" });
  expect(question().title).toBe("Block out time");
  expect(question().lines.slice(0, 3)).toEqual(["Block out now to Wed 16, 12:00 PM?", "1 booking overlaps it and will be cancelled:", "Wed 16 10:45 AM to 11:45 AM, Person C"]);
  yes();
  await until(() => d.shown.toasts.length === 1);
  expect(changes()).toEqual([{ op: "admin_add_block", input: { user_id: 2, start_at: "now", end_at: "2026-12-16T18:00:00.000Z" } }]);
  expect(d.shown.toasts[0]).toEqual({ message: "Maintenance block added. 2 bookings were cancelled.", variant: "success" });
  // A start on a quarter hour is sent as its time.
  press("block", "b");
  await until(() => d.shown.selects.length === 4);
  d.pick("2026-12-17");
  await until(() => d.shown.selects.length === 5);
  d.pick(Date.parse("2026-12-17T15:00:00Z"));
  await until(() => d.shown.selects.length === 6);
  d.pick(Date.parse("2026-12-17T16:00:00Z"));
  await until(() => titles(d).length === 2);
  yes();
  await until(() => changes().length === 2);
  expect(changes()[1]!.input).toEqual({ user_id: 2, start_at: "2026-12-17T15:00:00.000Z", end_at: "2026-12-17T16:00:00.000Z" });
  d.cleanup();
});

test("Bookings: another account, Escape or a card at any step of a block adds none and asks no more", async () => {
  const { d, press, changes } = await withAdminBookings();
  const answers = ["2026-12-15", Date.parse("2026-12-15T15:00:00Z"), Date.parse("2026-12-15T16:00:00Z")];
  for (const how of ["account", "escape", "card"] as const) {
    for (let step = 0; step < 4; step++) {
      const [n, asks] = [d.shown.selects.length, titles(d).length];
      press("block", "b");
      for (let i = 0; i < Math.min(step, 3); i++) {
        await until(() => d.shown.selects.length === n + i + 1);
        d.pick(answers[i]);
      }
      await until(() => (step < 3 ? d.shown.selects.length === n + step + 1 : titles(d).length === asks + 1));
      if (how === "escape") d.escape();
      else {
        if (step < 3) d.pick(answers[step]);
        else (d.key("irl.choice.left", "left"), how === "account" && d.key("irl.choice.press", "return"));
        d.send(state(how === "account" ? { account: OTHER_ADMIN } : { account: ADMIN_B, status: CARD() }));
      }
      await settle();
      expect([how, step, d.shown.selects.length]).toEqual([how, step, n + Math.min(step + 1, 3)]);
      expect([how, step, changes()]).toEqual([how, step, []]);
      d.send(state({ account: ADMIN_B }));
      if (d.open()) d.escape();
      await until(() => marked(d, "admin_bookings").length > 0);
      await settle();
    }
  }
  d.cleanup();
});

test("Bookings: an answer given just before another account signs in changes nothing", async () => {
  const { d, data, press, yes, changes } = await withAdminBookings();
  data.turn = TURN_OF_C;
  for (const [id, key] of BOOKING_CHANGES.slice(0, 3)) {
    const n = titles(d).length;
    press(id, key);
    await until(() => titles(d).length === n + 1);
    yes();
    d.send(state({ account: OTHER_ADMIN }));
    await settle();
    d.send(state({ account: ADMIN_B }));
    await until(() => marked(d, "admin_bookings").length > 0);
  }
  expect(changes()).toEqual([]);
  d.cleanup();
});

test("Bookings: a second key press while an action runs does nothing, a late answer is dropped, and no dialog replaces another", async () => {
  let held: Array<(r: unknown) => void> | null = null;
  const { d, press, changes } = await withAdminBookings((op) => (held && op === "admin_current_turn" ? new Promise((r) => held!.push(r)) : undefined));
  held = [];
  press("end_turn", "e");
  for (const [id, key] of BOOKING_CHANGES) expect([id, press(id, key)]).toEqual([id, false]);
  await until(() => held!.length === 1);
  // Another account is not kept waiting by it, and sees nothing of it, whatever it answers.
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => held!.length === 2);
  held[0]!({ ok: true, output: { turn: TURN_OF_C, now: at(0), time_zone: LAB } });
  await settle();
  expect([d.open(), d.shown.toasts]).toEqual([false, []]);
  held[1]!({ ok: true, output: { turn: null, now: at(0), time_zone: LAB } });
  await until(() => marked(d, "admin_bookings").length > 0);
  // The action of an account that left, still unanswered, keeps no key of the next one.
  press("end_turn", "e");
  await until(() => held!.length === 3);
  d.send(state({ account: ADMIN_B }));
  await until(() => held!.length === 4);
  held[3]!({ ok: true, output: { turn: null, now: at(0), time_zone: LAB } });
  await until(() => marked(d, "admin_bookings").length > 0);
  press("mode", "m");
  await until(() => d.open());
  d.escape();
  await settle();
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => held!.length === 5);
  held[4]!({ ok: true, output: { turn: null, now: at(0), time_zone: LAB } });
  await until(() => marked(d, "admin_bookings").length > 0);
  // A card that opens while the turn is read stays.
  press("end_turn", "e");
  await until(() => held!.length === 6);
  d.send(state({ account: OTHER_ADMIN, status: CARD() }));
  const dialogs = d.shown.dialogs;
  held[5]!({ ok: true, output: { turn: TURN_OF_C, now: at(0), time_zone: LAB } });
  await settle();
  for (const [id, key] of BOOKING_CHANGES) expect([id, press(id, key)]).toEqual([id, false]);
  await settle();
  // Nor does x on a booking that is over say anything under it.
  press("down", "down");
  expect(press("cancel", "x")).toBe(false);
  expect([d.shown.dialogs, d.open(), d.shown.selects, d.shown.toasts, changes()]).toEqual([dialogs, true, [], [], []]);
  d.cleanup();
});

test("Bookings: two people with one name are told apart in the list, the now line and every question", async () => {
  const { d, data, press, text, question } = await withAdminBookings();
  data.users.push(PERSON(12, "Person C"));
  data.turn = { ...TURN_OF_C, holder_user_id: 12 };
  const held = status({ machine: { state: "held", holder: { display_name: "Person C" }, turn: { kind: "walk_up", started_at: at(-HOUR) }, phase: "walk_up" } });
  d.send(state({ account: ADMIN_B, status: held }));
  press("refresh", "r");
  await until(() => text().includes("Person C (account 3)"));
  expect(text()).toContain("Now: in use by Person C (account 12), walk-up turn since 12:45 PM.");
  press("cancel", "x");
  await until(() => titles(d).length === 1);
  expect(asked(question())).toStartWith("Cancel Person C (account 3)'s booking");
  d.escape();
  await settle();
  press("end_turn", "e");
  await until(() => titles(d).length === 2);
  expect(asked(question())).toStartWith("End Person C (account 12)'s walk-up turn");
  d.escape();
  await settle();
  press("block", "b");
  for (const [i, value] of ["2026-12-14", "now", NOW + 2 * HOUR].entries()) {
    await until(() => d.shown.selects.length === i + 1);
    d.pick(value);
  }
  await until(() => titles(d).length === 3);
  expect(question().lines.join(" ")).toContain("Person C (account 3)");
  d.cleanup();
});

test("Bookings: without a status the times stay in the lab's zone, and a read of which one part fails keeps the list", async () => {
  let down = "";
  const { d, press, text } = await withAdminBookings((op) => (op === down ? { ok: false, code: "forbidden", message: `No ${op}.` } : undefined));
  d.send(state({ account: ADMIN_B, status: null, service: "client_too_old" }));
  expect(text()).toContain("Now: not known.");
  expect(text()).toContain("Times are in the lab's zone, America/Chicago.");
  for (down of ["admin_current_turn", "admin_bookings", "admin_maintenance", "admin_users"]) {
    press("refresh", "r");
    await until(() => text().includes(`No ${down}.`));
    expect(marked(d, "admin_bookings")).toEqual(["> Mon 14 2:45 PM to 3:45 PM Person C"]);
  }
  d.cleanup();
});

test("Bookings: the bookings a block would cancel, read for an account that has signed out since, open no question and say nothing", async () => {
  for (const answer of [{ ok: true, output: { bookings: [] } }, { ok: false, code: "forbidden", message: "No bookings." }]) {
    let held: ((r: unknown) => void) | null = null;
    let hold = false;
    const { d, press } = await withAdminBookings((op) => (hold && op === "admin_bookings" ? ((hold = false), new Promise((r) => (held = r))) : undefined));
    press("block", "b");
    for (const [i, value] of ["2026-12-14", "now", NOW + 2 * HOUR].entries()) {
      await until(() => d.shown.selects.length === i + 1);
      hold = i === 2;
      d.pick(value);
    }
    await until(() => held !== null);
    d.send(state({ account: OTHER_ADMIN }));
    held!(answer);
    await settle();
    expect([d.open(), titles(d), d.shown.toasts]).toEqual([false, [], []]);
    d.cleanup();
  }
});

test("Bookings: the now line names another day whether the status or the read is the newer one", async () => {
  const { d, data, press, text } = await withAdminBookings();
  const held = (now: string) => status({ now, machine: { state: "held", holder: { display_name: "Person C" }, turn: { kind: "walk_up", started_at: at(-HOUR) }, phase: "walk_up" } });
  d.send(state({ account: ADMIN_B, status: held(at(0)) }));
  expect(text()).toContain("turn since 12:45 PM.");
  d.send(state({ account: ADMIN_B, status: held(at(24 * HOUR)) }));
  expect(text()).toContain("turn since Mon 14, 12:45 PM.");
  d.send(state({ account: ADMIN_B, status: held(at(0)) }));
  data.now = at(24 * HOUR);
  press("refresh", "r");
  await until(() => text().includes("turn since Mon 14, 12:45 PM."));
  d.cleanup();
});

test("Review Focus 3: x reads the booking again, asks about it as it is now, and cancels nothing that is over or could not be read", async () => {
  let answer: ((op: string) => unknown) | null = null;
  const { d, data, press, text, question, yes, changes } = await withAdminBookings((op) => answer?.(op));
  // It started and was extended since the list was read.
  data.bookings = [BOOKED(8, 2, "Person B", 0, HOUR), BOOKED(1, 3, "Person C", HOUR, 4 * HOUR, { state: "active" })];
  press("cancel", "x");
  await until(() => titles(d).length === 1);
  expect(inputs(d, "admin_bookings").at(-1)).toEqual({ from: at(HOUR), to: at(2 * HOUR) });
  expect(asked(question())).toStartWith("Cancel Person C's booking on Mon 14, 2:45 PM to 5:45 PM?");
  expect(asked(question())).toEndWith("Their turn ends after the handover grace.");
  d.escape();
  await settle();
  // It ended, or is gone: the screen says so and reads the list again.
  for (const now of [[BOOKED(1, 3, "Person C", HOUR, 2 * HOUR, { state: "completed" })], []]) {
    const [toasts, reads] = [d.shown.toasts.length, count(d, "admin_maintenance")];
    data.bookings = now;
    press("cancel", "x");
    await until(() => count(d, "admin_maintenance") === reads + 1);
    expect(d.shown.toasts.slice(toasts)).toEqual([{ message: "This booking has ended or was cancelled, so there is nothing to cancel.", variant: "error" }]);
    data.bookings = [BOOKED(1, 3, "Person C", HOUR, 4 * HOUR, { state: "active" })];
    press("refresh", "r");
    await until(() => text().includes("under way"));
    press("page_up", "pageup");
    await settle();
  }
  // A read that fails says why.
  answer = (op) => (op === "admin_bookings" ? { ok: false, code: "forbidden", message: "No bookings." } : undefined);
  press("cancel", "x");
  await until(() => d.shown.toasts.length === 3);
  expect(d.shown.toasts[2]).toEqual({ message: "No bookings.", variant: "error" });
  await settle();
  expect([d.open(), titles(d).length]).toEqual([false, 1]);
  // While it is read a second x does nothing, and for another account it asks nothing.
  const held: Array<(r: unknown) => void> = [];
  answer = (op) => (op === "admin_bookings" ? new Promise((r) => held.push(r)) : undefined);
  press("cancel", "x");
  expect(press("cancel", "x")).toBe(false);
  await until(() => held.length === 1);
  answer = null;
  d.send(state({ account: OTHER_ADMIN }));
  held[0]!({ ok: true, output: { bookings: data.bookings } });
  await until(() => marked(d, "admin_bookings").length > 0);
  await settle();
  expect([d.open(), titles(d).length, held.length, d.shown.toasts.length]).toEqual([false, 1, 1, 3]);
  // A booking under way in the list is cancelled too.
  press("cancel", "x");
  await until(() => titles(d).length === 2);
  yes();
  await until(() => changes().length === 1);
  expect(changes()[0]!.input).toEqual({ user_id: 99, id: 1 });
  d.cleanup();
});

test("Bookings: a refused block shows only the service's words", async () => {
  const PAST = { ok: false, code: "invalid_request", message: "A block starts no earlier than the current minute." };
  const { d, press, yes } = await withAdminBookings((op) => (op === "admin_add_block" ? PAST : undefined));
  press("block", "b");
  for (const [i, value] of ["2026-12-14", NOW + 15 * MIN, NOW + HOUR].entries()) {
    await until(() => d.shown.selects.length === i + 1);
    d.pick(value);
  }
  await until(() => titles(d).length === 1);
  const reads = count(d, "admin_maintenance");
  yes();
  await until(() => count(d, "admin_maintenance") === reads + 1);
  await settle();
  expect(d.shown.toasts).toEqual([{ message: PAST.message, variant: "error" }]);
  d.cleanup();
});

/** Person B, an admin, on the Settings screen. A change answers as the service does, and `answer` goes first. */
async function withSettings(answer: (op: string, input: any) => unknown = () => undefined) {
  const values = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default])) as Record<SettingKey, unknown>;
  const output = () => ({ settings: { ...values }, catalog: JSON.parse(JSON.stringify(settingsCatalog(values))), client_version: "0.3.0" });
  const { d } = await withRecords("admin", (op, input) => {
    const first = answer(op, input);
    if (first !== undefined) return first;
    if (op === "admin_settings") return { ok: true, output: output() };
    if (op === "admin_set_setting") return (values[input.key as SettingKey] = input.value), { ok: true, output: output() };
    return undefined;
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "7");
  await until(() => marked(d, "admin_settings").length > 0);
  const press = (id: string, key: string) => d.key(`irl.admin_settings.${id}`, key);
  return {
    d,
    values,
    press,
    text: () => listLines(d, "admin_settings").join("\n"),
    select(key: SettingKey) {
      for (let i = 0; i < 5; i++) press("page_up", "pageup");
      while (!listLines(d, "admin_settings").includes(key)) {
        const before = marked(d, "admin_settings")[0];
        press("down", "down");
        if (marked(d, "admin_settings")[0] === before) throw new Error(`no setting ${key}`);
      }
    },
    /** Answers the prompt on screen once the `n`th has opened. */
    async type(n: number, text: string) {
      await until(() => d.shown.prompts.length === n && d.open());
      d.pick(text);
    },
    sent: () => inputs(d, "admin_set_setting"),
    question: () => d.shown.renders.at(-1)!().props.text() as { title: string; lines: string[]; buttons: string[] },
    editing: () => d.screen("admin_settings").props.when?.title ?? null,
  };
}

test("Settings: Enter edits the selected setting from its current value, and d restores the default", async () => {
  const { d, press, type, sent, text } = await withSettings();
  expect(marked(d, "admin_settings")).toEqual(["> Daily booking cap 300 minutes (default)"]);
  expect(text()).toContain("Enter: edit · d: restore the default");
  press("enter", "return");
  expect(d.shown.prompts[0]).toMatchObject({ title: "Daily booking cap", description: "From 15 to 1,440 minutes.", value: "300" });
  await type(1, "240");
  await until(() => marked(d, "admin_settings")[0] === "> Daily booking cap 240 minutes");
  expect(sent()).toEqual([{ user_id: 2, key: "booking.daily_cap_minutes", value: 240 }]);
  // The same value again, or a closed prompt, sends nothing.
  press("enter", "return");
  await type(2, "240");
  await settle();
  press("enter", "return");
  await until(() => d.open());
  d.escape();
  await settle();
  expect(sent()).toHaveLength(1);
  press("default", "d");
  await until(() => marked(d, "admin_settings")[0] === "> Daily booking cap 300 minutes (default)");
  expect(sent()[1]).toEqual({ user_id: 2, key: "booking.daily_cap_minutes", value: 300 });
  expect(press("default", "d")).toBe(false);
  expect([d.shown.toasts, titles(d)]).toEqual([[], []]);
  d.cleanup();
});

test("Settings: a refused value or a wrong format is explained, and asked for again from what was typed", async () => {
  let details: object = { constraint: "step_divides_cap" };
  let refuse = true;
  const { d, press, type, sent } = await withSettings((op) => (refuse && op === "admin_set_setting" ? { ok: false, code: "invalid_request", message: "Refused.", details } : undefined));
  press("enter", "return");
  await type(1, "5 hours");
  await until(() => d.shown.prompts.length === 2);
  expect(d.shown.prompts[1]).toMatchObject({ title: "Daily booking cap", description: "Write a whole number, such as 300.", value: "5 hours" });
  expect(sent()).toEqual([]);
  const reads = count(d, "admin_settings");
  await type(2, "100");
  await until(() => d.shown.prompts.length === 3);
  // One read for the question, and one more that brings the list up to date after the refusal.
  expect(count(d, "admin_settings")).toBe(reads + 2);
  const rule = "The daily cap must be a whole number of booking steps.";
  expect(d.shown.prompts[2]).toMatchObject({ description: rule, value: "100" });
  details = { key: "booking.daily_cap_minutes" };
  await type(3, "5");
  await until(() => d.shown.prompts.length === 4);
  expect(d.shown.prompts[3]).toMatchObject({ description: "Refused. From 15 to 1,440 minutes.", value: "5" });
  expect(d.shown.toasts.map((t: any) => t.message)).toEqual(["Write a whole number, such as 300.", rule, "Refused. From 15 to 1,440 minutes."]);
  refuse = false;
  // The same value again is sent again: what refused it may have changed.
  await type(4, "5");
  await until(() => marked(d, "admin_settings")[0] === "> Daily booking cap 5 minutes");
  // d has nothing typed to keep, and says why it was refused.
  refuse = true;
  details = { constraint: "step_divides_cap" };
  press("default", "d");
  await until(() => d.shown.toasts.length === 4);
  expect(d.shown.toasts[3]).toEqual({ message: rule, variant: "error" });
  await settle();
  expect(d.shown.prompts).toHaveLength(4);
  d.cleanup();
});

test("Settings: a change that cannot be undone asks first with Keep it selected, about the value as it is now", async () => {
  const { d, values, press, select, type, sent, question } = await withSettings();
  select("retention.requests_days");
  // Another admin keeps them for longer since the list was read.
  values["retention.requests_days"] = 365;
  press("enter", "return");
  await type(1, "100");
  await until(() => titles(d).length === 1);
  expect(asked(question())).toStartWith("Keep request records for 100 days instead of 365?");
  expect(question()).toMatchObject({ title: "Change this setting?", buttons: ["Change it", "Keep it"] });
  d.key("irl.choice.press", "return");
  await settle();
  expect(sent()).toEqual([]);
  press("enter", "return");
  await type(2, "100");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => sent().length === 1);
  expect(sent()).toEqual([{ user_id: 2, key: "retention.requests_days", value: 100 }]);
  // The default is asked about by the same rules.
  await until(() => marked(d, "admin_settings")[0]!.endsWith("100 days"));
  press("default", "d");
  await until(() => titles(d).length === 3);
  expect(asked(question())).toStartWith("Keep request records for 90 days instead of 100?");
  d.escape();
  // Review Focus 5: the client's own version comes from the server part.
  select("client.min_version");
  await settle();
  press("enter", "return");
  expect(d.shown.prompts.at(-1)).toMatchObject({ value: "" });
  await type(3, "0.4.0");
  await until(() => titles(d).length === 4);
  expect(asked(question())).toContain("This client is version 0.3.0.");
  d.cleanup();
});

test("Settings: an emptied prompt sets no value, and one left as it was changes nothing, whatever is set since", async () => {
  const { d, values, press, select, type, sent } = await withSettings();
  values["client.min_version"] = "0.4.0";
  press("refresh", "r");
  await settle();
  select("client.min_version");
  press("enter", "return");
  expect(d.shown.prompts[0]).toMatchObject({ value: "0.4.0" });
  await type(1, "");
  await until(() => marked(d, "admin_settings")[0]!.endsWith("none (default)"));
  expect(sent()).toEqual([{ user_id: 2, key: "client.min_version", value: null }]);
  expect(titles(d)).toEqual([]);
  // Another admin set 240 while this list still shows 300.
  select("booking.daily_cap_minutes");
  values["booking.daily_cap_minutes"] = 240;
  press("enter", "return");
  await type(2, "300");
  await until(() => marked(d, "admin_settings")[0] === "> Daily booking cap 240 minutes");
  expect(sent()).toHaveLength(1);
  d.cleanup();
});

test("Review Focus 3: a text that another admin changed since it was opened is replaced only by a second save", async () => {
  const { d, values, press, select, sent, editing, text } = await withSettings();
  const key = "notice.usage_rules_text";
  select(key);
  press("enter", "return");
  const area = editor(d, "admin_settings");
  const save = async (toasts: number) => {
    readRefusal();
    press("save", "ctrl+s");
    await settle();
    expect(d.shown.toasts).toEqual(Array(toasts).fill({ message: "Another admin changed this text since you opened it. Save again to replace it with yours, or press Escape to leave yours and see it.", variant: "error" }));
  };
  area.type("Mine.");
  values[key] = "Theirs.";
  await save(1);
  expect([sent(), editing()]).toEqual([[], "Usage rules"]);
  // Changed once more: the second save knows nothing of that text either.
  values[key] = "Theirs again.";
  await save(2);
  expect([sent(), editing()]).toEqual([[], "Usage rules"]);
  await save(2);
  expect([sent(), editing()]).toEqual([[{ user_id: 2, key, value: "Mine." }], null]);
  // Saved as it was opened, it leaves the other admin's text and shows it.
  press("enter", "return");
  editor(d, "admin_settings");
  values[key] = "Newer.";
  await save(2);
  expect([sent().length, editing()]).toEqual([1, null]);
  expect(text()).toContain("6 characters: Newer.");
  d.cleanup();
});

test("Settings: a text opens in the text area, which keeps it until it is saved", async () => {
  let refuse = true;
  const { d, press, select, sent, editing, text } = await withSettings((op) => (refuse && op === "admin_set_setting" ? { ok: false, code: "invalid_request", message: "Invalid setting value.", details: { key: "notice.usage_rules_text" } } : undefined));
  select("notice.usage_rules_text");
  press("enter", "return");
  expect(editing()).toBe("Usage rules");
  const area = editor(d, "admin_settings");
  expect(area.initial).toBe(SETTINGS["notice.usage_rules_text"].default);
  expect(press("default", "d")).toBe(false);
  area.type(" ");
  press("save", "ctrl+s");
  await until(() => d.shown.toasts.length === 1);
  area.type("x".repeat(8001));
  readRefusal();
  press("save", "ctrl+s");
  await until(() => d.shown.toasts.length === 2);
  expect(d.shown.toasts.map((t: any) => t.message)).toEqual(["Write a text. It cannot be empty.", "Invalid setting value. Up to 4,000 characters."]);
  expect(editing()).not.toBeNull();
  refuse = false;
  area.type("Two\nlines, 1,000 words.");
  readRefusal();
  press("save", "ctrl+s");
  await until(() => editing() === null);
  expect(sent().at(-1)).toEqual({ user_id: 2, key: "notice.usage_rules_text", value: "Two\nlines, 1,000 words." });
  await until(() => text().includes("23 characters: Two"));
  // No copy of it is kept, so d asks first.
  press("default", "d");
  await until(() => titles(d).length === 1);
  d.key("irl.choice.press", "return");
  await settle();
  expect(sent()).toHaveLength(2);
  expect(d.shown.prompts).toEqual([]);
  d.cleanup();
});

test("Settings: a reply that arrives after another account signed in is dropped, and says and asks nothing", async () => {
  for (const held of ["admin_settings", "admin_set_setting"]) {
    let reply: ((r: unknown) => void) | undefined;
    let hold = false;
    const { d, press, type } = await withSettings((op) => (hold && op === held ? new Promise((r) => (reply = r)) : undefined));
    press("enter", "return");
    hold = true;
    await type(1, "100");
    await until(() => reply !== undefined);
    hold = false;
    // A second press while the change runs does nothing.
    expect([press("enter", "return"), press("default", "d")]).toEqual([false, false]);
    d.send(state({ account: OTHER_ADMIN }));
    await until(() => marked(d, "admin_settings").length > 0);
    const reads = count(d, "admin_settings");
    // The other admin's own keys do not wait for it.
    press("enter", "return");
    expect([held, d.shown.prompts.length]).toEqual([held, 2]);
    reply!({ ok: false, code: "invalid_request", message: "No." });
    await settle();
    expect([held, d.open(), d.shown.prompts.length, d.shown.toasts, count(d, "admin_settings")]).toEqual([held, true, 2, [], reads]);
    d.cleanup();
  }
});

test("Settings: a refusal that arrives after the screen was left, or under a card, is a toast and opens no prompt", async () => {
  for (const leave of [true, false]) {
    let reply: ((r: unknown) => void) | undefined;
    const { d, press, type } = await withSettings((op) => (op === "admin_set_setting" ? new Promise((r) => (reply = r)) : undefined));
    press("enter", "return");
    await type(1, "100");
    await until(() => reply !== undefined);
    if (leave) press("back", "escape");
    else d.send(state({ account: ADMIN_B, status: CARD() }));
    const dialogs = d.shown.dialogs;
    reply!({ ok: false, code: "invalid_request", message: "No." });
    await until(() => d.shown.toasts.length === 1);
    await settle();
    expect([leave, d.shown.toasts, d.shown.prompts.length, d.shown.dialogs]).toEqual([leave, [{ message: "No.", variant: "error" }], 1, dialogs]);
    d.cleanup();
  }
});

test("Settings: a question that cannot be shown changes nothing and says so", async () => {
  for (const leave of [true, false]) {
    let reply: (() => void) | undefined;
    let hold = false;
    const { d, press, select, type, sent } = await withSettings((op) => {
      if (!hold || op !== "admin_settings") return undefined;
      hold = false;
      return new Promise((r) => (reply = () => r({ ok: true, output: { settings: {}, catalog: JSON.parse(JSON.stringify(settingsCatalog(Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default])) as Record<SettingKey, unknown>))), client_version: "0.3.0" } })));
    });
    select("retention.requests_days");
    press("enter", "return");
    hold = true;
    await type(1, "30");
    await until(() => reply !== undefined);
    if (leave) press("back", "escape");
    else d.send(state({ account: ADMIN_B, status: CARD() }));
    reply!();
    await until(() => d.shown.toasts.length === 1);
    expect((d.shown.toasts[0] as { message: string }).message).toStartWith("The setting was not changed");
    expect([sent(), d.shown.prompts.length]).toEqual([[], 1]);
    d.cleanup();
  }
});

test("Settings: a value that another admin has set already is not sent again", async () => {
  const { d, values, press, type, sent } = await withSettings();
  values["booking.daily_cap_minutes"] = 240;
  press("enter", "return");
  await type(1, "240");
  await until(() => marked(d, "admin_settings")[0] === "> Daily booking cap 240 minutes");
  expect(sent()).toEqual([]);
  d.cleanup();
});

test("Settings: a text is kept when the read before its save fails, and the failure is shown", async () => {
  const message = "The IRL service cannot be reached.";
  let down = false;
  const { d, press, select, sent, editing } = await withSettings((op) => (down && op === "admin_settings" ? { ok: false, code: "network", message } : undefined));
  select("notice.usage_rules_text");
  press("enter", "return");
  editor(d, "admin_settings").type("Mine.");
  down = true;
  press("save", "ctrl+s");
  await settle();
  expect([sent(), editing(), d.shown.toasts]).toEqual([[], "Usage rules", [{ message, variant: "error" }]]);
  expect(editor(d, "admin_settings").initial).toBe("Mine.");
  d.cleanup();
});

test("Review Focus 3: a text given up after another admin changed it shows theirs, and Escape on the question keeps it", async () => {
  const { d, values, press, select, editing, text } = await withSettings();
  select("notice.usage_rules_text");
  press("enter", "return");
  editor(d, "admin_settings").type("Mine.");
  values["notice.usage_rules_text"] = "Theirs.";
  press("save", "ctrl+s");
  await settle();
  press("back", "escape");
  await until(() => titles(d).length === 1);
  d.escape();
  await settle();
  expect(editing()).toBe("Usage rules");
  expect(editor(d, "admin_settings").initial).toBe("Mine.");
  press("back", "escape");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await settle();
  expect(editing()).toBeNull();
  expect(text()).toContain("7 characters: Theirs.");
  d.cleanup();
});

/** Person B, an admin, on the Usage screen, whose windows hold nothing. With a list in `held`, each read waits in it. */
async function withAdminUsage() {
  const data = { down: false, held: null as Array<() => void> | null };
  const { d } = await withRecords("admin", (op, input) => {
    if (op !== "admin_usage") return undefined;
    if (data.down) return { ok: false, code: "network", message: "Gone." };
    const none = { held_ms: 0, turns: 0, walk_up_turns: 0, booked_turns: 0, booked_ms: 0, used_ms: 0, no_shows: 0, quiet_releases: 0, requests: 0, busy_ms: 0, prompt_tokens: 0, completion_tokens: 0 };
    const queue = { waits: 0, median_ms: null, longest_ms: null };
    const output = { days: input.days, from: at(0), to: at(0), time_zone: LAB, totals: none, queue, hours: Array(24).fill(0), people: [], projects: [] };
    const { held } = data;
    return held === null ? { ok: true, output } : new Promise((r) => held.push(() => r({ ok: true, output })));
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "5");
  const days = () => /Last (\d+) days/.exec(listLines(d, "admin_usage").join("\n"))?.[1];
  await until(() => days() === "30");
  return { d, data, days, text: () => listLines(d, "admin_usage").join("\n"), press: (id: string, key: string) => d.key(`irl.admin_usage.${id}`, key) };
}

test("Usage: it opens on 30 days, and w goes through the windows and around", async () => {
  const { d, days, text, press } = await withAdminUsage();
  expect(text()).toContain("No turns, bookings or requests in these 30 days, not counting cancelled");
  expect(listLines(d, "admin_usage").at(-1)).toBe("Up and Down: scroll · w: next window · r: refresh · Escape: back");
  for (const next of ["90", "365", "7", "30"]) {
    press("window", "w");
    await until(() => days() === next);
  }
  expect(inputs(d, "admin_usage").map((i) => i.days)).toEqual([30, 90, 365, 7, 30]);
  d.cleanup();
});

test("Usage: a window's late answer is dropped once another window was asked for", async () => {
  const { d, data, days, press } = await withAdminUsage();
  data.held = [];
  press("window", "w");
  press("window", "w");
  await until(() => data.held!.length === 2);
  data.held[1]!();
  await until(() => days() === "365");
  data.held[0]!();
  await settle();
  expect(days()).toBe("365");
  d.cleanup();
});

test("Usage: a window that cannot be read leaves the one shown, and r asks for it again", async () => {
  const { d, data, days, text, press } = await withAdminUsage();
  data.down = true;
  press("window", "w");
  await until(() => text().includes("Could not reach the lab service. Press r to try again."));
  expect(days()).toBe("30");
  data.down = false;
  press("refresh", "r");
  await until(() => days() === "90");
  d.cleanup();
});

test("Usage: another account or a new visit starts on 30 days, and drops the answer of before", async () => {
  for (const again of ["account", "visit"]) {
    const { d, data, days, press } = await withAdminUsage();
    data.held = [];
    press("window", "w");
    await until(() => data.held!.length === 1);
    if (again === "account") d.send(state({ account: OTHER_ADMIN }));
    else (press("back", "escape"), d.key("irl.admin.open", "5"));
    await until(() => data.held!.length === 2);
    data.held[0]!();
    await settle();
    expect(days()).toBeUndefined();
    data.held[1]!();
    await until(() => days() === "30");
    d.cleanup();
  }
});

/** Person B, an admin, on the Hardware screen, with no reading in any window. `tick` runs its 15-second timer. */
async function withAdminHardware() {
  const data = { down: false, held: null as Array<() => void> | null };
  const started = spyOn(globalThis, "setInterval");
  const { d } = await withRecords("admin", (op, input) => {
    if (op !== "admin_hardware") return undefined;
    if (data.down) return { ok: false, code: "network", message: "Gone." };
    const none = Array(72).fill(null);
    const gpu = { avg: none, max: none };
    const output = {
      window: input.window, from: at(-60 * MIN), to: at(0), bucket_ms: 50_000, time_zone: LAB, requests_kept_days: 90, service_started_at: at(-60 * MIN), current: null, failing_since: null,
      series: { gpu_util_pct: gpu, vram_used_mib: gpu, gpu_temp_c: gpu, gpu_power_w: gpu, tokens_per_s: none, ttft_ms: none, requests: none, errors: none },
      vram_total_mib: null, errors_by_code: [], outages: [],
    };
    const { held } = data;
    return held === null ? { ok: true, output } : new Promise((r) => held.push(() => r({ ok: true, output })));
  });
  const i = started.mock.calls.findIndex(([, ms]) => ms === 15_000);
  const tick = started.mock.calls[i]![0] as () => void;
  const timer = started.mock.results[i]!.value as ReturnType<typeof setInterval>;
  started.mockRestore();
  d.command("irl.admin");
  d.key("irl.admin.open", "6");
  const text = () => listLines(d, "admin_hardware").join("\n");
  const window = () => /Last (.+), to /.exec(text())?.[1];
  const asked = () => inputs(d, "admin_hardware").map((x) => x.window);
  await until(() => window() === "24 hours");
  return { d, data, tick, timer, text, window, asked, press: (id: string, key: string) => d.key(`irl.admin_hardware.${id}`, key) };
}

test("Hardware: it opens on 24 hours, and w goes through the windows and around", async () => {
  const { d, window, asked, press } = await withAdminHardware();
  expect(listLines(d, "admin_hardware").at(-1)).toBe("Up and Down: scroll · w: next window · r: refresh · Escape: back");
  for (const next of ["7 days", "30 days", "365 days", "hour", "24 hours"]) {
    press("window", "w");
    await until(() => window() === next);
  }
  expect(asked()).toEqual(["24h", "7d", "30d", "365d", "1h", "24h"]);
  d.cleanup();
});

test("PA-454: the Hardware timer reads a short window shown, only on screen, never over a read, and stops with the plugin", async () => {
  const { d, data, tick, timer, window, asked, press } = await withAdminHardware();
  data.held = [];
  tick();
  tick();
  expect(asked()).toEqual(["24h", "24h"]);
  data.held[0]!();
  data.held = null;
  await settle();
  // The long windows load when they are opened and with r only.
  for (const next of ["7 days", "30 days", "365 days"]) {
    press("window", "w");
    await until(() => window() === next);
    tick();
    await settle();
  }
  expect(asked()).toEqual(["24h", "24h", "7d", "30d", "365d"]);
  press("refresh", "r");
  await until(() => asked().length === 6);
  await settle();
  press("window", "w");
  await until(() => window() === "hour");
  tick();
  await settle();
  expect(asked().slice(5)).toEqual(["365d", "1h", "1h"]);
  press("back", "escape");
  tick();
  expect(asked()).toHaveLength(8);
  const cleared = spyOn(globalThis, "clearInterval");
  d.cleanup();
  expect(cleared.mock.calls.map(([t]) => t)).toContain(timer);
  cleared.mockRestore();
});

test("Hardware: a failed refresh keeps the older answer with its time, and the next one clears the reason", async () => {
  const { d, data, tick, text, window } = await withAdminHardware();
  data.down = true;
  tick();
  await until(() => text().includes("Could not reach the lab service. Press r to try again."));
  expect(window()).toBe("24 hours");
  data.down = false;
  tick();
  await until(() => !text().includes("Could not reach"));
  d.cleanup();
});

test("Hardware: a timer's late answer for the previous window is dropped", async () => {
  const { d, data, tick, window, press } = await withAdminHardware();
  data.held = [];
  tick();
  press("window", "w");
  await until(() => data.held!.length === 2);
  data.held[1]!();
  await until(() => window() === "7 days");
  data.held[0]!();
  await settle();
  expect(window()).toBe("7 days");
  d.cleanup();
});

test("Hardware: another account or a new visit starts on 24 hours", async () => {
  for (const again of ["account", "visit"]) {
    const { d, window, asked, press } = await withAdminHardware();
    press("window", "w");
    await until(() => window() === "7 days");
    if (again === "account") d.send(state({ account: OTHER_ADMIN }));
    else (press("back", "escape"), d.key("irl.admin.open", "6"));
    await until(() => window() === "24 hours");
    expect(asked()).toEqual(["24h", "7d", "24h"]);
    d.cleanup();
  }
});

/** Person B, an admin, on the System screen. `data.failed` names the operations that fail. */
async function withAdminSystem(failed: string[] = []) {
  const data = { failed: new Set(failed), used: 54, backup: { state: "not_set_up" } as object, ran: null as Promise<unknown> | null, alerts: [] as Alert[], refuse: null as object | null };
  const { d } = await withRecords("admin", (op, input) => {
    if (op === "admin_run_backup") return data.ran;
    if (op === "admin_ack_alerts" && data.refuse) return data.refuse;
    if (op === "admin_ack_alerts") {
      data.alerts = data.alerts.map((a) => (input.ids.includes(a.id) ? { ...a, acknowledged_at: at(0), acknowledged_by: "Person B" } : a));
      return { ok: true, output: { acknowledged: input.ids.length } };
    }
    if (data.failed.has(op)) return { ok: false, code: "network", message: "Gone." };
    if (op === "admin_users") return { ok: true, output: { users: [{ id: 3, display_name: "Person C" }] } };
    if (op === "admin_security_events") return { ok: true, output: { events: [{ id: 1, at: at(-5 * MIN), type: "enroll_bad_code", user_id: 3, details: {} }] } };
    if (op === "admin_alerts") return { ok: true, output: { alerts: data.alerts } };
    if (op !== "admin_system") return undefined;
    const output = {
      now: at(0), time_zone: LAB,
      versions: { service: "0.0.0", schema: 6, bun: "1.4.5", engine: null, model: "irl", upstream_model: "fake-model", client_min: null, client_recommended: null },
      health: { service_started_at: at(-60 * MIN), model_available: true, model_down_since: null, maintenance: false, engine_read_at: null, engine_failing_since: null },
      disk: { free_bytes: 2 ** 30, total_bytes: 2 ** 31, used_pct: data.used, warn: false },
      database_bytes: 4096, certificate: { state: "not_set_up" }, backup: data.backup, security_events: { last_24h: 1, last_30d: 1 },
    };
    return { ok: true, output };
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "9");
  const text = () => listLines(d, "admin_system").join(" ").replace(/ +/g, " ");
  await until(() => text().includes(data.failed.has("admin_system") ? "Could not reach" : "Versions"));
  return { d, data, text };
}

test("System: 9 opens it, it reads its four sources, and r reads them again", async () => {
  const { d, data, text } = await withAdminSystem();
  expect(d.route()).toMatchObject({ name: "admin_system" });
  expect(text()).toContain("Sign-in refused for Person C: wrong or expired one-time code.");
  expect(listLines(d, "admin_system").at(-1)).toBe("Up and Down: scroll · r: refresh · Escape: back");
  expect(inputs(d, "admin_security_events")).toEqual([{ limit: 10 }]);
  data.used = 61;
  d.key("irl.admin_system.refresh", "r");
  await until(() => text().includes("61 percent used"));
  for (const op of ["admin_system", "admin_security_events", "admin_users", "admin_alerts"]) expect(count(d, op)).toBe(2);
  d.cleanup();
});

test("System: b backs up once backups are set up, one at a time, and shows the answer", async () => {
  const { d, data, text } = await withAdminSystem();
  const press = () => d.key("irl.admin_system.backup", "b");
  expect(press()).toBe(false);
  // PA-423: nor in a state of a later release.
  data.backup = { state: "unknown" };
  d.key("irl.admin_system.refresh", "r");
  await until(() => count(d, "admin_system") === 2);
  await settle();
  expect(press()).toBe(false);
  data.backup = { state: "pending" };
  d.key("irl.admin_system.refresh", "r");
  await until(() => text().includes("none yet"));
  expect(listLines(d, "admin_system").at(-1)).toBe("Up and Down: scroll · b: back up now · r: refresh · Escape: back");
  let finish = (_: unknown) => {};
  data.ran = new Promise((resolve) => (finish = resolve));
  press();
  expect(press()).toBe(false);
  await until(() => d.shown.toasts.length === 1);
  data.backup = { state: "ok", at: at(0), file: "irl-backup-2026-12-14-1345-0a1b2c3d.db.age" };
  finish({ ok: true, output: { ok: true, file: "irl-backup-2026-12-14-1345-0a1b2c3d.db.age" } });
  await until(() => text().includes("Last backup: 2026-12-14 1:45 PM, irl-backup-2026-12-14-1345-0a1b2c3d.db.age."));
  expect(inputs(d, "admin_run_backup")).toEqual([{ user_id: 2 }]);
  data.ran = Promise.resolve({ ok: true, output: { ok: false, error: "encrypt_failed" } });
  press();
  await until(() => d.shown.toasts.length === 4);
  const running = { message: "The backup is running. This can take a few minutes.", variant: "info" };
  expect(d.shown.toasts).toEqual([
    running,
    { message: "Backup finished: irl-backup-2026-12-14-1345-0a1b2c3d.db.age.", variant: "success" },
    running,
    { message: "The backup failed: the encryption tool failed.", variant: "error" },
  ]);
  d.cleanup();
});

test("System: events or names that cannot be read leave the rest on screen, and are said", async () => {
  const events = await withAdminSystem(["admin_security_events"]);
  expect(events.text()).toContain("54 percent used");
  expect(events.text()).toContain("The newest events could not be read. Could not reach the lab service. Press r to try again.");
  events.d.cleanup();
  const names = await withAdminSystem(["admin_users"]);
  expect(names.text()).toContain("Names could not be read, so accounts are shown by number.");
  expect(names.text()).toContain("Sign-in refused for account 3:");
  names.d.cleanup();
});

const ALERT = (id: number, text: string, over: Partial<Alert> = {}): Alert => ({ id, kind: "disk_full", text, raised_at: at(-5 * MIN), cleared_at: null, acknowledged_at: null, acknowledged_by: null, ...over });
const withAlerts = (alerts: number, account: ClientState["account"] = ADMIN_B) => state({ account, status: status({ alerts }) });

test("System: a marks read the open, unread alerts on screen, and one raised since then stays unread", async () => {
  const { d, data, text } = await withAdminSystem();
  const press = () => d.key("irl.admin_system.read", "a");
  const refresh = async (shown: string) => (d.key("irl.admin_system.refresh", "r"), await until(() => text().includes(shown)));
  expect(text()).toContain("Alerts No alerts.");
  expect(press()).toBe(false);
  data.alerts = [
    ALERT(7, "The disk is 81 percent full."),
    ALERT(6, "Backups are failing: the encryption tool failed.", { acknowledged_at: at(0), acknowledged_by: "Person C" }),
    ALERT(5, "The disk is 80 percent full.", { cleared_at: at(0) }),
  ];
  await refresh("81 percent full.");
  expect(listLines(d, "admin_system").at(-1)).toBe("Up and Down: scroll · a: mark alerts read · r: refresh · Escape: back");
  data.alerts = [ALERT(8, "The model has been down."), ...data.alerts];
  press();
  await until(() => text().includes("The disk is 81 percent full. (read by Person B)"));
  expect(inputs(d, "admin_ack_alerts")).toEqual([{ user_id: 2, ids: [7] }]);
  expect(text()).toContain("The model has been down. 2026");
  // The newer one takes its own press, and a refusal is said.
  data.refuse = { ok: false, code: "forbidden", message: "Refused." };
  press();
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts).toEqual([{ message: "Refused.", variant: "error" }]);
  expect(inputs(d, "admin_ack_alerts")[1]).toEqual({ user_id: 2, ids: [8] });
  d.cleanup();
});

test("System: a does nothing while the alerts could not be read, whatever the count says", async () => {
  const { d, data, text } = await withAdminSystem(["admin_alerts"]);
  expect(text()).toContain("The alerts could not be read.");
  data.alerts = [ALERT(7, "The disk is 81 percent full.")];
  d.send(withAlerts(1));
  expect(listLines(d, "admin_system").at(-1)).not.toContain("mark alerts read");
  expect(d.key("irl.admin_system.read", "a")).toBe(false);
  expect(count(d, "admin_ack_alerts")).toBe(0);
  d.cleanup();
});

test("System: on screen, it reads again once when the unread count rises, also when a read was under way", async () => {
  const { d, data, text } = await withAdminSystem();
  const reads = () => count(d, "admin_system");
  d.send(withAlerts(0));
  expect(reads()).toBe(1);
  data.alerts = [ALERT(7, "The disk is 81 percent full.")];
  d.send(withAlerts(1));
  await until(() => text().includes("81 percent full."));
  d.send(withAlerts(1));
  d.send(withAlerts(0));
  await settle();
  expect(reads()).toBe(2);
  // The read under way may have missed the alert, so the next state or second reads once more.
  d.key("irl.admin_system.refresh", "r");
  d.send(withAlerts(1));
  expect(reads()).toBe(3);
  await settle();
  d.send(withAlerts(1));
  await settle();
  d.send(withAlerts(1));
  await settle();
  expect(reads()).toBe(4);
  // Off screen nothing is read.
  d.key("irl.admin_system.back", "escape");
  d.send(withAlerts(2));
  await settle();
  expect(reads()).toBe(4);
  d.cleanup();
});

test("System: alerts can be marked read while a backup runs", async () => {
  const { d, data, text } = await withAdminSystem();
  data.backup = { state: "pending" };
  data.alerts = [ALERT(7, "The disk is 81 percent full.")];
  d.key("irl.admin_system.refresh", "r");
  await until(() => text().includes("none yet"));
  data.ran = new Promise(() => {});
  d.key("irl.admin_system.backup", "b");
  d.key("irl.admin_system.read", "a");
  await until(() => text().includes("(read by Person B)"));
  d.cleanup();
});

test("PA-330: unread alerts are named above the menu, a list screen and Projects, for an admin only and with no request", async () => {
  const { d } = await withRecords("admin");
  const ONE = "1 alert is unread. Open System (9) to read it.";
  const MANY = "3 alerts are unread. Open System (9) to read them.";
  const banner = (name: string) => find(d.screen(name), (e) => typeof e.props?.children === "string" && / unread\. Open /.test(e.props.children))?.props.children;
  const calls = () => d.shown.calls.filter((c) => c.startsWith("admin_")).length;
  const before = calls();
  for (const name of ["admin", "admin_people", "admin_projects"]) {
    for (const [n, shown] of [[0, undefined], [1, ONE], [3, MANY]] as const) {
      d.send(withAlerts(n));
      expect([name, banner(name)]).toEqual([name, shown]);
    }
    d.send(withAlerts(3, { ...ADMIN_B, role: "staff" }));
    expect([name, banner(name)]).toEqual([name, undefined]);
  }
  // The System screen lists them, so it keeps that row blank.
  d.send(withAlerts(3));
  expect(banner("admin_system")).toBeUndefined();
  expect(find(d.screen("admin_system"), (e) => e.type === "text")?.props.children).toBe("");
  expect(calls()).toBe(before);
  d.cleanup();
});

test("PA-223: a System summary that cannot be read keeps the last one and says why", async () => {
  const { d, data, text } = await withAdminSystem();
  data.failed.add("admin_system");
  d.key("irl.admin_system.refresh", "r");
  await until(() => text().includes("Could not reach the lab service. Press r to try again."));
  expect(text()).toContain("54 percent used");
  d.cleanup();
  const first = await withAdminSystem(["admin_system"]);
  expect(first.text()).not.toContain("Versions");
  first.d.cleanup();
});

const VIEWER = (id: number, name: string, over: object = {}) => ({ id, name, created_at: at(-60 * MIN), last_visit_at: null, browsers: 0, link_expires_at: null, ...over });
const LINK = "https://workstation.robotics-laboratory.engineering.example.edu/dashboard/open/AbC-dEf_GhIjKlMnOpQrSt";
const LINKED = (id: number, name: string) => ({ ok: true, output: { viewer: VIEWER(id, name, { link_expires_at: at(10 * MIN) }), link: LINK, expires_at: at(10 * MIN) } });

/** Person B, an admin, on the Viewers screen, opened with 0, with Person C and Person D. `answer` goes first. */
async function withViewers(answer: (op: string, input: any) => unknown = () => undefined) {
  const data = { viewers: [VIEWER(3, "Person C"), VIEWER(4, "Person D", { browsers: 2, link_expires_at: at(10 * MIN) })], fail: null as unknown };
  const started = spyOn(globalThis, "setInterval");
  const { d } = await withRecords("admin", (op, input) => {
    const first = answer(op, input);
    if (first !== undefined) return first;
    if (op === "admin_viewers") return data.fail ?? { ok: true, output: { viewers: [...data.viewers], notice_is_default: true } };
    if (op === "admin_create_viewer") return LINKED(9, input.name);
    if (op === "admin_issue_viewer_link") return LINKED(input.id, data.viewers.find((v) => v.id === input.id)!.name);
    return undefined;
  });
  const i = started.mock.calls.findIndex(([, ms]) => ms === 10_000);
  const tick = started.mock.calls[i]![0] as () => void;
  const timer = started.mock.results[i]!.value as ReturnType<typeof setInterval>;
  started.mockRestore();
  d.command("irl.admin");
  d.key("irl.admin.open", "0");
  await until(() => marked(d, "admin_viewers").length > 0);
  return {
    d,
    data,
    tick,
    timer,
    press: (id: string, key: string) => d.key(`irl.admin_viewers.${id}`, key),
    text: () => listLines(d, "admin_viewers").join("\n"),
    question: () => d.shown.renders.at(-1)!().props.text() as { title: string; lines: string[]; buttons: string[] } | null,
  };
}
const linkDialogs = (d: Driven) => titles(d).filter((t) => t === "Dashboard link").length;

test("0 opens the Viewers screen from /admin", async () => {
  const { d, text } = await withViewers();
  expect(d.route()).toMatchObject({ name: "admin_viewers" });
  expect(marked(d, "admin_viewers")).toEqual(["> Person C never 0 none"]);
  expect(text()).toContain("a: add · c: new link · x: remove");
  d.cleanup();
});

test("Viewers: the timer shows a browser that signed in, only on screen and with no dialog open, and stops with the plugin", async () => {
  const { d, data, tick, timer, press } = await withViewers();
  data.viewers[0] = VIEWER(3, "Person C", { browsers: 1, last_visit_at: at(-MIN) });
  tick();
  await until(() => marked(d, "admin_viewers")[0]!.includes(" 1 "));
  expect(count(d, "admin_viewers")).toBe(2);
  press("add", "a");
  await until(() => d.shown.prompts.length === 1);
  tick();
  expect(count(d, "admin_viewers")).toBe(2);
  d.pick("");
  await settle();
  press("back", "escape");
  tick();
  expect(count(d, "admin_viewers")).toBe(2);
  const cleared = spyOn(globalThis, "clearInterval");
  d.cleanup();
  expect(cleared.mock.calls.map(([t]) => t)).toContain(timer);
  cleared.mockRestore();
});

test("Viewers: a asks for the name, sends one request and shows the link, which is gone once the dialog closes", async () => {
  const { d, press, text, question } = await withViewers();
  press("add", "a");
  expect(press("add", "a")).toBe(false);
  await until(() => d.shown.prompts.length === 1);
  d.pick("  Person D ");
  await until(() => linkDialogs(d) === 1);
  expect(inputs(d, "admin_create_viewer")).toEqual([{ user_id: 2, name: "Person D" }]);
  expect(question()).toEqual({
    title: "Dashboard link",
    // A name that another viewer has carries the id here too.
    lines: ["Link for Person D (viewer 9). It works once, until 2026-12-14 1:55 PM.", "Send it only to them.", "", LINK, "", "It is not shown again."],
    buttons: ["Close"],
  });
  expect(d.shown.sizes.at(-1)).toBe("large");
  expect(count(d, "admin_viewers")).toBe(2);
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.open()).toBe(false);
  expect(text() + JSON.stringify([d.shown.toasts, d.shown.alerts, d.route()])).not.toContain("AbC-dEf");
  d.cleanup();
});

test("the dialog draws a link with a host of at least 40 characters as one text run", async () => {
  const { d, press } = await withViewers();
  press("new_link", "c");
  await until(() => linkDialogs(d) === 1);
  const card = d.shown.renders.at(-1)!();
  const view = card.type(card.props);
  const each = find(view, (e) => Array.isArray(e.props.each) && e.props.each.includes(LINK))!;
  expect(each.props.each.filter((l: string) => l.includes("AbC") || l.includes("example"))).toEqual([LINK]);
  expect((each.props.children as (l: string) => any)(LINK)).toMatchObject({ type: "text", props: { children: LINK } });
  d.cleanup();
});

test("Viewers: an empty name, one too long or another account signing in adds nobody", async () => {
  const { d, press } = await withViewers();
  for (const [n, name] of [[1, "  "], [2, "W".repeat(81)]] as const) {
    press("add", "a");
    await until(() => d.shown.prompts.length === n);
    d.pick(name);
    await settle();
  }
  expect(d.shown.toasts).toEqual([{ message: "A name holds at most 80 characters.", variant: "error" }]);
  press("add", "a");
  await until(() => d.shown.prompts.length === 3);
  d.pick("Person E");
  d.send(state({ account: OTHER_ADMIN }));
  await settle();
  expect(count(d, "admin_create_viewer")).toBe(0);
  d.cleanup();
});

test("Viewers: Enter's menu makes a new link, which names the one of two viewers it is for and the unused link it ends", async () => {
  const { d, data, press, question } = await withViewers();
  data.viewers = [VIEWER(3, "Person C"), VIEWER(12, "Person C", { link_expires_at: at(10 * MIN) })];
  press("refresh", "r");
  await until(() => listLines(d, "admin_viewers").join("\n").includes("(viewer 12)"));
  press("down", "down");
  press("enter", "return");
  await until(() => d.shown.selects.length === 1);
  expect(d.shown.selects[0]!.options.map((o: any) => o.title)).toEqual(["c: new link", "x: remove"]);
  d.pick(d.shown.selects[0]!.options[0]!.value);
  await until(() => titles(d).length === 1);
  expect(asked(question()!)).toBe("Make a new link for Person C (viewer 12)? The earlier unused link stops working.");
  d.key("irl.choice.left", "left");
  d.key("irl.choice.press", "return");
  await until(() => linkDialogs(d) === 1);
  expect(question()!.lines[0]).toStartWith("Link for Person C (viewer 12).");
  expect(inputs(d, "admin_issue_viewer_link")).toEqual([{ user_id: 2, id: 12 }]);
  d.cleanup();
});

test("Viewers: an account that signs in while c reads the viewers is asked nothing, and its keys work at once", async () => {
  let hold = false;
  let release!: (r: unknown) => void;
  const { d, press } = await withViewers((op) => {
    if (!hold || op !== "admin_viewers") return undefined;
    hold = false;
    return new Promise((r) => (release = r));
  });
  hold = true;
  press("new_link", "c");
  await until(() => release !== undefined);
  d.send(state({ account: OTHER_ADMIN }));
  await until(() => marked(d, "admin_viewers").length > 0);
  press("remove", "x");
  await until(() => titles(d).length === 1);
  d.escape();
  await settle();
  release({ ok: true, output: { viewers: [VIEWER(3, "Person C", { browsers: 1 })], notice_is_default: true } });
  await settle();
  expect([titles(d), d.open(), d.shown.toasts]).toEqual([["Remove this viewer?"], false, []]);
  expect(count(d, "admin_issue_viewer_link")).toBe(0);
  d.cleanup();
});

test("Viewers: c asks nothing for a viewer with no link and no browser, and else asks first, about the viewer as it is now", async () => {
  const { d, data, press, question } = await withViewers();
  press("new_link", "c");
  await until(() => linkDialogs(d) === 1);
  expect(titles(d)).toEqual(["Dashboard link"]);
  expect(inputs(d, "admin_issue_viewer_link")).toEqual([{ user_id: 2, id: 3 }]);
  d.escape();
  await settle();
  // The link was used since the list was read, perhaps by someone else.
  data.viewers = [VIEWER(3, "Person C", { browsers: 1 }), VIEWER(4, "Person D")];
  press("new_link", "c");
  await until(() => titles(d).length === 2);
  expect(asked(question()!)).toStartWith("Make a new link for Person C? Browsers that are signed in stay signed in. If Person C says the last link did not work,");
  expect(chosen(d)).toBe("Not now");
  d.key("irl.choice.press", "return");
  await settle();
  expect(count(d, "admin_issue_viewer_link")).toBe(1);
  press("new_link", "c");
  await until(() => titles(d).length === 3);
  d.key("irl.choice.left", "left");
  expect(chosen(d)).toBe("Make a new link");
  d.key("irl.choice.press", "return");
  await until(() => linkDialogs(d) === 2);
  expect(count(d, "admin_issue_viewer_link")).toBe(2);
  d.cleanup();
});

test("Viewers: c makes no link when the viewers cannot be read again", async () => {
  const { d, data, press } = await withViewers();
  data.fail = { ok: false, code: "internal_error", message: "No answer." };
  press("new_link", "c");
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts).toEqual([{ message: "No answer.", variant: "error" }]);
  expect(count(d, "admin_issue_viewer_link")).toBe(0);
  d.cleanup();
});

test("Viewers: x asks with Keep selected, and two viewers with one name are told apart", async () => {
  const { d, data, press, question } = await withViewers();
  data.viewers = [VIEWER(3, "Person C"), VIEWER(12, "Person C")];
  press("refresh", "r");
  await until(() => listLines(d, "admin_viewers").join("\n").includes("(viewer 12)"));
  press("down", "down");
  press("remove", "x");
  await until(() => titles(d).length === 1);
  expect(asked(question()!)).toBe("Remove Person C (viewer 12)? Every browser of theirs is signed out at once, and any unused link stops working.");
  expect(question()!.buttons).toEqual(["Keep Person C", "Remove Person C"]);
  expect(chosen(d)).toBe("Keep Person C");
  d.key("irl.choice.press", "return");
  await settle();
  expect(count(d, "admin_remove_viewer")).toBe(0);
  press("remove", "x");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.right", "right");
  expect(chosen(d)).toBe("Remove Person C");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_remove_viewer") === 1);
  expect(inputs(d, "admin_remove_viewer")).toEqual([{ user_id: 2, id: 12 }]);
  d.cleanup();
});

test("Viewers: a viewer removed by another admin is said in the service's words, and the list is read again", async () => {
  const gone = { ok: false, code: "not_found", message: "Viewer not found." };
  const { d, data, press } = await withViewers((op) => (op === "admin_issue_viewer_link" ? gone : undefined));
  data.viewers = [VIEWER(4, "Person D")];
  press("new_link", "c");
  await until(() => marked(d, "admin_viewers")[0]!.includes("Person D"));
  expect(d.shown.toasts).toEqual([{ message: "Viewer not found.", variant: "error" }]);
  expect(linkDialogs(d)).toBe(0);
  d.cleanup();
});

test("Viewers: a second c makes no second link, and a link that answers late is shown, or said to be lost, or dropped for another account", async () => {
  const replies: Array<(r: unknown) => void> = [];
  const { d, press } = await withViewers((op) => (op === "admin_issue_viewer_link" ? new Promise((r) => replies.push(r)) : undefined));
  press("new_link", "c");
  expect([press("new_link", "c"), press("add", "a"), press("remove", "x")]).toEqual([false, false, false]);
  await until(() => replies.length === 1);
  await settle();
  expect(replies.length).toBe(1);
  // The admin left the screen meanwhile: the link is shown all the same, since it is shown once.
  d.key("irl.admin_viewers.back", "escape");
  replies[0]!(LINKED(3, "Person C"));
  await until(() => linkDialogs(d) === 1);
  d.escape();
  await settle();
  // A card that opened meanwhile stays, and the link is said to be lost, without its text.
  d.key("irl.admin.open", "0");
  await until(() => marked(d, "admin_viewers").length > 0);
  press("new_link", "c");
  await until(() => replies.length === 2);
  d.send(state({ account: { userId: 2, displayName: "Person B", role: "admin", limitedUntil: null }, status: CARD() }));
  expect(d.open()).toBe(true);
  replies[1]!(LINKED(3, "Person C"));
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts).toEqual([{ message: "The link was not shown, because another dialog is open. Press c to make a new one.", variant: "error" }]);
  expect(linkDialogs(d)).toBe(1);
  d.cleanup();
});

test("Viewers: another account closes the link's dialog, and sees no link that answers after it signed in", async () => {
  const replies: Array<(r: unknown) => void> = [];
  const { d, press, question } = await withViewers((op) => (op === "admin_issue_viewer_link" ? new Promise((r) => replies.push(r)) : undefined));
  press("new_link", "c");
  await until(() => replies.length === 1);
  replies[0]!(LINKED(3, "Person C"));
  await until(() => linkDialogs(d) === 1);
  d.send(state({ account: OTHER_ADMIN }));
  expect(d.open()).toBe(false);
  await until(() => marked(d, "admin_viewers").length > 0);
  press("new_link", "c");
  await until(() => replies.length === 2);
  d.send(state({ account: { userId: 2, displayName: "Person B", role: "admin", limitedUntil: null } }));
  replies[1]!(LINKED(3, "Person C"));
  await settle();
  expect([linkDialogs(d), d.open(), d.shown.toasts]).toEqual([1, false, []]);
  d.cleanup();
});

/** The folder `drive` starts in, and a second one with a session open in the same window. */
const ONE = "/work/project";
const TWO = "/work/other";
const BUSY = status({ machine: { state: "held", phase: "walk_up", holder: { display_name: "Person A" }, turn: { kind: "walk_up", started_at: at(0) } } });
const holding = (mode: "waiting" | "paused") => state({ status: BUSY, hold: { mode, count: 1 } });
const cardTitle = (d: Awaited<ReturnType<typeof drive>>) => (d.open() ? (d.shown.renders.at(-1)!().props.text()?.title as string) : null);
const lineOf = (d: Awaited<ReturnType<typeof drive>>) => d.appended("app").props.children.props.children as string;

test.each([
  [ONE, TWO],
  [TWO, ONE],
])("PA-402: a request held in %s keeps its card through the statuses of %s, and its buttons reach it", async (held, other) => {
  for (const [presses, op] of [[0, "rejoin"], [1, "cancel_hold"]] as const) {
    const d = await drive();
    d.send(state({ status: BUSY }), ONE);
    d.send(state({ status: BUSY }), TWO);
    d.send(holding("paused"), held);
    for (let i = 0; i < 3; i++) {
      d.send(state({ status: BUSY }), other);
      expect(cardTitle(d)).toBe("Your turn has ended");
    }
    // One card, never closed and opened again.
    expect(d.shown.dialogs).toBe(1);
    for (let i = 0; i < presses; i++) d.key("irl.card.press", "tab");
    d.key("irl.card.press", "return");
    expect([d.shown.calls, d.shown.folders]).toEqual([[op], [held]]);
    d.send(op === "rejoin" ? holding("waiting") : state({ status: BUSY }), held);
    d.send(state({ status: BUSY }), other);
    expect(cardTitle(d)).toBeNull();
    d.cleanup();
  }
});

test("PA-402: requests held in two folders each get their card, and a paused one comes before a waiting one", async () => {
  const d = await drive();
  d.send(holding("waiting"), ONE);
  expect(cardTitle(d)).toBeNull();
  d.send(holding("paused"), TWO);
  expect(cardTitle(d)).toBe("Your turn has ended");
  // The card on screen stays when the other folder's request pauses too.
  d.send(holding("paused"), ONE);
  expect(d.shown.dialogs).toBe(1);
  d.key("irl.card.press", "return");
  d.send(holding("waiting"), TWO);
  expect(cardTitle(d)).toBe("Your turn has ended");
  d.key("irl.card.press", "return");
  expect([d.shown.calls, d.shown.folders]).toEqual([["rejoin", "rejoin"], [TWO, ONE]]);
  d.send(holding("waiting"), ONE);
  expect(cardTitle(d)).toBeNull();
  d.cleanup();
});

test("PA-402: with nothing held the launch folder's state shows, and commands go to it", async () => {
  const snapshot = Promise.withResolvers<ClientState>();
  const d = await drive({ snapshot: snapshot.promise });
  // Another folder's instance spoke before the launch folder's snapshot came.
  d.send(state(), TWO);
  expect(lineOf(d)).toContain("free");
  snapshot.resolve(state({ status: BUSY }));
  await Bun.sleep(0);
  expect(lineOf(d)).toContain("Person A");
  d.send(state(), TWO);
  expect(lineOf(d)).toContain("Person A");
  d.command("irl.records");
  expect([d.shown.calls, d.shown.folders]).toEqual([["usage"], [ONE]]);
  // A request that waits in the other folder is shown, and the commands follow it.
  d.send(state({ status: status(), hold: { mode: "waiting", count: 1 } }), TWO);
  d.send(state({ status: BUSY }), ONE);
  expect(lineOf(d)).not.toContain("Person A");
  d.command("irl.records");
  expect(d.shown.folders).toEqual([ONE, TWO]);
  // Once it is over, the launch folder's state shows again.
  d.send(state(), TWO);
  expect(lineOf(d)).toContain("Person A");
  d.cleanup();
});

test("a snapshot that comes after a newer state of the launch folder is not used", async () => {
  const snapshot = Promise.withResolvers<ClientState>();
  const d = await drive({ snapshot: snapshot.promise });
  d.send(state({ status: BUSY }), ONE);
  snapshot.resolve(state());
  await Bun.sleep(0);
  expect(lineOf(d)).toContain("Person A");
  d.cleanup();
});

test("PA-402: the launch folder is known while the session on screen has a folder that is gone", async () => {
  const d = await drive({ gone: true, snapshot: Promise.resolve(state()) });
  await Bun.sleep(0);
  expect(lineOf(d)).toContain("free");
  d.send(state({ status: BUSY }), ONE);
  expect(lineOf(d)).toContain("Person A");
  d.cleanup();
});

test("PA-402: once a folder's instance is built again, the states of the old one are ignored", async () => {
  const d = await drive();
  d.send(state({ status: BUSY }), ONE);
  d.send(holding("paused"), TWO, 1);
  expect(cardTitle(d)).toBe("Your turn has ended");
  d.send(state({ status: BUSY }), TWO, 2);
  // OpenCode keeps the old instance until its step ends, and it still reports its hold.
  d.send(holding("paused"), TWO, 1);
  expect([cardTitle(d), d.shown.dialogs]).toEqual([null, 1]);
  d.send(holding("paused"), TWO, 2);
  expect(cardTitle(d)).toBe("Your turn has ended");
  d.cleanup();
});

test("PA-90: the greeting ends with the window's first request, in whichever folder it is made", async () => {
  const greeting = { text: "Hello again, Person B", typing: false };
  const d = await drive();
  const shown = () => d.appended("session.composer.top").props.when as boolean;
  d.send(state({ greeting }), ONE);
  d.send(state({ greeting }), TWO);
  expect(shown()).toBe(true);
  // An instance that does not know its account yet has no greeting, which ends nothing.
  d.send(state({ greeting: null, account: null }), TWO);
  expect(shown()).toBe(true);
  // Nor does one that still shows another account.
  d.send(state({ greeting: null, account: { ...state().account!, userId: 99 } }), TWO);
  expect(shown()).toBe(true);
  d.send(state({ greeting: null }), TWO);
  expect(shown()).toBe(false);
  d.send(state({ greeting }), ONE);
  expect(shown()).toBe(false);
  d.cleanup();
});

test("PA-402: a toast for one event shows once per window, and an event that happens again shows again", async () => {
  const d = await drive();
  const left = (instance: number, id = "removed") => ({ message: `You left the queue. ${instance}`, variant: "warning", event: { id, instance } });
  const shows = (t: { message: string }, times: number) => {
    const before = d.shown.toasts.length;
    d.toast(t);
    expect(d.shown.toasts.length - before).toBe(times);
  };
  try {
    setSystemTime(NOW);
    shows(left(1), 1);
    shows(left(2), 0);
    // An instance reports an event once, so its second report is a new event.
    shows(left(1), 1);
    shows(left(2), 0);
    shows(left(2, "other"), 1);
    // Later the same event is a new one, whichever instance reports it first.
    setSystemTime(NOW + MIN);
    shows(left(2), 1);
    shows(left(1), 0);
    expect(d.shown.toasts.at(-1)).toEqual({ message: "You left the queue. 2", variant: "warning" });
    // A toast that is no event of the service comes from one instance only.
    shows({ message: "Saved." }, 1);
    shows({ message: "Saved." }, 1);
  } finally {
    setSystemTime();
  }
  d.cleanup();
});

test("PA-402: the answer about a folder's project goes to that folder's instance", async () => {
  const d = await drive();
  d.send(state(), ONE);
  d.ask("project", { directory: TWO });
  await Bun.sleep(5);
  d.pick(1);
  await Bun.sleep(5);
  expect(d.shown.inputs.at(-1)).toEqual({ op: "set_project", input: { directory: TWO, project_id: 1 } });
  expect(d.shown.folders).toEqual([ONE, TWO]);
  d.cleanup();
});

test("PA-423: with values of a later release no key joins the queue, cancels a booking, changes an account or edits a setting", async () => {
  const MISMATCH = "The versions of this client and the lab service do not match. Start irl again, or run irl-update.";
  const { d } = await withBookings([booking(1, "Person B", at(-HOUR), at(2 * HOUR), { yours: true, state: "unknown" })]);
  const LEFT = { message: `This client does not know the state of this booking, so it was left as it is. ${MISMATCH}`, variant: "error" };
  d.command("irl.queue");
  d.send(state({ status: status({ machine: { phase: "unknown", state: "held", held_by_you: true } }) }));
  expect(d.key("irl.queue.join", "j")).toBe(false);
  for (const machine of [{ phase: "unknown" }, { state: "unknown" }] as const) {
    d.send(state({ status: status({ machine }) }));
    expect(d.key("irl.queue.join", "j")).toBe(false);
  }
  d.send(state({ status: status({ machine: { phase: "unknown", state: "held", held_by_you: true } }) }));
  // Without a turn that it can read, the client does not say that the person holds nothing.
  d.command("irl.release");
  d.send(state({ service: "mismatch", status: null }));
  expect(lines(d, "queue").join(" ")).toContain(`The queue cannot be shown. ${MISMATCH.slice(0, 20)}`);
  d.command("irl.release");
  expect(d.shown.toasts).toEqual(Array(2).fill({ message: `Your turn, if you have one, has not been released. ${MISMATCH}`, variant: "error" }));
  d.send(state());
  d.command("irl.extend");
  await until(() => d.shown.toasts.length === 3);
  expect(d.shown.toasts.at(-1)).toEqual(LEFT);
  expect(d.shown.selects).toEqual([]);
  d.command("irl.book");
  await until(() => d.shown.calls.includes("own_bookings"));
  await settle();
  d.key("irl.book.cancel", "c");
  expect(d.shown.toasts.slice(3)).toEqual([LEFT]);
  expect(titles(d)).not.toContain("Cancel this booking?");
  d.cleanup();

  const p = await withPeople((op) => (op === "admin_users" ? { ok: true, output: { users: [PERSON(3, "Person C", { role: "unknown" }), PERSON(4, "Person D", { status: "unknown" })] } } : undefined));
  const keys = [["role", "o"], ["code", "c"], ["disable", "x"]] as const;
  for (const [id, key] of keys) p.press(id, key);
  p.press("down", "down");
  for (const [id, key] of keys) p.press(id, key);
  await settle();
  expect(p.d.shown.calls).not.toContain("admin_issue_code");
  expect(p.d.shown.toasts).toEqual(Array(6).fill({ message: `This client does not know the role or the status of this account, so it was left as it is. ${MISMATCH}`, variant: "error" }));
  expect(titles(p.d)).toEqual([]);
  p.d.cleanup();

  const b = await withAdminBookings((op) => (op === "admin_bookings" ? { ok: true, output: { bookings: [BOOKED(1, 3, "Person C", HOUR, 2 * HOUR, { state: "unknown" })] } } : undefined));
  b.press("cancel", "x");
  expect(b.d.shown.toasts).toEqual([{ message: `This client does not know the state of this booking. ${MISMATCH}`, variant: "error" }]);
  expect(b.changes()).toEqual([]);
  expect(b.text()).not.toContain("run irl-update");
  b.d.send(state({ service: "mismatch", status: null, account: { userId: 2, displayName: "Person B", role: "admin", limitedUntil: null } }));
  expect(b.text()).toContain("run irl-update");
  b.d.cleanup();

  const odd = { key: "lab.days", label: "Lab days", value: { days: [1] }, default: { days: [] }, unit: null, schema: { type: "object" } };
  const s = await withSettings((op) => (op === "admin_settings" ? { ok: true, output: { settings: {}, catalog: [odd], client_version: "0.3.0" } } : undefined));
  s.press("enter", "return");
  s.press("default", "d");
  expect(s.d.shown.toasts).toEqual(Array(2).fill({ message: `This client cannot change this setting. ${MISMATCH}`, variant: "error" }));
  expect(s.d.shown.prompts).toEqual([]);
  expect(s.sent()).toEqual([]);
  s.d.cleanup();
});

/** Answers each call of one operation when the test releases it, in any order. */
function heldReads() {
  const calls: Array<(output: unknown) => void> = [];
  return { calls, answer: () => new Promise((r) => void calls.push((output) => r({ ok: true, output }))) };
}

test("PA-425: on every screen that reads, r reads again, and an older reply that answers later is dropped", async () => {
  const device = (name: string) => ({ devices: [{ id: 1, name, platform: "macOS", enrolled_at: at(0), last_used_at: at(0), limited_until: null, current: true }], require_code: { enabled: false, enforced_by_role: false } });
  const week = (name: string) => ({ bookings: [booking(5, name, at(0), at(60 * MIN))], blocks: [], time_zone: LAB, rules: RULES });
  const mine = (id: number) => ({ bookings: [booking(id, "Person B", at(id * 24 * 60 * MIN), at(id * 24 * 60 * MIN + 60 * MIN), { yours: true })], cap: [] });
  const cases: Array<[name: string, command: string, op: string, older: unknown, newer: unknown, old: string, fresh: string]> = [
    ["devices", "irl.devices", "devices", device("Old laptop"), device("New laptop"), "Old laptop", "New laptop"],
    ["records", "irl.records", "usage", usageFixture({ account: { ...usageFixture().account, display_name: "Person Old" } }), usageFixture(), "Person Old", "Person B"],
    ["profile", "irl.profile", "profile", { accepted: null, current: null }, { accepted: ACCEPTED, current: CURRENT }, "Nothing here.", CURRENT.body],
    ["memory", "irl.memory", "memory", { user_id: 2, enabled: false, notes: null, problem: null, budgets: { style: 1, project: 1 } }, { user_id: 2, enabled: true, notes: NOTES, problem: null, budgets: { style: 2000, project: 2000 } }, "turn memory on", "Uses tabs."],
    ["calendar", "irl.calendar", "calendar", week("Old"), week("New"), "Old", "New"],
    ["book", "irl.book", "own_bookings", mine(1), mine(2), "Tue 15", "Wed 16"],
  ];
  for (const [name, command, op, older, newer, old, fresh] of cases) {
    const reads = heldReads();
    let hold = false;
    const { d } = await withBookings([], (o) => (hold && o === op ? reads.answer() : o === op ? { ok: true, output: newer } : undefined));
    d.command(command);
    expect([name, lines(d, name)]).toEqual([name, ["Loading…", "", "r: refresh · Escape: back"]]);
    await until(() => loaded(d, name));
    d.escape();
    await settle();
    hold = true;
    d.key(`irl.${name}.refresh`, "r");
    d.key(`irl.${name}.refresh`, "r");
    await until(() => reads.calls.length === 2);
    reads.calls[1]!(newer);
    await settle();
    reads.calls[0]!(older);
    await settle();
    const text = lines(d, name).join("\n");
    expect([name, text.includes(fresh), text.includes(old)]).toEqual([name, true, false]);
    expect([name, lines(d, name).slice(-2).join(" ")]).toEqual([name, expect.stringMatching(/r:? refresh/)]);
    d.cleanup();
  }
});

const TOO_MANY = { ok: false, code: "rate_limited", message: "Too many requests. Try again in a minute." };
/** Runs the refusals of decision 12 in an open editor: `theirs` changes the profile elsewhere. */
async function savesOverTwoChanges(d: Driven, save: () => unknown, area: { type(text: string): void }, theirs: (digest: string) => void, op: string, busy: { on: boolean }) {
  area.type("Mine.");
  for (const digest of ["d2", "d3"]) {
    const n = d.shown.toasts.length;
    theirs(digest);
    save();
    await until(() => d.shown.toasts.length > n);
    expect((d.shown.toasts.at(-1) as { message: string }).message).toContain("Save again to replace that change with it.");
    // The second press of a habitual double save is not the person's answer.
    const sent = inputs(d, op).length;
    save();
    await settle();
    expect(inputs(d, op).length).toBe(sent);
    readRefusal();
  }
  // Another refusal, as of too many requests, says nothing of a change, so it takes no newer copy as the one replaced.
  theirs("d4");
  busy.on = true;
  save();
  await until(() => (d.shown.toasts.at(-1) as { message: string }).message === TOO_MANY.message);
  busy.on = false;
  readRefusal();
  save();
  await until(() => inputs(d, op).length === 4);
  await settle();
  expect((d.shown.toasts.at(-1) as { message: string }).message).toContain("Save again to replace that change with it.");
  readRefusal();
  save();
  await until(() => inputs(d, op).length === 5);
  await settle();
  expect(inputs(d, op).map((i) => [i.body, i.base_digest])).toEqual(["d", "d2", "d3", "d3", "d4"].map((digest) => ["Mine.", digest]));
  expect(d.shown.toasts.at(-1)).toMatchObject({ variant: "success" });
}

test("PA-426: a save over a profile changed elsewhere is refused, a second replaces it, and one more change is refused again", async () => {
  let current = CURRENT;
  const busy = { on: false };
  const refused = { ok: false, code: "invalid_state", message: PROFILE_CHANGED, details: { reason: "profile_changed" } };
  const { d } = await withBookings([], (op, input) => {
    if (op === "profile") return { ok: true, output: { accepted: { ...ACCEPTED, body: current.body }, current } };
    if (op === "save_profile") return busy.on ? TOO_MANY : input.base_digest === current.digest ? { ok: true, output: {} } : refused;
    return undefined;
  });
  d.command("irl.profile");
  await until(() => loaded(d, "profile"));
  d.key("irl.profile.edit", "e");
  await savesOverTwoChanges(d, () => d.key("irl.profile.save", "ctrl+s"), editor(d, "profile"), (digest) => (current = { ...CURRENT, digest }), "save_profile", busy);
  d.cleanup();
});

test("PA-426: an admin's save over a person's profile follows the same rule", async () => {
  let current = PROFILE_C;
  const busy = { on: false };
  const refused = { ok: false, code: "invalid_state", message: "The profile changed since it was read.", details: { reason: "profile_changed" } };
  const { d, on } = await withPersonProfile((op, input) => {
    if (op === "admin_profile") return { ok: true, output: current };
    if (op === "admin_put_profile") return busy.on ? TOO_MANY : input.base_digest === current.digest ? { ok: true, output: current } : refused;
    return undefined;
  });
  on("edit", "e");
  await savesOverTwoChanges(d, () => on("save", "ctrl+s"), editor(d, "admin_profile"), (digest) => (current = { ...PROFILE_C, digest }), "admin_put_profile", busy);
  d.cleanup();
});

test("PA-427: /book reads once when it opens, and the projects with it", async () => {
  const { d } = await withBookings();
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  expect(["calendar", "own_bookings", "projects"].map((op) => count(d, op))).toEqual([1, 1, 1]);
  d.cleanup();
});

test("PA-427: a booking that ends without one says why: a slow read, another dialog, a request under way or no account", async () => {
  const { d, hold } = await withBookings();
  let release!: () => void;
  hold.calendar = new Promise((r) => (release = r));
  d.command("irl.book");
  await until(() => d.shown.toasts.length === 1);
  expect(d.shown.toasts[0]).toEqual({ message: BOOKING_COPY.reading, variant: "info" });
  d.key("irl.book.new", "b");
  await until(() => d.shown.toasts.length === 2);
  expect(d.shown.toasts[1]).toEqual({ message: BOOKING_COPY.busy, variant: "info" });
  // A card opens while the calendar is read, and one takes a question's place.
  d.send(state({ status: CARD() }));
  release();
  await until(() => d.shown.toasts.length === 3);
  d.send(state());
  await settle();
  d.key("irl.book.new", "b");
  await until(() => d.shown.selects.length === 1);
  d.send(state({ status: CARD() }));
  await until(() => d.shown.toasts.length === 4);
  expect(d.shown.toasts.slice(2)).toEqual([1, 2].map(() => ({ message: BOOKING_COPY.interrupted, variant: "info" })));
  // Escape is the person's own choice, so nothing is said.
  d.send(state());
  await settle();
  d.key("irl.book.new", "b");
  await until(() => d.shown.selects.length === 2);
  d.escape();
  await Bun.sleep(5);
  expect(d.shown.toasts.length).toBe(4);
  d.send(state({ account: null }));
  await settle();
  d.key("irl.book.new", "b");
  await until(() => d.shown.toasts.length === 5);
  expect(d.shown.toasts[4]).toEqual({ message: BOOKING_COPY.notReady, variant: "info" });
  expect(inputs(d, "book")).toEqual([]);
  d.cleanup();
});

test("PA-428: a device notice waits for the dialog on screen, and then shows", async () => {
  const { d } = await withMemory();
  d.key("irl.memory.edit", "e");
  const device = { id: 2, name: "Second laptop", platform: "macOS", enrolled_at: at(0), last_used_at: at(0), limited_until: null };
  const noticed = state({ deviceNotices: [device] });
  d.send(noticed);
  expect([d.shown.dialogs, d.open()]).toEqual([0, true]);
  d.escape();
  d.send(noticed);
  expect(d.shown.dialogs).toBe(1);
  expect(d.shown.renders[0]!().props.text().title).toBe("A new device was added to your account");
  d.cleanup();
});

test("PA-429: a sign-in that answers after Escape leaves the dialog that has opened since", async () => {
  let reply!: () => void;
  const d = await drive({ answer: (op) => (op === "sign_in" ? new Promise((r) => (reply = () => r({ ok: true, output: { display_name: "Person A", first_device: false } }))) : undefined) });
  void signIn(d);
  await until(() => reply !== undefined);
  d.escape();
  d.send(state({ status: CARD() }));
  expect(d.open()).toBe(true);
  const cleared = d.shown.cleared;
  reply();
  await settle();
  expect([d.open(), d.shown.cleared]).toEqual([true, cleared]);
  d.cleanup();
});

test("PA-430: countdowns follow the service's clock when the laptop's is wrong", async () => {
  setSystemTime(new Date(NOW - 3 * MIN));
  const d = await drive();
  d.send(state({ clockOffset: 3 * MIN, status: status({ machine: { ...status().machine, phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: at(2 * MIN) } } }) }));
  expect(d.appended("app").props.children.props.children).toContain("2:00 left");
  d.cleanup();
});

test("PA-427: leaving /book while the calendar or the projects are read asks nothing", async () => {
  for (const op of ["calendar", "projects"]) {
    const reads = heldReads();
    const { d, data } = await withBookings([], (o) => (o === op ? reads.answer() : undefined));
    d.command("irl.book");
    await until(() => reads.calls.length === 1);
    await settle();
    d.key("irl.book.back", "escape");
    reads.calls[0]!(op === "calendar" ? data.cal : { projects: [] });
    await settle();
    expect([op, d.route(), d.shown.selects, d.shown.toasts]).toEqual([op, { type: "home" }, [], []]);
    d.cleanup();
  }
});

test("PA-425: r after a failed read says Loading until it answers", async () => {
  const reads = heldReads();
  let failed = false;
  const { d } = await withRecords("staff", (op) => (op !== "devices" ? undefined : failed ? reads.answer() : ((failed = true), { ok: false, code: "network", message: "Refused." })));
  d.command("irl.devices");
  await until(() => lines(d, "devices")[0] === "Refused.");
  d.key("irl.devices.refresh", "r");
  expect(lines(d, "devices")[0]).toBe("Loading…");
  d.cleanup();
});

test("PA-424: a long first sign-in notice scrolls on screen, so OK stays in a low terminal", async () => {
  const d = await drive({ answer: (op) => (op === "notice" ? { ok: true, output: { notice: "word ".repeat(300), usage_rules: "Rules." } } : undefined) });
  d.send(state({ noticeDue: true }));
  await until(() => titles(d).length === 1);
  const text = d.shown.renders.at(-1)!().props.text();
  expect(text.lines.length + text.scroll.rows).toBeLessThanOrEqual(dialogTextRows(terminal.height));
  expect(text.buttons).toEqual(["OK"]);
  d.cleanup();
});

test("PA-430: /book reads and offers from the service's clock when the laptop's is wrong", async () => {
  const { d } = await withBookings();
  const ahead = 2 * 24 * 60 * MIN;
  d.send(state({ clockOffset: ahead }));
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  expect(Math.abs(Date.parse(inputs(d, "calendar")[0].from) - (NOW + ahead))).toBeLessThan(MIN);
  expect(d.shown.selects[0]!.options[0]!.value).toBe(labDay(NOW + ahead, LAB));
  d.cleanup();
});

/** Presses the button that is not selected first, as "Discard" and "End my turn". */
const pressFirst = (d: Driven) => (d.key("irl.choice.left", "left"), d.key("irl.choice.press", "return"));

test("text typed between Ctrl+S and the answer stays in the editor, and the next save starts from what was saved", async () => {
  const reads = heldReads();
  const bodies = { profile: { accepted: ACCEPTED, current: CURRENT }, admin_profile: PROFILE_C } as Record<string, unknown>;
  const answer = (op: string) => (op === "save_profile" || op === "admin_put_profile" ? reads.answer() : op in bodies ? { ok: true, output: bodies[op] } : undefined);
  const own = await drive({ answer });
  own.send(state());
  own.command("irl.profile");
  await settle();
  const other = await withPersonProfile(answer);
  const screens = [
    { d: own, name: "profile", op: "save_profile", key: (id: string, k: string) => own.key(`irl.profile.${id}`, k) },
    { d: other.d, name: "admin_profile", op: "admin_put_profile", key: other.on },
  ];
  for (const { d, name, op, key } of screens) {
    reads.calls.length = 0;
    const editing = () => d.screen(name).props.when != null;
    key("edit", "e");
    const area = editor(d, name);
    area.type("First.");
    key("save", "ctrl+s");
    await until(() => reads.calls.length === 1);
    area.type("First. Second.");
    reads.calls[0]!({ ...CURRENT, digest: "saved", body: "First." });
    await settle();
    expect([name, editing(), editor(d, name).initial]).toEqual([name, true, "First. Second."]);
    expect(d.shown.toasts.at(-1)).toEqual({ message: PROFILE_EDITOR.typedSince, variant: "info" });
    // What was typed since is a change, so Escape asks.
    key("back", "escape");
    expect(titles(d).at(-1)).toBe(DISCARD_TEXT.title);
    d.key("irl.choice.press", "return");
    key("save", "ctrl+s");
    await until(() => reads.calls.length === 2);
    expect(inputs(d, op).map((i) => [i.body, i.base_digest])).toEqual([["First.", expect.any(String)], ["First. Second.", "saved"]]);
    reads.calls[1]!({ ...CURRENT, digest: "later", body: "First. Second." });
    await until(() => !editing());
    d.cleanup();
  }
});

test("a setting's text typed after Ctrl+S stays, and its next save is not taken for another admin's change", async () => {
  const key = "notice.usage_rules_text";
  let reply: (() => void) | undefined;
  let hold = true;
  const { d, values, press, select, sent, editing } = await withSettings((op, input) => {
    if (op !== "admin_set_setting" || !hold) return undefined;
    hold = false;
    return new Promise((r) => (reply = () => ((values[key] = input.value), r({ ok: true, output: {} }))));
  });
  select(key);
  press("enter", "return");
  const area = editor(d, "admin_settings");
  area.type("First.");
  press("save", "ctrl+s");
  await until(() => reply !== undefined);
  area.type("First. Second.");
  reply!();
  await settle();
  expect([editing(), editor(d, "admin_settings").initial]).toEqual(["Usage rules", "First. Second."]);
  press("save", "ctrl+s");
  await until(() => editing() === null);
  expect(sent().map((i) => i.value)).toEqual(["First.", "First. Second."]);
  expect(d.shown.toasts).toEqual([{ message: PROFILE_EDITOR.typedSince, variant: "info" }]);
  d.cleanup();
});

test("a setting's text discarded while it is read again is not saved, and one already sent is reported", async () => {
  const answers = { admin_settings: "", saved: "The text was sent before you discarded it, and it is saved.", refused: "The text was sent before you discarded it, and it was not saved: No." };
  for (const [held, end, told] of [["admin_settings", true, ""], ["admin_set_setting", true, answers.saved], ["admin_set_setting", false, answers.refused]] as const) {
    let reply: ((r?: unknown) => void) | undefined;
    let hold = false;
    const { d, press, select, sent, editing } = await withSettings((op) => {
      if (!hold || op !== held) return undefined;
      hold = false;
      return new Promise((r) => (reply = r));
    });
    const catalog = JSON.parse(JSON.stringify(settingsCatalog(Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.default])) as Record<SettingKey, unknown>)));
    select("notice.usage_rules_text");
    press("enter", "return");
    editor(d, "admin_settings").type("Not this.");
    hold = true;
    press("save", "ctrl+s");
    await until(() => reply !== undefined);
    press("back", "escape");
    await until(() => d.open());
    pressFirst(d);
    await until(() => editing() === null);
    reply!(end ? { ok: true, output: { settings: {}, catalog, client_version: "0.3.0" } } : { ok: false, code: "invalid_request", message: "No." });
    await settle();
    expect([held, sent().length]).toEqual([held, held === "admin_settings" ? 0 : 1]);
    expect(d.shown.toasts.map((t: any) => t.message)).toEqual(told === "" ? [] : [told]);
    d.cleanup();
  }
});

test("the question about discarding closes once the save it was asked over succeeds", async () => {
  const reads = heldReads();
  const d = await drive({ answer: (op) => (op === "save_profile" ? reads.answer() : op === "profile" ? { ok: true, output: { accepted: ACCEPTED, current: CURRENT } } : undefined) });
  d.send(state());
  d.command("irl.profile");
  await settle();
  d.key("irl.profile.edit", "e");
  editor(d).type("Changed.");
  d.key("irl.profile.save", "ctrl+s");
  await until(() => reads.calls.length === 1);
  d.key("irl.profile.back", "escape");
  expect(d.open()).toBe(true);
  reads.calls[0]!(CURRENT);
  await settle();
  expect([d.open(), screenLines(d) === null]).toEqual([false, false]);
  d.cleanup();
});

test("while a reading screen shows only why it could not read, no key acts on a row, and r and Escape still work", async () => {
  const FAIL = { ok: false, code: "network", message: "Refused." };
  let failing = false;
  const down = (op: string) => (failing && ["admin_projects", "devices", "memory", "usage", "calendar", "own_bookings", "profile"].includes(op) ? FAIL : undefined);
  const notes = { ok: true, output: { user_id: 2, enabled: true, notes: NOTES, problem: null, budgets: { style: 2000, project: 2000 } } };
  const waiting = { ok: true, output: { accepted: ACCEPTED, current: NEWER } };
  const extra = (op: string) => down(op) ?? (op === "memory" ? notes : op === "profile" ? waiting : undefined);
  const screens: Array<[name: string, keys: Array<[id: string, bind: string]>]> = [
    ["admin_projects", [["archive", "x"], ["rename", "n"], ["add", "a"]]],
    ["devices", [["remove", "d"], ["code", "c"], ["generate", "g"]]],
    ["memory", [["edit", "e"], ["delete", "d"], ["clear", "p"], ["forget", "f"], ["toggle", "o"]]],
    ["records", [["save", "s"]]],
    ["profile", [["accept", "a"], ["edit", "e"]]],
    ["book", [["cancel", "c"]]],
    ["calendar", [["book", "b"], ["cancel", "c"], ["details", "return"]]],
  ];
  for (const [name, keys] of screens) {
    failing = false;
    const { d } = name === "book" || name === "calendar" ? await withBookings([booking(5, "Person B", at(0), at(60 * MIN), { yours: true })], extra) : await withRecords("admin", extra);
    if (name === "admin_projects") (d.command("irl.admin"), d.key("irl.admin.open", "4"));
    else d.command(`irl.${name}`);
    await until(() => loaded(d, name));
    await settle();
    if (d.open()) d.escape();
    failing = true;
    d.key(`irl.${name}.refresh`, "r");
    await until(() => lines(d, name)[0] === "Refused.");
    const before = [d.shown.calls.length, d.shown.dialogs, d.shown.prompts.length, d.shown.alerts.length];
    for (const [id, bind] of keys) expect([name, id, d.key(`irl.${name}.${id}`, bind)]).toEqual([name, id, false]);
    d.key(`irl.${name}.down`, "down");
    await settle();
    expect([name, d.shown.calls.length, d.shown.dialogs, d.shown.prompts.length, d.shown.alerts.length]).toEqual([name, ...before]);
    failing = false;
    d.key(`irl.${name}.refresh`, "r");
    await until(() => loaded(d, name) && lines(d, name)[0] !== "Refused.");
    d.key(`irl.${name}.back`, "escape");
    expect([name, d.route().name]).not.toEqual([name, name]);
    d.cleanup();
  }
});

test("/release names the turn it asked about, and ends nothing once another turn has begun", async () => {
  const { d } = await withBookings();
  const holding = (kind: "walk_up" | "booked", since: number) =>
    state({
      status: status({
        machine: { state: "held", held_by_you: true, holder: { display_name: "Person B" }, phase: kind, turn: { kind, started_at: at(since) } },
        your_turn: { kind, ends_at: null, limit_at: null, quiet_release_at: null, still_here: false },
      }),
    });
  d.send(holding("walk_up", -10 * MIN));
  d.command("irl.release");
  // The person's own booking starts while the question is on screen.
  d.send(holding("booked", 0));
  pressFirst(d);
  await settle();
  expect(d.shown.calls).not.toContain("release");
  expect(d.shown.toasts).toEqual([{ message: BOOKING_COPY.otherTurn, variant: "info" }]);
  d.command("irl.release");
  pressFirst(d);
  await until(() => d.shown.calls.includes("release"));
  expect(inputs(d, "release")).toEqual([{ user_id: 2, turn_started_at: at(0) }]);
  d.cleanup();
});

test("\"Release it now\" on the still-there card names the turn on screen", async () => {
  const d = await drive();
  d.send(state({ status: status({ machine: { state: "held", held_by_you: true, phase: "booked", turn: { kind: "booked", started_at: at(-30 * MIN) } }, cards: [{ type: "still_there", release_at: at(5 * MIN) }] }) }));
  d.key("irl.card.right", "right");
  d.key("irl.card.press", "return");
  await settle();
  expect(inputs(d, "release")).toEqual([{ turn_started_at: at(-30 * MIN) }]);
  d.cleanup();
});

test("a sign-out while a booking or records dialog is open leaves the sign-in dialog open", async () => {
  const booking = await withBookings();
  booking.d.command("irl.book");
  await until(() => booking.d.shown.selects.length === 1);
  const records = await withRecords();
  records.d.command("irl.records");
  await until(() => loaded(records.d, "records"));
  records.d.key("irl.records.save", "s");
  await until(() => records.d.open());
  for (const { d } of [booking, records]) {
    d.select({ providerID: "irl", modelID: "irl" });
    d.send(signedOut());
    await settle();
    expect(d.open()).toBe(true);
    expect(d.shown.renders.at(-1)!().props.form.isOpen()).toBe(true);
    d.cleanup();
  }
});

test("an admin who leaves the list before its first read answers is asked nothing", async () => {
  const turn = { ok: true, output: { turn: TURN_OF_C, now: at(0), time_zone: LAB } };
  for (const [id, key, op, reply] of [
    ["end_turn", "e", "admin_current_turn", turn],
    ["block", "b", "admin_current_turn", turn],
    ["cancel", "x", "admin_bookings", { ok: true, output: { bookings: [BOOKED(1, 3, "Person C", HOUR, 2 * HOUR)] } }],
  ] as const) {
    let answer: (() => void) | undefined;
    let hold = false;
    const { d, press } = await withAdminBookings((o) => (hold && o === op ? new Promise((r) => (answer = () => r(reply))) : undefined));
    hold = true;
    press(id, key);
    await until(() => answer !== undefined);
    press("back", "escape");
    answer!();
    await settle();
    expect([id, d.open(), d.shown.selects.length]).toEqual([id, false, 0]);
    d.cleanup();
  }
  let answer: (() => void) | undefined;
  let hold = false;
  const { d, data, press } = await withViewers((o) => (hold && o === "admin_viewers" ? new Promise((r) => (answer = () => r({ ok: true, output: { viewers: [VIEWER(3, "Person C", { browsers: 1 })], notice_is_default: true } }))) : undefined));
  expect(data.viewers[0]!.id).toBe(3);
  hold = true;
  press("new_link", "c");
  await until(() => answer !== undefined);
  press("back", "escape");
  answer!();
  await settle();
  expect([d.open(), d.shown.calls.includes("admin_issue_viewer_link")]).toEqual([false, false]);
  d.cleanup();
});

test("a paused agent's person sees the offer, and Start now starts the turn", async () => {
  const d = await drive();
  const offered = status({ machine: { phase: "offered", offer: { to_you: true, display_name: "Person B", expires_at: at(2 * MIN) } } });
  d.send(state({ hold: { mode: "paused", count: 1 } }));
  expect(titles(d)).toEqual(["Your turn has ended"]);
  d.send(state({ hold: { mode: "paused", count: 1 }, status: offered }));
  expect(titles(d).at(-1)).toBe("The machine is yours to start");
  d.key("irl.card.press", "return");
  await settle();
  expect(d.shown.calls).toEqual(["here"]);
  d.cleanup();
});

test("a notice whose OK cannot be stored says so", async () => {
  const d = await drive({ answer: (op) => (op === "notice_seen" ? { ok: false, code: "internal_error", message: "It could not be stored." } : undefined) });
  d.send(state({ noticeDue: true }));
  await until(() => titles(d).length === 1);
  d.key("irl.choice.press", "return");
  await settle();
  expect(d.shown.toasts).toEqual([{ message: "It could not be stored.", variant: "error" }]);
  d.cleanup();
});

test("a read that answers after the plugin was closed opens no dialog", async () => {
  const reads = heldReads();
  const mine = booking(5, "Person B", at(-45 * MIN), at(15 * MIN), { yours: true, state: "active" });
  const { d, data } = await withBookings([mine], (op) => (op === "calendar" ? reads.answer() : undefined));
  d.command("irl.extend");
  await until(() => reads.calls.length === 1);
  d.cleanup();
  reads.calls[0]!(data.cal);
  await settle();
  expect([d.open(), d.shown.selects, d.shown.toasts]).toEqual([false, [], []]);
});

test("/book: a booking that appears above the selected one does not take the selection", async () => {
  const mine = (id: number, hours: number) => booking(id, "Person B", at(hours * HOUR), at((hours + 1) * HOUR), { yours: true });
  const { d, data } = await withBookings([mine(1, 3), mine(2, 5)]);
  d.command("irl.book");
  await until(() => d.shown.selects.length === 1);
  d.escape();
  d.key("irl.book.down", "down");
  const chosenRow = lines(d, "book").find((l) => l.startsWith(">"))!;
  data.own.bookings = [mine(3, 1), mine(1, 3), mine(2, 5)];
  d.key("irl.book.refresh", "r");
  await until(() => lines(d, "book").filter((l) => /^[> ] .*Dec|^[> ] .*(AM|PM)/.test(l)).length === 3);
  expect(lines(d, "book").find((l) => l.startsWith(">"))).toBe(chosenRow);
  d.cleanup();
});

test("/calendar: the cursor stays on its date when a read after midnight moves the first day on", async () => {
  const { d } = await withBookings();
  d.command("irl.calendar");
  await until(() => loaded(d, "calendar"));
  d.key("irl.calendar.right", "right");
  d.key("irl.calendar.right", "right");
  d.key("irl.calendar.details", "return");
  d.escape();
  setSystemTime(new Date(NOW + 24 * HOUR));
  d.key("irl.calendar.refresh", "r");
  await until(() => inputs(d, "calendar").at(-1).from === "2026-12-15T06:00:00.000Z");
  await settle();
  d.key("irl.calendar.details", "return");
  const [before, after] = d.shown.alerts as Array<{ title: string }>;
  expect(after!.title).toBe(before!.title);
  d.cleanup();
});

test("/calendar reads again each minute while it is on screen, which shows another person's later booking", async () => {
  const started = spyOn(globalThis, "setInterval");
  const { d } = await withBookings();
  const i = started.mock.calls.findIndex(([, ms]) => ms === MIN);
  const tick = started.mock.calls[i]?.[0] as () => void;
  const timer = started.mock.results[i]?.value as ReturnType<typeof setInterval>;
  started.mockRestore();
  expect(i).toBeGreaterThanOrEqual(0);
  tick();
  expect(count(d, "calendar")).toBe(0);
  d.command("irl.calendar");
  await until(() => loaded(d, "calendar"));
  const reads = count(d, "calendar");
  tick();
  // Not over a read that has not answered.
  tick();
  await settle();
  expect(count(d, "calendar")).toBe(reads + 1);
  const cleared = spyOn(globalThis, "clearInterval");
  d.cleanup();
  expect(cleared.mock.calls.map(([t]) => t)).toContain(timer);
  cleared.mockRestore();
});

test("/profile reads again after a refused acceptance, and an acceptance that answers after the screen was left edits nothing", async () => {
  let value: unknown = { accepted: ACCEPTED, current: NEWER };
  let refuse = true;
  const reads = heldReads();
  const d = await drive({
    answer: (op) => (op === "profile" ? { ok: true, output: value } : op === "accept_profile" ? (refuse ? { ok: false, code: "invalid_state", message: "Changed once more." } : reads.answer()) : undefined),
  });
  d.send(state());
  d.command("irl.profile");
  await settle();
  d.key("irl.profile.accept", "a");
  value = { accepted: ACCEPTED, current: { ...NEWER, digest: "newest" } };
  pressFirst(d);
  await settle();
  refuse = false;
  d.key("irl.profile.edit", "e");
  pressFirst(d);
  await until(() => reads.calls.length === 1);
  expect(inputs(d, "accept_profile").map((i) => i.digest)).toEqual(["new", "newest"]);
  d.key("irl.profile.back", "escape");
  value = { accepted: NEWER, current: NEWER };
  reads.calls[0]!({});
  await settle();
  d.command("irl.profile");
  await settle();
  expect(screenLines(d)).not.toBeNull();
  d.cleanup();
});

test("/devices: g pressed twice makes one code", async () => {
  const reads = heldReads();
  const { d } = await withRecords("staff", (op) => (op === "issue_code" ? reads.answer() : undefined));
  d.command("irl.devices");
  await until(() => loaded(d, "devices"));
  d.key("irl.devices.generate", "g");
  d.key("irl.devices.generate", "g");
  await until(() => reads.calls.length > 0);
  reads.calls[0]!({ code: "123456", expires_at: at(10 * MIN) });
  await until(() => d.shown.alerts.length === 1);
  expect(count(d, "issue_code")).toBe(1);
  d.escape();
  await settle();
  d.key("irl.devices.generate", "g");
  expect(count(d, "issue_code")).toBe(2);
  d.cleanup();
});

/** Person B on `/report`. `sent` answers `send_report`. */
async function withReport(sent: () => unknown = () => ({ ok: true, output: {} }), details: () => Promise<unknown> | undefined = () => undefined) {
  const { d } = await withRecords("staff", (op) => {
    const reply = { ok: true, output: { details: "IRL Agent 0.9.0\nmacOS", contact: "Person C" } };
    if (op === "report_details") return details()?.then(() => reply) ?? reply;
    return op === "send_report" ? sent() : undefined;
  });
  d.command("irl.report");
  await settle();
  const on = (id: string, key: string) => d.key(`irl.report.${id}`, key);
  return {
    d,
    on,
    writing: () => d.screen("report").props.when !== null,
    preview: () => drawnLines(d.screen("report").props.fallback),
    async write(text: string) {
      const area = editor(d, "report");
      area.type(text);
      readRefusal();
      on("save", "ctrl+s");
      await settle();
    },
  };
}

test("/report shows everything that is sent before it sends it, and only s sends", async () => {
  const { d, on, write, writing, preview } = await withReport();
  const view = d.screen("report");
  expect(drawnLines(view.props.children(() => view.props.when)).join(" ")).toContain("For help, ask: Person C");
  expect(on("send", "s")).toBe(false);
  await write("  ");
  expect(d.shown.toasts).toEqual([{ message: REPORT_COPY.empty, variant: "error" }]);
  await write("x".repeat(REPORT_LIMIT + 1));
  expect(d.shown.toasts.at(-1)).toEqual({ message: REPORT_COPY.tooLong(REPORT_LIMIT + 1), variant: "error" });
  await write("The screen\nstayed empty.");
  expect(writing()).toBe(false);
  for (const line of ["The screen", "stayed empty.", "IRL Agent 0.9.0", "macOS", "s: send · Escape: change the text"]) expect(preview()).toContain(line);
  // PA-519: the person knows that it can leave the lab before they send it.
  expect(preview().join(" ").replace(/\s+/g, " ")).toContain("by email, without your name, through the company Formspree");
  // Escape leads back to the text.
  on("back", "escape");
  expect(editor(d, "report").initial).toBe("The screen\nstayed empty.");
  await write("The screen stayed empty.");
  expect(inputs(d, "send_report")).toEqual([]);
  on("send", "s");
  await until(() => d.route().type === "home");
  expect(inputs(d, "send_report")).toEqual([{ user_id: 2, text: "The screen stayed empty.", details: "IRL Agent 0.9.0\nmacOS" }]);
  expect(d.shown.toasts.at(-1)).toEqual({ message: REPORT_COPY.sent, variant: "success" });
  // The next report starts empty.
  d.command("irl.report");
  expect(editor(d, "report").initial).toBe("");
  d.cleanup();
});

test("/report keeps a report that could not be sent, says why and whom to ask, and sends it again", async () => {
  let down = true;
  const { d, on, write, preview } = await withReport(() => (down ? { ok: false, code: "network", message: "The lab service cannot be reached." } : { ok: true, output: {} }));
  await write("The screen stayed empty.");
  on("send", "s");
  // A second press while it is sent sends nothing more.
  expect(on("send", "s")).toBe(false);
  await until(() => preview().some((l) => l.startsWith("The report was not sent.")));
  expect(preview()).toContain("For help, ask: Person C");
  expect(preview()).toContain("The screen stayed empty.");
  down = false;
  on("send", "s");
  await until(() => d.route().type === "home");
  expect(count(d, "send_report")).toBe(2);
  d.cleanup();
});

test("/report asks before a text is lost, keeps it over a sign-out, and never shows it to another account", async () => {
  const { d, on, write, writing, preview } = await withReport();
  editor(d, "report").type("Mine.");
  on("back", "escape");
  await until(() => titles(d).length === 1);
  expect(titles(d)).toEqual([REPORT_COPY.discard.title]);
  d.key("irl.choice.press", "return");
  await settle();
  expect(writing()).toBe(true);
  await write("Mine.");
  d.send(signedOut());
  expect(preview()).toContain("Mine.");
  d.send(state({ account: { userId: 3, displayName: "Person C", role: "staff", limitedUntil: null } }));
  expect(d.route()).toEqual({ type: "home" });
  d.command("irl.report");
  expect(editor(d, "report").initial).toBe("");
  d.cleanup();
});

test("/report drops a text whose details arrive after another account signed in", async () => {
  const held = Promise.withResolvers<void>();
  let hold = false;
  const { d, on, write, writing } = await withReport(undefined, () => (hold ? held.promise : undefined));
  hold = true;
  await write("Mine.");
  d.send(state({ account: { userId: 3, displayName: "Person C", role: "staff", limitedUntil: null } }));
  hold = false;
  held.resolve();
  await settle();
  d.command("irl.report");
  expect(writing()).toBe(true);
  expect(editor(d, "report").initial).toBe("");
  expect(on("send", "s")).toBe(false);
  expect(inputs(d, "send_report")).toEqual([]);
  d.cleanup();
});

const REPORTED = (id: number, over: Partial<AdminReport> = {}): AdminReport => ({ id, user_id: 3, display_name: "Person C", created_at: at(-5 * MIN), text: "The screen stayed empty.\nTwice.", details: "IRL Agent 0.9.0", done_at: null, ...over });

test("p opens the Problem reports screen from /admin, Enter reads one whole, and d and x act on it", async () => {
  let reports = [REPORTED(5), REPORTED(4, { done_at: at(0) })];
  const { d } = await withRecords("admin", (op, input) => {
    if (op === "admin_reports") return { ok: true, output: { reports } };
    if (op === "admin_set_report") reports = reports.map((r) => (r.id === input.id ? { ...r, done_at: input.done ? at(0) : null } : r));
    if (op === "admin_delete_report") reports = reports.filter((r) => r.id !== input.id);
    return undefined;
  });
  d.command("irl.admin");
  d.key("irl.admin.open", "p");
  const list = () => marked(d, "admin_reports");
  await until(() => list().length > 0);
  expect(list()[0]).toContain("Person C open The screen stayed empty.");
  d.key("irl.admin_reports.enter", "return");
  const one = () => listLines(d, "admin_report");
  await until(() => one().includes("Twice."));
  expect(one()).toContain("IRL Agent 0.9.0");
  d.key("irl.admin_report.done", "d");
  await until(() => one().some((l) => l.endsWith("· done")));
  expect(inputs(d, "admin_set_report")).toEqual([{ user_id: 2, id: 5, done: true }]);
  // The list behind it knows.
  d.key("irl.admin_report.back", "escape");
  await until(() => list()[0]!.includes(" done "));
  // Deleting asks with "Keep it" selected.
  d.key("irl.admin_reports.delete", "x");
  await until(() => titles(d).length === 1);
  d.key("irl.choice.press", "return");
  await settle();
  expect(count(d, "admin_delete_report")).toBe(0);
  d.key("irl.admin_reports.delete", "x");
  await until(() => titles(d).length === 2);
  d.key("irl.choice.right", "right");
  d.key("irl.choice.press", "return");
  await until(() => count(d, "admin_delete_report") === 1);
  expect(inputs(d, "admin_delete_report")).toEqual([{ user_id: 2, id: 5 }]);
  d.cleanup();
});
