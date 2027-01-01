import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// irl.cmd has its own tests in launcher-cmd.test.ts.
const posix = process.platform !== "win32";
// The launcher as setup installs it, with the pinned version filled in.
const rendered = mkdtempSync(join(tmpdir(), "irl-launcher-"));
const LAUNCHER = join(rendered, "irl");
writeFileSync(LAUNCHER, readFileSync(join(import.meta.dir, "../launcher/irl"), "utf8").replaceAll("{{OPENCODE_VERSION}}", "2.5.1"));
afterAll(() => rmSync(rendered, { recursive: true, force: true }));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A temporary HOME whose default IRL_HOME holds a fake opencode that prints its arguments and environment. */
function fakeHome(): { home: string; irlHome: string } {
  const home = mkdtempSync(join(tmpdir(), "irl-launcher-"));
  dirs.push(home);
  const irlHome = join(home, ".irl-agent");
  const bin = join(irlHome, "opencode/2.5.1");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "opencode"), '#!/bin/sh\nfor a in "$@"; do printf "ARG=%s\\n" "$a"; done\nenv\n');
  chmodSync(join(bin, "opencode"), 0o755);
  return { home, irlHome };
}

function launch(env: Record<string, string>, args: string[] = []) {
  const r = Bun.spawnSync(["sh", LAUNCHER, ...args], { env: { PATH: "/usr/bin:/bin", ...env } });
  expect(r.exitCode).toBe(0);
  const lines = r.stdout.toString().split("\n");
  const out = {
    args: lines.filter((l) => l.startsWith("ARG=")).map((l) => l.slice(4)),
    env: Object.fromEntries(lines.filter((l) => !l.startsWith("ARG=") && l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])),
  };
  return out;
}

test.skipIf(!posix)("the launcher sets the client's own folders and runs the pinned binary with --standalone", () => {
  const { home, irlHome } = fakeHome();
  const { args, env } = launch({ HOME: home });
  expect(args).toEqual(["--standalone"]);
  expect(env).toMatchObject({
    OPENCODE_CONFIG_DIR: `${irlHome}/config`,
    XDG_DATA_HOME: `${irlHome}/data`,
    XDG_STATE_HOME: `${irlHome}/state`,
    XDG_CACHE_HOME: `${irlHome}/cache`,
    IRL_DATA_DIR: `${irlHome}/data/irl`,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
  });
  // OpenCode is never put on the PATH.
  expect(env.PATH).toBe("/usr/bin:/bin");
  // IRL_HOME set by the person replaces the default.
  const other = fakeHome();
  expect(launch({ HOME: home, IRL_HOME: other.irlHome }).env.IRL_DATA_DIR).toBe(`${other.irlHome}/data/irl`);
});

test.skipIf(!posix)("the person's own XDG values are kept in IRL_ORIGINAL_* and an unset one is empty", () => {
  const { home, irlHome } = fakeHome();
  const all = launch({ HOME: home, XDG_DATA_HOME: "/own/data", XDG_STATE_HOME: "/own/state", XDG_CACHE_HOME: "/own/cache", OPENCODE_CONFIG_DIR: "/own/config" }).env;
  expect(all).toMatchObject({
    IRL_ORIGINAL_XDG_DATA_HOME: "/own/data",
    IRL_ORIGINAL_XDG_STATE_HOME: "/own/state",
    IRL_ORIGINAL_XDG_CACHE_HOME: "/own/cache",
    IRL_ORIGINAL_OPENCODE_CONFIG_DIR: "/own/config",
    XDG_DATA_HOME: `${irlHome}/data`,
    OPENCODE_CONFIG_DIR: `${irlHome}/config`,
  });
  const oneUnset = launch({ HOME: home, XDG_DATA_HOME: "/own/data", XDG_CACHE_HOME: "/own/cache", OPENCODE_CONFIG_DIR: "/own/config" }).env;
  expect(oneUnset).toMatchObject({
    IRL_ORIGINAL_XDG_DATA_HOME: "/own/data",
    IRL_ORIGINAL_XDG_STATE_HOME: "",
    IRL_ORIGINAL_XDG_CACHE_HOME: "/own/cache",
    IRL_ORIGINAL_OPENCODE_CONFIG_DIR: "/own/config",
    XDG_STATE_HOME: `${irlHome}/state`,
  });
});

