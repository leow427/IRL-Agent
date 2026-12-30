import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { VSCODE_FILES } from "../../client/src/setup";
import { parseManifest } from "../../shared/src/release/manifest";
import { checkFiles } from "../../shared/src/release/verify";
import { spawnRun } from "../../shared/src/run";
import { AGE, builder, git, KEYS, missing, PINS, removeTempFolder, repository, ROOT, tempFolder, text, VERSION, WINSW } from "./support";

const building = (title: string, fn: () => Promise<void>) => test.skipIf(missing !== "")(title + (missing && ` (skipped: ${missing})`), fn, 30_000);
afterAll(removeTempFolder);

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
      ...["opencode.jsonc.template", "cli.json", "irl-start/tui.js", "irl-start/server.js"].map((p) => `client/config/${p}`),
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
  const machine = mkdtempSync(join(tempFolder(), "machine "));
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
  const above = mkdtempSync(join(tempFolder(), "above "));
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

building("Ctrl+C during the build leaves neither its folder nor its temporary copy", async () => {
  const { root } = await repository();
  let copy = "";
  const exit = spyOn(process, "exit").mockImplementation((() => {
    throw new Error("ended");
  }) as never);
  // While the programs are compiled, so both folders are there.
  const program = () => {
    expect([left(b.out).length, existsSync(copy)]).toEqual([1, true]);
    expect(() => process.emit("SIGINT")).toThrow("ended");
    expect([left(b.out), existsSync(copy)]).toEqual([[], false]);
    throw new Error("stop here");
  };
  const b = builder(root, { during: async (source) => (copy = source), program });
  try {
    await expect(b.build()).rejects.toThrow("stop here");
    expect(exit).toHaveBeenCalledWith(130);
  } finally {
    exit.mockRestore();
  }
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
