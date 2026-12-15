/**
 * The development setup for macOS and Linux (PA-95): `bun client/src/setup.ts --service <url> [--home <dir>]`.
 * It installs the pinned OpenCode, the plugin, the configuration and the launcher in IRL_HOME.
 */
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseServiceUrl } from "../../plugin/src/core/service-url";
import { renderConfig } from "./render-config";

export interface Pin {
  irl_version: string;
  opencode: { version: string; assets: Record<string, { file: string; sha256: string }> };
}

export interface SetupDeps {
  serviceUrl: string;
  /** IRL_HOME. */
  home: string;
  pin: Pin;
  /** The plugin's source folder in this repository. */
  pluginDir: string;
  fetch: (req: Request) => Promise<Response>;
  prompt: (question: string) => Promise<string>;
  /** Runs a command and resolves to its exit code. */
  run: (cmd: string[], cwd?: string) => Promise<number>;
  which: (name: string) => string | null;
  print: (line: string) => void;
  platform?: NodeJS.Platform;
  arch?: string;
}

export const CLAUDE_QUESTION = "Claude Code is not installed. Install it now with Anthropic's official installer? [y/N]";
/** D-57: Anthropic's own installer. The client never includes `claude`. With pipefail, a failed download fails. */
export const CLAUDE_INSTALL = ["bash", "-o", "pipefail", "-c", "curl -fsSL https://claude.ai/install.sh | bash"];

const CLIENT_DIR = join(import.meta.dir, "..");
const DEFAULT_HOME_LINE = 'IRL_DEFAULT_HOME="$HOME/.irl-agent"';
/** What IRL_HOME may hold: the client's own folders, and the file macOS Finder leaves. Setup replaces some of them. */
const HOME_ENTRIES = new Set(["bin", "cache", "config", "data", "opencode", "plugin", "state", ".DS_Store"]);

async function mustRun(deps: SetupDeps, cmd: string[], cwd?: string): Promise<void> {
  const code = await deps.run(cmd, cwd);
  if (code !== 0) throw new Error(`${cmd[0]} failed with exit code ${code}.`);
}

export async function runSetup(deps: SetupDeps): Promise<void> {
  const platform = deps.platform ?? process.platform;
  const arch = deps.arch ?? process.arch;
  if (platform === "win32") throw new Error("The Windows launcher and its setup come in Phase 5. This setup supports macOS and Linux.");
  const serviceUrl = parseServiceUrl(deps.serviceUrl);
  const home = resolve(deps.home);
  const { version, assets } = deps.pin.opencode;
  const asset = assets[`${platform}-${arch}`];
  if (!asset) throw new Error(`OpenCode v${version} has no pinned archive for ${platform}-${arch}.`);
  // Setup deletes and replaces folders in IRL_HOME, so it never works in a folder that holds anything else.
  if (existsSync(home) && readdirSync(home).some((entry) => !HOME_ENTRIES.has(entry)))
    throw new Error(`${home} is not an IRL Agent folder: it holds other files. Choose an empty or new folder with --home.`);

  // The archive is checked in memory, so nothing is written when it does not match.
  const res = await deps.fetch(new Request(`https://github.com/anomalyco/opencode/releases/download/v${version}/${asset.file}`));
  if (!res.ok) throw new Error(`The OpenCode archive could not be downloaded (HTTP ${res.status}).`);
  const archive = new Uint8Array(await res.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== asset.sha256)
    throw new Error("The downloaded OpenCode archive does not match the checksum in pin.json. Nothing was installed.");

  const bin = join(home, "opencode", version);
  const archivePath = join(home, "opencode", asset.file);
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(archivePath, archive);
  await mustRun(deps, asset.file.endsWith(".zip") ? ["unzip", "-o", "-q", archivePath, "-d", bin] : ["tar", "-xzf", archivePath, "-C", bin]);
  rmSync(archivePath);
  if (!existsSync(join(bin, "opencode"))) throw new Error("The OpenCode archive did not hold the opencode binary.");
  chmodSync(join(bin, "opencode"), 0o755);

  // PA-87: the layout the client tests loaded. Without a package.json OpenCode loads the parts by their file names.
  await mustRun(deps, ["bun", "run", "build"], deps.pluginDir);
  const plugin = join(home, "plugin");
  rmSync(plugin, { recursive: true, force: true });
  mkdirSync(plugin, { recursive: true });
  copyFileSync(join(deps.pluginDir, "dist/server.js"), join(plugin, "server.js"));
  writeFileSync(join(plugin, "tui.tsx"), 'export { default } from "./src/tui/index.tsx";\n');
  writeFileSync(join(plugin, "rpc.ts"), 'export * from "./src/rpc.ts";\n');
  cpSync(join(deps.pluginDir, "src"), join(plugin, "src"), { recursive: true });

  const config = join(home, "config");
  mkdirSync(config, { recursive: true });
  const template = readFileSync(join(CLIENT_DIR, "config/opencode.jsonc.template"), "utf8");
  writeFileSync(join(config, "opencode.jsonc"), renderConfig(template, { serviceUrl, pluginDir: plugin, irlVersion: deps.pin.irl_version }));
  // OpenCode saves the person's TUI choices in cli.json, so an update keeps it (PA-69).
  if (!existsSync(join(config, "cli.json"))) copyFileSync(join(CLIENT_DIR, "config/cli.json"), join(config, "cli.json"));

  // The installed launcher defaults to the folder it was installed in, so --home needs no variable afterwards.
  // LF endings whatever the checkout did, so the shell reads the script.
  const launcher = readFileSync(join(CLIENT_DIR, "launcher/irl"), "utf8").replaceAll("\r\n", "\n");
  if (!launcher.includes(DEFAULT_HOME_LINE)) throw new Error("The launcher has no default home line.");
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(join(home, "bin/irl"), launcher.replace(DEFAULT_HOME_LINE, () => `IRL_DEFAULT_HOME='${home.replaceAll("'", "'\\''")}'`));
  chmodSync(join(home, "bin/irl"), 0o755);

  if (!deps.which("claude") && (await deps.prompt(CLAUDE_QUESTION)).trim().toLowerCase() === "y") {
    if ((await deps.run(CLAUDE_INSTALL)) !== 0) deps.print("The Claude Code installer did not finish. IRL Agent is installed without it.");
  }
  deps.print(`Add ${join(home, "bin")} to your PATH, then run irl.`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { service: { type: "string" }, home: { type: "string" } } });
  if (!values.service) throw new Error("Usage: bun client/src/setup.ts --service <url> [--home <dir>]");
  await runSetup({
    serviceUrl: values.service,
    home: values.home ?? join(homedir(), ".irl-agent"),
    pin: JSON.parse(readFileSync(join(CLIENT_DIR, "pin.json"), "utf8")) as Pin,
    pluginDir: join(CLIENT_DIR, "../plugin"),
    fetch: (req) => fetch(req),
    prompt: async (question) => prompt(question) ?? "",
    run: (cmd, cwd) => Bun.spawn(cmd, { cwd, stdio: ["inherit", "inherit", "inherit"] }).exited,
    which: (name) => Bun.which(name),
    print: (line) => console.log(line),
  });
}

if (import.meta.main) {
  await main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