test.skipIf(!posix)("a personal OpenCode configuration, database, catalog or flags never reach the client", () => {
  const { home } = fakeHome();
  const own = {
    OPENCODE_CONFIG: "/own/opencode.json",
    OPENCODE_CONFIG_CONTENT: '{"model":"other/model"}',
    OPENCODE_CLI_CONFIG_CONTENT: '{"theme":"own"}',
    OPENCODE_DB: "/own/opencode.db",
    OPENCODE_FLAGS: "all",
    OPENCODE_MODELS_URL: "https://models.example.test",
    OPENCODE_MODELS_PATH: "/own/models.json",
  };
  const { env } = launch({ HOME: home, ...own });
  for (const [name, value] of Object.entries(own)) {
    expect(env[name]).toBeUndefined();
    expect(env[`IRL_ORIGINAL_${name}`]).toBe(value);
  }
  // Unset ones are recorded as empty.
  expect(launch({ HOME: home }).env).toMatchObject({ IRL_ORIGINAL_OPENCODE_FLAGS: "", IRL_ORIGINAL_OPENCODE_DB: "" });
});

test.skipIf(!posix)("project config and the person's Claude Code files stay out of the client", () => {
  const { home } = fakeHome();
  // A person's OPENCODE_CONFIG_PROJECT_DISABLE=0 would override OPENCODE_DISABLE_PROJECT_CONFIG (server-process.ts:124-126).
  // The person's own 0s for the two flags are replaced, not kept.
  const { env } = launch({ HOME: home, OPENCODE_CONFIG_PROJECT_DISABLE: "0", OPENCODE_DISABLE_PROJECT_CONFIG: "0", OPENCODE_DISABLE_CLAUDE_CODE: "0" });
  expect(env).toMatchObject({
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_DISABLE_CLAUDE_CODE: "1",
    IRL_ORIGINAL_OPENCODE_CONFIG_PROJECT_DISABLE: "0",
  });
  expect(env.OPENCODE_CONFIG_PROJECT_DISABLE).toBeUndefined();
  expect(launch({ HOME: home }).env.IRL_ORIGINAL_OPENCODE_CONFIG_PROJECT_DISABLE).toBe("");
});

test.skipIf(!posix)("arguments are passed through unchanged, including ones with spaces", () => {
  const { home } = fakeHome();
  const args = ["run", "two words", "", "a'quote\"mix", "--flag=$HOME"];
  expect(launch({ HOME: home }, args).args).toEqual(["--standalone", ...args]);
});

test.skipIf(!posix)("mcp add writes the personal file: --global is added once and --standalone left out", () => {
  const { home } = fakeHome();
  const passed = (args: string[]) => launch({ HOME: home }, args).args;
  expect(passed(["mcp", "add", "notes", "--", "npx", "-y", "two words"])).toEqual(["mcp", "add", "--global", "notes", "--", "npx", "-y", "two words"]);
  expect(passed(["mcp", "add", "docs", "--url", "https://docs.example.test"])).toEqual(["mcp", "add", "--global", "docs", "--url", "https://docs.example.test"]);
  expect(passed(["mcp", "add"])).toEqual(["mcp", "add", "--global"]);
  // OpenCode refuses a second --global, so the person's own is kept alone.
  for (const args of [["mcp", "add", "--global", "notes", "--", "run"], ["mcp", "add", "notes", "--global", "--", "run"]]) expect(passed(args)).toEqual(args);
  // After -- it belongs to the server's command.
  expect(passed(["mcp", "add", "notes", "--", "run", "--global"])).toEqual(["mcp", "add", "--global", "notes", "--", "run", "--global"]);
});

test.skipIf(!posix)("--standalone is left out only for the commands that refuse it and need no shared server", () => {
  const { home } = fakeHome();
  const passed = (args: string[]) => launch({ HOME: home }, args).args;
  for (const args of [["plugin", "add", "a b"], ["plugin", "remove", "x"], ["debug", "paths"], ["debug", "paths", "config"], ["acp"]]) expect(passed(args)).toEqual(args);
  // Every other command is passed as before. `acp --login` would start the shared background server without the flag.
  for (const args of [
    ["mcp"], ["mcp", "list"], ["mcp", "auth", "x"], ["mcp", "logout", "x"], ["plugin"], ["plugin", "list"], ["plugin", "check"], ["plugin", "update"],
    ["debug", "config"], ["debug", "heap-dump"], ["auth", "list"], ["login"], ["models"], ["stats"], ["mini"], ["session", "list"], ["api", "x"], ["reload"],
    ["acp", "--login"], ["uninstall"], ["pair"], ["serve"], ["service", "status"], ["machine", "list"],
    ["run", "mcp", "add"], ["mcp add"], ["--version"], ["--help"],
  ])
    expect(passed(args)).toEqual(["--standalone", ...args]);
});

