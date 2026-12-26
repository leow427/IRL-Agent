import { afterEach, expect, spyOn, test } from "bun:test";
import * as fsp from "node:fs/promises";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { createMemoryStore, SETTINGS_UNREADABLE } from "../../src/core/memory/file";
import { NOTES_PREAMBLE } from "../../src/core/memory/notes";
import { DIR, IRL, OTHER, pluginService, pluginWindow, type PluginService } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const REFUSED = "Memory is not available here.";
const TOAST = "IRL Agent keeps notes about how you work, on this laptop only. Admins can't see them. /memory to view, edit or turn off.";
const SEED = "# IRL Agent memory\n\n## Coding style\n- Uses tabs.\n\n## Conversation style\n- Prefers short answers.\n\n## Projects\n\n### /work/project\n- Left off at the cancel button.\n";

type Window = Awaited<ReturnType<typeof pluginWindow>>;

async function setup() {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  return { s, w, ...helpers(s, w) };
}

function helpers(s: PluginService, w: Window) {
  const file = join(s.dataDir, "memory", `account-${s.b.user.id}.md`);
  /** Fires the `context` hook with the remember tool and another tool offered, and returns what is left of them. */
  const context = async (sessionID = "ses_root", model: Plugin.ModelRef = IRL) => {
    const event: Plugin.SessionContext = {
      sessionID,
      agent: "build",
      model,
      system: [{ type: "text", text: "You are OpenCode." }],
      messages: [],
      options: {},
      tools: { remember: { description: "remember", input: {} }, read: { description: "read", input: {} } },
    };
    await w.host.fireSession("context", event);
    const notes = event.system.map((p) => p.text).find((t) => t.startsWith(NOTES_PREAMBLE)) ?? null;
    return { notes, tools: Object.keys(event.tools) };
  };
  const tool = () => w.host.tools().find((t) => t.name === "remember") as Plugin.ToolInfo;
  /** Calls the tool as OpenCode does for a call in `sessionID`, with the call details given. */
  const remember = async (input: Record<string, unknown>, over: Partial<Plugin.ToolContext> = {}) => {
    const result = await tool().execute(input, {
      sessionID: "ses_root",
      agent: "build",
      messageID: "msg_1",
      id: "call_1",
      signal: new AbortController().signal,
      progress: async () => {},
      ...over,
    });
    return result.content;
  };
  const prompt = (sessionID: string, metadata?: Record<string, unknown>) =>
    w.host.fireSession("prompt", { sessionID, messageID: "msg_0", prompt: { text: "hi" }, delivery: "steer", ...(metadata ? { metadata } : {}) });
  const seed = (text = SEED) => (mkdirSync(join(s.dataDir, "memory"), { recursive: true }), writeFileSync(file, text));
  const toasts = () => w.host.rpcEvents().filter((e) => e.name === "toast").map((e) => (e.data as { message: string }).message);
  const userId = s.b.user.id;
  return { file, context, tool, remember, prompt, seed, toasts, userId };
}

test("the remember tool is offered only to the IRL model in a root session", async () => {
  const { context, tool, prompt } = await setup();
  // Registered once, never inside Code Mode.
  expect(tool().options).toMatchObject({ codemode: false });
  expect((await context("ses_root")).tools).toEqual(["remember", "read"]);
  // A subagent's session, another model, and a session that cannot be read keep the other tools only.
  expect((await context("ses_child")).tools).toEqual(["read"]);
  expect((await context("ses_root", OTHER)).tools).toEqual(["read"]);
  expect((await context("ses_missing")).tools).toEqual(["read"]);
  // An automation's turn has no tool until the person prompts again.
  await prompt("ses_root", { automation: { id: "auto_1" } });
  expect((await context("ses_root")).tools).toEqual(["read"]);
  await prompt("ses_root");
  expect((await context("ses_root")).tools).toEqual(["remember", "read"]);
});

