import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { host, VSCODE_FILES, zip } from "../../client/src/setup";
import { parseManifest } from "../../shared/src/release/manifest";
import { checkFiles } from "../../shared/src/release/verify";
import { type Run, spawnRun } from "../../shared/src/run";
import { buildRelease } from "../src/build";

const ROOT = join(import.meta.dir, "../..");
const missing = !Bun.which("git") ? "git is not installed" : process.platform !== "win32" && !Bun.which("unzip") ? "unzip is not installed" : "";
const building = (title: string, fn: () => Promise<void>) => test.skipIf(missing !== "")(title + (missing && ` (skipped: ${missing})`), fn, 30_000);
const temp = mkdtempSync(join(tmpdir(), "irl build "));
afterAll(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5 }));

const git = async (dir: string, ...args: string[]) => {
  const r = await spawnRun("git", ["-C", dir, ...args]);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const text = (s: string) => new TextEncoder().encode(s);

// Have the shape of ssh-ed25519 public keys, but are filler and belong to nobody.
const KEYS = ["B", "C"].map((c) => `irl-release ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${c.repeat(43)}`);
const WINSW = text("winsw program");
const AGE = zip({ "age/LICENSE": text("licence"), "age/age.exe": text("age program") });
const PINS = {
  winsw: { version: "2.12.0", url: "https://downloads.example.test/WinSW.NET461.exe", sha256: sha256(WINSW) },
  age: { version: "1.4.0", url: "https://downloads.example.test/age.zip", member: "age/age.exe", sha256: sha256(AGE) },
};
const VERSION = "0.5.0";

/** Runs `fn` with these environment variables, and puts the earlier ones back. */
async function withEnv(vars: Record<string, string>, fn: () => Promise<unknown>): Promise<void> {
  const before = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, vars);
  try {
    await fn();
  } finally {
    for (const [name, value] of before) value === undefined ? delete process.env[name] : (process.env[name] = value);
  }
}