test.skipIf(!posix)("only `irl run` names its terminal to the plugin, with an empty name when standard error is none", () => {
  const { home } = fakeHome();
  // A `tty` that finds a terminal, as the test has none.
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "tty"), "#!/bin/sh\necho /dev/ttys009\n");
  chmodSync(join(bin, "tty"), 0o755);
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin` };
  expect(launch(env, ["run", "go"]).env.IRL_RUN_TTY).toBe("/dev/ttys009");
  for (const args of [[], ["models"], ["mini"]]) expect(launch({ ...env, IRL_RUN_TTY: "/own" }, args).env.IRL_RUN_TTY).toBeUndefined();
  // Standard error is a pipe here.
  expect(launch({ HOME: home, IRL_RUN_TTY: "/own" }, ["run", "go"]).env.IRL_RUN_TTY).toBe("");
});

test.skipIf(!posix)("PA-442: mini and acp tell the plugin that no card can be shown", () => {
  const { home } = fakeHome();
  for (const args of [["mini"], ["acp"], ["mini", "-c"]]) expect(launch({ HOME: home }, args).env.IRL_NO_CARD).toBe("1");
  for (const args of [[], ["run", "mini"], ["models"]]) expect(launch({ HOME: home, IRL_NO_CARD: "own" }, args).env.IRL_NO_CARD).toBeUndefined();
});

test.skipIf(!posix)("update and upgrade name irl-update and start nothing", () => {
  const { home } = fakeHome();
  for (const args of [["update"], ["upgrade", "2.6.0"]]) expect(launchIn(home, home, "closed", args)).toEqual({ code: 1, started: false, err: "Run irl-update to update IRL Agent.\n" });
});

/** An installed client whose irl-update is this script. It gets the launcher that a new release would bring as $NEW. */
function updatable(script: string) {
  const { home, irlHome } = fakeHome();
  const bin = join(irlHome, "bin");
  mkdirSync(join(irlHome, "opencode/2.6.0"), { recursive: true });
  mkdirSync(bin);
  const program = (path: string, data: string) => (writeFileSync(path, data), chmodSync(path, 0o755));
  program(join(irlHome, "opencode/2.6.0/opencode"), readFileSync(join(irlHome, "opencode/2.5.1/opencode"), "utf8").replace("env", "echo NEWER=1; echo PWD=$(pwd -P); env"));
  const installed = readFileSync(LAUNCHER, "utf8");
  program(join(bin, "irl"), installed);
  // Its lines are moved, so a shell that went on reading the replaced file would be seen.
  program(join(home, "new"), installed.replaceAll("2.5.1", "2.6.0").replace("set -eu", `set -eu\n${"# another line\n".repeat(200)}`));
  program(join(bin, "irl-update"), `#!/bin/sh\necho "$* [\${XDG_DATA_HOME-unset}]" >> "${home}/calls"\nNEW="${home}/new" BIN="${bin}"\n${script}\n`);
  const calls = () => (existsSync(join(home, "calls")) ? readFileSync(join(home, "calls"), "utf8") : "");
  return { home, irl: join(bin, "irl"), calls };
}
const SHELLS = ["sh", "dash", "bash", "busybox"].flatMap((name) => Bun.which(name) ?? []).map((path) => (path.endsWith("busybox") ? [path, "sh"] : [path]));
const REPLACE = 'mv "$NEW" "$BIN/irl"';

for (const shell of posix ? SHELLS : [])
  test(`D-64: with ${shell.join(" ")}, a start of the full client updates first and opens the new version with the same arguments, folder and environment`, () => {
    const { home, irl, calls } = updatable(`${REPLACE}; echo said; cat`);
    const args = ["two words", "", "a'quote\"mix", "--flag=$HOME", "*"];
    const cwd = realpathSync(home);
    const r = Bun.spawnSync([...shell, irl, ...args], { cwd, env: { PATH: "/usr/bin:/bin", HOME: home, XDG_DATA_HOME: "/own data" }, stdin: Buffer.from("typed ahead") });
    const lines = r.stdout.toString().split("\n");
    expect(r.exitCode).toBe(0);
    expect(lines.filter((l) => l.startsWith("ARG="))).toEqual(["--standalone", ...args].map((a) => `ARG=${a}`));
    expect(lines).toContain("NEWER=1");
    expect(lines).toContain(`PWD=${cwd}`);
    // The second start records the person's own values, not the client's.
    expect(lines).toContain("IRL_ORIGINAL_XDG_DATA_HOME=/own data");
    expect(r.stdout.toString()).not.toContain("IRL_UPDATED");
    // It runs once, before the person's variables are cleared, reads nothing that was typed, and leaves the output alone.
    expect(calls()).toBe("--auto [/own data]\n");
    expect(r.stderr.toString()).toBe("said\n");
  });

