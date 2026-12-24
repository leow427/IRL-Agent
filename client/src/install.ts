/**
 * The compiled installer of a release (PA-317). The bootstrap starts it with --service, --manifest and --signature, and it
 * stays on the computer as irl-update (PA-318), which checks the next release with the keys kept here and starts that
 * release's own installer in the same way.
 */
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { removeIfFree } from "../../shared/src/files";
import { parseManifest, type ReleaseManifest } from "../../shared/src/release/manifest";
import { parseAllowedSigners, verifyManifestSignature } from "../../shared/src/release/verify";
import { limited, type Run, spawnRun, TIMED_OUT } from "../../shared/src/run";
import { parseServiceUrl } from "../../shared/src/service-url";
import signers from "../../release/allowed_signers" with { type: "text" };
import pinFile from "../pin.json";
import { activate, checkHome, type Files, holds, type InstallRecord, launcherName, newest, opencodeName, platformName, readRecord, trustFile, updaterName, writeRecord } from "./home";
import { defaultHome, type Host, host, oldRecord, type Pin, runSetup } from "./setup";
import { remove } from "./shell-path";

export interface InstallerDeps extends Host {
  home: string;
  /** The pin and the release keys this installer was built with. */
  pin: Pin;
  signers: string;
  /** This program's own file. */
  program: string;
  /** Runs ssh-keygen and ps. */
  check: Run;
  /** The time limit of each, if not the usual one. */
  checkLimitMs?: number;
}

const BAD_SIGNATURE = "The release signature did not verify. Nothing was changed.";
export const OPEN_QUESTION = "An update stops a request that waits or runs there. Update anyway? [y/N]";
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const platformOf = (deps: Host) => deps.platform ?? process.platform;
const installerPath = (deps: Host) => `client/${platformName(platformOf(deps), deps.arch ?? process.arch)}/irl-install${platformOf(deps) === "win32" ? ".exe" : ""}`;

/** Refuses a release older than the newest one installed here, apart from the version that runs now. */
function refusesOlder(deps: Host, version: string, record: InstallRecord): boolean {
  if (version === record.version || Bun.semver.order(version, newest(record)) >= 0) return false;
  deps.print(`The lab's release ${version} is older than this installation (${newest(record)}). Nothing was changed.`);
  return true;
}

/** Whether an `irl` of this installation runs now, or null when that cannot be told. */
async function isOpen(deps: InstallerDeps, home: string): Promise<boolean | null> {
  const versions = join(home, "opencode");
  if (!existsSync(versions)) return false;
  if (platformOf(deps) === "win32") {
    // Windows opens no running program for writing.
    return readdirSync(versions).some((version) => {
      const program = join(versions, version, opencodeName("win32"));
      if (!existsSync(program)) return false;
      try {
        closeSync(openSync(program, "r+"));
        return false;
      } catch {
        return true;
      }
    });
  }
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  // In a C locale ps escapes the letters of a path that are not ASCII.
  const ps = await limited(deps.check, deps.checkLimitMs)("ps", ["-Aww", "-o", "args="], { env: { LC_ALL: "C.UTF-8" } });
  if (ps.status !== 0) return null;
  const homes = ps.stdout.split("\n").map((line) => /^(\/.*?)\/opencode\/\d+\.\d+\.\d+\/opencode(\s|$)/.exec(line)?.[1]);
  return homes.some((h) => h !== undefined && real(h) === real(home));
}

/** PA-441: an open window loads the new version at once, which ends its requests and leaves the queue, so the person decides. */
async function mayDisturb(deps: InstallerDeps, home: string): Promise<boolean> {
  const open = await isOpen(deps, home);
  if (open === false) return true;
  deps.print(open ? "IRL Agent is open on this computer." : "IRL Agent may be open on this computer.");
  if ((await deps.prompt(OPEN_QUESTION)).trim().toLowerCase() === "y") return true;
  deps.print("Nothing was changed. Close irl, then run the same command again.");
  return false;
}

