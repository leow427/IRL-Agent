/** The layout of IRL_HOME: what an installation holds, and how it is switched from one version to another. */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { retryHeldSync } from "../../shared/src/held-files";
import { renderConfig } from "./render-config";
import type { PathLine } from "./shell-path";

/** A version in IRL_HOME, and the OpenCode version it runs. */
export interface Installed {
  version: string;
  opencode: string;
}

/** install.json. Only an install from a release writes it. */
export interface InstallRecord extends Installed {
  service_url: string;
  platform: string;
  /** Whether the person chose the VS Code extension, or null until the first install's questions are answered. */
  vscode: boolean | null;
  /** The version before this one, kept for `irl-update --previous`. After that command, the newer one it left. */
  previous: Installed | null;
  /** What the installer added to a shell's start-up file, or false when it added nothing. Absent until it is decided. */
  path?: PathLine | false;
}

/** Files by their path in a release, such as client/plugin/server.js. */
export type Files = Map<string, Uint8Array>;

const DEFAULT_HOME_LINE = 'IRL_DEFAULT_HOME="$HOME/.irl-agent"';
const OPENCODE_VERSION = "{{OPENCODE_VERSION}}";
/** What IRL_HOME may hold: the client's own folders, and the file macOS Finder leaves. Setup replaces some of them. */
const HOME_ENTRIES = new Set(["bin", "cache", "config", "data", "install.json", "install.json.new", "opencode", "plugin", "state", "trust", "vscode", ".DS_Store"]);

export const launcherName = (platform: NodeJS.Platform) => (platform === "win32" ? "irl.cmd" : "irl");
export const opencodeName = (platform: NodeJS.Platform) => (platform === "win32" ? "opencode.exe" : "opencode");
export const updaterName = (platform: NodeJS.Platform) => (platform === "win32" ? "irl-update.exe" : "irl-update");
/** The platform's name in pin.json and in a release. */
export const platformName = (platform: NodeJS.Platform, arch: string) => `${platform === "win32" ? "windows" : platform}-${arch}`;
export const trustFile = (home: string) => join(home, "trust/allowed_signers");

/** Setup deletes and replaces folders in IRL_HOME, so it never works in a folder that holds anything else. */
export function checkHome(home: string): void {
  if (existsSync(home) && readdirSync(home).some((entry) => !HOME_ENTRIES.has(entry)))
    throw new Error(`${home} is not an IRL Agent folder: it holds other files. Choose an empty or new folder with --home.`);
}

/** A rename that waits for a virus scanner, which holds new files open for a moment on Windows. */
export function rename(from: string, to: string): void {
  retryHeldSync(() => renameSync(from, to));
}

/** The first half of writeWhole, for files that belong together: each is written before the first is renamed. */
export function writeNew(path: string, data: string | Uint8Array, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, data);
  chmodSync(`${path}.new`, mode);
}

/** Writes the whole file under another name first, so that an interruption leaves the old one. */
export function writeWhole(path: string, data: string | Uint8Array): void {
  writeNew(path, data);
  rename(`${path}.new`, path);
}

/** Puts a finished folder or program in the place of another one. Windows can rename a running program, not overwrite it. */
export function replace(from: string, to: string): void {
  const old = `${to}.old`;
  removeIfFree(old);
  const replaces = existsSync(to);
  if (replaces) rename(to, old);
  try {
    rename(from, to);
  } catch (e) {
    if (replaces) rename(old, to);
    throw e;
  }
  removeIfFree(old);
}

/** Windows does not delete a program that is running. What stays is removed by the next install. */
export function removeIfFree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {}
}

/** install.json, or null when the setup script made this installation or there is none. */
export function readRecord(home: string): InstallRecord | null {
  const path = join(home, "install.json");
  if (!existsSync(path)) return null;
  const installed = (v: Partial<Installed> | null | undefined) => [v?.version, v?.opencode].every((s) => typeof s === "string" && /^\d+\.\d+\.\d+$/.test(s));
  let r: InstallRecord | null = null;
  try {
    r = JSON.parse(readFileSync(path, "utf8")) as InstallRecord;
  } catch {}
  // The versions name folders, so nothing else may stand in their place.
  if (!installed(r) || typeof r?.service_url !== "string" || !(r.previous === null || installed(r.previous))) throw new Error(`${path} cannot be read. Install IRL Agent again.`);
  return r;
}