test("a save returns a one-line result that names the note", async () => {
  const { context, remember, file } = await setup();
  await context("ses_root");
  expect(await remember({ action: "save", section: "conversation", note: "Prefers short answers." })).toBe("Saved: Prefers short answers.");
  expect(await remember({ action: "save", section: "project", note: "Works on the booking screen." })).toBe("Saved: Works on the booking screen.");
  expect(await remember({ action: "replace", section: "conversation", old: "Prefers short answers.", note: "Prefers answers without a summary." })).toBe(
    'Replaced "Prefers short answers." with "Prefers answers without a summary."',
  );
  expect(await remember({ action: "remove", section: "project", old: "Works on the booking screen." })).toBe("Removed: Works on the booking screen.");
  expect(readFileSync(file, "utf8")).toContain("- Prefers answers without a summary.");
  // A refused note and an input of the wrong shape answer with a message, and change nothing.
  expect(await remember({ action: "save", section: "coding", note: "password: hunter2" })).toBe("That looks like a password, key or token. A note never holds one.");
  expect(await remember({ action: "save", section: "everything", note: "x" })).toBe("The memory tool was called with invalid values.");
  expect(readFileSync(file, "utf8")).not.toContain("hunter2");
});

test("calls from an automation, from Code Mode, from a subagent or from another provider are refused", async () => {
  const { context, remember, prompt, file } = await setup();
  const save = { action: "save", section: "coding", note: "Uses tabs." };
  // A session no context hook has seen yet is not known to be the IRL model's.
  expect(await remember(save)).toBe(REFUSED);
  await context("ses_root");
  await context("ses_child");
  expect(await remember(save, { codemode: true })).toBe(REFUSED);
  expect(await remember(save, { automation: { id: "auto_1" } })).toBe(REFUSED);
  expect(await remember(save, { sessionID: "ses_child" })).toBe(REFUSED);
  // A turn an automation's prompt started.
  await prompt("ses_root", { automation: { id: "auto_1" } });
  expect(await remember(save)).toBe(REFUSED);
  await prompt("ses_root");
  // The session's last model call went to another provider.
  await context("ses_root", OTHER);
  expect(await remember(save)).toBe(REFUSED);
  expect(existsSync(file)).toBe(false);
  await context("ses_root");
  expect(await remember(save)).toBe("Saved: Uses tabs.");
});

test("turning memory off removes the tool and the notes", async () => {
  const { w, context, remember, seed, userId } = await setup();
  seed();
  expect(await context("ses_root")).toMatchObject({ tools: ["remember", "read"] });
  expect((await context("ses_root")).notes).toContain("- Uses tabs.");
  expect(await w.call("memory_toggle", { user_id: userId, enabled: false })).toEqual({ ok: true, output: {} });
  expect(await context("ses_root")).toEqual({ notes: null, tools: ["read"] });
  expect(await remember({ action: "save", section: "coding", note: "Prefers small functions." })).toBe(REFUSED);
  expect((await w.snapshot()).memoryEnabled).toBe(false);
  // The notes stay until the person deletes them, and come back with the switch.
  expect(await w.call("memory_toggle", { user_id: userId, enabled: true })).toEqual({ ok: true, output: {} });
  expect((await context("ses_root")).notes).toContain("- Uses tabs.");
  expect((await w.snapshot()).memoryEnabled).toBe(true);
});

test("the first save shows the toast once", async () => {
  const { s, context, remember, toasts } = await setup();
  await context("ses_root");
  await remember({ action: "save", section: "coding", note: "Uses tabs." });
  await remember({ action: "save", section: "coding", note: "Prefers small functions." });
  expect(toasts()).toEqual([TOAST]);
  // Another window on the laptop does not show it again for this account.
  const w2 = await pluginWindow(s, cleanups);
  const h2 = helpers(s, w2);
  await h2.context("ses_root");
  await h2.remember({ action: "save", section: "coding", note: "Writes tests first." });
  expect(h2.toasts()).toEqual([]);
});

