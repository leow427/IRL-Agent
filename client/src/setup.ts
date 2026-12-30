/**
 * The installer's common part, and the development setup (PA-95): `bun client/src/setup.ts --service <url> [--home <dir>]
 * [--vscode]`. It installs the pinned OpenCode, the plugin, the configuration and the launcher in IRL_HOME, and offers the
 * VS Code extension copy (PA-99). The client files come from this repository, or from a signed release (install.ts).
 */
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { deflateRawSync } from "node:zlib";
import { removeIfFree, writeWhole } from "../../shared/src/files";
import { parseAllowedSigners } from "../../shared/src/release/verify";
import { parseServiceUrl } from "../../shared/src/service-url";
import {
  activate,
  checkHome,
  file,
  type Files,
  holds,
  type InstallRecord,
  newest,
  opencodeName,
  platformName,
  readRecord,
  removeOthers,
  replace,
  trustFile,
  updaterName,
  writeRecord,
  writeVersion,
} from "./home";
import { locked } from "./lock";
import { append, hasLine, pathLine, planLine } from "./shell-path";

export interface Pin {
  irl_version: string;
  opencode: { version: string; assets: Record<string, { file: string; sha256: string }> };
}

/** What an install needs from the computer it runs on. */
export interface Host {
  fetch: (req: Request) => Promise<Response>;
  prompt: (question: string) => Promise<string>;
  /** Runs a command on the terminal, with `env` added to the variables, and resolves to its exit code. */
  run: (cmd: string[], cwd?: string, env?: Record<string, string>) => Promise<number>;
  which: (name: string) => string | null;
  print: (line: string) => void;
  /** Whether a person reads the output and can answer. */
  terminal?: boolean;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  arch?: string;
}

export interface SetupDeps extends Host {
  serviceUrl: string;
  /** IRL_HOME. */
  home: string;
  pin: Pin;
  /** The plugin's source folder in this repository. */
  pluginDir: string;
  /** Set by --vscode: the extension's source folder. */
  vscodeDir?: string;
  /** Set for an install from a release, in place of the source folders. */
  release?: {
    /** The client files, each checked against the signed manifest. */
    files: Files;
    /** The installer's own program, which becomes irl-update. */
    installer: string;
    /** Set when the person took the VS Code extension out again. */
    vscodeRemoved?: boolean;
  };
  /** Asked once everything is downloaded and before the first write. False leaves everything as it is. */
  mayWrite?: () => Promise<boolean>;
}

export const CLAUDE_QUESTION = "Claude Code is not installed. Install it now with Anthropic's official installer? [y/N]";
export const PATH_QUESTION = "Add this line? [y/N]";
export const VSCODE_QUESTION = "Install the IRL Agent extension into VS Code? [y/N]";

/** A program of Windows by its full path, so that none in the current folder is taken for it. */
const system32 = (path: string) => `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\${path}`;
const POWERSHELL = [system32("WindowsPowerShell\\v1.0\\powershell.exe"), "-NoProfile", "-Command"];
/** D-57: Anthropic's own installer. The client never includes `claude`. With pipefail, a failed download fails. */
export const CLAUDE_INSTALL = ["bash", "-o", "pipefail", "-c", "curl -fsSL https://claude.ai/install.sh | bash"];
/** PA-320. */
export const CLAUDE_INSTALL_WINDOWS = [...POWERSHELL, "irm https://claude.ai/install.ps1 | iex"];
/**
 * Adds IRL_BIN to the person's PATH once. The entry keeps its kind and its %NAME% parts unexpanded. Setting a variable
 * through .NET, here one that does not exist, tells the other programs that the environment changed.
 */
export const ADD_TO_PATH = [
  "$ErrorActionPreference = 'Stop'",
  "$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')",
  "$path = [string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')",
  "$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { 'ExpandString' }",
  "if (@($path.Split(';') | ForEach-Object { $_.TrimEnd('\\') }) -notcontains $env:IRL_BIN) { $key.SetValue('Path', (@(@($path.TrimEnd(';'), $env:IRL_BIN) | Where-Object { $_ }) -join ';'), $kind); [Environment]::SetEnvironmentVariable('IRL_PATH_CHANGED', $null, 'User') }",
].join("; ");

