import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { CLAUDE_INSTALL, CLAUDE_QUESTION, type Pin, runSetup, type SetupDeps } from "../src/setup";

const ARCHIVE = new TextEncoder().encode("a small fake archive");
const PIN: Pin = {
  irl_version: "0.3.0",
  opencode: {
    version: "2.5.1",
    assets: { "darwin-arm64": { file: "opencode-darwin-arm64.zip", sha256: createHash("sha256").update(ARCHIVE).digest("hex") } },
  },
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * Everything setup touches lives in one temporary root: IRL_HOME and a fake plugin source folder. The fakes record each
 * download, command and question. The build writes a fake bundle, and unpacking writes a fake binary.
 */
function fixture(overrides: Partial<SetupDeps> = {}, answer = "", homeName = "irl home") {
  const root = mkdtempSync(join(tmpdir(), "irl-setup-"));
  dirs.push(root);
  const home = join(root, homeName);
  const pluginDir = join(root, "plugin");
  mkdirSync(join(pluginDir, "src/tui"), { recursive: true });
  writeFileSync(join(pluginDir, "src/rpc.ts"), "export const rpc = 1;\n");
  writeFileSync(join(pluginDir, "src/tui/index.tsx"), "export default 1;\n");
  writeFileSync(join(pluginDir, "package.json"), "{}\n");
  const fetched: string[] = [];
  const commands: Array<{ cmd: string[]; cwd?: string }> = [];
  const questions: string[] = [];
  const printed: string[] = [];
  const deps: SetupDeps = {
    serviceUrl: "https://irl.example.test",
    home,
    pin: PIN,
    pluginDir,
    platform: "darwin",
    arch: "arm64",
    fetch: async (req) => (fetched.push(req.url), new Response(ARCHIVE)),
    run: async (cmd, cwd) => {
      commands.push({ cmd, cwd });
      if (cmd.join(" ") === "bun run build") {
        mkdirSync(join(pluginDir, "dist"), { recursive: true });
        writeFileSync(join(pluginDir, "dist/server.js"), "// bundle\n");
      }
      // A fake binary that prints its environment.
      if (cmd[0] === "unzip") writeFileSync(join(cmd[cmd.length - 1]!, "opencode"), "#!/bin/sh\nenv\n");
      return 0;
    },
    which: () => "/usr/bin/claude",
    prompt: async (q) => (questions.push(q), answer),
    print: (line) => void printed.push(line),
    ...overrides,
  };
  return { root, home, pluginDir, deps, fetched, commands, questions, printed };
}

/** Every file and folder under `dir`, relative to it, with "/" separators. */
function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((p) => p.split(sep).join("/"))
    .sort();
}

test("a checksum mismatch stops setup before anything is unpacked", async () => {
  const f = fixture({ fetch: async () => new Response("another archive") });
  await expect(runSetup(f.deps)).rejects.toThrow("does not match the checksum in pin.json");
  expect(f.commands).toEqual([]);
  expect(existsSync(f.home)).toBe(false);
});

test("setup lays out the plugin with server.js, tui.tsx, rpc.ts and src/, and no package.json", async () => {
  const f = fixture();
  await runSetup(f.deps);
  expect(f.fetched).toEqual(["https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-darwin-arm64.zip"]);

  const plugin = join(f.home, "plugin");
  expect(tree(plugin)).toEqual(["rpc.ts", "server.js", "src", "src/rpc.ts", "src/tui", "src/tui/index.tsx", "tui.tsx"]);
  expect(readFileSync(join(plugin, "server.js"), "utf8")).toBe("// bundle\n");
  expect(readFileSync(join(plugin, "tui.tsx"), "utf8")).toBe('export { default } from "./src/tui/index.tsx";\n');
  expect(readFileSync(join(plugin, "rpc.ts"), "utf8")).toBe('export * from "./src/rpc.ts";\n');

  // The binary is unpacked in its version's folder, and the archive is not kept.
  const bin = join(f.home, "opencode/2.5.1");
  expect(f.commands).toContainEqual({ cmd: ["unzip", "-o", "-q", join(f.home, "opencode/opencode-darwin-arm64.zip"), "-d", bin], cwd: undefined });
  expect(tree(join(f.home, "opencode"))).toEqual(["2.5.1", "2.5.1/opencode"]);
  expect(f.commands).toContainEqual({ cmd: ["bun", "run", "build"], cwd: f.pluginDir });

  const config = JSON.parse(readFileSync(join(f.home, "config/opencode.jsonc"), "utf8"));
  expect(config.plugins[0]).toEqual({
    package: plugin,
    options: { service_url: "https://irl.example.test", client_version: "0.3.0", greeting_typing: true },
  });
  expect(JSON.parse(readFileSync(join(f.home, "config/cli.json"), "utf8"))).toEqual({ session: { verbosity: "medium" } });

  // The installed launcher defaults to the folder it was installed in.
  const launcher = readFileSync(join(f.home, "bin/irl"), "utf8");
  expect(launcher).toContain(`\nIRL_DEFAULT_HOME='${f.home}'\n`);
  // Written with LF endings, whatever the checkout's line endings.
  expect(launcher).not.toContain("\r");
  expect(launcher).not.toContain(".irl-agent");
  if (process.platform !== "win32") {
    expect(statSync(join(f.home, "bin/irl")).mode & 0o777).toBe(0o755);
    expect(statSync(join(bin, "opencode")).mode & 0o777).toBe(0o755);
  }
  expect(f.printed.at(-1)).toBe(`Add ${join(f.home, "bin")} to your PATH, then run irl.`);
});