test.skipIf(!posix)("D-64: whatever the update ends with, the installed version starts, and the update runs once", () => {
  for (const script of ["exit 0", "exit 1", "kill -9 $$"]) {
    const { home, irl, calls } = updatable(script);
    const r = Bun.spawnSync(["sh", irl], { env: { PATH: "/usr/bin:/bin", HOME: home } });
    expect(r.exitCode, script).toBe(0);
    expect(r.stdout.toString(), script).toStartWith("ARG=--standalone\n");
    expect(r.stdout.toString(), script).not.toContain("NEWER");
    expect(calls(), script).toBe("--auto [unset]\n");
  }
});

test.skipIf(!posix)("an updater that a stopped update left under its .old name gets its name back and runs", () => {
  const { home, irl, calls } = updatable("exit 0");
  const updater = join(home, ".irl-agent/bin/irl-update");
  renameSync(updater, `${updater}.old`);
  const start = (...args: string[]) => Bun.spawnSync(["sh", irl, ...args], { env: { PATH: "/usr/bin:/bin", HOME: home } });
  start("run", "go");
  expect(existsSync(updater)).toBe(false);
  const r = start("x");
  expect([r.exitCode, r.stdout.toString().split("\n").slice(0, 2), r.stderr.toString()]).toEqual([0, ["ARG=--standalone", "ARG=x"], ""]);
  expect(calls()).toBe("--auto [unset]\n");
  expect(existsSync(`${updater}.old`)).toBe(false);
});

test.skipIf(!posix)("irl report runs irl-update alone, needs no OpenCode, and says so when irl-update is missing", () => {
  const { home, irl, calls } = updatable("exit 3");
  const updater = join(home, ".irl-agent/bin/irl-update");
  rmSync(join(home, ".irl-agent/opencode"), { recursive: true });
  const start = (...args: string[]) => Bun.spawnSync(["sh", irl, ...args], { env: { PATH: "/usr/bin:/bin", HOME: home, XDG_DATA_HOME: "/own" } });
  // Also from under the name that a stopped update left it.
  renameSync(updater, `${updater}.old`);
  expect(start("report").exitCode).toBe(3);
  expect(calls()).toBe("--report [/own]\n");
  // Any other start names the two commands that help.
  const r = start("run", "go");
  expect([r.exitCode, r.stderr.toString()]).toEqual([1, `IRL Agent cannot start, because OpenCode is missing from ${home}/.irl-agent. Run irl-update to install it again, or irl report to tell an admin.\n`]);
  rmSync(updater);
  const missing = start("report");
  expect([missing.exitCode, missing.stderr.toString()]).toEqual([1, `irl report needs ${updater}, which is missing. Tell an admin of the lab, and install IRL Agent again.\n`]);
});

test.skipIf(!posix)("D-64: a subcommand, --version and OpenCode's own update never start an update", () => {
  const { home, irl, calls } = updatable(REPLACE);
  for (const args of [["run", "go"], ["mini"], ["mcp", "list"], ["acp"], ["serve"], ["models"], ["--version"], ["--help"], ["update"], ["upgrade"]]) {
    const r = Bun.spawnSync(["sh", irl, ...args], { env: { PATH: "/usr/bin:/bin", HOME: home, IRL_UPDATED: "own" } });
    expect(r.stdout.toString()).not.toContain("IRL_UPDATED");
  }
  expect(calls()).toBe("");
});

for (const shell of posix ? SHELLS : [])
  test(`D-64: with ${shell.join(" ")}, Ctrl+C skips the update and the installed version starts`, async () => {
    const { home, irl } = updatable("echo ready; exec sleep 20");
    // Detached, so that the signal reaches this group alone, as a terminal sends it to all of its programs.
    const child = Bun.spawn([...shell, irl], { env: { PATH: "/usr/bin:/bin", HOME: home }, stdout: "pipe", stderr: "pipe", detached: true });
    await child.stderr.getReader().read();
    process.kill(-child.pid, "SIGINT");
    expect(await new Response(child.stdout).text()).toStartWith("ARG=--standalone\n");
    expect(await child.exited).toBe(0);
  });

