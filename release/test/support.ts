import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { host, zip } from "../../client/src/setup";
import { type Run, spawnRun } from "../../shared/src/run";
import { buildRelease } from "../src/build";

export const ROOT = join(import.meta.dir, "../..");
/** Why no release can be built on this computer, or "". */
export const missing = !Bun.which("git") ? "git is not installed" : process.platform !== "win32" && !Bun.which("unzip") ? "unzip is not installed" : "";

let temp: string | undefined;
export const tempFolder = (): string => (temp ??= mkdtempSync(join(tmpdir(), "irl build ")));
/** Deletes every repository made here; use in afterAll. */
export function removeTempFolder(): void {
  if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  temp = undefined;
}

export const git = async (dir: string, ...args: string[]) => {
  const r = await spawnRun("git", ["-C", dir, ...args]);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
export const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const text = (s: string) => new TextEncoder().encode(s);

// Have the shape of ssh-ed25519 public keys, but are filler and belong to nobody.
export const KEYS = ["B", "C"].map((c) => `irl-release ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${c.repeat(43)}`);
export const WINSW = text("winsw program");
export const AGE = zip({ "age/LICENSE": text("licence"), "age/age.exe": text("age program") });
export const PINS = {
  winsw: { version: "2.12.0", url: "https://downloads.example.test/WinSW.NET461.exe", sha256: sha256(WINSW) },
  age: { version: "1.4.0", url: "https://downloads.example.test/age.zip", member: "age/age.exe", sha256: sha256(AGE) },
};
export const VERSION = "0.5.0";

/** A temporary repository with the files that a release is built from, committed and tagged. */
export async function repository(o: { files?: Record<string, string>; tag?: string } = {}) {
  const root = mkdtempSync(join(tempFolder(), "repo "));
  const write = (path: string, data: string | Uint8Array) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), data);
  };
  // Copied without Git's help, because a copy of the repository may have none.
  for (const path of ["client/bootstrap", "client/config", "client/launcher", "client/vscode", "plugin/src", ".gitignore", ".gitattributes"])
    cpSync(join(ROOT, path), join(root, path), { recursive: true, filter: (from) => !["dist", "node_modules", ".DS_Store"].includes(basename(from)) });
  write("package.json", JSON.stringify({ packageManager: `bun@${Bun.version}` }));
  // The number of migrations is the commit's own.
  write("service/src/db/migrations.ts", 'export const MIGRATIONS = ["a", "b", "c"];\n');
  const json = (path: string) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));
  write("client/pin.json", JSON.stringify({ ...json("client/pin.json"), irl_version: VERSION }));
  write("client/vscode/package.json", JSON.stringify({ ...json("client/vscode/package.json"), version: VERSION }));
  write("service/package.json", JSON.stringify({ version: VERSION }));
  write("release/allowed_signers", `# Key holders\n${KEYS[0]} first holder\n${KEYS[1]}\n`);
  write("release/pins.json", JSON.stringify(PINS));
  for (const [path, data] of Object.entries(o.files ?? {})) write(path, data);
  await git(root, "init", "-q");
  await git(root, "add", ".");
  const as = ["-c", "user.name=Person A", "-c", "user.email=person@example.test", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
  await git(root, ...as, "commit", "-q", "-m", "A release");
  await git(root, ...as, "tag", o.tag ?? `v${VERSION}`);
  return { root, write, as };
}

/**
 * Builds with a fake compiler, fake package builds and a fake network. Git and the zip program are the real ones.
 * `program` gives the content of a compiled program.
 */
export function builder(root: string, o: { audit?: number; install?: number; compile?: number; downloads?: Record<string, Uint8Array>; during?: (source: string) => Promise<unknown>; program?: (path: string) => Uint8Array | string | undefined } = {}) {
  const commands: string[][] = [];
  const printed: string[] = [];
  const out = join(root, "dist/releases");
  const recordGit: Run = (cmd, args, options) => (commands.push([cmd, ...args]), spawnRun(cmd, args, options));
  const places: { name: string; cwd?: string; cache?: string }[] = [];
  const run = async (cmd: string[], cwd?: string, env?: Record<string, string>) => {
    commands.push(cmd);
    places.push({ name: cmd.includes("--compile") ? "compile" : cmd[1]!, cwd, cache: env?.BUN_INSTALL_CACHE_DIR });
    if (cmd[1] === "install") return o.install ?? 0;
    if (cmd[1] === "audit") {
      await o.during?.(cwd!);
      return o.audit ?? 0;
    }
    if (cmd.includes("--compile")) {
      // As Bun does.
      writeFileSync(join(cwd!, ".0.bun-build"), "runtime");
      const outfile = cmd[cmd.indexOf("--outfile") + 1]!;
      writeFileSync(outfile, o.program?.(outfile) ?? cmd.filter((a) => a.startsWith("--target=") || a.endsWith(".ts")).join(" "));
      return o.compile ?? 0;
    }
    if (cmd[1] === "scripts/build.ts") {
      mkdirSync(join(cwd!, "dist"), { recursive: true });
      for (const name of ["server.js", "extension.js"]) writeFileSync(join(cwd!, "dist", name), "built");
      return 0;
    }
    return host.run(cmd, cwd);
  };
  const downloads = o.downloads ?? { [PINS.winsw.url]: WINSW, [PINS.age.url]: AGE };
  const fetch = async (req: Request) => (downloads[req.url] ? new Response(downloads[req.url] as BodyInit) : new Response(null, { status: 404 }));
  return { commands, places, printed, out, build: () => buildRelease({ root, out, git: recordGit, run, fetch, print: (line) => void printed.push(line) }) };
}
