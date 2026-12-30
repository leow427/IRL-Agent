import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { ADD_TO_PATH, CLAUDE_INSTALL, CLAUDE_INSTALL_WINDOWS, CLAUDE_QUESTION, type Pin, runSetup, type SetupDeps, VSCODE_QUESTION } from "../src/setup";

const ARCHIVE = new TextEncoder().encode("a small fake archive");
const PIN: Pin = {
  irl_version: "0.3.0",
  opencode: {
    version: "2.5.1",
    assets: { "darwin-arm64": { file: "opencode-darwin-arm64.zip", sha256: createHash("sha256").update(ARCHIVE).digest("hex") } },
  },
};

/**
 * A test that runs the whole setup several times does a few hundred file writes. It takes milliseconds when the machine is
 * idle, but seconds on a loaded CI runner, so it gets more than Bun's 5-second default.
 */
const MULTI_RUN_TIMEOUT = 20_000;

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
  const commands: Array<{ cmd: string[]; cwd?: string; env?: Record<string, string> }> = [];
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
    run: async (cmd, cwd, env) => {
      commands.push(env ? { cmd, cwd, env } : { cmd, cwd });
      if (cmd.join(" ") === "bun scripts/build.ts") {
        mkdirSync(join(pluginDir, "dist"), { recursive: true });
        writeFileSync(join(pluginDir, "dist/server.js"), "// bundle\n");
      }
      // A fake binary that prints its environment.
      if (cmd[0] === "unzip") writeFileSync(join(cmd[cmd.length - 1]!, "opencode"), "#!/bin/sh\nenv\n");
      if (cmd[0]!.endsWith("tar.exe")) writeFileSync(join(cwd!, "opencode.exe"), "binary");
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

test("an archive that cannot be unpacked, as on a full disk, leaves nothing behind", async () => {
  const f = fixture();
  const { run } = f.deps;
  await expect(runSetup({ ...f.deps, run: async (...c) => (await run(...c), c[0][0] === "unzip" ? 50 : 0) })).rejects.toThrow("unzip failed with exit code 50.");
  expect(tree(join(f.home, "opencode"))).toEqual([]);
});

test("setup lays out the plugin with server.js, tui.tsx, rpc.ts and src/, and no package.json", async () => {
  const f = fixture();
  await runSetup(f.deps);
  expect(f.fetched).toEqual(["https://github.com/anomalyco/opencode/releases/download/v2.5.1/opencode-darwin-arm64.zip"]);

  const plugin = join(f.home, "plugin/0.3.0");
  // `installed` holds what the configuration and the launcher are made from when this version is activated.
  expect(tree(plugin)).toEqual(["installed", "installed/irl", "installed/opencode.jsonc.template", "rpc.ts", "server.js", "src", "src/rpc.ts", "src/tui", "src/tui/index.tsx", "tui.tsx"]);
  expect(readFileSync(join(plugin, "server.js"), "utf8")).toBe("// bundle\n");
  expect(readFileSync(join(plugin, "tui.tsx"), "utf8")).toBe('export { default } from "./src/tui/index.tsx";\n');
  expect(readFileSync(join(plugin, "rpc.ts"), "utf8")).toBe('export * from "./src/rpc.ts";\n');

  // The binary is unpacked in its version's folder, and the archive is not kept.
  const bin = join(f.home, "opencode/2.5.1");
  expect(f.commands).toContainEqual({ cmd: ["unzip", "-o", "-q", join(f.home, "opencode/opencode-darwin-arm64.zip"), "-d", join(f.home, "opencode/.new")], cwd: undefined });
  expect(tree(join(f.home, "opencode"))).toEqual(["2.5.1", "2.5.1/opencode"]);
  expect(f.commands).toContainEqual({ cmd: ["bun", "scripts/build.ts"], cwd: f.pluginDir });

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
  expect(launcher).toContain('/opencode/2.5.1/opencode" "$@"');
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

test("on Windows setup installs irl.cmd and opencode.exe, adds bin to the PATH and runs each program by its full path", async () => {
  const pin = { ...PIN, opencode: { ...PIN.opencode, assets: { "windows-x64": { ...PIN.opencode.assets["darwin-arm64"]!, file: "opencode-windows-x64.zip" } } } };
  const f = fixture({ platform: "win32", arch: "x64", pin, which: () => null }, "y");
  await runSetup(f.deps);
  expect(tree(join(f.home, "opencode"))).toEqual(["2.5.1", "2.5.1/opencode.exe"]);
  expect(tree(join(f.home, "bin"))).toEqual(["irl.cmd"]);
  const launcher = readFileSync(join(f.home, "bin/irl.cmd"), "utf8");
  expect(launcher).toContain("\\opencode\\2.5.1\\opencode.exe");
  expect(launcher).not.toContain("{{");
  // cmd needs CRLF, and the file does not hold the folder, which the console's code page may not know.
  expect(launcher.replaceAll("\r\n", "")).not.toContain("\n");
  expect(launcher).not.toContain(f.home);

  const run = f.commands.filter((c) => c.cmd[0] !== "bun");
  expect(run.map((c) => c.cmd[0]!.replace(/^.*System32\\/, ""))).toEqual(["tar.exe", "WindowsPowerShell\\v1.0\\powershell.exe", "WindowsPowerShell\\v1.0\\powershell.exe"]);
  expect(run.every((c) => /^[A-Za-z]:\\/.test(c.cmd[0]!))).toBe(true);
  expect(run[0]).toEqual({ cmd: [run[0]!.cmd[0]!, "-xf", "../opencode-windows-x64.zip"], cwd: join(f.home, "opencode/.new") });
  // The folder reaches PowerShell in a variable, never in the command.
  expect(run[1]).toMatchObject({ cmd: [run[1]!.cmd[0]!, "-NoProfile", "-Command", ADD_TO_PATH], env: { IRL_BIN: join(f.home, "bin") } });
  expect(run[2]!.cmd).toEqual(CLAUDE_INSTALL_WINDOWS);
  expect(CLAUDE_INSTALL_WINDOWS.slice(1)).toEqual(["-NoProfile", "-Command", "irm https://claude.ai/install.ps1 | iex"]);
  expect(f.printed).toEqual(["Open a new terminal, then run irl."]);
});

test.skipIf(process.platform !== "win32")(`PowerShell adds the folder to the PATH once and keeps the other entries${process.platform === "win32" ? "" : " (skipped: needs Windows)"}`, () => {
  // A key of this test's own stands for the person's environment.
  const name = `Software\\irl-test-${process.pid}`;
  const ps = (script: string) => {
    const r = Bun.spawnSync([CLAUDE_INSTALL_WINDOWS[0]!, "-NoProfile", "-Command", script.replaceAll("'Environment'", `'${name}'`)], { env: { ...process.env, IRL_BIN: "C:\\Person A & B\\100% 'x'\\bin" } });
    expect(r.stderr.toString()).toBe("");
    expect(r.exitCode).toBe(0);
    return r.stdout.toString().trim();
  };
  const read = "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); $k.GetValue('Path', '', 'DoNotExpandEnvironmentNames') + '|' + $k.GetValueKind('Path')";
  try {
    ps(ADD_TO_PATH);
    expect(ps(read)).toBe("C:\\Person A & B\\100% 'x'\\bin|ExpandString");
    ps("[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true).SetValue('Path', '%USERPROFILE%\\own;D:\\x;', 'ExpandString')");
    for (let i = 0; i < 2; i++) ps(ADD_TO_PATH);
    expect(ps(read)).toBe("%USERPROFILE%\\own;D:\\x;C:\\Person A & B\\100% 'x'\\bin|ExpandString");
  } finally {
    ps("[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree('Environment', $false)");
  }
}, 60_000);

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
}, MULTI_RUN_TIMEOUT);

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
  writeFileSync(join(f.home, "plugin/0.3.0/src/stale.ts"), "old");
  writeFileSync(join(f.home, "opencode/2.5.1/stale"), "old");
  // OpenCode saves the person's TUI choices in cli.json (PA-69).
  writeFileSync(join(f.home, "config/cli.json"), '{ "session": { "verbosity": "low" }, "theme": "own" }');
  // A folder the client itself created is accepted.
  mkdirSync(join(f.home, "data/irl"), { recursive: true });
  await runSetup(f.deps);
  expect(existsSync(join(f.home, "plugin/0.3.0/src/stale.ts"))).toBe(false);
  expect(existsSync(join(f.home, "opencode/2.5.1/stale"))).toBe(false);
  expect(readFileSync(join(f.home, "config/cli.json"), "utf8")).toBe('{ "session": { "verbosity": "low" }, "theme": "own" }');
});

