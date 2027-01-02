/**
 * The compiled installer of a release (PA-317). The bootstrap starts it with --service, --manifest and --signature, and it
 * stays on the computer as irl-update (PA-318), which checks the next release with the keys kept here and starts that
 * release's own installer in the same way. The launcher runs it with --auto before the full client (D-64), and with
 * --report for `irl report` (PA-517).
 */
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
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
import { locked } from "./lock";
import { report, type Typing } from "./report";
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
  /** The time limit of each, if not the usual one, and of the whole check of an automatic update. */
  checkLimitMs?: number;
  /** How long an automatic download may receive nothing, if not the usual time. */
  stallLimitMs?: number;
  /** Where `irl report` reads what the person types, if not from the terminal. */
  typing?: () => Typing;
}

const BAD_SIGNATURE = "The release signature did not verify. Nothing was changed.";
export const OPEN_QUESTION = "An update stops a request that waits or runs there. Update anyway? [y/N]";
/** How long the check of an automatic update may hold up a start. */
const AUTO_LIMIT_MS = 4_000;
const STALL_LIMIT_MS = 30_000;
/** How long an automatic update leaves a version alone whose install has failed. Each try downloads 90 to 115 MB. */
const RETRY_MS = 24 * 60 * 60 * 1000;
/** The installer's exit code when the person stopped it or opened another irl, which is no failure. */
const SKIPPED = 2;
const OFFLINE = new Error("The lab service did not answer.");
/** In an SSH session to Windows it never ends (PA-445). */
const CHECK_HANGS = new Error("ssh-keygen did not finish the signature check in time. Nothing was changed. Try again in a terminal on this computer itself, not over SSH.");
/** Its publisher and name in client/vscode/package.json. */
const EXTENSION_ID = "irl.irl-agent";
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

/** Whether VS Code says that it does not hold the extension. When it cannot be asked, that is not known. */
async function lacksExtension(deps: InstallerDeps): Promise<boolean> {
  const code = deps.which("code");
  if (!code) return false;
  const list = await limited(deps.check, deps.checkLimitMs)(code, ["--list-extensions"]);
  return list.status === 0 && !list.stdout.split(/\r?\n/).some((id) => id.trim().toLowerCase() === EXTENSION_ID);
}

/** Keeps Ctrl+C and a closed window from ending this process until `resume`, and notes that one of them came. */
function ignoreStops() {
  const state = {
    stopped: false,
    resume: () => {
      for (const stop of stops) process.off(stop, note);
    },
  };
  const note = () => void (state.stopped = true);
  const stops = ["SIGINT", "SIGHUP"] as const;
  for (const stop of stops) process.on(stop, note);
  return state;
}

/** Holds the version whose automatic install failed last. It lies beside the keys, a folder that no update replaces. */
const failedFile = (home: string) => join(home, "trust/irl-update.failed");

