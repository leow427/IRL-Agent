/**
 * The compiled installer of a release (PA-317). The bootstrap starts it with --service, --manifest and --signature, and it
 * stays on the computer as irl-update (PA-318), which checks the next release with the keys kept here and starts that
 * release's own installer in the same way.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseServiceUrl } from "../../plugin/src/core/service-url";
import { parseManifest, type ReleaseManifest } from "../../shared/src/release/manifest";
import { parseAllowedSigners, verifyManifestSignature } from "../../shared/src/release/verify";
import { type Run, spawnRun } from "../../shared/src/run";
import signers from "../../release/allowed_signers" with { type: "text" };
import pinFile from "../pin.json";
import { activate, checkHome, type Files, holds, type InstallRecord, launcherName, newest, platformName, readRecord, removeIfFree, trustFile, updaterName, writeRecord } from "./home";
import { defaultHome, type Host, host, oldRecord, type Pin, runSetup } from "./setup";

export interface InstallerDeps extends Host {
  home: string;
  /** The pin and the release keys this installer was built with. */
  pin: Pin;
  signers: string;
  /** This program's own file. */
  program: string;
  /** Runs ssh-keygen. */
  check: Run;
}

const BAD_SIGNATURE = "The release signature did not verify. Nothing was changed.";
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const platformOf = (deps: Host) => deps.platform ?? process.platform;
const installerPath = (deps: Host) => `client/${platformName(platformOf(deps), deps.arch ?? process.arch)}/irl-install${platformOf(deps) === "win32" ? ".exe" : ""}`;

/** Refuses a release older than the newest one installed here, apart from the version that runs now. */
function refusesOlder(deps: Host, version: string, record: InstallRecord): boolean {
  if (version === record.version || Bun.semver.order(version, newest(record)) >= 0) return false;
  deps.print(`The lab's release ${version} is older than this installation (${newest(record)}). Nothing was changed.`);
  return true;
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
  if (!(await verifyManifestSignature({ manifest, signaturePath, allowedSignersPath, run: deps.check })))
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
    await runSetup({ ...deps, home, serviceUrl: service.origin, pluginDir: "", release: { files, installer: deps.program } });
    return 0;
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
      // Saves a new address, and finishes a --previous that stopped halfway.
      const now = { ...record, service_url: service.origin };
      activate(home, now, platformOf(deps));
      writeRecord(home, now);
      deps.print(`IRL Agent ${m.version} is up to date.`);
      return 0;
    }
    const installer = join(dir, basename(installerPath(deps)));
    writeFileSync(installer, await releaseFile(deps, service, m, installerPath(deps)));
    chmodSync(installer, 0o755);
    return deps.run([installer, "--service", service.origin, "--manifest", manifest, "--signature", signature, "--home", home]);
  });
}

/** `irl-update --previous`: goes back to the version kept from the last update, without the network. */
export function previous(deps: InstallerDeps): number {
  const home = resolve(deps.home);
  const record = readRecord(home);
  const back = record?.previous;
  if (!back || newest(record) !== record.version || !holds(home, back, platformOf(deps))) {
    deps.print("No earlier version is kept on this computer.");
    return 1;
  }
  const now = { ...record, ...back, previous: { version: record.version, opencode: record.opencode } };
  activate(home, now, platformOf(deps));
  writeRecord(home, now);
  deps.print(`IRL Agent is back on ${back.version}. Run irl-update to return to the newest release.`);
  return 0;
}

export async function run(deps: Omit<InstallerDeps, "home">, argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { service: { type: "string" }, manifest: { type: "string" }, signature: { type: "string" }, home: { type: "string" }, previous: { type: "boolean" } },
  });
  const { service, manifest, signature } = values;
  if (manifest !== undefined || signature !== undefined) {
    if (!service || !manifest || !signature || values.previous) throw new Error("Usage: irl-install --service <url> --manifest <path> --signature <path> [--home <dir>]");
    return install({ ...deps, home: values.home ?? defaultHome() }, { service, manifest, signature });
  }
  // irl-update lies in the bin folder of the installation it updates.
  const home = values.home ?? dirname(dirname(deps.program));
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