test("PA-512: setup places the start plugin beside the person's own plugins, and running it again replaces only that one", async () => {
  const f = fixture();
  await runSetup(f.deps);
  const plugins = join(f.home, "config/plugins");
  const shipped = (name: string) => readFileSync(join(import.meta.dir, "../config/irl-start", name), "utf8");
  for (const name of ["tui.js", "server.js"]) expect(readFileSync(join(plugins, "irl-start", name), "utf8")).toBe(shipped(name));
  mkdirSync(join(plugins, "own"));
  writeFileSync(join(plugins, "own/tui.js"), "own");
  writeFileSync(join(plugins, "irl-start/tui.js"), "old");
  await runSetup(f.deps);
  expect(readFileSync(join(plugins, "irl-start/tui.js"), "utf8")).toBe(shipped("tui.js"));
  expect(readFileSync(join(plugins, "own/tui.js"), "utf8")).toBe("own");
});

test("setup creates the personal opencode.json once and never changes it again", async () => {
  const f = fixture();
  await runSetup(f.deps);
  const personal = join(f.home, "config/opencode.json");
  expect(readFileSync(personal, "utf8")).toBe("{}\n");
  const own = '{\n  // my server\n  "mcp": { "servers": {} }\n}';
  writeFileSync(personal, own);
  writeFileSync(join(f.home, "config/opencode.jsonc"), "old");
  await runSetup(f.deps);
  expect(readFileSync(personal, "utf8")).toBe(own);
  // The shipped file is replaced each time.
  expect(JSON.parse(readFileSync(join(f.home, "config/opencode.jsonc"), "utf8")).model).toBe("irl/irl");
  // A file that was there before the first setup is kept too, even an empty one.
  const g = fixture();
  mkdirSync(join(g.home, "config"), { recursive: true });
  writeFileSync(join(g.home, "config/opencode.json"), "");
  await runSetup(g.deps);
  expect(readFileSync(join(g.home, "config/opencode.json"), "utf8")).toBe("");
}, MULTI_RUN_TIMEOUT);

