/**
 * `bun run release`: builds the release folder of a tagged commit (PA-313). It never signs: a key holder does that by
 * hand, as docs/runbooks/release.md describes.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Files } from "../../client/src/home";
import { type Host, host, type Pin, PLAIN_FILES, pluginFiles, repositoryVscode } from "../../client/src/setup";
import { system32 } from "../../service/src/ops/windows";
import { removeIfFree, rename, writeWhole } from "../../shared/src/files";
import { formatManifest, parseManifest, RELEASE_VERSION_FILES } from "../../shared/src/release/manifest";
import { parseAllowedSigners, SIGNATURE_NAMESPACE, SIGNER_PRINCIPAL } from "../../shared/src/release/verify";
import { type Run, spawnRun } from "../../shared/src/run";

type DownloadPin = { version: string; url: string; sha256: string | null };
type Pins = { winsw: DownloadPin; age: DownloadPin & { member: string } };

export interface BuildDeps extends Pick<Host, "run" | "fetch" | "print"> {
  /** The repository. */
  root: string;
  /** The folder that gets one folder for each version. */
  out: string;
  git: Run;
}

/** The programs of the workstation, by their name in the release. */
export const SERVICE_PROGRAMS: Record<string, string> = {
  "irl-service.exe": "service/src/main.ts",
  "irl-setup.exe": "service/src/cli/setup.ts",
  "irl-watchdog.exe": "service/src/cli/watchdog.ts",
};
export const INSTALLER = "client/src/install.ts";

const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const fileName = (pin: DownloadPin) => pin.url.slice(pin.url.lastIndexOf("/") + 1);

/**
 * Compiles one program. It loads no .env file or bunfig.toml from the folder it is started in (PA-338). `work` is a
 * folder to throw away, because Bun leaves a copy of its runtime in the working folder.
 */
export async function compile(run: Host["run"], o: { entry: string; outfile: string; target: string; work: string; env?: Record<string, string> }): Promise<void> {
  const flags = ["--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", `--target=${o.target}`, "--outfile", o.outfile];
  if ((await run([process.execPath, "build", "--compile", ...flags, o.entry], o.work, o.env)) !== 0) throw new Error(`Bun did not compile ${o.entry} for ${o.target}.`);
}

async function download(deps: BuildDeps, pin: DownloadPin): Promise<Uint8Array> {
  const res = await deps.fetch(new Request(pin.url));
  if (!res.ok) throw new Error(`${fileName(pin)} could not be downloaded (HTTP ${res.status}).`);
  const data = new Uint8Array(await res.arrayBuffer());
  if (hash(data) !== pin.sha256) throw new Error(`The downloaded ${fileName(pin)} does not match its SHA-256 in release/pins.json. Nothing was built.`);
  return data;
}

/** Takes one file out of a zip with the system's own program. */
async function unzip(deps: BuildDeps, archive: Uint8Array, member: string, work: string): Promise<Uint8Array> {
  writeWhole(join(work, "archive.zip"), archive);
  // Windows includes a tar that reads zip files.
  const cmd = process.platform === "win32" ? [system32("tar.exe"), "-xf", "archive.zip", member] : ["unzip", "-q", "archive.zip", member];
  if ((await deps.run(cmd, work)) !== 0) throw new Error(`${member} could not be taken out of its archive.`);
  return readFileSync(join(work, member));
}

/**
 * Builds the release of this commit and returns its folder, which has its final name only when it is complete. Everything
 * in it comes from a fresh copy of the commit with its own packages, because the repository's folder can hold changes
 * that Git does not report. The copy lies outside the repository, where no package of the repository is found.
 */