/**
 * The newest version that was ever installed. `--previous` does not lower it, so a server cannot offer an older signed
 * release then, whose keys may include one that was replaced since (PA-318).
 */
export function newest(r: InstallRecord): string {
  return r.previous && Bun.semver.order(r.previous.version, r.version) > 0 ? r.previous.version : r.version;
}

export function writeRecord(home: string, record: InstallRecord): void {
  writeWhole(join(home, "install.json"), `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * Writes one version's plugin folder. It also keeps that version's configuration template and launcher, from which
 * `activate` makes the installed ones, so going back to it needs no network.
 */
export function writeVersion(home: string, version: string, files: Files, platform: NodeJS.Platform): void {
  const folder = join(home, "plugin/.new");
  rmSync(folder, { recursive: true, force: true });
  const write = (path: string, data: Uint8Array) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), data);
  };
  for (const [path, data] of files) if (path.startsWith("client/plugin/")) write(path.slice("client/plugin/".length), data);
  write("installed/opencode.jsonc.template", file(files, "client/config/opencode.jsonc.template"));
  write(`installed/${launcherName(platform)}`, file(files, `client/launcher/${launcherName(platform)}`));
  replace(folder, join(home, "plugin", version));
}

export function file(files: Files, path: string): Uint8Array {
  const data = files.get(path);
  if (!data) throw new Error(`The release does not hold ${path}.`);
  return data;
}

/** Points the configuration and the launcher at a version that IRL_HOME holds. */
export function activate(home: string, v: Installed & { service_url: string }, platform: NodeJS.Platform): void {
  const pluginDir = join(home, "plugin", v.version);
  const kept = (name: string) => readFileSync(join(pluginDir, "installed", name), "utf8");
  const config = renderConfig(kept("opencode.jsonc.template"), { serviceUrl: new URL(v.service_url), pluginDir, irlVersion: v.version });
  const launcher = renderLauncher(kept(launcherName(platform)), home, v.opencode, platform);
  const [configPath, launcherPath] = [join(home, "config/opencode.jsonc"), join(home, "bin", launcherName(platform))];
  // The two belong together, so both are written in full before the first takes its place.
  writeNew(configPath, config);
  writeNew(launcherPath, launcher, 0o755);
  rename(`${configPath}.new`, configPath);
  rename(`${launcherPath}.new`, launcherPath);
}

/** The installed launcher defaults to the folder it was installed in, so --home needs no variable afterwards. */
function renderLauncher(text: string, home: string, opencode: string, platform: NodeJS.Platform): string {
  if (!text.includes(OPENCODE_VERSION)) throw new Error("The launcher does not name the OpenCode version.");
  // Each shell needs its own line endings, whatever the checkout did.
  const launcher = text.replaceAll("\r\n", "\n").replaceAll(OPENCODE_VERSION, opencode);
  // irl.cmd finds its folder by itself: cmd reads the file in the console's code page, which may not hold the path.
  if (platform === "win32") return launcher.replaceAll("\n", "\r\n");
  if (!launcher.includes(DEFAULT_HOME_LINE)) throw new Error("The launcher has no default home line.");
  return launcher.replace(DEFAULT_HOME_LINE, () => `IRL_DEFAULT_HOME='${home.replaceAll("'", "'\\''")}'`);
}

/** Whether IRL_HOME still holds everything this version needs. */
export function holds(home: string, v: Installed, platform: NodeJS.Platform): boolean {
  return existsSync(join(home, "plugin", v.version, "installed", launcherName(platform))) && existsSync(join(home, "opencode", v.opencode, opencodeName(platform)));
}

/** Removes every version but these, and the plugin files of the setups of Phases 3 and 4, which had no version folder. */
export function removeOthers(home: string, keep: Installed[]): void {
  const clean = (folder: string, names: string[]) => {
    for (const entry of readdirSync(join(home, folder))) if (!names.includes(entry)) removeIfFree(join(home, folder, entry));
  };
  clean("plugin", keep.map((v) => v.version));
  clean("opencode", keep.map((v) => v.opencode));
}