test("an edit in /memory reaches the next request, otherwise notes are read once per session", async () => {
  const { w, context, seed, file, userId } = await setup();
  seed();
  const first = (await context("ses_root")).notes!;
  expect(first).toContain("- Left off at the cancel button.");
  // A change made outside /memory, as in an editor, waits for the next session.
  writeFileSync(file, SEED.replace("Uses tabs.", "Uses spaces."));
  expect((await context("ses_root")).notes).toBe(first);
  // An edit in /memory reaches the session's next request.
  expect(await w.call("memory_edit", { user_id: userId, section: "coding", old: "Uses spaces.", note: "Uses 2-space indentation." })).toMatchObject({ ok: true });
  const after = (await context("ses_root")).notes!;
  expect(after).toContain("- Uses 2-space indentation.");
  expect((await context("ses_root")).notes).toBe(after);
  // `/memory` reads them for the TUI's folder.
  const shown = await w.call("memory", { directory: DIR });
  expect(shown).toMatchObject({ ok: true, output: { user_id: userId, enabled: true, problem: null, budgets: { style: 2000, project: 2000 } } });
  expect(shown.output.notes.coding).toEqual(["Uses 2-space indentation."]);
});

test("two server parts: a note deleted or memory turned off in one stops reaching the model from the other", async () => {
  const { s, w, seed, userId } = await setup();
  seed();
  const w2 = await pluginWindow(s, cleanups);
  const other = helpers(s, w2);
  expect((await other.context("ses_root")).notes).toContain("- Left off at the cancel button.");
  expect(await w.call("memory_delete", { user_id: userId, section: "project", folder: DIR, note: "Left off at the cancel button." })).toMatchObject({ ok: true });
  expect((await other.context("ses_root")).notes).not.toContain("cancel button");
  expect(await w.call("memory_toggle", { user_id: userId, enabled: false })).toMatchObject({ ok: true });
  expect(await other.context("ses_root")).toEqual({ notes: null, tools: ["read"] });
  expect(await other.remember({ action: "save", section: "coding", note: "Uses tabs." })).toBe(REFUSED);
});

test("a save does not change the instructions of a running session, and a new session reads it", async () => {
  const { w, context, remember, seed } = await setup();
  seed();
  const before = (await context("ses_root")).notes;
  expect(await remember({ action: "save", section: "coding", note: "Prefers small functions." })).toBe("Saved: Prefers small functions.");
  expect((await context("ses_root")).notes).toBe(before);
  w.host.addSession({ id: "ses_new", location: { directory: DIR } });
  expect((await context("ses_new")).notes).toContain("- Prefers small functions.");
  // The notes of another folder are not given to its session.
  expect((await context("ses_other")).notes).not.toContain("cancel button");
});

test("the /memory actions refuse another account's notes, and clearing a project or forgetting everything asks nothing more", async () => {
  const { w, context, seed, file, userId } = await setup();
  seed();
  for (const [op, input] of [
    ["memory_edit", { user_id: userId + 1, section: "coding", old: "Uses tabs.", note: "Uses spaces." }],
    ["memory_delete", { user_id: userId + 1, section: "coding", note: "Uses tabs." }],
    ["memory_clear_project", { user_id: userId + 1, folder: DIR }],
    ["memory_forget", { user_id: userId + 1 }],
    ["memory_toggle", { user_id: userId + 1, enabled: false }],
  ] as const) {
    expect(await w.call(op, input)).toMatchObject({ ok: false, code: "invalid_state" });
  }
  expect(readFileSync(file, "utf8")).toBe(SEED);
  expect(await w.call("memory_clear_project", { user_id: userId, folder: DIR })).toMatchObject({ ok: true });
  expect((await context("ses_root")).notes).not.toContain("cancel button");
  expect(await w.call("memory_forget", { user_id: userId })).toMatchObject({ ok: true });
  expect(existsSync(file)).toBe(false);
  expect((await context("ses_root")).notes).toBeNull();
  // A file the person broke by hand is named on the screen, and not used.
  writeFileSync(file, "My own heading\n");
  expect(await w.call("memory", { directory: DIR })).toMatchObject({
    ok: true,
    output: { notes: null, problem: "Line 1 of the notes file is not a heading or a note." },
  });
  expect(await w.call("memory_delete", { user_id: userId, section: "coding", note: "Uses tabs." })).toMatchObject({
    ok: false,
    message: "The notes file could not be read. Open /memory to see why.",
  });
});

