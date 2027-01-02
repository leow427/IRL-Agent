import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LAUNCHER = readFileSync(join(import.meta.dir, "../launcher/irl.cmd"), "utf8");

test("irl.cmd is ASCII with CRLF endings, and runs nothing by a bare name", () => {
  expect(LAUNCHER).toMatch(/^[\t\r\n\x20-\x7e]*$/);
  expect(LAUNCHER.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
  const builtin = /^(@echo|rem|set|setlocal|call|if|for|exit|goto|pushd|popd|cd|\)|\(|:|>&2 (set|echo) |"!IRL_HOME!\\bin\\(irl-update\.exe" (--auto <nul >&2|--report)|irl\.cmd")$|$)/;
  for (const line of LAUNCHER.split("\r\n")) expect(line.trim()).toMatch(builtin);
  // OpenCode, and the updater where its file is looked for, where it runs and where the earlier one gets its name back,
  // each by its full path. Only the new name in `ren`, where cmd does not allow one, and a message have none.
  expect(LAUNCHER.match(/\.exe/g)).toHaveLength(11);
  expect(LAUNCHER.match(/"!IRL_HOME!\\bin\\irl-update\.exe"/g)).toHaveLength(5);
  expect(LAUNCHER.match(/"!IRL_HOME!\\bin\\irl-update\.exe\.old"/g)).toHaveLength(2);
  expect(LAUNCHER.match(/ ren "[^"]*" irl-update\.exe >nul 2>&1\r\n/g)).toHaveLength(1);
  expect(LAUNCHER.match(/"!IRL_HOME!\\opencode\\\{\{OPENCODE_VERSION\}\}\\opencode\.exe"/g)).toHaveLength(2);
});

const windows = test.skipIf(process.platform !== "win32");
const name = (text: string) => (process.platform === "win32" ? text : `${text} (skipped: needs cmd.exe)`);
const CMD = `${process.env.SystemRoot}\\System32\\cmd.exe`;

/** Windows holds a program for a moment after it has ended. Bun 1.4.5 takes `maxRetries` of `rmSync` and does not retry. */
function remove(path: string): void {
  for (let tries = 100; ; tries--) {
    try {
      return rmSync(path, { recursive: true, force: true });
    } catch (error) {
      if (tries === 0) throw error;
      Bun.sleepSync(100);
    }
  }
}

let root: string;
/** IRL_HOME, with the characters a profile folder may hold that cmd gives a meaning. */
let home: string;
let work: string;
let fake: string;

// Compiling the fake OpenCode takes longer than Bun's default on a loaded runner.
beforeAll(() => {
  // In full: CI's temporary folder on Windows has a short name, and a program reports its long one.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-cmd-")));
  if (process.platform !== "win32") return;
  home = join(root, "Person A & B! 100% (x)^", "irl-agent");
  const source = join(root, "fake.ts");
  // As irl-update.exe it notes how it was called, and puts the launcher in new.cmd in its place, as an update does.
  writeFileSync(
    source,
    `import { appendFileSync, existsSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const bin = dirname(process.execPath);
if (basename(process.execPath) === "irl-update.exe") {
  appendFileSync(join(bin, "calls"), JSON.stringify([process.argv.slice(2), await Bun.stdin.text(), process.env.XDG_DATA_HOME ?? null]) + "\\n");
  console.log("said");
  if (existsSync(join(bin, "new.cmd"))) renameSync(join(bin, "new.cmd"), join(bin, "irl.cmd"));
  process.exit(Number(process.env.FAKE_UPDATE_EXIT ?? 0));
}
console.log(JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd(), program: process.execPath }));
if (process.env.FAKE_WAIT) await Bun.stdin.text();
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`,
  );
  fake = join(root, "fake.exe");
  const built = Bun.spawnSync([process.execPath, "build", "--compile", source, "--outfile", fake]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  mkdirSync(join(home, "opencode/2.5.1"), { recursive: true });
  copyFileSync(fake, join(home, "opencode/2.5.1/opencode.exe"));
  mkdirSync(join(home, "opencode/2.6.0"));
  copyFileSync(fake, join(home, "opencode/2.6.0/opencode.exe"));
  mkdirSync(join(home, "bin"));
}, 60_000);
afterAll(() => remove(root), 30_000);
beforeEach(() => {
  if (process.platform !== "win32") return;
  writeFileSync(join(home, "bin/irl.cmd"), LAUNCHER.replaceAll("{{OPENCODE_VERSION}}", "2.5.1"));
  for (const name of ["irl-update.exe", "irl-update.exe.old", "new.cmd", "calls"]) remove(join(home, "bin", name));
  work = mkdtempSync(join(root, "work-"));
});

type Result = { code: number; started: boolean; args: string[]; env: Record<string, string>; cwd?: string; program?: string; err: string };

type Typed = { cwd?: string; env?: Record<string, string>; input?: string };

/** Types this line at a command prompt in `cwd`. */
function prompt(line: string, o: Typed) {
  const env = { SystemRoot: process.env.SystemRoot!, COMSPEC: CMD, TEMP: root, TMP: root, PATH: `${home}\\bin`, PATHEXT: ".COM;.EXE;.BAT;.CMD", ...o.env };
  const r = Bun.spawnSync([CMD, "/d", "/s", "/c", `"${line}"`], {
    cwd: o.cwd ?? work,
    env,
    stdin: o.input === undefined ? "ignore" : Buffer.from(o.input),
    windowsVerbatimArguments: true,
  });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
}

/** Types `irl <line>` there. */
function irl(line: string, o: Typed & { command?: string } = {}): Result {
  const { code, out, err } = prompt(`${o.command ?? "irl"} ${line}`, o);
  const started = out.startsWith("{");
  return { code, started, ...(started ? JSON.parse(out) : { args: [], env: {} }), err };
}

windows(name("irl.cmd sets the client's own folders and runs the pinned binary"), () => {
  const r = irl("", { env: { XDG_DATA_HOME: "D:\\own & data!", OPENCODE_CONFIG_PROJECT_DISABLE: "0", IRL_RUN_TTY: "own" } });
  expect(r).toMatchObject({ code: 0, args: ["--standalone"], err: "" });
  expect(r.env).toMatchObject({
    OPENCODE_CONFIG_DIR: `${home}\\config`,
    XDG_DATA_HOME: `${home}\\data`,
    XDG_STATE_HOME: `${home}\\state`,
    XDG_CACHE_HOME: `${home}\\cache`,
    IRL_DATA_DIR: `${home}\\data\\irl`,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    IRL_ORIGINAL_XDG_DATA_HOME: "D:\\own & data!",
    IRL_ORIGINAL_OPENCODE_CONFIG_PROJECT_DISABLE: "0",
  });
  for (const gone of ["OPENCODE_CONFIG_PROJECT_DISABLE", "IRL_ORIGINAL_XDG_STATE_HOME", "IRL_RUN_TTY"]) expect(r.env[gone]).toBeUndefined();
});

windows(name("irl.cmd passes arguments with spaces and special characters, and the exit code"), () => {
  const r = irl('run "two words" "" "a & b | c" "%PATH%x" wow! --flag=a,b;c "caret ^ here" 100%', { env: { FAKE_EXIT: "7" } });
  expect(r.code).toBe(7);
  // cmd itself fills in %PATH% before the launcher starts.
  expect(r.args).toEqual(["--standalone", "run", "two words", "", "a & b | c", `${home}\\binx`, "wow!", "--flag=a,b;c", "caret ^ here", "100%"]);
  expect(r.env.IRL_RUN_TTY).toBe("\\\\.\\CONOUT$");
});

windows(name("irl.cmd finds its home from any folder, also when the command is quoted, and never uses a program of the folder"), () => {
  // What the launcher would reach if it took its own folder for the current one.
  mkdirSync(join(work, "bin"));
  mkdirSync(join(work, "opencode/2.5.1"), { recursive: true });
  writeFileSync(join(work, "opencode/2.5.1/opencode.exe"), "not a program");
  for (const planted of ["opencode", "tty", "findstr", "dir"]) writeFileSync(join(work, `bin/${planted}.cmd`), "@echo planted\r\n@exit /b 9\r\n");
  for (const command of ["irl", '"irl"', "irl.cmd", `"${home}\\bin\\irl.cmd"`]) {
    const r = irl("models", { command, cwd: join(work, "bin") });
    expect(r, command).toMatchObject({ code: 0, args: ["--standalone", "models"] });
    expect(r.env.IRL_DATA_DIR, command).toBe(`${home}\\data\\irl`);
  }
});

windows(name("irl.cmd tells the plugin of mini and acp, and names irl-update for update and upgrade"), () => {
  for (const line of ["mini", "acp", "mini -c"]) expect(irl(line).env.IRL_NO_CARD, line).toBe("1");
  for (const line of ["", "run mini", "models"]) expect(irl(line, { env: { IRL_NO_CARD: "own" } }).env.IRL_NO_CARD, line).toBeUndefined();
  for (const line of ["update", "upgrade 2.6.0"]) expect(irl(line)).toMatchObject({ code: 1, started: false, err: "Run irl-update to update IRL Agent.\r\n" });
});

windows(name("irl.cmd leaves --standalone out for the commands that refuse it, and adds --global to mcp add once"), () => {
  for (const line of ["plugin add x", "plugin remove x", "debug paths", "acp"]) expect(irl(line).args, line).toEqual(line.split(" "));
  for (const line of ["mcp list", "plugin list", "acp --login", "debug config", "run mcp add", "--version"]) expect(irl(line).args, line).toEqual(["--standalone", ...line.split(" ")]);
  expect(irl('mcp add notes --env K=v -- npx "two words" --global').args).toEqual(["mcp", "add", "--global", "notes", "--env", "K=v", "--", "npx", "two words", "--global"]);
  expect(irl("mcp add notes --global -- npx").args).toEqual(["mcp", "add", "notes", "--global", "--", "npx"]);
  expect(irl("mcp add").args).toEqual(["mcp", "add", "--global"]);
});

/** Adds an irl-update that brings the launcher of 2.6.0, or one that brings nothing. Returns how it was called. */
function updatable(brings = true) {
  // Not over a copy that has just run, which Windows may still hold.
  if (!existsSync(join(home, "bin/irl-update.exe"))) copyFileSync(fake, join(home, "bin/irl-update.exe"));
  // Its lines are moved, so a cmd that went on reading the replaced file would be seen.
  if (brings) writeFileSync(join(home, "bin/new.cmd"), LAUNCHER.replaceAll("{{OPENCODE_VERSION}}", "2.6.0").replace("@echo off\r\n", `@echo off\r\n${"rem another line\r\n".repeat(200)}`));
  return () => (existsSync(join(home, "bin/calls")) ? readFileSync(join(home, "bin/calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
}

windows(name("D-64: irl.cmd updates first and opens the new version with the same arguments, folder, environment and exit code"), () => {
  const line = '--x "two words" "" "a & b | c" "%PATH%x" wow! --flag=a,b;c "caret ^ here" a^^^^b "c^^d" 100%';
  const env = { XDG_DATA_HOME: "D:\\own & data!", FAKE_EXIT: "7", IRL_ARGS: "own" };
  // Without irl-update.exe, as an installation from the repository.
  const plain = irl(line, { env });
  expect(plain).toMatchObject({ code: 7, started: true, err: "" });
  expect(plain.args.slice(0, 5)).toEqual(["--standalone", "--x", "two words", "", "a & b | c"]);
  for (const command of ["irl", `"${home}\\bin\\irl.cmd"`]) {
    writeFileSync(join(home, "bin/irl.cmd"), LAUNCHER.replaceAll("{{OPENCODE_VERSION}}", "2.5.1"));
    rmSync(join(home, "bin/calls"), { force: true });
    const calls = updatable();
    const r = irl(line, { env, command, input: "typed ahead\r\n" });
    expect(r, command).toMatchObject({ code: 7, started: true, args: plain.args, cwd: plain.cwd, program: join(home, "opencode\\2.6.0\\opencode.exe"), err: "said\n" });
    // The second start records the person's own values, not the client's, and OpenCode does not see the guard.
    expect(r.env.IRL_ORIGINAL_XDG_DATA_HOME).toBe("D:\\own & data!");
    expect(r.env.IRL_UPDATED).toBeUndefined();
    expect(calls()).toEqual([[["--auto"], "", "D:\\own & data!"]]);
  }
}, 30_000);

windows(name("D-64: whatever the update ends with, irl.cmd starts the installed version, and the update runs once"), () => {
  for (const code of ["0", "1"]) {
    rmSync(join(home, "bin/calls"), { force: true });
    const calls = updatable(false);
    expect(irl("", { env: { FAKE_UPDATE_EXIT: code } })).toMatchObject({ code: 0, args: ["--standalone"], program: join(home, "opencode\\2.5.1\\opencode.exe") });
    expect(calls()).toHaveLength(1);
  }
}, 30_000);

windows(name("D-64: a subcommand, --version and OpenCode's own update never start an update"), () => {
  const calls = updatable();
  for (const line of ["run go", "mini", "mcp list", "acp", "serve", "models", "--version", "--help", "update", "upgrade"]) irl(line);
  expect(calls()).toEqual([]);
}, 30_000);

windows(name("irl report runs irl-update alone, needs no OpenCode, and says so when irl-update is missing"), () => {
  const calls = updatable(false);
  const opencode = join(home, "opencode/2.5.1/opencode.exe");
  renameSync(opencode, `${opencode}.away`);
  try {
    // Also from under the name that a stopped update left it.
    renameSync(join(home, "bin/irl-update.exe"), join(home, "bin/irl-update.exe.old"));
    expect(irl("report", { env: { FAKE_UPDATE_EXIT: "3" } })).toMatchObject({ code: 3, started: false, err: "" });
    expect(calls()).toEqual([[["--report"], "", null]]);
    // Any other start names the two commands that help.
    expect(irl("run go")).toMatchObject({ code: 1, started: false, err: "IRL Agent cannot start, because OpenCode is missing. Run irl-update to install it again, or irl report to tell an admin.\r\n" });
    remove(join(home, "bin/irl-update.exe"));
    expect(irl("report")).toMatchObject({ code: 1, started: false, err: "irl report needs irl-update.exe, which is missing. Tell an admin of the lab, and install IRL Agent again.\r\n" });
  } finally {
    renameSync(`${opencode}.away`, opencode);
  }
}, 30_000);

windows(name("an updater that a stopped update left under its .old name gets its name back and runs"), () => {
  const calls = updatable();
  renameSync(join(home, "bin/irl-update.exe"), join(home, "bin/irl-update.exe.old"));
  irl("run go");
  expect(existsSync(join(home, "bin/irl-update.exe"))).toBe(false);
  expect(irl("x")).toMatchObject({ code: 0, started: true, args: ["--standalone", "x"] });
  expect(calls()).toHaveLength(1);
  expect(existsSync(join(home, "bin/irl-update.exe.old"))).toBe(false);
}, 30_000);

windows(name("D-64: after irl.cmd has ended no variable of it stays in the window, and the next start there checks again with its own arguments"), () => {
  for (const brings of [true, false]) {
    writeFileSync(join(home, "bin/irl.cmd"), LAUNCHER.replaceAll("{{OPENCODE_VERSION}}", "2.5.1"));
    rmSync(join(home, "bin/calls"), { force: true });
    const calls = updatable(brings);
    const after = prompt("irl x & set IRL_", {});
    // Only OpenCode's one line, and `set` ends with 1 because it found nothing.
    expect(after.out.trim().split(/\r?\n/)).toHaveLength(1);
    expect(JSON.parse(after.out).args).toEqual(["--standalone", "x"]);
    expect(after.code).toBe(1);
    expect(calls()).toHaveLength(1);
    const lines = prompt('irl x & irl run "two words" & irl y', {}).out.trim().split(/\r?\n/);
    expect(lines.map((l) => JSON.parse(l).args)).toEqual([["--standalone", "x"], ["--standalone", "run", "two words"], ["--standalone", "y"]]);
    expect(calls()).toHaveLength(3);
  }
}, 30_000);

const QUESTION = "This folder holds OpenCode plugins that would run with your rights. Start IRL Agent anyway? [y/N]";
const plugin = (folder: string, sub = "x") => mkdirSync(join(folder, ".opencode/plugins", sub), { recursive: true });

windows(name("irl.cmd asks before repository plugins run, and refuses without a yes"), () => {
  const start = join(work, "a! & 100%", "b");
  mkdirSync(join(work, ".git"));
  mkdirSync(start, { recursive: true });
  expect(irl("", { cwd: start })).toMatchObject({ started: true, err: "" });
  // A file in the plugins folder is no plugin.
  mkdirSync(join(work, ".opencode/plugins"), { recursive: true });
  writeFileSync(join(work, ".opencode/plugins/file.js"), "");
  expect(irl("", { cwd: start })).toMatchObject({ started: true, err: "" });

  plugin(join(work, "a! & 100%"), ";x");
  for (const input of [undefined, "\r\n", "n\r\n", "yes\r\n"]) {
    const r = irl("", { cwd: start, input });
    expect(r).toMatchObject({ code: 1, started: false });
    expect(r.err).toContain(QUESTION);
    expect(r.err).toContain("a! & 100%\\.opencode\\plugins");
  }
  expect(irl("", { cwd: start, input: "y\r\n", env: { FAKE_EXIT: "3" } })).toMatchObject({ code: 3, started: true });
  // A subcommand does not load them.
  for (const line of ["models", "run go", "--version"]) expect(irl(line, { cwd: start })).toMatchObject({ code: 0, started: true, err: "" });
  for (const line of ["unknown", "-- run", '""']) expect(irl(line, { cwd: start }).started, line).toBe(false);
});

windows(name("irl.cmd checks a folder named on the command line, and nothing above a repository or outside one"), () => {
  const repo = join(work, "re,po=1");
  mkdirSync(join(repo, "in side"), { recursive: true });
  writeFileSync(join(repo, ".git"), "gitdir: elsewhere\n");
  plugin(repo);
  for (const line of [`"${repo}"`, "re,po=1", "--auto re,po=1", '"re,po=1\\in side"', "./re,po=1/"]) expect(irl(line).started, line).toBe(false);
  // Above the repository, and above a folder outside one.
  const inner = join(repo, "inner/deep");
  mkdirSync(join(repo, "inner/.git"), { recursive: true });
  mkdirSync(inner);
  expect(irl("", { cwd: inner }).started).toBe(true);
  const loose = join(work, "loose/deep");
  mkdirSync(loose, { recursive: true });
  plugin(join(work, "loose"));
  expect(irl("", { cwd: loose }).started).toBe(true);
  expect(irl("", { cwd: join(work, "loose") }).started).toBe(false);
  // A junction to a plugin folder counts.
  mkdirSync(join(loose, ".opencode/plugins"), { recursive: true });
  symlinkSync(repo, join(loose, ".opencode/plugins/linked"), "junction");
  expect(irl("", { cwd: loose }).started).toBe(false);
});

windows(name("replacing irl.cmd while it runs does not change the running launcher"), async () => {
  const child = Bun.spawn([CMD, "/d", "/s", "/c", '"irl models"'], {
    cwd: work,
    env: { SystemRoot: process.env.SystemRoot!, COMSPEC: CMD, PATH: `${home}\\bin`, PATHEXT: ".EXE;.CMD", FAKE_WAIT: "1", FAKE_EXIT: "5" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsVerbatimArguments: true,
  });
  const out = child.stdout.getReader();
  await out.read();
  writeFileSync(join(home, "bin/irl.cmd"), "@echo replaced\r\n".repeat(1000));
  child.stdin.end();
  let rest = "";
  for (let r = await out.read(); !r.done; r = await out.read()) rest += new TextDecoder().decode(r.value);
  expect(rest).not.toContain("replaced");
  expect(await child.exited).toBe(5);
});