test("setup writes nothing outside IRL_HOME apart from the plugin build", async () => {
  const f = fixture();
  const before = tree(f.root);
  await runSetup(f.deps);
  const added = tree(f.root).filter((p) => !before.includes(p));
  expect(relative(f.root, f.home)).toBe("irl home");
  expect(added.filter((p) => !p.startsWith("irl home"))).toEqual(["plugin/dist", "plugin/dist/server.js"]);
  // The plugin's own files are read, not changed.
  expect(readFileSync(join(f.pluginDir, "src/rpc.ts"), "utf8")).toBe("export const rpc = 1;\n");
});

test("setup refuses win32 with a message naming Phase 5", async () => {
  const f = fixture({ platform: "win32", arch: "x64" });
  await expect(runSetup(f.deps)).rejects.toThrow("Phase 5");
  expect(f.fetched).toEqual([]);
  expect(f.commands).toEqual([]);
  expect(existsSync(f.home)).toBe(false);
});

test("setup refuses a platform the pin has no archive for", async () => {
  const f = fixture({ platform: "linux", arch: "arm64" });
  await expect(runSetup(f.deps)).rejects.toThrow("linux-arm64");
  expect(f.fetched).toEqual([]);
  expect(existsSync(f.home)).toBe(false);
});

test("D-57: setup never runs the claude installer without a yes", async () => {
  const installer = (c: { cmd: string[] }) => c.cmd.join(" ").includes("claude.ai");
  // Installed already: no question.
  const present = fixture();
  await runSetup(present.deps);
  expect(present.questions).toEqual([]);
  expect(present.commands.filter(installer)).toEqual([]);

  for (const answer of ["", "n", "no", "yes please"]) {
    const f = fixture({ which: () => null }, answer);
    await runSetup(f.deps);
    expect(f.questions).toEqual([CLAUDE_QUESTION]);
    expect(f.commands.filter(installer)).toEqual([]);
  }

  const yes = fixture({ which: () => null }, " Y ");
  await runSetup(yes.deps);
  expect(yes.commands.filter(installer)).toEqual([{ cmd: CLAUDE_INSTALL, cwd: undefined }]);
  // pipefail: a failed download is a failure, not bash's success on empty input.
  expect(CLAUDE_INSTALL).toEqual(["bash", "-o", "pipefail", "-c", "curl -fsSL https://claude.ai/install.sh | bash"]);
  expect(CLAUDE_QUESTION).toBe("Claude Code is not installed. Install it now with Anthropic's official installer? [y/N]");
});

test("a failed claude installer is reported and setup still finishes", async () => {
  const f = fixture({ which: () => null }, "y");
  const run = f.deps.run;
  f.deps.run = async (cmd, cwd) => (cmd === CLAUDE_INSTALL ? (f.commands.push({ cmd, cwd }), 1) : run(cmd, cwd));
  await runSetup(f.deps);
  expect(f.commands.map((c) => c.cmd)).toContainEqual(CLAUDE_INSTALL);
  expect(f.printed).toEqual(["The Claude Code installer did not finish. IRL Agent is installed without it.", `Add ${join(f.home, "bin")} to your PATH, then run irl.`]);
});

test("a home folder with shell and replacement characters reaches the installed launcher unchanged", async () => {
  const f = fixture({}, "", "irl 'home' $'&$$`x`");
  await runSetup(f.deps);
  if (process.platform === "win32") return;
  const r = Bun.spawnSync(["sh", join(f.home, "bin/irl")], { env: { HOME: f.root, PATH: "/usr/bin:/bin" } });
  expect(r.exitCode).toBe(0);
  expect(r.stdout.toString().split("\n")).toContain(`IRL_DATA_DIR=${f.home}/data/irl`);
});

test("setup refuses a home folder that holds anything but the client's own folders", async () => {
  const f = fixture();
  mkdirSync(join(f.home, "plugin"), { recursive: true });
  writeFileSync(join(f.home, "plugin/keep.txt"), "keep");
  writeFileSync(join(f.home, "notes.txt"), "keep");
  await expect(runSetup(f.deps)).rejects.toThrow("is not an IRL Agent folder");
  expect(f.fetched).toEqual([]);
  expect(f.commands).toEqual([]);
  expect(tree(f.home)).toEqual(["notes.txt", "plugin", "plugin/keep.txt"]);
});

test("running setup again replaces the plugin and the binary and keeps the person's cli.json", async () => {
  const f = fixture();
  await runSetup(f.deps);
  writeFileSync(join(f.home, "plugin/src/stale.ts"), "old");
  writeFileSync(join(f.home, "opencode/2.5.1/stale"), "old");
  // OpenCode saves the person's TUI choices in cli.json (PA-69).
  writeFileSync(join(f.home, "config/cli.json"), '{ "session": { "verbosity": "low" }, "theme": "own" }');
  // A folder the client itself created is accepted.
  mkdirSync(join(f.home, "data/irl"), { recursive: true });
  await runSetup(f.deps);
  expect(existsSync(join(f.home, "plugin/src/stale.ts"))).toBe(false);
  expect(existsSync(join(f.home, "opencode/2.5.1/stale"))).toBe(false);
  expect(readFileSync(join(f.home, "config/cli.json"), "utf8")).toBe('{ "session": { "verbosity": "low" }, "theme": "own" }');
});