/** A temporary repository with the files that a release is built from, committed and tagged. */
async function repository(o: { files?: Record<string, string>; tag?: string } = {}) {
  const root = mkdtempSync(join(temp, "repo "));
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

/** Builds with a fake compiler, fake package builds and a fake network. Git and the zip program are the real ones. */
function builder(root: string, o: { audit?: number; install?: number; compile?: number; downloads?: Record<string, Uint8Array>; during?: (source: string) => Promise<unknown> } = {}) {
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
      writeFileSync(cmd[cmd.indexOf("--outfile") + 1]!, cmd.filter((a) => a.startsWith("--target=") || a.endsWith(".ts")).join(" "));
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

const compiled = (commands: string[][]) => commands.filter((c) => c.includes("--compile"));
const left = (out: string) => (existsSync(out) ? readdirSync(out) : []);

/** The build stops with this message, before it compiles anything, and leaves nothing behind. */
async function refuses(root: string, message: string, o?: Parameters<typeof builder>[1]) {
  const b = builder(root, o);
  await expect(b.build()).rejects.toThrow(message);
  expect(compiled(b.commands)).toEqual([]);
  expect(left(b.out)).toEqual([]);
}

building("a release holds the files of the plan's layout, and its manifest lists every one of them and nothing else", async () => {
  const { root } = await repository();
  const b = builder(root);
  const dir = await b.build();
  expect(dir).toBe(join(b.out, VERSION));
  expect(left(b.out)).toEqual([VERSION]);

  const manifest = readFileSync(join(dir, "release.txt"), "utf8");
  const m = parseManifest(manifest);
  expect(m).toMatchObject({ version: VERSION, commit: await git(root, "rev-parse", "HEAD"), opencode: "2.5.1", schema: 3 });
  expect(readdirSync(dir).sort()).toEqual(["client", "release.txt", "service", "trust"]);
  expect(await checkFiles(dir, m, ["client", "service", "trust"])).toEqual({ ok: true });

  const platforms = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64"];
  const paths = m.files.map((f) => f.path);
  expect(paths.filter((p) => !p.startsWith("client/plugin/src/")).sort()).toEqual(
    [
      "trust/allowed_signers",
      ...platforms.map((p) => `client/${p}/irl-install${p.startsWith("windows") ? ".exe" : ""}`),
      ...["server.js", "tui.tsx", "rpc.ts"].map((p) => `client/plugin/${p}`),
      ...["irl", "irl.cmd"].map((p) => `client/launcher/${p}`),
      ...["opencode.jsonc.template", "cli.json"].map((p) => `client/config/${p}`),
      ...VSCODE_FILES.map((p) => `client/vscode/${p}`),
      ...["install.sh.template", "install.ps1.template"].map((p) => `client/bootstrap/${p}`),
      ...["irl-service.exe", "irl-setup.exe", "irl-watchdog.exe", "winsw.exe", "age.exe"].map((p) => `service/${p}`),
    ].sort(),
  );
  expect(paths).toContain("client/plugin/src/tui/index.tsx");

  // Everything comes from a copy of the commit with its own packages and cache, outside this repository.
  const install = b.places.find((p) => p.name === "install")!;
  const source = install.cwd!;
  expect(b.commands).toContainEqual([process.execPath, "install", "--frozen-lockfile"]);
  expect(source).not.toStartWith(root);
  expect(b.places.find((p) => p.name === "audit")!.cwd).toBe(source);
  expect(install.cache).toStartWith(dirname(source));
  for (const p of b.places.filter((p) => p.name === "compile")) expect(p.cache).toBe(install.cache);
  expect(existsSync(dirname(source))).toBe(false);

  const content = (path: string) => readFileSync(join(dir, path), "utf8");
  expect(content("trust/allowed_signers")).toBe(`${KEYS.join("\n")}\n`);
  expect(content("service/winsw.exe")).toBe("winsw program");
  expect(content("service/age.exe")).toBe("age program");
  for (const p of platforms) expect(content(`client/${p}/irl-install${p.startsWith("windows") ? ".exe" : ""}`)).toBe(`--target=bun-${p} ${join(source, "client/src/install.ts")}`);
  for (const [name, entry] of [["irl-service", "main.ts"], ["irl-setup", "cli/setup.ts"], ["irl-watchdog", "cli/watchdog.ts"]])
    expect(content(`service/${name}.exe`)).toBe(`--target=bun-windows-x64 ${join(source, "service/src", entry!)}`);
  for (const cmd of compiled(b.commands)) expect(cmd).toEqual(expect.arrayContaining(["--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig"]));
  // Review Focus 2: also from a Windows checkout.
  for (const path of ["release.txt", "client/launcher/irl", "client/bootstrap/install.sh.template", "client/bootstrap/install.ps1.template"]) expect(content(path)).not.toContain("\r");

  // It tells the person how to sign, and never signs.
  expect(b.commands.flat()).not.toContain("sign");
  expect(b.commands.flat().filter((a) => a.includes("ssh-keygen"))).toEqual([]);
  expect(b.printed.join("\n")).toContain(`-Y sign -f <key file> -n irl-release "${join(dir, "release.txt")}"`);
  expect(b.printed.join("\n")).toContain("-Y verify");

  await expect(b.build()).rejects.toThrow("exists already");
  expect(compiled(b.commands)).toHaveLength(9);
});

building("a release holds the tagged commit, whatever the repository's folder holds", async () => {
  const { root, write, as } = await repository();
  write("plugin/src/notes.log", "ignored by Git");
  const during = async () => {
    write("client/launcher/irl", "another commit");
    await git(root, ...as, "commit", "-q", "-a", "-m", "Another commit");
  };
  const dir = await builder(root, { during }).build();
  expect(readFileSync(join(dir, "client/launcher/irl"), "utf8")).toBe(readFileSync(join(ROOT, "client/launcher/irl"), "utf8"));
  expect(existsSync(join(dir, "client/plugin/src/notes.log"))).toBe(false);
});

building("the Git hooks and settings of the computer do not change a release", async () => {
  const { root } = await repository();
  const machine = mkdtempSync(join(temp, "machine "));
  const hooks = join(machine, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "post-checkout"), "#!/bin/sh\necho hooked > client/config/cli.json\n", { mode: 0o755 });
  const config = join(machine, "config");
  writeFileSync(config, `[core]\n\thooksPath = ${JSON.stringify(hooks)}\n\tautocrlf = true\n`);
  mkdirSync(join(machine, "git"));
  writeFileSync(join(machine, "git/attributes"), "*.json text eol=crlf\n");
  await withEnv({ GIT_CONFIG_GLOBAL: config, XDG_CONFIG_HOME: machine }, async () => {
    const cli = readFileSync(join(await builder(root).build(), "client/config/cli.json"), "utf8");
    expect(cli).toBe(readFileSync(join(ROOT, "client/config/cli.json"), "utf8").replaceAll("\r\n", "\n"));
  });
});

building("a tsconfig.json above the temporary folder does not change what the copy imports", async () => {
  const { root } = await repository();
  const above = mkdtempSync(join(temp, "above "));
  mkdirSync(join(above, "tmp"));
  writeFileSync(join(above, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths: { probe: ["./other.ts"] } } }));
  writeFileSync(join(above, "other.ts"), 'export default "other code";\n');
  let built = "";
  const during = async (source: string) => {
    // dist is ignored by Git, so the copy still counts as unchanged.
    const dist = join(source, "dist");
    mkdirSync(join(dist, "node_modules/probe"), { recursive: true });
    writeFileSync(join(dist, "node_modules/probe/index.js"), 'export default "own code";\n');
    writeFileSync(join(dist, "entry.ts"), 'import probe from "probe";\nconsole.log(probe);\n');
    built = (await spawnRun(process.execPath, ["build", join(dist, "entry.ts")])).stdout;
  };
  const tmp = join(above, "tmp");
  await withEnv({ TMPDIR: tmp, TEMP: tmp, TMP: tmp }, () => builder(root, { during }).build());
  expect(built).toContain("own code");
  expect(built).not.toContain("other code");
});

