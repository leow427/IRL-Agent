import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { IRL, OTHER, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const FLAG = { OPENCODE_DISABLE_PROJECT_CONFIG: "1" };

function temporary(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-repo-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A window whose folder is a repository with an `AGENTS.md`. The walk may pass the real home folder on Windows, so tests look for this file only. */
async function inRepository(env: Record<string, string>, workspaceID?: string, repo = temporary()) {
  mkdirSync(join(repo, "src"));
  const file = join(repo, "AGENTS.md");
  writeFileSync(file, "Use tabs.");
  const s = await pluginService(cleanups);
  const location = { directory: join(repo, "src"), workspaceID, project: { id: "p", directory: repo, canonical: repo } };
  const w = await pluginWindow(s, cleanups, { env, location });
  return { file, w, text: `Instructions from: ${file}\nUse tabs.` };
}

const times = (parts: string[], text: string) => parts.join("\n\n").split(text).length - 1;

test("the project's AGENTS.md reaches every model, every session and every request kind that carries instructions, once", async () => {
  const { w, text } = await inRepository(FLAG);
  for (const model of [IRL, OTHER])
    for (const session of ["ses_root", "ses_child"])
      for (const kind of ["context", "compaction", "generate"] as const) {
        const parts = await w.context(session, model, { kind });
        expect(parts[0]).toBe("You are OpenCode.");
        expect(times(parts, text)).toBe(1);
      }
});

test("it comes before the profile, and a change or a removal shows at the next request", async () => {
  const { file, w, text } = await inRepository(FLAG);
  expect(await w.call("save_profile", { body: "I work on the robot arm." })).toMatchObject({ ok: true });
  const parts = await w.context();
  expect(parts).toHaveLength(3);
  expect(parts[1]).toContain(text);
  expect(parts[2]).toContain("I work on the robot arm.");
  writeFileSync(file, "Use spaces.");
  const changed = await w.context();
  expect(times(changed, "Use spaces.")).toBe(1);
  expect(times(changed, "Use tabs.")).toBe(0);
  rmSync(file);
  const removed = await w.context();
  expect(times(removed, file)).toBe(0);
  expect(removed).not.toContain("");
});

test("a file OpenCode already added to the messages after a read is not added again", async () => {
  const { w, text } = await inRepository(FLAG);
  const after = async (role: "user" | "assistant", said: string) =>
    times(await w.context("ses_root", IRL, { messages: [{ role, content: [{ type: "text", text: said }] }] }), text);
  expect(await after("user", `${text}\n\nInstructions from: other`)).toBe(0);
  expect(await after("user", "Use tabs.")).toBe(1);
  // The model's own quote of the file does not stand in for it.
  expect(await after("assistant", text)).toBe(1);
});

test("nothing is added when OpenCode loads the file itself, or for a folder on another machine", async () => {
  for (const [env, workspace] of [[{}], [{ OPENCODE_DISABLE_PROJECT_CONFIG: "0" }], [{ ...FLAG, OPENCODE_CONFIG_PROJECT_DISABLE: "0" }], [FLAG, "wrk_1"]] as const) {
    const { w } = await inRepository(env, workspace);
    expect(await w.context("ses_root", OTHER)).toEqual(["You are OpenCode."]);
  }
});

test("a file the person's `instructions` setting already loaded is not added again", async () => {
  const { w, text } = await inRepository(FLAG);
  const system = [{ type: "text" as const, text: `Today's date\n\n${text}\n\nmore`, metadata: {} }];
  expect(times(await w.context("ses_root", IRL, { system }), text)).toBe(1);
});

test("a request without OpenCode's instructions gets none", async () => {
  const { w } = await inRepository(FLAG);
  const system = [{ type: "text" as const, text: "Answer in one word." }];
  expect(await w.context("ses_root", OTHER, { kind: "generate", system })).toEqual(["Answer in one word."]);
  expect(await w.context("ses_root", OTHER, { kind: "generate", system: [] })).toEqual([]);
});

test("a blank line separates two files", async () => {
  const { file, w, text } = await inRepository(FLAG);
  const nearer = join(dirname(file), "src", "AGENTS.md");
  writeFileSync(nearer, "Use spaces here.");
  expect((await w.context())[1]).toStartWith(`Instructions from: ${nearer}\nUse spaces here.\n\n${text}`);
});

test("a session in the client's configuration folder does not load the person's own file again", async () => {
  const config = temporary();
  const { file, w } = await inRepository({ ...FLAG, OPENCODE_CONFIG_DIR: config }, undefined, config);
  expect(times(await w.context(), file)).toBe(0);
});

test("the Claude Agent provider's own copy of the instructions gets the text once, and no other request gains the option", async () => {
  const { file, w, text } = await inRepository(FLAG);
  const claude: Plugin.ModelRef = { id: "fake", providerID: "claude-agent" };
  for (const kind of ["context", "compaction", "generate"] as const) {
    const options: Record<string, unknown> = { claudeCodeInstructions: "Own." };
    await w.context("ses_root", claude, { kind, options });
    expect(options.claudeCodeInstructions).toStartWith(`Own.\n\n${text}`);
    expect(times([options.claudeCodeInstructions as string], text)).toBe(1);
  }
  const empty: Record<string, unknown> = { claudeCodeInstructions: "" };
  await w.context("ses_root", claude, { options: empty });
  expect(empty.claudeCodeInstructions).toStartWith(text);
  const none = {};
  await w.context("ses_root", OTHER, { options: none });
  expect(none).toEqual({});
  rmSync(file);
  const kept = { claudeCodeInstructions: "Own." };
  await w.context("ses_root", claude, { options: kept });
  expect(times([kept.claudeCodeInstructions], file)).toBe(0);
});