const CLIENT_DIR = join(import.meta.dir, "..");

async function mustRun(deps: Pick<Host, "run">, cmd: string[], cwd?: string): Promise<void> {
  const code = await deps.run(cmd, cwd);
  if (code !== 0) throw new Error(`${cmd[0]} failed with exit code ${code}.`);
}

/** A record that cannot be read is as good as none: this install writes a new one. */
export function oldRecord(home: string): InstallRecord | null {
  try {
    return readRecord(home);
  } catch {
    return null;
  }
}

/** False when `mayWrite` stopped it. */
export async function runSetup(deps: SetupDeps): Promise<boolean> {
  const home = resolve(deps.home);
  // The setup script replaces an installation whose irl-update may be at work. install.ts holds the lock already.
  if (!deps.release && existsSync(trustFile(home))) return locked(deps, home, "person", () => setUp(deps));
  return setUp(deps);
}

async function setUp(deps: SetupDeps): Promise<boolean> {
  const platform = deps.platform ?? process.platform;
  const target = platformName(platform, deps.arch ?? process.arch);
  const serviceUrl = parseServiceUrl(deps.serviceUrl);
  const home = resolve(deps.home);
  const { release } = deps;
  const { version: opencode, assets } = deps.pin.opencode;
  const version = deps.pin.irl_version;
  const asset = assets[target];
  if (!asset) throw new Error(`OpenCode v${opencode} has no pinned archive for ${target}.`);
  checkHome(home);
  const old = oldRecord(home);

  // A version that install.json names was installed whole, so an update does not download it again.
  const installed = release && [old, old?.previous].some((v) => v?.opencode === opencode) && existsSync(join(home, "opencode", opencode, opencodeName(platform)));
  // Everything is read and checked in memory, so nothing is written when something does not match.
  const archive = installed ? null : await downloadOpencode(deps, opencode, asset);
  const files = release?.files ?? (await repositoryFiles(deps));
  if (deps.mayWrite && !(await deps.mayWrite())) return false;
  if (archive) await unpackOpencode(deps, home, opencode, asset.file, archive, platform);
  writeVersion(home, version, files, platform);

  const config = join(home, "config");
  // The person's own settings, MCP servers and plugins. `irl mcp add` and `irl plugin add` write to this file.
  if (!existsSync(join(config, "opencode.json"))) writeWhole(join(config, "opencode.json"), "{}\n");
  // OpenCode saves the person's TUI choices in cli.json, so an update keeps it (PA-69).
  if (!existsSync(join(config, "cli.json"))) writeWhole(join(config, "cli.json"), file(files, "client/config/cli.json"));
  // Beside the person's own plugins. It works with every version, so it is not part of the switch below.
  for (const name of START_FILES) writeWhole(join(config, "plugins/irl-start", name), file(files, `client/config/irl-start/${name}`));

  // Up to here the earlier version is untouched. What follows switches to the new one.
  const now = { version, opencode, service_url: serviceUrl.origin };
  let record: InstallRecord | null = null;
  if (release) {
    const last = old && old.version !== version ? { version: old.version, opencode: old.opencode } : (old?.previous ?? null);
    // A newer one stays recorded without its files too, because `newest` reads it.
    const keep = last && (Bun.semver.order(last.version, version) > 0 || holds(home, last, platform));
    const vscode = release.vscodeRemoved ? false : (old?.vscode ?? null);
    // A stop before the end leaves this for irl-update to finish.
    const open = vscode ? "extension" : old?.open;
    record = { ...now, platform: target, vscode, previous: keep ? last : null, ...(old?.path === undefined ? {} : { path: old.path }), ...(open && { open }) };
    // Section 9.4: the keys are taken over only from a release newer than every installed one.
    if (!old || !existsSync(trustFile(home)) || Bun.semver.order(version, newest(old)) > 0)
      writeWhole(trustFile(home), `${parseAllowedSigners(new TextDecoder().decode(file(files, "trust/allowed_signers"))).join("\n")}\n`);
    const updater = join(home, "bin", updaterName(platform));
    // The large copy comes before the switch, so that a full disk leaves the earlier version whole.
    copyUpdater(release.installer, updater);
    if (!old) {
      // The first installation gets its launcher last. After a stop there is then no `irl` that could never update.
      replace(`${updater}.new`, updater);
      writeRecord(home, record);
    }
    activate(home, now, platform);
    // The program that runs may be the one that is replaced.
    if (old) replace(`${updater}.new`, updater);
    // Written after everything that belongs to the version, so that a stop before this has the update made again.
    writeRecord(home, record);
    removeOthers(home, [record, ...(record.previous ? [record.previous] : [])]);
  } else {
    activate(home, now, platform);
    // irl-update leaves an installation from the repository alone.
    rmSync(join(home, "install.json"), { force: true });
    removeOthers(home, [now, ...(old ? [old] : [])]);
  }

  // An update asks nothing, unless the first install stopped before its questions were answered.
  // Without a terminal nobody could answer them, so they come at the next run that has one.
  const asks = !release || typeof old?.vscode !== "boolean" || (old.open === "question" && deps.terminal === true);
  const bin = join(home, "bin");
  let onPath = false;
  if (asks && platform === "win32") onPath = (await deps.run([...POWERSHELL, ADD_TO_PATH], undefined, { IRL_BIN: bin })) === 0;
  else if (asks && record) onPath = await offerPath(deps, home, bin, record);
  if (asks && !deps.which("claude") && (await yes(deps, CLAUDE_QUESTION))) {
    if ((await deps.run(platform === "win32" ? CLAUDE_INSTALL_WINDOWS : CLAUDE_INSTALL)) !== 0) deps.print("The Claude Code installer did not finish. IRL Agent is installed without it.");
  }
  const vscode = release ? release.files : deps.vscodeDir && (await repositoryVscode(deps, deps.vscodeDir));
  if (vscode) {
    const answer = asks ? (await deps.prompt(VSCODE_QUESTION)).trim().toLowerCase() : null;
    const wanted = asks ? answer === "y" : record?.vscode;
    const missing = wanted === true && !(await installVscode(deps, vscode, home));
    // Recorded last, so that a stop before this has the next run ask or install it again.
    if (record && (asks || record.open === "extension")) {
      const { open: _, ...done } = record;
      const left = missing ? "extension" : answer === "" && !deps.terminal ? "question" : undefined;
      writeRecord(home, { ...done, vscode: wanted === true, ...(left && { open: left }) });
    }
  }
  if (!asks) deps.print(`IRL Agent ${version} is installed.`);
  else deps.print(onPath ? "Open a new terminal, then run irl." : `Add ${bin} to your PATH, then run irl.`);
  return true;
}