async function download(deps: Host, service: URL, path: string): Promise<Uint8Array> {
  // The service never redirects, so a redirect leads to somebody else.
  const res = await deps.fetch(new Request(new URL(`/install/${path}`, service), { redirect: "manual" }));
  if (res.status !== 200) throw new Error(`The lab service did not send ${path} (HTTP ${res.status}). Nothing was changed.`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Downloads one file of a release and refuses it unless it is the one the signed manifest lists. */
async function releaseFile(deps: Host, service: URL, m: ReleaseManifest, path: string): Promise<Uint8Array> {
  const sha256 = m.files.find((f) => f.path === path)?.sha256;
  if (!sha256) throw new Error(`The release does not hold ${path}. Nothing was changed.`);
  const data = await download(deps, service, `releases/${m.version}/${path}`);
  if (hash(data) !== sha256) throw new Error(`${path} does not match the signed release. Nothing was changed.`);
  return data;
}

async function verified(deps: InstallerDeps, manifest: Uint8Array, signaturePath: string, allowedSignersPath: string): Promise<ReleaseManifest> {
  const run: Run = async (...command) => {
    const r = await limited(deps.check, deps.checkLimitMs)(...command);
    // In an SSH session to Windows it never ends (PA-445).
    if (r.status === TIMED_OUT) throw new Error("ssh-keygen did not finish the signature check in time. Nothing was changed. Try again in a terminal on this computer itself, not over SSH.");
    return r;
  };
  if (!(await verifyManifestSignature({ manifest, signaturePath, allowedSignersPath, run })))
    throw new Error(BAD_SIGNATURE);
  // A byte order mark is kept, so that the manifest is refused.
  return parseManifest(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(manifest));
}

async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "irl-update-"));
  try {
    return await work(dir);
  } finally {
    removeIfFree(dir);
  }
}

/** Installs the release that this installer belongs to. */
export async function install(deps: InstallerDeps, o: { service: string; manifest: string; signature: string }): Promise<number> {
  const service = parseServiceUrl(o.service);
  const home = resolve(deps.home);
  checkHome(home);
  return inTemp(async (dir) => {
    let trust = trustFile(home);
    if (!existsSync(trust)) {
      trust = join(dir, "allowed_signers");
      writeFileSync(trust, `${parseAllowedSigners(deps.signers).join("\n")}\n`);
    }
    const m = await verified(deps, readFileSync(o.manifest), o.signature, trust);
    const own = m.files.find((f) => f.path === installerPath(deps));
    if (m.version !== deps.pin.irl_version || m.opencode !== deps.pin.opencode.version || own?.sha256 !== hash(readFileSync(deps.program)))
      throw new Error("This installer does not belong to the signed release. Nothing was changed.");
    const record = oldRecord(home);
    if (record && refusesOlder(deps, m.version, record)) return 1;
    const wanted = (path: string) =>
      ["client/plugin/", "client/config/", "client/vscode/"].some((p) => path.startsWith(p)) || path === `client/launcher/${launcherName(platformOf(deps))}` || path === "trust/allowed_signers";
    const files: Files = new Map();
    for (const { path } of m.files) if (wanted(path)) files.set(path, await releaseFile(deps, service, m, path));
    const done = await runSetup({ ...deps, home, serviceUrl: service.origin, pluginDir: "", release: { files, installer: deps.program }, mayWrite: () => mayDisturb(deps, home) });
    return done ? 0 : 1;
  });
}