function failedToday(home: string, version: string): boolean {
  try {
    // In both directions, for a clock that was set back.
    return readFileSync(failedFile(home), "utf8") === version && Math.abs(Date.now() - statSync(failedFile(home)).mtimeMs) < RETRY_MS;
  } catch {
    return false;
  }
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const printFailure = (deps: Host, e: unknown) => deps.print(`IRL Agent was not updated. ${reason(e)} It is tried again tomorrow, or at once with irl-update.`);

/** The same computer with one short limit for all that it does from now on. A service that cannot be reached is OFFLINE. */
function hurried(deps: InstallerDeps): InstallerDeps {
  const ms = deps.checkLimitMs ?? AUTO_LIMIT_MS;
  const end = performance.now() + ms;
  const signal = AbortSignal.timeout(ms);
  return {
    ...deps,
    fetch: async (req) => {
      try {
        const res = await deps.fetch(new Request(req, { signal }));
        return new Response(await res.arrayBuffer(), { status: res.status });
      } catch {
        throw OFFLINE;
      }
    },
    get checkLimitMs() {
      return Math.max(0, Math.round(end - performance.now()));
    },
  };
}

/** The same computer, on which a download ends when it receives nothing for a while. */
function impatient(deps: InstallerDeps): InstallerDeps {
  return {
    ...deps,
    fetch: async (req) => {
      const stop = new AbortController();
      const limit = () => setTimeout(() => stop.abort(), deps.stallLimitMs ?? STALL_LIMIT_MS);
      let timer = limit();
      try {
        const res = await deps.fetch(new Request(req, { signal: stop.signal }));
        const parts: Uint8Array[] = [];
        for await (const part of res.body ?? []) {
          parts.push(part);
          clearTimeout(timer);
          timer = limit();
        }
        return new Response(Buffer.concat(parts), { status: res.status });
      } catch (e) {
        throw stop.signal.aborted ? new Error("The download stopped. Nothing was changed.") : e;
      } finally {
        clearTimeout(timer);
      }
    },
  };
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
    if (r.status === TIMED_OUT) throw CHECK_HANGS;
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

/** Installs the release that this installer belongs to. With `auto` it asks nothing. */
export async function install(deps: InstallerDeps, o: { service: string; manifest: string; signature: string; auto?: boolean }): Promise<number> {
  if (o.auto) deps = { ...impatient(deps), terminal: false };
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
    const write = async () => {
      const record = oldRecord(home);
      if (record && refusesOlder(deps, m.version, record)) return 1;
      const wanted = (path: string) =>
        ["client/plugin/", "client/config/", "client/vscode/"].some((p) => path.startsWith(p)) || path === `client/launcher/${launcherName(platformOf(deps))}` || path === "trust/allowed_signers";
      const files: Files = new Map();
      for (const { path } of m.files) if (wanted(path)) files.set(path, await releaseFile(deps, service, m, path));
      // A person who took the extension out of VS Code does not get it back. One that is still to be installed is no such case.
      const vscodeRemoved = record?.vscode === true && record.open !== "extension" && (await lacksExtension(deps));
      let stops: ReturnType<typeof ignoreStops> | undefined;
      let skipped = false;
      const mayWrite = async () => {
        if (!o.auto) return mayDisturb(deps, home);
        if ((await isOpen(deps, home)) !== false) {
          deps.print("IRL Agent was opened in another window, so it was not updated. The next start tries again.");
          skipped = true;
          return false;
        }
        // What follows replaces the installed version, and is short.
        stops = ignoreStops();
        return true;
      };
      try {
        const done = await runSetup({ ...deps, home, serviceUrl: service.origin, pluginDir: "", release: { files, installer: deps.program, vscodeRemoved }, mayWrite });
        if (done) removeIfFree(failedFile(home));
        return done ? 0 : skipped ? SKIPPED : 1;
      } catch (e) {
        // Ctrl+C ended a program that it had started, such as the one that unpacks.
        if (stops?.stopped) return SKIPPED;
        throw e;
      } finally {
        stops?.resume();
      }
    };
    if (!o.auto) return locked(deps, home, "person", write);
    // Another installer goes on without its irl-update, which was killed. As in update, no second attempt follows it.
    return locked(deps, home, "installer", async (waited) => (waited ? SKIPPED : write()));
  });
}

/** `irl-update`: installs the lab's current release when it is newer. `auto` is `irl-update --auto`. */
export async function update(deps: InstallerDeps, o: { service?: string; auto?: boolean } = {}): Promise<number> {
  const home = resolve(deps.home);
  const record = readRecord(home);
  // An installation from the repository, or a first install whose questions are still open.
  if (o.auto && typeof record?.vscode !== "boolean") return 1;
  if (!record) {
    deps.print("This installation was made from the repository. Update it with the setup script.");
    return 1;
  }
  // Left by the last update on Windows, where a running program cannot be deleted.
  removeIfFree(join(home, "bin", `${updaterName(platformOf(deps))}.old`));
  const service = parseServiceUrl(o.service ?? record.service_url);
  const check = o.auto ? hurried(deps) : deps;
  return inTemp(async (dir) => {
    const [manifest, signature] = [join(dir, "release.txt"), join(dir, "release.txt.sig")];
    const bytes = await download(check, service, "release.txt");
    writeFileSync(manifest, bytes);
    // Not checked yet, so it only names the folder of the signature.
    const version = /^irl-release 1\nversion (\d+\.\d+\.\d+)\n/.exec(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))?.[1];
    if (!version) throw new Error(BAD_SIGNATURE);
    // Newer than every one installed here, so a release that --previous left does not come back by itself.
    if (o.auto && Bun.semver.order(version, newest(record)) <= 0) return 1;
    if (o.auto && failedToday(home, version)) return 1;
    writeFileSync(signature, await download(check, service, `releases/${version}/release.txt.sig`));
    // When the requests used most of the limit, a check that is cut short says that the network is slow, not what ssh-keygen does.
    const slow = o.auto && check.checkLimitMs! < (deps.checkLimitMs ?? AUTO_LIMIT_MS) / 4;
    const m = await verified(check, bytes, signature, trustFile(home)).catch((e: unknown) => {
      throw slow && e === CHECK_HANGS ? OFFLINE : e;
    });
    if (refusesOlder(deps, m.version, record)) return 1;
    // The installer finishes what stopped halfway, and asks what nobody could answer without a terminal.
    const unfinished = record.vscode === null || (record.open === "extension" && deps.which("code") !== null) || (record.open === "question" && deps.terminal) || !holds(home, record, platformOf(deps));
    if (m.version === record.version && !unfinished)
      return locked(deps, home, "person", async () => {
        const now = readRecord(home);
        if (now?.version !== record.version) {
          deps.print("Another window has changed IRL Agent meanwhile. Run irl-update again.");
          return 1;
        }
        // Only a new address changes the configuration that an open window reads.
        if (service.origin !== now.service_url && !(await mayDisturb(deps, home))) return 1;
        // Saves a new address, and finishes a --previous that stopped halfway.
        const saved = { ...now, service_url: service.origin };
        activate(home, saved, platformOf(deps));
        writeRecord(home, saved);
        deps.print(`IRL Agent ${m.version} is up to date.`);
        return 0;
      });
    // The installer checks it too, but only after the download.
    checkHome(home);
    const installNew = async (deps: InstallerDeps) => {
      // As the script of the first install says it. The installer alone is 90 to 115 MB.
      deps.print(o.auto ? `Updating IRL Agent to ${m.version}. Press Ctrl+C to skip it this time.` : `Downloading IRL Agent ${m.version}.`);
      const installer = join(dir, basename(installerPath(deps)));
      writeFileSync(installer, await releaseFile(deps, service, m, installerPath(deps)));
      chmodSync(installer, 0o755);
      // Ctrl+C ends the installer, and this process then deletes the download.
      const stops = ignoreStops();
      try {
        const code = await deps.run([installer, "--service", service.origin, "--manifest", manifest, "--signature", signature, "--home", home, ...(o.auto ? ["--auto"] : [])]);
        return o.auto && stops.stopped && code !== 0 ? SKIPPED : code;
      } finally {
        stops.resume();
      }
    };
    if (!o.auto) return installNew(deps);
    if ((await isOpen(check, home)) !== false) return 1;
    // The window that waited opens what the other one installed. When that failed, a second attempt would too.
    return locked(deps, home, "start", async (waited) => {
      if (waited || readRecord(home)?.version !== record.version) return 1;
      const code = await installNew(impatient(deps)).catch((e: unknown) => (printFailure(deps, e), 1));
      if (code !== 0 && code !== SKIPPED) writeFileSync(failedFile(home), m.version);
      return code;
    });
  });
}