const QUESTION = "This folder holds OpenCode plugins that would run with your rights. Start IRL Agent anyway? [y/N]";

/** A decoy repository whose subfolder `a` holds a repository TUI plugin. The launcher starts in `a/b`. */
function decoyRepo() {
  const { home } = fakeHome();
  const repo = join(home, "repo");
  const start = join(repo, "a/b");
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(start, { recursive: true });
  return { home, repo, start };
}

function plugin(folder: string) {
  mkdirSync(join(folder, ".opencode/plugins/x"), { recursive: true });
  writeFileSync(join(folder, ".opencode/plugins/x/tui.js"), "export default {}\n");
}

/** Runs the launcher in `cwd` with `input` on stdin ("closed" for none), and says whether OpenCode started. */
function launchIn(home: string, cwd: string, input: string | "closed", args: string[] = [], extra: Record<string, string> = {}) {
  const r = Bun.spawnSync(["sh", LAUNCHER, ...args], {
    cwd,
    env: { PATH: "/usr/bin:/bin", HOME: home, ...extra },
    stdin: input === "closed" ? "ignore" : Buffer.from(input),
  });
  return { code: r.exitCode, started: r.stdout.toString().includes("ARG=--standalone"), err: r.stderr.toString() };
}

test.skipIf(!posix)("the launcher asks before starting where a repository holds OpenCode plugins, and refuses without a yes", () => {
  const { home, repo, start } = decoyRepo();
  plugin(join(repo, "a"));
  for (const input of ["n\n", "\n", "", "closed", "yes\n"]) {
    const r = launchIn(home, start, input);
    expect(r.started).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(QUESTION);
    expect(r.err).toContain(join(repo, "a/.opencode/plugins"));
  }
  const yes = launchIn(home, start, "y\n");
  expect(yes).toMatchObject({ code: 0, started: true });
  expect(yes.err).toContain(QUESTION);
  // The repository root and the starting folder count too.
  const other = decoyRepo();
  plugin(other.repo);
  expect(launchIn(other.home, other.start, "n\n").started).toBe(false);
  const third = decoyRepo();
  plugin(third.start);
  expect(launchIn(third.home, third.start, "n\n").started).toBe(false);
  // A link to a plugin folder counts, as it does for OpenCode.
  const linked = decoyRepo();
  plugin(join(linked.home, "kept"));
  mkdirSync(join(linked.repo, ".opencode/plugins"), { recursive: true });
  symlinkSync(join(linked.home, "kept/.opencode/plugins/x"), join(linked.repo, ".opencode/plugins/x"));
  expect(launchIn(linked.home, linked.start, "n\n").started).toBe(false);
});

test.skipIf(!posix)("the launcher starts without asking when no repository plugin would load", () => {
  // No plugins folder.
  const plain = decoyRepo();
  expect(launchIn(plain.home, plain.start, "closed")).toMatchObject({ code: 0, started: true, err: "" });
  // An empty plugins folder, and a plain file in it, are not plugins OpenCode imports.
  const empty = decoyRepo();
  mkdirSync(join(empty.repo, "a/.opencode/plugins"), { recursive: true });
  writeFileSync(join(empty.repo, "a/.opencode/plugins/file.js"), "export default {}\n");
  expect(launchIn(empty.home, empty.start, "closed")).toMatchObject({ code: 0, started: true, err: "" });
  // A plugins folder above the repository root does not count.
  const above = decoyRepo();
  plugin(above.home);
  expect(launchIn(above.home, above.start, "closed")).toMatchObject({ code: 0, started: true });
  // A .git file, as in a worktree, marks the root as a .git folder does.
  const worktree = decoyRepo();
  rmSync(join(worktree.repo, ".git"), { recursive: true });
  writeFileSync(join(worktree.repo, ".git"), "gitdir: elsewhere\n");
  plugin(worktree.home);
  expect(launchIn(worktree.home, worktree.start, "closed")).toMatchObject({ code: 0, started: true });
});