/**
 * PA-446: offers once to add IRL_HOME/bin to the PATH in the start-up file of the person's shell. True when a new
 * terminal finds `irl`. No failure here stops the install.
 */
async function offerPath(deps: Host, home: string, bin: string, record: InstallRecord): Promise<boolean> {
  const env = deps.env ?? {};
  if (env.PATH?.split(":").includes(bin)) return true;
  const target = pathLine(bin, env, deps.platform ?? process.platform);
  if (!target) return false;
  const { file, line } = target;
  try {
    const plan = planLine(file, line);
    if (hasLine(file, line)) return true;
    if (record.path) {
      // A yes whose line is missing, because the run that recorded it was stopped before it wrote the line.
      record.path = plan;
      writeRecord(home, record);
      append(plan);
      return true;
    }
    if (!deps.terminal || record.path !== undefined) return false;
    deps.print(`To run irl by its name, its folder must be on your PATH. The installer can add this line to ${file}${plan.created ? ", a new file" : ""}:`);
    deps.print(`  ${line}`);
    const wanted = await yes(deps, PATH_QUESTION);
    // Recorded before the change, so that irl-update --remove-path knows of it after a stop too.
    record.path = wanted && plan;
    writeRecord(home, record);
    if (wanted) append(plan);
    return wanted;
  } catch (e) {
    deps.print(`${file} was not changed: ${e instanceof Error ? e.message : String(e)}`);
    if (record.path) {
      record.path = false;
      try {
        writeRecord(home, record);
      } catch {}
    }
    return false;
  }
}

const yes = async (deps: Host, question: string) => (await deps.prompt(question)).trim().toLowerCase() === "y";