building("a tag that moves during the build leaves no release", async () => {
  const { root, as } = await repository();
  const during = async () => {
    await git(root, ...as, "commit", "-q", "--allow-empty", "-m", "Another commit");
    await git(root, ...as, "tag", "-f", `v${VERSION}`);
  };
  const b = builder(root, { during });
  await expect(b.build()).rejects.toThrow("changed during the build");
  expect(left(b.out)).toEqual([]);
});

building("another version of Bun than the repository's stops the build", async () => {
  await refuses((await repository({ files: { "package.json": '{"packageManager":"bun@0.0.1"}' } })).root, `This is Bun ${Bun.version}, and the release needs bun@0.0.1.`);
});

building("a changed or new file stops the build, also when Git is set to hide it", async () => {
  const { root, write } = await repository();
  for (const flag of ["skip-worktree", "assume-unchanged"]) {
    await git(root, "update-index", `--${flag}`, "client/config/cli.json");
    await refuses(root, "Git is set to hide changes to 1 files, such as client/config/cli.json.");
    await git(root, "update-index", `--no-${flag}`, "client/config/cli.json");
  }
  write("new.txt", "new");
  await refuses(root, "The working tree is not clean.");
  rmSync(join(root, "new.txt"));
  write("service/package.json", JSON.stringify({ version: VERSION, changed: true }));
  await refuses(root, "The working tree is not clean.");
});

building("version files that do not agree, or a commit without the version's tag, stop the build", async () => {
  await refuses((await repository({ files: { "service/package.json": '{"version":"0.4.0"}' } })).root, "The version files do not agree: service/package.json has 0.4.0, client/pin.json has 0.5.0");
  await refuses((await repository({ tag: "v0.4.0" })).root, "This commit does not carry the tag v0.5.0.");
});

building("a trust file without a key, or a pin without a SHA-256, stops the build", async () => {
  await refuses((await repository({ files: { "release/allowed_signers": "# No key yet\n" } })).root, "holds no key");
  const pins = { ...PINS, winsw: { ...PINS.winsw, sha256: null } };
  await refuses((await repository({ files: { "release/pins.json": JSON.stringify(pins) } })).root, "Record the SHA-256 of WinSW.NET461.exe 2.12.0 in release/pins.json, as docs/runbooks/release.md describes.");
});

building("a failed audit, a download that is not the pinned one and a failed compile leave no release", async () => {
  const { root } = await repository();
  await refuses(root, "bun install did not pass.", { install: 1 });
  await refuses(root, "bun audit did not pass.", { audit: 1 });
  await refuses(root, "WinSW.NET461.exe does not match its SHA-256", { downloads: { [PINS.winsw.url]: text("another program"), [PINS.age.url]: AGE } });
  await refuses(root, "age.zip does not match its SHA-256", { downloads: { [PINS.winsw.url]: WINSW, [PINS.age.url]: text("another archive") } });
  await refuses(root, "age.zip could not be downloaded (HTTP 404)", { downloads: { [PINS.winsw.url]: WINSW } });
  const b = builder(root, { compile: 1 });
  await expect(b.build()).rejects.toThrow("Bun did not compile");
  expect(left(b.out)).toEqual([]);
});

test("release/pins.json names both tools of PA-314", () => {
  const pins = JSON.parse(readFileSync(join(ROOT, "release/pins.json"), "utf8"));
  expect(Object.keys(pins)).toEqual(["winsw", "age"]);
  for (const { version, url, sha256 } of Object.values<typeof PINS.winsw>(pins)) {
    expect(url).toStartWith("https://github.com/");
    expect(url).toContain(`v${version}/`);
    expect(sha256 ?? "0".repeat(64)).toMatch(/^[0-9a-f]{64}$/);
  }
});