/** Person C, whose key another window stores in place of this window's (PA-117), with notes of their own. */
function personC(s: PluginService) {
  const c = s.t.user("Person C");
  writeFileSync(join(s.dataDir, "memory", `account-${c.user.id}.md`), "# IRL Agent memory\n\n## Coding style\n- Person C's note.\n");
  return c;
}

test("PA-117: a replaced key gives the session the new account's notes, never the old one's, and refuses a save until then", async () => {
  const { s, w, context, remember, seed, file } = await setup();
  seed();
  expect((await context("ses_root")).notes).toContain("- Uses tabs.");
  const c = personC(s);
  await s.storage.set("device", c.key);
  expect((await w.request("ses_root")).authorization).toBe(`Bearer ${c.key}`);
  while ((await w.snapshot()).account?.userId !== c.user.id) await Bun.sleep(1);
  // The session read Person B's notes: a save now would go into notes Person C was never shown.
  expect(await remember({ action: "save", section: "coding", note: "Saved after the key changed." })).toBe(REFUSED);
  expect(readFileSync(file, "utf8")).toBe(SEED);
  expect(readFileSync(join(s.dataDir, "memory", `account-${c.user.id}.md`), "utf8")).not.toContain("Saved after");
  // Both accounts are at revision 0: the session reads its notes again for Person C.
  const notes = (await context("ses_root")).notes!;
  expect(notes).toContain("- Person C's note.");
  expect(notes).not.toContain("Uses tabs.");
});

test("PA-117: /memory reads the stored key first, so it never shows or changes the old account's notes", async () => {
  const { s, w, seed, file, userId } = await setup();
  seed();
  expect((await w.call("memory", {})).output.notes.coding).toEqual(["Uses tabs."]);
  const c = personC(s);
  await s.storage.set("device", c.key);
  const shown = await w.call("memory", {});
  expect(shown.ok).toBe(false);
  expect(JSON.stringify(shown)).not.toContain("Uses tabs.");
  for (const [op, input] of [
    ["memory_delete", { user_id: userId, section: "coding", note: "Uses tabs." }],
    ["memory_edit", { user_id: userId, section: "coding", old: "Uses tabs.", note: "Uses spaces." }],
    ["memory_clear_project", { user_id: userId, folder: DIR }],
    ["memory_forget", { user_id: userId }],
    ["memory_toggle", { user_id: userId, enabled: false }],
  ] as const) {
    expect(await w.call(op, input)).toMatchObject({ ok: false, code: "invalid_state" });
  }
  expect(readFileSync(file, "utf8")).toBe(SEED);
  while ((await w.snapshot()).account?.userId !== c.user.id) await Bun.sleep(1);
  expect(await w.call("memory", {})).toMatchObject({ ok: true, output: { user_id: c.user.id, notes: { coding: ["Person C's note."] } } });
});

test("memory turned off in another window after a request offered the tool refuses the call", async () => {
  const { s, context, remember, file, userId } = await setup();
  await context("ses_root");
  // Another window turns memory off while the reply holding the tool call is generated.
  await createMemoryStore(s.dataDir, userId, s.t.clock).setEnabled(false);
  expect(await remember({ action: "save", section: "coding", note: "Uses tabs." })).toBe(REFUSED);
  expect(existsSync(file)).toBe(false);
});

test("signed out, /memory and the tool both refuse, and no notes file is read", async () => {
  const s = await pluginService(cleanups);
  await s.storage.remove("device");
  await s.storage.remove("account");
  const w = await pluginWindow(s, cleanups);
  const h = helpers(s, w);
  h.seed();
  expect(await w.call("memory", {})).toMatchObject({ ok: false, message: "Sign in to IRL Agent to see your memory notes." });
  expect(await h.context("ses_root")).toEqual({ notes: null, tools: ["read"] });
  expect(await h.remember({ action: "save", section: "coding", note: "Uses tabs." })).toBe(REFUSED);
  expect(existsSync(join(s.dataDir, "memory", "account-null.md"))).toBe(false);
});