/** `irl-update --auto`: the launcher starts the installed version after it, whatever the result is. */
async function autoUpdate(deps: InstallerDeps): Promise<number> {
  try {
    return await update(deps, { auto: true });
  } catch (e) {
    if (e !== OFFLINE) deps.print(`IRL Agent was not updated. ${reason(e)}`);
    return 1;
  }
}

/** `irl-update --previous`: goes back to the version kept from the last update, without the network. */
export async function previous(deps: InstallerDeps): Promise<number> {
  const home = resolve(deps.home);
  return locked(deps, home, "person", async () => {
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
  });
}

/** `irl-update --remove-path`: takes the installer's line out of the shell's start-up file, before IRL_HOME is deleted. */
export async function removePath(deps: InstallerDeps): Promise<number> {
  const home = resolve(deps.home);
  return locked(deps, home, "person", async () => {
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
  });
}

export async function run(deps: Omit<InstallerDeps, "home">, argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { service: { type: "string" }, manifest: { type: "string" }, signature: { type: "string" }, home: { type: "string" }, previous: { type: "boolean" }, "remove-path": { type: "boolean" }, auto: { type: "boolean" }, report: { type: "boolean" } },
  });
  const { service, manifest, signature } = values;
  if (manifest !== undefined || signature !== undefined) {
    if (!service || !manifest || !signature || values.previous || values["remove-path"]) throw new Error("Usage: irl-install --service <url> --manifest <path> --signature <path> [--home <dir>] [--auto]");
    const home = values.home ?? defaultHome();
    return install({ ...deps, home }, { service, manifest, signature, auto: values.auto }).catch((e: unknown) => {
      // Once the new version is in place, only something beside it failed, such as the VS Code extension.
      if (!values.auto || oldRecord(home)?.version === deps.pin.irl_version) throw e;
      printFailure(deps, e);
      return 1;
    });
  }
  // irl-update lies in the bin folder of the installation it updates.
  const home = values.home ?? dirname(dirname(deps.program));
  if (values.auto) {
    if (service || values.previous || values["remove-path"]) throw new Error("Use --auto alone.");
    return autoUpdate({ ...deps, home });
  }
  if (values.report) {
    if (service || values.previous || values["remove-path"]) throw new Error("Use --report alone.");
    return report({ ...deps, home });
  }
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
  // What a hanging OpenCode has started can still hold the output that `irl report` read, and with it the terminal.
  if (process.argv.includes("--report")) process.exit();
}