async function downloadOpencode(deps: Host, version: string, asset: { file: string; sha256: string }): Promise<Uint8Array> {
  const res = await deps.fetch(new Request(`https://github.com/anomalyco/opencode/releases/download/v${version}/${asset.file}`));
  if (!res.ok) throw new Error(`The OpenCode archive could not be downloaded (HTTP ${res.status}).`);
  const archive = new Uint8Array(await res.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== asset.sha256)
    throw new Error("The downloaded OpenCode archive does not match the checksum in pin.json. Nothing was installed.");
  return archive;
}

async function unpackOpencode(deps: Host, home: string, version: string, name: string, archive: Uint8Array, platform: NodeJS.Platform): Promise<void> {
  const folder = join(home, "opencode/.new");
  const archivePath = join(home, "opencode", name);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  try {
    writeFileSync(archivePath, archive);
    // Windows includes a tar that reads zip files. The relative name spares it a path that its code page may not hold.
    if (platform === "win32") await mustRun(deps, [system32("tar.exe"), "-xf", `../${name}`], folder);
    else await mustRun(deps, name.endsWith(".zip") ? ["unzip", "-o", "-q", archivePath, "-d", folder] : ["tar", "-xzf", archivePath, "-C", folder]);
    const program = join(folder, opencodeName(platform));
    if (!existsSync(program)) throw new Error("The OpenCode archive did not hold the opencode binary.");
    chmodSync(program, 0o755);
    replace(folder, join(home, "opencode", version));
  } finally {
    // Also after a failure, so that a full disk gets its space back.
    for (const left of [folder, archivePath]) removeIfFree(left);
  }
}

function copyUpdater(installer: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(installer, `${to}.new`);
  chmodSync(`${to}.new`, 0o755);
}

/** The plugin as the client loads it (PA-87). Without a package.json OpenCode loads the parts by their file names. */
export async function pluginFiles(deps: Pick<SetupDeps, "pluginDir" | "run">): Promise<Files> {
  // Not `bun run build`, which would look for bun in the node_modules/.bin of every folder above first.
  await mustRun(deps, ["bun", "scripts/build.ts"], deps.pluginDir);
  const text = (s: string) => new TextEncoder().encode(s);
  const files: Files = new Map([
    ["client/plugin/server.js", readFileSync(join(deps.pluginDir, "dist/server.js"))],
    ["client/plugin/tui.tsx", text('export { default } from "./src/tui/index.tsx";\n')],
    ["client/plugin/rpc.ts", text('export * from "./src/rpc.ts";\n')],
  ]);
  const src = join(deps.pluginDir, "src");
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile()) files.set(`client/plugin/src${path.slice(src.length).replaceAll("\\", "/")}`, readFileSync(path));
  }
  return files;
}

/** PA-498: the plugin that OpenCode loads before it shows its input. */
const START_FILES = ["tui.js", "server.js"];
/** The client files that a release holds as they are in this repository. */
export const PLAIN_FILES = ["client/config/opencode.jsonc.template", "client/config/cli.json", ...START_FILES.map((name) => `client/config/irl-start/${name}`), "client/launcher/irl", "client/launcher/irl.cmd"];

/** The client files of this repository, by their path in a release. */
async function repositoryFiles(deps: SetupDeps): Promise<Files> {
  const files = await pluginFiles(deps);
  for (const path of PLAIN_FILES) files.set(path, readFileSync(join(CLIENT_DIR, "..", path)));
  return files;
}

/** The files of the VS Code extension's VSIX. */
export const VSCODE_FILES = ["package.json", "LICENSE", "README.md", "dist/extension.js"];

export async function repositoryVscode(deps: Pick<Host, "run">, dir: string): Promise<Files> {
  await mustRun(deps, ["bun", "scripts/build.ts"], dir);
  return new Map(VSCODE_FILES.map((path) => [`client/vscode/${path}`, readFileSync(join(dir, path))]));
}