test("a settings file that cannot be read counts as memory off: no notes, no tool, no save", async () => {
  const { s, w, context, remember, seed, file } = await setup();
  seed();
  expect((await context("ses_root")).notes).toContain("- Uses tabs.");
  const settings = join(s.dataDir, "memory", "settings.json");
  writeFileSync(settings, "not json");
  expect(await context("ses_root")).toEqual({ notes: null, tools: ["read"] });
  expect(await w.call("memory", {})).toMatchObject({ ok: false, message: SETTINGS_UNREADABLE });
  expect(await remember({ action: "save", section: "coding", note: "Prefers small functions." })).toBe(REFUSED);
  expect(readFileSync(file, "utf8")).toBe(SEED);
  // The modes of a file do not apply on Windows.
  if (process.platform === "win32") return;
  writeFileSync(settings, "{}");
  expect((await context("ses_root")).notes).toContain("- Uses tabs.");
  chmodSync(settings, 0o000);
  try {
    expect(await context("ses_root")).toEqual({ notes: null, tools: ["read"] });
    expect(await remember({ action: "save", section: "coding", note: "Prefers small functions." })).toBe(REFUSED);
  } finally {
    chmodSync(settings, 0o600);
  }
  expect(readFileSync(file, "utf8")).toBe(SEED);
});

test("a read of the notes that fails for a moment is not kept: the next request reads them again", async () => {
  const { w, context, seed, file } = await setup();
  seed();
  const real = fsp.readFile;
  const spy = spyOn(fsp, "readFile").mockImplementation(((path: Parameters<typeof real>[0], ...rest: unknown[]) => {
    if (path === file) {
      spy.mockImplementation(real as never);
      // Not EBUSY, which is tried again on Windows (PA-444).
      return Promise.reject(Object.assign(new Error("read failed"), { code: "EIO" }));
    }
    return (real as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as never);
  try {
    // Without its notes, the agent is not offered the tool, so it never saves over notes it was not shown.
    expect(await context("ses_root")).toEqual({ notes: null, tools: ["read"] });
  } finally {
    spy.mockRestore();
  }
  expect(await context("ses_root")).toMatchObject({ tools: ["remember", "read"] });
  expect((await context("ses_root")).notes).toContain("- Left off at the cancel button.");
  // A session that cannot be read for a moment gets the style notes, and its folder's notes once it can be read.
  const get = w.host.ctx.session.get;
  (w.host.ctx.session as { get: typeof get }).get = async () => Promise.reject(new Error("not now"));
  w.host.addSession({ id: "ses_new", location: { directory: DIR } });
  try {
    expect((await context("ses_new")).notes).not.toContain("cancel button");
  } finally {
    (w.host.ctx.session as { get: typeof get }).get = get;
  }
  expect((await context("ses_new")).notes).toContain("- Left off at the cancel button.");
});

test("D-54: a prompt that waits changes nothing for the turn that runs, an automation's as little as the person's", async () => {
  const { w, context, prompt, remember } = await setup();
  const save = { action: "save", section: "coding", note: "Uses tabs." };
  const wait = (messageID: string, metadata?: Record<string, unknown>) =>
    w.host.fireSession("prompt", { sessionID: "ses_root", messageID, prompt: { text: "hi" }, delivery: "queue", ...(metadata ? { metadata } : {}) });
  await prompt("ses_root");
  await context();
  await wait("msg_a", { automation: { id: "auto_1" } });
  expect(await remember(save)).toBe("Saved: Uses tabs.");
  // Now the automation's turn runs, while the person's next prompt waits.
  await w.host.inbox("delivered", "ses_root", "msg_a");
  await wait("msg_b");
  expect((await context()).tools).toEqual(["read"]);
  expect(await remember({ ...save, note: "Uses spaces." })).toBe(REFUSED);
  await w.host.inbox("delivered", "ses_root", "msg_b");
  expect((await context()).tools).toEqual(["remember", "read"]);
  // One that was taken back never runs.
  await wait("msg_c", { automation: { id: "auto_1" } });
  await w.host.inbox("cancelled", "ses_root", "msg_c");
  await w.host.inbox("delivered", "ses_root", "msg_c");
  expect((await context()).tools).toEqual(["remember", "read"]);
});