export async function buildRelease(deps: BuildDeps): Promise<string> {
  const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-release-")));
  let staged: string | undefined;
  const clean = () => {
    if (staged) removeIfFree(staged);
    removeIfFree(temp);
  };
  // Ctrl+C ends a process without its finally blocks.
  const stop = () => {
    clean();
    process.exit(130);
  };
  process.once("SIGINT", stop);
  try {
    const [source, work, noConfig] = [join(temp, "source"), join(temp, "work"), join(temp, "gitconfig")];
    mkdirSync(work);
    // Empty names no file, where Git would otherwise read ~/.config/git/attributes.
    writeFileSync(noConfig, "[core]\n\tattributesFile =\n");
    // Bun looks for a tsconfig.json in the folders above too.
    writeFileSync(join(temp, "tsconfig.json"), "{}\n");
    const git = async (dir: string, args: string[], env?: Record<string, string>) => {
      const r = await deps.git("git", ["-C", dir, ...args], { env });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
      return r.stdout.trim();
    };
    // The copy gets no hook, template or setting of this computer. The repository itself keeps its settings, without
    // which an unchanged file can look changed on Windows.
    const inCopy = (dir: string, ...args: string[]) => git(dir, args, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: noConfig, GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1" });

    if (await git(deps.root, ["status", "--porcelain", "--untracked-files=all"])) throw new Error("The working tree is not clean. A release is built from a commit.");
    // The build's own code runs from this folder, so nothing in it may be changed unseen: S is skip-worktree, and a small letter assume-unchanged.
    const hidden = (await git(deps.root, ["ls-files", "-v"])).split(/\r?\n/).filter((line) => /^(S|[a-z]) /.test(line));
    if (hidden.length > 0) throw new Error(`Git is set to hide changes to ${hidden.length} files, such as ${hidden[0]!.slice(2)}. Build in a fresh clone.`);
    const commit = await git(deps.root, ["rev-parse", "HEAD"]);
    // --no-local has Git check every object that it copies.
    await inCopy(temp, "clone", "--quiet", "--no-local", "--no-checkout", "--template=", deps.root, source);
    await inCopy(source, "checkout", "--quiet", "--detach", commit);

    const read = (path: string) => readFileSync(join(source, path), "utf8");
    const versions = RELEASE_VERSION_FILES.map(({ path, key }) => ({ path, version: String((JSON.parse(read(path)) as Record<string, unknown>)[key]) }));
    const { version } = versions[0]!;
    if (versions.some((v) => v.version !== version)) throw new Error(`The version files do not agree: ${versions.map((v) => `${v.path} has ${v.version}`).join(", ")}.`);
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is not a release version.`);
    const tagged = async () => (await git(deps.root, ["for-each-ref", "--format=%(objectname) %(*objectname)", `refs/tags/v${version}`])).split(" ").includes(commit);
    if (!(await tagged())) throw new Error(`This commit does not carry the tag v${version}.`);
    const dir = join(deps.out, version);
    if (existsSync(dir)) throw new Error(`${dir} exists already. A version is built once. Delete the folder to build it again.`);
    const signers = `${parseAllowedSigners(read("release/allowed_signers")).join("\n")}\n`;
    const pins = JSON.parse(read("release/pins.json")) as Pins;
    for (const pin of [pins.winsw, pins.age])
      if (!pin.sha256) throw new Error(`Record the SHA-256 of ${fileName(pin)} ${pin.version} in release/pins.json, as docs/runbooks/release.md describes.`);
    const { packageManager } = JSON.parse(read("package.json")) as { packageManager: string };
    // Its runtime becomes part of every program.
    if (packageManager !== `bun@${Bun.version}`) throw new Error(`This is Bun ${Bun.version}, and the release needs ${packageManager}.`);

    // A package or a runtime that was changed in the person's own cache is not used either.
    const env = { BUN_INSTALL_CACHE_DIR: join(temp, "cache") };
    if ((await deps.run([process.execPath, "install", "--frozen-lockfile"], source, env)) !== 0) throw new Error("bun install did not pass.");
    if ((await deps.run([process.execPath, "audit"], source)) !== 0) throw new Error("bun audit did not pass.");
    const pin = JSON.parse(read("client/pin.json")) as Pin;
    const { MIGRATIONS } = (await import(pathToFileURL(join(source, "service/src/db/migrations.ts")).href)) as { MIGRATIONS: readonly string[] };

    mkdirSync(deps.out, { recursive: true });
    staged = mkdtempSync(join(deps.out, ".building-"));
    const release = join(staged, version);
    const files: Files = new Map([
      ["trust/allowed_signers", new TextEncoder().encode(signers)],
      ["service/winsw.exe", await download(deps, pins.winsw)],
      ["service/age.exe", await unzip(deps, await download(deps, pins.age), pins.age.member, work)],
      ...(await pluginFiles({ pluginDir: join(source, "plugin"), run: deps.run })),
      ...(await repositoryVscode(deps, join(source, "client/vscode"))),
    ]);
    for (const path of [...PLAIN_FILES, "client/bootstrap/install.sh.template", "client/bootstrap/install.ps1.template"]) files.set(path, readFileSync(join(source, path)));
    const listed = [...files].map(([path, data]) => {
      writeWhole(join(release, path), data);
      return { path, sha256: hash(data) };
    });

    const programs = Object.keys(pin.opencode.assets).map((platform) => ({ path: `client/${platform}/irl-install${platform.startsWith("windows-") ? ".exe" : ""}`, entry: INSTALLER, target: `bun-${platform}` }));
    for (const [name, entry] of Object.entries(SERVICE_PROGRAMS)) programs.push({ path: `service/${name}`, entry, target: "bun-windows-x64" });
    for (const { path, entry, target } of programs) {
      const outfile = join(release, path);
      mkdirSync(dirname(outfile), { recursive: true });
      await compile(deps.run, { entry: join(source, entry), outfile, target, work, env });
      listed.push({ path, sha256: hash(readFileSync(outfile)) });
    }

    const manifest = formatManifest({ version, commit, opencode: pin.opencode.version, schema: MIGRATIONS.length, files: listed });
    // Every check of the release reads it this way, so a file name that it refuses stops the build here.
    parseManifest(manifest);
    writeWhole(join(release, "release.txt"), manifest);
    const after = `${await inCopy(source, "rev-parse", "HEAD")}${await inCopy(source, "status", "--porcelain", "--untracked-files=all")}`;
    if (after !== commit || !(await tagged())) throw new Error(`The copy of the commit or the tag v${version} changed during the build. Build it again.`);
    rename(release, dir);
    announce(deps, version, dir);
    return dir;
  } finally {
    process.off("SIGINT", stop);
    clean();
  }
}

function announce(deps: BuildDeps, version: string, dir: string): void {
  const manifest = join(dir, "release.txt");
  // cmd would take a program of this name from the current folder first.
  const keygen = process.platform === "win32" ? system32("OpenSSH\\ssh-keygen.exe") : "ssh-keygen";
  const verify = `${keygen} -Y verify -f "${join(deps.root, "release", "allowed_signers")}" -I ${SIGNER_PRINCIPAL} -n ${SIGNATURE_NAMESPACE} -s "${manifest}.sig" < "${manifest}"`;
  deps.print(`Release ${version} is built in ${dir}. It is not signed yet.`);
  deps.print(`Sign it:\n  ssh-keygen -Y sign -f <key file> -n ${SIGNATURE_NAMESPACE} "${manifest}"`);
  // PowerShell has no <, and it would change the bytes in a pipe.
  deps.print(`Check the signature:\n  ${process.platform === "win32" ? `cmd /c '${verify}'` : verify}`);
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../..");
  // Variables that point Git at another repository, or give Bun or Node options of this person.
  for (const name of Object.keys(process.env)) if (/^(GIT|BUN|NODE)_/i.test(name)) delete process.env[name];
  // The package scripts name bun, which is then this one.
  process.env.PATH = `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`;
  await buildRelease({ ...host, root, out: join(root, "dist/releases"), git: spawnRun }).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  });
}