const CODE = "/usr/local/bin/code";
const VSIX = "vscode/irl.irl-agent-0.3.0.vsix";

/**
 * A fake extension source folder in the fixture's root, whose build writes a fake bundle, and a fake `code` command that
 * exits with `codeExit`. Nothing reaches a real VS Code.
 */
function withVscode(f: ReturnType<typeof fixture>, codeExit = 0) {
  const dir = join(f.root, "vscode");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "irl-agent", publisher: "irl", version: "0.3.0" }));
  writeFileSync(join(dir, "LICENSE"), "MIT License\n");
  writeFileSync(join(dir, "README.md"), "# IRL Agent\n");
  writeFileSync(join(dir, "src/extension.ts"), "export {};\n");
  const run = f.deps.run;
  f.deps.run = async (cmd, cwd) => {
    if (cmd[0] === CODE) return (f.commands.push({ cmd, cwd }), codeExit);
    if (cwd === dir && cmd.join(" ") === "bun scripts/build.ts") {
      f.commands.push({ cmd, cwd });
      mkdirSync(join(dir, "dist"), { recursive: true });
      writeFileSync(join(dir, "dist/extension.js"), "// extension\n");
      return 0;
    }
    return run(cmd, cwd);
  };
  f.deps.which = (name) => (name === "code" ? CODE : "/usr/bin/claude");
  f.deps.vscodeDir = dir;
  return dir;
}

/** Unpacks the VSIX with the system's own zip reader (unzip, or bsdtar on Windows), so the archive is checked independently. */
function unpack(file: string, out: string): void {
  mkdirSync(out, { recursive: true });
  const cmd = Bun.which("unzip") ? ["unzip", "-q", file, "-d", out] : ["tar", "-xf", file, "-C", out];
  const r = Bun.spawnSync(cmd);
  expect(r.exitCode).toBe(0);
}

const codeRuns = (f: ReturnType<typeof fixture>) => f.commands.filter((c) => c.cmd[0] === CODE);

test("--vscode builds the extension, packs a VSIX in IRL_HOME and installs it with code after a yes", async () => {
  const f = fixture({}, " Y ");
  const dir = withVscode(f);
  const before = tree(f.root);
  await runSetup(f.deps);
  expect(f.commands).toContainEqual({ cmd: ["bun", "scripts/build.ts"], cwd: dir });
  expect(f.questions).toEqual([VSCODE_QUESTION]);
  expect(VSCODE_QUESTION).toBe("Install the IRL Agent extension into VS Code? [y/N]");
  const vsix = join(f.home, VSIX);
  expect(codeRuns(f)).toEqual([{ cmd: [CODE, "--install-extension", vsix], cwd: undefined }]);
  expect(f.printed).toEqual([`Add ${join(f.home, "bin")} to your PATH, then run irl.`]);

  // Outside IRL_HOME only the two builds are written, and in IRL_HOME the VSIX is the only file in its folder.
  const added = tree(f.root).filter((p) => !before.includes(p));
  expect(added.filter((p) => !p.startsWith("irl home/"))).toEqual(["irl home", "plugin/dist", "plugin/dist/server.js", "vscode/dist", "vscode/dist/extension.js"]);
  expect(tree(join(f.home, "vscode"))).toEqual(["irl.irl-agent-0.3.0.vsix"]);
  // The rest of IRL_HOME is left as the install wrote it.
  expect(readdirSync(f.home).sort()).toEqual(["bin", "config", "opencode", "plugin", "vscode"]);

  const out = join(f.root, "unpacked");
  unpack(vsix, out);
  expect(tree(out)).toEqual(["extension", "extension/LICENSE", "extension/README.md", "extension/dist", "extension/dist/extension.js", "extension/package.json"]);
  for (const file of ["package.json", "LICENSE", "README.md", "dist/extension.js"])
    expect(readFileSync(join(out, "extension", file), "utf8")).toBe(readFileSync(join(dir, file), "utf8"));

  // Running it again accepts the folder setup made, and replaces the VSIX.
  writeFileSync(join(f.home, "vscode/stale.vsix"), "old");
  await runSetup(f.deps);
  expect(tree(join(f.home, "vscode"))).toEqual(["irl.irl-agent-0.3.0.vsix"]);
});

