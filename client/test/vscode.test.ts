import { beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildExtension } from "../vscode/scripts/build";

const VSCODE_DIR = join(import.meta.dir, "../vscode");

interface FakeTerminal {
  name: string;
  options: Record<string, unknown>;
  sent: Array<[string, boolean | undefined]>;
  shown: number;
  show(): void;
  sendText(text: string, addNewLine?: boolean): void;
}

/** The parts of VS Code the extension touches, recorded so the tests can read them back. */
const fake = {
  commands: new Map<string, () => Promise<void>>(),
  terminals: [] as FakeTerminal[],
  activeTerminal: undefined as FakeTerminal | undefined,
  activeTextEditor: undefined as unknown,
};

function makeTerminal(options: Record<string, unknown>): FakeTerminal {
  return {
    name: options.name as string,
    options,
    sent: [],
    shown: 0,
    show() {
      this.shown++;
    },
    sendText(text, addNewLine) {
      this.sent.push([text, addNewLine]);
    },
  };
}

mock.module("vscode", () => ({
  commands: { registerCommand: (id: string, fn: () => Promise<void>) => (fake.commands.set(id, fn), { dispose() {} }) },
  window: {
    get terminals() {
      return fake.terminals;
    },
    get activeTerminal() {
      return fake.activeTerminal;
    },
    get activeTextEditor() {
      return fake.activeTextEditor;
    },
    createTerminal: (options: Record<string, unknown>) => {
      const t = makeTerminal(options);
      fake.terminals.push(t);
      return t;
    },
  },
  workspace: {
    getWorkspaceFolder: () => ({ name: "project" }),
    asRelativePath: () => "src/app.ts",
  },
  ViewColumn: { Beside: -2 },
}));

const { activate } = await import("../vscode/src/extension");

beforeEach(() => {
  fake.commands.clear();
  fake.terminals = [];
  fake.activeTerminal = undefined;
  fake.activeTextEditor = undefined;
  activate({ subscriptions: [] });
});

async function run(id: string): Promise<void> {
  const fn = fake.commands.get(id);
  if (!fn) throw new Error(`${id} is not registered.`);
  await fn();
}

test("the extension opens a terminal named IRL Agent that runs irl", async () => {
  expect([...fake.commands.keys()].sort()).toEqual(["irl.addFilepathToTerminal", "irl.openNewTerminal", "irl.openTerminal"]);
  await run("irl.openTerminal");
  expect(fake.terminals).toHaveLength(1);
  const t = fake.terminals[0]!;
  expect(t.name).toBe("IRL Agent");
  expect(t.sent).toEqual([["irl", undefined]]);
  expect(t.options.env).toEqual({ OPENCODE_CALLER: "vscode" });
  // The icons are dropped, so the copy holds no OpenCode artwork.
  expect(t.options.iconPath).toBeUndefined();
  expect(t.options.location).toEqual({ viewColumn: -2, preserveFocus: false });
});

test("openTerminal focuses an existing IRL Agent terminal instead of opening a second", async () => {
  await run("irl.openTerminal");
  await run("irl.openTerminal");
  expect(fake.terminals).toHaveLength(1);
  expect(fake.terminals[0]!.shown).toBe(2);
  expect(fake.terminals[0]!.sent).toHaveLength(1);
  // The new tab command always opens another.
  await run("irl.openNewTerminal");
  expect(fake.terminals.map((t) => t.name)).toEqual(["IRL Agent", "IRL Agent"]);
});

test("the file path command sends @path#start-end only to the IRL Agent terminal", async () => {
  const selection = (start: number, end: number, endChar = 3) => ({
    isEmpty: false,
    start: { line: start, character: 0 },
    end: { line: end, character: endChar },
  });
  fake.activeTextEditor = { document: { uri: {} }, selection: selection(4, 9) };

  const other = makeTerminal({ name: "zsh" });
  fake.activeTerminal = other;
  await run("irl.addFilepathToTerminal");
  expect(other.sent).toEqual([]);

  await run("irl.openTerminal");
  const irl = fake.terminals[0]!;
  fake.activeTerminal = irl;
  await run("irl.addFilepathToTerminal");
  // A selection ending at the start of a line does not include that line.
  fake.activeTextEditor = { document: { uri: {} }, selection: selection(4, 9, 0) };
  await run("irl.addFilepathToTerminal");
  fake.activeTextEditor = { document: { uri: {} }, selection: { isEmpty: true } };
  await run("irl.addFilepathToTerminal");
  expect(irl.sent).toEqual([
    ["irl", undefined],
    ["@src/app.ts#5-10", false],
    ["@src/app.ts#5-9", false],
    ["@src/app.ts", false],
  ]);
});

test("the manifest names IRL Agent, three irl commands and no OpenCode icon", () => {
  const text = readFileSync(join(VSCODE_DIR, "package.json"), "utf8");
  const manifest = JSON.parse(text);
  expect(manifest).toMatchObject({
    name: "irl-agent",
    displayName: "IRL Agent",
    publisher: "irl",
    version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    license: "MIT",
    engines: { vscode: "^1.94.0" },
    main: "./dist/extension.js",
  });
  expect(manifest.contributes.commands).toEqual([
    { command: "irl.openTerminal", title: "Open IRL Agent", icon: "$(hubot)" },
    { command: "irl.openNewTerminal", title: "Open IRL Agent in a new tab" },
    { command: "irl.addFilepathToTerminal", title: "Add file path to IRL Agent" },
  ]);
  expect(manifest.contributes.menus).toEqual({ "editor/title": [{ command: "irl.openTerminal", group: "navigation" }] });
  expect(manifest.contributes.keybindings).toEqual([
    { command: "irl.openTerminal", key: "cmd+escape", mac: "cmd+escape", win: "ctrl+escape", linux: "ctrl+escape" },
    { command: "irl.openTerminal", key: "ctrl+alt+a", mac: "cmd+alt+a", win: "ctrl+alt+a", linux: "ctrl+alt+a" },
    { command: "irl.openNewTerminal", key: "cmd+shift+escape", mac: "cmd+shift+escape", win: "ctrl+shift+escape", linux: "ctrl+shift+escape" },
    { command: "irl.addFilepathToTerminal", key: "cmd+alt+k", mac: "cmd+alt+k", win: "ctrl+alt+K", linux: "ctrl+alt+K" },
  ]);
  // Only VS Code's own icons, so the copy holds no OpenCode artwork.
  for (const { icon } of manifest.contributes.commands) if (icon !== undefined) expect(icon).toMatch(/^\$\([a-z-]+\)$/);
  expect(manifest.icon).toBeUndefined();
  expect(text).not.toContain("images/");
  expect(text.toLowerCase()).not.toContain("opencode");
});

test("the licence keeps OpenCode's MIT notice", () => {
  const licence = readFileSync(join(VSCODE_DIR, "LICENSE"), "utf8");
  expect(licence).toStartWith("MIT License");
  expect(licence).toContain("Copyright (c) 2025 opencode");
  expect(licence).toContain("The above copyright notice and this permission notice shall be included in all");
  const readme = readFileSync(join(VSCODE_DIR, "README.md"), "utf8");
  expect(readme).toContain("not built by the OpenCode team or affiliated with it");
});

test("the build bundles a CommonJS extension that leaves vscode to VS Code", async () => {
  const out = mkdtempSync(join(tmpdir(), "irl-vscode-"));
  try {
    await buildExtension(out);
    const bundle = readFileSync(join(out, "extension.js"), "utf8");
    expect(bundle).toContain('require("vscode")');
    expect(bundle).toContain("module.exports");
    expect(bundle).toContain('sendText("irl")');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