/** PA-99: packs the extension as a VSIX in IRL_HOME and installs it with VS Code's `code`. False when VS Code did not take it. */
async function installVscode(deps: Host, files: Files, home: string): Promise<boolean> {
  const { publisher, name, version } = JSON.parse(new TextDecoder().decode(file(files, "client/vscode/package.json"))) as Record<string, string>;
  // The VSIX's folder is deleted and replaced, so the file name must not reach outside it.
  const folder = join(home, "vscode");
  const vsix = join(folder, `${publisher}.${name}-${version}.vsix`);
  const id = /^[a-z0-9-]+$/;
  if (!id.test(publisher ?? "") || !id.test(name ?? "") || !/^\d+\.\d+\.\d+$/.test(version ?? "") || dirname(vsix) !== folder)
    throw new Error("client/vscode/package.json does not hold a valid VS Code extension id. Nothing was installed into VS Code.");
  const entries: Record<string, Uint8Array> = {};
  for (const path of VSCODE_FILES) entries[`extension/${path}`] = file(files, `client/vscode/${path}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(vsix, zip(entries));

  const manual = `In VS Code, run "Extensions: Install from VSIX..." and choose ${vsix}.`;
  const code = deps.which("code");
  if (code && (await deps.run([code, "--install-extension", vsix])) === 0) return true;
  deps.print(`${code ? "VS Code did not install the extension." : "The code command was not found."} ${manual}`);
  return false;
}

/** A zip of deflated entries with a fixed date, which is all a VSIX needs (PA-178). Bun has no zip writer. */
export function zip(entries: Record<string, Uint8Array>): Uint8Array {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [path, data] of Object.entries(entries)) {
    const name = new TextEncoder().encode(path);
    const packed = deflateRawSync(data);
    // Version 2.0, no flags, deflate, 1980-01-01 00:00, CRC-32, sizes, name length, no extra field.
    const fields = (h: DataView, at: number) => {
      h.setUint16(at, 20, true);
      h.setUint16(at + 4, 8, true);
      h.setUint16(at + 8, 0x21, true);
      h.setUint32(at + 10, Bun.hash.crc32(data), true);
      h.setUint32(at + 14, packed.length, true);
      h.setUint32(at + 18, data.length, true);
      h.setUint16(at + 22, name.length, true);
    };
    const head = new Uint8Array(30 + name.length);
    const lh = new DataView(head.buffer);
    lh.setUint32(0, 0x04034b50, true);
    fields(lh, 4);
    head.set(name, 30);
    const entry = new Uint8Array(46 + name.length);
    const ch = new DataView(entry.buffer);
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    fields(ch, 6);
    ch.setUint32(42, offset, true);
    entry.set(name, 46);
    local.push(head, packed);
    central.push(entry);
    offset += head.length + packed.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const eh = new DataView(end.buffer);
  eh.setUint32(0, 0x06054b50, true);
  eh.setUint16(8, central.length, true);
  eh.setUint16(10, central.length, true);
  eh.setUint32(12, size, true);
  eh.setUint32(16, offset, true);
  return Buffer.concat([...local, ...central, end]);
}

/** The computer itself. A program is looked up in PATH only, because Windows would search the current folder first. */
export const host: Host = {
  fetch: (req) => fetch(req),
  prompt: async (question) => prompt(question) ?? "",
  run: async (cmd, cwd, env) => {
    const program = host.which(cmd[0]!);
    if (!program) throw new Error(`${cmd[0]} was not found.`);
    return Bun.spawn([program, ...cmd.slice(1)], { cwd, env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] }).exited;
  },
  which: (name) => Bun.which(name, { PATH: process.env.PATH ?? "" }),
  print: (line) => console.log(line),
  terminal: process.stdin.isTTY === true && process.stdout.isTTY === true,
  env: process.env,
};

export function defaultHome(): string {
  if (process.platform !== "win32") return join(homedir(), ".irl-agent");
  return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData/Local"), "irl-agent");
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { service: { type: "string" }, home: { type: "string" }, vscode: { type: "boolean" } } });
  if (!values.service) throw new Error("Usage: bun client/src/setup.ts --service <url> [--home <dir>] [--vscode]");
  await runSetup({
    ...host,
    serviceUrl: values.service,
    home: values.home ?? defaultHome(),
    pin: JSON.parse(readFileSync(join(CLIENT_DIR, "pin.json"), "utf8")) as Pin,
    pluginDir: join(CLIENT_DIR, "../plugin"),
    vscodeDir: values.vscode ? join(CLIENT_DIR, "vscode") : undefined,
  });
}

if (import.meta.main) {
  await main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