test("--vscode packs and installs nothing without a yes", async () => {
  for (const answer of ["", "n", "yes please"]) {
    const f = fixture({}, answer);
    withVscode(f);
    await runSetup(f.deps);
    expect(f.questions).toEqual([VSCODE_QUESTION]);
    expect(existsSync(join(f.home, "vscode"))).toBe(false);
    expect(codeRuns(f)).toEqual([]);
    expect(f.printed).toEqual([`Add ${join(f.home, "bin")} to your PATH, then run irl.`]);
  }
}, MULTI_RUN_TIMEOUT);

test("without code on the PATH setup names the VSIX and how to install it", async () => {
  const f = fixture({}, "y");
  withVscode(f);
  f.deps.which = (name) => (name === "code" ? null : "/usr/bin/claude");
  await runSetup(f.deps);
  expect(codeRuns(f)).toEqual([]);
  expect(existsSync(join(f.home, VSIX))).toBe(true);
  expect(f.printed).toEqual([
    `The code command was not found. In VS Code, run "Extensions: Install from VSIX..." and choose ${join(f.home, VSIX)}.`,
    `Add ${join(f.home, "bin")} to your PATH, then run irl.`,
  ]);
});

test("a failed code install is reported and setup still finishes", async () => {
  const f = fixture({}, "y");
  withVscode(f, 1);
  await runSetup(f.deps);
  expect(codeRuns(f)).toHaveLength(1);
  expect(f.printed).toEqual([
    `VS Code did not install the extension. In VS Code, run "Extensions: Install from VSIX..." and choose ${join(f.home, VSIX)}.`,
    `Add ${join(f.home, "bin")} to your PATH, then run irl.`,
  ]);
});

test("without --vscode setup neither builds nor offers the extension", async () => {
  const f = fixture({}, "y");
  await runSetup(f.deps);
  expect(f.questions).toEqual([]);
  expect(f.commands.filter((c) => c.cwd !== undefined && c.cwd !== f.pluginDir)).toEqual([]);
  expect(existsSync(join(f.home, "vscode"))).toBe(false);
});

test("--vscode refuses a manifest whose names could reach outside IRL_HOME", async () => {
  for (const manifest of [
    { publisher: "irl", name: "irl-agent", version: "0.3.0/../../.." },
    { publisher: "..", name: "irl-agent", version: "0.3.0" },
    { publisher: "irl", name: "../x", version: "0.3.0" },
    { publisher: "IRL", name: "irl-agent", version: "0.3.0" },
    { publisher: "irl", name: "irl-agent", version: "0.3" },
    { publisher: "irl", name: "irl_agent", version: "0.3.0" },
  ]) {
    const f = fixture({}, "y");
    const dir = withVscode(f);
    writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
    writeFileSync(join(f.root, "keep.txt"), "keep");
    const before = tree(f.root);
    await expect(runSetup(f.deps)).rejects.toThrow("does not hold a valid VS Code extension id");
    const added = tree(f.root).filter((p) => !before.includes(p));
    expect(added.filter((p) => p.startsWith("irl home/vscode") || !p.startsWith("irl home"))).toEqual(["plugin/dist", "plugin/dist/server.js", "vscode/dist", "vscode/dist/extension.js"]);
    expect(readFileSync(join(f.root, "keep.txt"), "utf8")).toBe("keep");
    expect(codeRuns(f)).toEqual([]);
  }
}, MULTI_RUN_TIMEOUT);

test("a failed extension build stops setup before the question, so a stale build is never packed", async () => {
  const f = fixture({}, "y");
  const dir = withVscode(f);
  // A build left over from an earlier run.
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(join(dir, "dist/extension.js"), "// stale\n");
  const run = f.deps.run;
  f.deps.run = async (cmd, cwd) => (cwd === dir ? (f.commands.push({ cmd, cwd }), 1) : run(cmd, cwd));
  await expect(runSetup(f.deps)).rejects.toThrow("bun failed with exit code 1.");
  expect(f.questions).toEqual([]);
  expect(existsSync(join(f.home, "vscode"))).toBe(false);
  expect(codeRuns(f)).toEqual([]);
});
