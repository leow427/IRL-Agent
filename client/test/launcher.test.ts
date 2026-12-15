import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The Windows launcher is Phase 5's (PA-95).
const posix = process.platform !== "win32";
const LAUNCHER = join(import.meta.dir, "../launcher/irl");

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

test.skipIf(!posix)("arguments are passed through unchanged, including ones with spaces", () => {
  const { home } = fakeHome();
  const args = ["run", "two words", "", "a'quote\"mix", "--flag=$HOME"];
  expect(launch({ HOME: home }, args).args).toEqual(["--standalone", ...args]);
});