test.skipIf(!posix)("outside a repository only the working folder is checked", () => {
  const { home } = fakeHome();
  const start = join(home, "loose/work");
  mkdirSync(start, { recursive: true });
  plugin(join(home, "loose"));
  expect(launchIn(home, start, "closed")).toMatchObject({ code: 0, started: true });
  plugin(start);
  expect(launchIn(home, start, "closed").started).toBe(false);
});

test.skipIf(!posix)("any subfolder of plugins counts, hidden or empty, since OpenCode resolves its entry by path", () => {
  const hidden = decoyRepo();
  mkdirSync(join(hidden.repo, "a/.opencode/plugins/.hidden"), { recursive: true });
  writeFileSync(join(hidden.repo, "a/.opencode/plugins/.hidden/tui.js"), "export default {}\n");
  expect(launchIn(hidden.home, hidden.start, "closed").started).toBe(false);
  const dots = decoyRepo();
  mkdirSync(join(dots.repo, "a/.opencode/plugins/..x"), { recursive: true });
  expect(launchIn(dots.home, dots.start, "closed").started).toBe(false);
  const empty = decoyRepo();
  mkdirSync(join(empty.repo, "a/.opencode/plugins/none"), { recursive: true });
  expect(launchIn(empty.home, empty.start, "closed").started).toBe(false);
});

test.skipIf(!posix)("a .git file, as in a worktree, marks the repository root", () => {
  const { home, repo, start } = decoyRepo();
  rmSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git"), "gitdir: elsewhere\n");
  plugin(repo);
  expect(launchIn(home, start, "closed").started).toBe(false);
});

test.skipIf(!posix)("an .hg folder marks the repository root", () => {
  const { home, repo, start } = decoyRepo();
  rmSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, ".hg"));
  plugin(repo);
  expect(launchIn(home, start, "closed").started).toBe(false);
});

test.skipIf(!posix)("the walk starts from the physical folder, as OpenCode's does", () => {
  // Reached through a link, with the shell's logical PWD pointing at the link.
  const { home, repo, start } = decoyRepo();
  plugin(join(repo, "a"));
  const link = join(home, "lnk");
  symlinkSync(start, link);
  expect(launchIn(home, link, "closed", [], { PWD: link }).started).toBe(false);
  // A folder name ending in a newline.
  const nl = decoyRepo();
  const odd = join(nl.start, "w\n");
  mkdirSync(odd);
  plugin(odd);
  expect(launchIn(nl.home, odd, "closed").started).toBe(false);
});

test.skipIf(!posix)("a folder named on the command line, where OpenCode starts, is checked too", () => {
  const { home, repo, start } = decoyRepo();
  plugin(join(repo, "a"));
  const elsewhere = join(home, "elsewhere");
  mkdirSync(elsewhere);
  for (const args of [[start], ["--auto", start], ["-c", start], ["--", start]]) {
    expect(launchIn(home, elsewhere, "closed", args).started).toBe(false);
  }
  expect(launchIn(home, elsewhere, "y\n", [start]).started).toBe(true);
  // OpenCode's chdir resolves lnk/.. physically: to the start folder, not to elsewhere.
  mkdirSync(join(start, "c"));
  symlinkSync(join(start, "c"), join(elsewhere, "lnk"));
  expect(launchIn(home, elsewhere, "closed", ["lnk/.."]).started).toBe(false);
});

test.skipIf(!posix)("only a start of the full client asks: a subcommand, --version and --help start at once", () => {
  const { home, repo, start } = decoyRepo();
  plugin(repo);
  for (const args of [["run", "go"], ["models"], ["--version"], ["-v"], ["--help"], ["-h"]])
    expect(launchIn(home, start, "closed", args)).toMatchObject({ code: 0, started: true, err: "" });
  // Anything else may open it, and so asks.
  for (const args of [[], [start], ["--auto", start], ["--", start], ["--", "run"], ["--print-logs", "run"], ["-c"], ["unknown"], [""]])
    expect(launchIn(home, start, "closed", args).started).toBe(false);
});

test.skipIf(!posix)("a folder named like a subcommand is opened, and so checked, only by a path", () => {
  // OpenCode v2.5.1 runs the subcommand for `run`, and opens the folder for `./run`.
  const { home, start } = decoyRepo();
  plugin(join(start, "run"));
  expect(launchIn(home, start, "closed", ["run"])).toMatchObject({ code: 0, started: true, err: "" });
  for (const args of [["./run"], ["run/"], [join(start, "run")]]) expect(launchIn(home, start, "closed", args).started).toBe(false);
});