/** `irl-update`: installs the lab's current release when it is newer. */
export async function update(deps: InstallerDeps, o: { service?: string } = {}): Promise<number> {
  const home = resolve(deps.home);
  const record = readRecord(home);
  if (!record) {
    deps.print("This installation was made from the repository. Update it with the setup script.");
    return 1;
  }
  // Left by the last update on Windows, where a running program cannot be deleted.
  removeIfFree(join(home, "bin", `${updaterName(platformOf(deps))}.old`));
  const service = parseServiceUrl(o.service ?? record.service_url);
  return inTemp(async (dir) => {
    const [manifest, signature] = [join(dir, "release.txt"), join(dir, "release.txt.sig")];
    const bytes = await download(deps, service, "release.txt");
    writeFileSync(manifest, bytes);
    // Not checked yet, so it only names the folder of the signature.
    const version = /^irl-release 1\nversion (\d+\.\d+\.\d+)\n/.exec(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))?.[1];
    if (!version) throw new Error(BAD_SIGNATURE);
    writeFileSync(signature, await download(deps, service, `releases/${version}/release.txt.sig`));
    const m = await verified(deps, bytes, signature, trustFile(home));
    if (refusesOlder(deps, m.version, record)) return 1;
    // A first install that stopped at its questions is finished by the installer.
    if (m.version === record.version && record.vscode !== null) {
      // Only a new address changes the configuration that an open window reads.
      if (service.origin !== record.service_url && !(await mayDisturb(deps, home))) return 1;
      // Saves a new address, and finishes a --previous that stopped halfway.
      const now = { ...record, service_url: service.origin };
      activate(home, now, platformOf(deps));
      writeRecord(home, now);
      deps.print(`IRL Agent ${m.version} is up to date.`);
      return 0;
    }
    // As the script of the first install says it. The installer alone is 90 to 115 MB.
    deps.print(`Downloading IRL Agent ${m.version}.`);
    const installer = join(dir, basename(installerPath(deps)));
    writeFileSync(installer, await releaseFile(deps, service, m, installerPath(deps)));
    chmodSync(installer, 0o755);
    // Ctrl+C ends the installer, and this process then deletes the download.
    process.once("SIGINT", () => {});
    return deps.run([installer, "--service", service.origin, "--manifest", manifest, "--signature", signature, "--home", home]);
  });
}

/** `irl-update --previous`: goes back to the version kept from the last update, without the network. */
export async function previous(deps: InstallerDeps): Promise<number> {
  const home = resolve(deps.home);
  const record = readRecord(home);
  const back = record?.previous;
  if (!back || newest(record) !== record.version || !holds(home, back, platformOf(deps))) {
    deps.print("No earlier version is kept on this computer.");
    return 1;
  }
  if (!(await mayDisturb(deps, home))) return 1;
  const now = { ...record, ...back, previous: { version: record.version, opencode: record.opencode } };
  activate(home, now, platformOf(deps));
  writeRecord(home, now);
  deps.print(`IRL Agent is back on ${back.version}. Run irl-update to return to the newest release.`);
  return 0;
}

/** `irl-update --remove-path`: takes the installer's line out of the shell's start-up file, before IRL_HOME is deleted. */
export function removePath(deps: InstallerDeps): number {
  const home = resolve(deps.home);
  const record = readRecord(home);
  const added = record?.path;
  if (!record || !added) {
    deps.print("The installer added no line to a start-up file of your shell.");
    return 0;
  }
  const found = remove(added);
  if (found) writeRecord(home, { ...record, path: false });
  deps.print(found ? `The installer's line was removed from ${added.file}.` : `${added.file} does not hold the installer's line as it was added. Nothing was changed there.`);
  return 0;
}

export async function run(deps: Omit<InstallerDeps, "home">, argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { service: { type: "string" }, manifest: { type: "string" }, signature: { type: "string" }, home: { type: "string" }, previous: { type: "boolean" }, "remove-path": { type: "boolean" } },
  });
  const { service, manifest, signature } = values;
  if (manifest !== undefined || signature !== undefined) {
    if (!service || !manifest || !signature || values.previous || values["remove-path"]) throw new Error("Usage: irl-install --service <url> --manifest <path> --signature <path> [--home <dir>]");
    return install({ ...deps, home: values.home ?? defaultHome() }, { service, manifest, signature });
  }
  // irl-update lies in the bin folder of the installation it updates.
  const home = values.home ?? dirname(dirname(deps.program));
  if (values["remove-path"]) {
    if (service || values.previous) throw new Error("Use --remove-path alone.");
    return removePath({ ...deps, home });
  }
  if (!values.previous) return update({ ...deps, home }, { service });
  if (service) throw new Error("Use --previous without --service.");
  return previous({ ...deps, home });
}

if (import.meta.main) {
  process.exitCode = await run({ ...host, pin: pinFile, signers, program: realpathSync(process.execPath), check: spawnRun }, process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    return 1;
  });
}
