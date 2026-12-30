import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { formatManifest } from "../../shared/src/release/manifest";
import { type Run, spawnRun } from "../../shared/src/run";
import { activate, replace } from "../src/home";
import { install, type InstallerDeps, OPEN_QUESTION, run, update } from "../src/install";
import { CLAUDE_QUESTION, PATH_QUESTION, type Pin, runSetup, VSCODE_QUESTION } from "../src/setup";

const signing = test.skipIf(!Bun.which("ssh-keygen"));
const posixSigning = test.skipIf(!Bun.which("ssh-keygen") || process.platform === "win32");
const title = (text: string) => (Bun.which("ssh-keygen") ? text : `${text} (skipped: ssh-keygen is not installed)`);
// Several installs with real signature checks, on a loaded runner.
const SLOW = 30_000;

const LAB = "https://irl.example.test";
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const CLIENT = join(import.meta.dir, "..");
const archiveOf = (opencode: string) => `archive ${opencode}`;

let keys: string;
let root: string;
let home: string;
let homes = 0;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "irl install "));
  keys = join(root, "keys");
  mkdirSync(keys);
  if (Bun.which("ssh-keygen")) for (const name of ["a", "b", "c", "x"]) await spawnRun("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", join(keys, name)]);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  home = join(root, `Person A ${++homes}`, ".irl-agent");
});

const signers = (names: string) => [...names].map((n) => `irl-release ${readFileSync(join(keys, n), "utf8") && readFileSync(join(keys, `${n}.pub`), "utf8").trim()}\n`).join("");

/** A signed release as the service serves it: the manifest, its signature, and a body for each path. */
interface Release {
  version: string;
  pin: Pin;
  trust: string;
  served: Map<string, Uint8Array | string>;
}

let built = 0;
async function release(version: string, o: { by?: string; trust?: string; opencode?: string; platform?: string } = {}): Promise<Release> {
  const { by = "a", trust = "ab", opencode = "2.5.1", platform = "darwin-arm64" } = o;
  const exe = platform.startsWith("windows") ? ".exe" : "";
  const files: Record<string, string> = {
    [`client/${platform}/irl-install${exe}`]: `installer ${version}`,
    "client/plugin/server.js": `// server ${version}`,
    "client/plugin/src/tui/index.tsx": "export default 1;",
    "client/launcher/irl": readFileSync(join(CLIENT, "launcher/irl"), "utf8"),
    "client/launcher/irl.cmd": readFileSync(join(CLIENT, "launcher/irl.cmd"), "utf8"),
    "client/config/opencode.jsonc.template": readFileSync(join(CLIENT, "config/opencode.jsonc.template"), "utf8"),
    "client/config/cli.json": "{}\n",
    "client/config/irl-start/tui.js": `// start ${version}`,
    "client/config/irl-start/server.js": "//",
    "client/vscode/package.json": JSON.stringify({ publisher: "irl", name: "irl-agent", version }),
    "client/vscode/LICENSE": "MIT",
    "client/vscode/README.md": "# IRL Agent",
    "client/vscode/dist/extension.js": "//",
    "service/irl-service.exe": "service",
    "trust/allowed_signers": signers(trust),
  };
  const manifest = formatManifest({ version, commit: "0".repeat(40), opencode, schema: 10, files: Object.entries(files).map(([path, data]) => ({ path, sha256: sha(data) })) });
  const path = join(root, `release-${++built}.txt`);
  writeFileSync(path, manifest);
  await spawnRun("ssh-keygen", ["-Y", "sign", "-f", join(keys, by), "-n", "irl-release", path]);
  const served = new Map<string, Uint8Array | string>([
    ["release.txt", manifest],
    [`releases/${version}/release.txt.sig`, readFileSync(`${path}.sig`)],
  ]);
  for (const [p, data] of Object.entries(files)) served.set(`releases/${version}/${p}`, data);
  const ext = platform.startsWith("linux") ? "tar.gz" : "zip";
  const pin = { irl_version: version, opencode: { version: opencode, assets: { [platform]: { file: `opencode-${platform}.${ext}`, sha256: sha(archiveOf(opencode)) } } } };
  return { version, pin, trust: signers(trust), served };
}

/** The real programs. Windows has no `ps` for the computers with macOS or Linux, so there it lists nothing. */
const check: Run = (cmd, args, o) => (cmd === "ps" && process.platform === "win32" ? Promise.resolve({ status: 0, stdout: "", stderr: "" }) : spawnRun(cmd, args, o));

/** One computer. Starting a downloaded installer runs `install` with that release's own pin and keys. */
function computer(r: Release, o: { platform?: NodeJS.Platform; answer?: string; which?: string[]; env?: Record<string, string>; terminal?: boolean } = {}) {
  // Longer than a loaded runner stalls. Only the tests of the limit set a short one.
  const state = { check, checkLimitMs: 20_000 as number | undefined, stallLimitMs: undefined as number | undefined, onQuestion: (_: string) => {}, release: r, answer: o.answer ?? "", fetched: [] as string[], commands: [] as string[][], questions: [] as string[], printed: [] as string[], installerFails: false, codeStatus: 0, stopAt: "", fetchMs: 0 };
  const platform = o.platform ?? "darwin";
  const deps = (of: Release, program: string): InstallerDeps => ({
    home,
    pin: of.pin,
    signers: of.trust,
    program,
    platform,
    arch: platform === "win32" ? "x64" : "arm64",
    env: o.env,
    terminal: o.terminal,
    check: (...command) => state.check(...command),
    checkLimitMs: state.checkLimitMs,
    stallLimitMs: state.stallLimitMs,
    fetch: async (req) => {
      state.fetched.push(req.url);
      if (state.fetchMs) await Bun.sleep(state.fetchMs);
      const opencode = /^https:\/\/github\.com\/anomalyco\/opencode\/releases\/download\/v([\d.]+)\//.exec(req.url)?.[1];
      if (opencode) return new Response(archiveOf(opencode));
      const url = new URL(req.url);
      expect(url.pathname).toStartWith("/install/");
      const body = state.release.served.get(url.pathname.slice("/install/".length));
      return body === undefined ? new Response("", { status: 404 }) : new Response(body as string);
    },
    prompt: async (q) => {
      state.questions.push(q);
      state.onQuestion(q);
      if (q === state.stopAt) throw new Error("stopped");
      return state.answer;
    },
    which: (name) => ((o.which ?? ["claude", "code"]).includes(name) ? `/bin/${name}` : null),
    print: (line) => void state.printed.push(line),
    run: async (cmd, cwd) => {
      state.commands.push(cmd);
      if (cmd[0] === state.stopAt) throw new Error("stopped");
      if (cmd[0] === "unzip" || cmd[0] === "tar") writeFileSync(join(cmd.at(-1)!, "opencode"), "#!/bin/sh\nenv\n");
      if (cmd[0]!.endsWith("tar.exe")) writeFileSync(join(cwd!, "opencode.exe"), "binary");
      if (cmd[0] === "/bin/code") return state.codeStatus;
      if (!/irl-install(\.exe)?$/.test(cmd[0]!)) return 0;
      if (state.installerFails) return 3;
      return run(deps(state.release, cmd[0]!), cmd.slice(1)).catch((e: Error) => (state.printed.push(e.message), 1));
    },
  });
  const paths = () => {
    const dir = mkdtempSync(join(root, "bootstrap-"));
    const path = (name: string) => join(dir, name);
    writeFileSync(path("release.txt"), state.release.served.get("release.txt")!);
    writeFileSync(path("release.txt.sig"), state.release.served.get(`releases/${state.release.version}/release.txt.sig`)!);
    const program = path("irl-install");
    writeFileSync(program, [...state.release.served].find(([p]) => /irl-install(\.exe)?$/.test(p))![1]);
    return { program, o: { service: LAB, manifest: path("release.txt"), signature: path("release.txt.sig") } };
  };
  return {
    state,
    /** What the bootstrap does. */
    install: (of = state.release, auto = false) => {
      const { program, o } = paths();
      return install(deps(of, program), { ...o, auto });
    },
    /** What `irl-update` with these arguments does. Its own pin and keys play no part. */
    update: (...argv: string[]) => run(deps(r, join(home, "bin", platform === "win32" ? "irl-update.exe" : "irl-update")), argv),
  };
}

const text = (path: string) => readFileSync(join(home, path), "utf8");
const record = () => JSON.parse(text("install.json"));
const config = () => JSON.parse(text("config/opencode.jsonc"));
/** Every file under IRL_HOME with its content. */
const snapshot = () =>
  Object.fromEntries(
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort()
      .map((p) => [p.slice(home.length + 1).split(sep).join("/"), readFileSync(p, "utf8")]),
  );

signing(title("a signed release installs into an empty home, and irl-update comes from the installer"), async () => {
  const c = computer(await release("0.5.0"), { which: ["code"], answer: "y" });
  expect(await c.install()).toBe(0);
  expect(record()).toEqual({ version: "0.5.0", opencode: "2.5.1", service_url: LAB, platform: "darwin-arm64", vscode: true, previous: null });
  expect(config().plugins[0]).toMatchObject({ package: join(home, "plugin/0.5.0"), options: { service_url: LAB, client_version: "0.5.0" } });
  expect(text("plugin/0.5.0/server.js")).toBe("// server 0.5.0");
  expect(text("trust/allowed_signers")).toBe(signers("ab").replace(/ \n/g, "\n"));
  expect(text("bin/irl-update")).toBe("installer 0.5.0");
  expect(c.state.questions).toEqual([CLAUDE_QUESTION, VSCODE_QUESTION]);
  expect(c.state.commands).toContainEqual(["/bin/code", "--install-extension", join(home, "vscode/irl.irl-agent-0.5.0.vsix")]);
  // Only what the client needs is downloaded.
  expect(c.state.fetched.filter((u) => u.includes("/service/") || u.includes("irl-install"))).toEqual([]);
  if (process.platform === "win32") return;
  const r = Bun.spawnSync(["sh", join(home, "bin/irl")], { env: { HOME: root, PATH: "/usr/bin:/bin" } });
  expect(r.stdout.toString()).toContain(`IRL_DATA_DIR=${home}/data/irl`);
}, SLOW);

signing(title("an untrusted key is refused before anything is downloaded"), async () => {
  const c = computer({ ...(await release("0.5.0", { by: "x" })) });
  await expect(c.install()).rejects.toThrow("The release signature did not verify.");
  expect(c.state.fetched).toEqual([]);
  expect(existsSync(home)).toBe(false);
}, SLOW);

signing(title("an installer refuses a release it does not belong to"), async () => {
  const c = computer(await release("0.5.0"));
  for (const other of [await release("0.5.1"), await release("0.5.0", { opencode: "2.6.0" })]) await expect(c.install(other)).rejects.toThrow("does not belong to the signed release");
  // The program itself differs from the one the manifest lists.
  c.state.release.served.set("releases/0.5.0/client/darwin-arm64/irl-install", "changed");
  await expect(c.install()).rejects.toThrow("does not belong to the signed release");
  expect(existsSync(home)).toBe(false);
}, SLOW);

signing(title("irl-update installs a newer release, asks nothing and keeps the person's files"), async () => {
  const c = computer(await release("0.5.0"), { answer: "y", which: [] });
  await c.install();
  for (const [path, data] of [["data/irl/device", "key"], ["state/s", "s"], ["cache/c", "c"], ["config/opencode.json", '{"own":1}'], ["config/cli.json", '{"theme":"own"}']] as const) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), data);
  }
  const own = () => Object.entries(snapshot()).filter(([p]) => /^(data|state|cache)\/|^config\/(opencode|cli)\.json$/.test(p));
  const before = own();
  expect(before).toHaveLength(5);

  c.state.questions = [];
  c.state.printed = [];
  c.state.fetched = [];
  c.state.release = await release("0.6.0", { opencode: "2.6.0" });
  expect(await c.update()).toBe(0);
  expect(record()).toMatchObject({ version: "0.6.0", opencode: "2.6.0", vscode: true, previous: { version: "0.5.0", opencode: "2.5.1" } });
  expect(c.state.questions).toEqual([]);
  // The earlier yes to VS Code stands.
  expect(existsSync(join(home, "vscode/irl.irl-agent-0.6.0.vsix"))).toBe(true);
  expect(c.state.printed[0]).toBe("Downloading IRL Agent 0.6.0.");
  expect(c.state.printed.at(-1)).toBe("IRL Agent 0.6.0 is installed.");
  expect(own()).toEqual(before);
  expect(text("bin/irl-update")).toBe("installer 0.6.0");
  expect(text("bin/irl")).toContain("/opencode/2.6.0/opencode");

  // With the same OpenCode only the plugin is new, and the version before the last one goes.
  c.state.fetched = [];
  c.state.release = await release("0.7.0", { opencode: "2.6.0" });
  expect(await c.update()).toBe(0);
  expect(c.state.fetched.filter((u) => u.includes("github.com"))).toEqual([]);
  expect(readdirSync(join(home, "plugin")).sort()).toEqual(["0.6.0", "0.7.0"]);
  expect(readdirSync(join(home, "opencode"))).toEqual(["2.6.0"]);

  c.state.fetched = [];
  c.state.printed = [];
  expect(await c.update()).toBe(0);
  expect(c.state.printed).toEqual(["IRL Agent 0.7.0 is up to date."]);
  expect(c.state.fetched).toEqual([`${LAB}/install/release.txt`, `${LAB}/install/releases/0.7.0/release.txt.sig`]);
}, SLOW);

signing(title("a changed file or a redirect stops an update, and the installed version stays whole"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const before = snapshot();
  for (const path of ["client/plugin/src/tui/index.tsx", "client/launcher/irl", "client/vscode/LICENSE", "trust/allowed_signers", "client/darwin-arm64/irl-install"]) {
    c.state.release = await release("0.6.0", { opencode: "2.6.0" });
    c.state.release.served.set(`releases/0.6.0/${path}`, "changed");
    const r = await c.update().catch((e: Error) => e.message);
    expect(r === 1 ? c.state.printed.at(-1) : r).toBe(`${path} does not match the signed release. Nothing was changed.`);
    expect(snapshot()).toEqual(before);
  }
  // The last one stopped at the installer itself, and the person was told of the download before it.
  expect(c.state.printed.at(-1)).toBe("Downloading IRL Agent 0.6.0.");
  // A download of OpenCode that differs from the pin.
  c.state.release = await release("0.6.0", { opencode: "2.6.0" });
  c.state.release.pin.opencode.assets["darwin-arm64"]!.sha256 = sha("another");
  expect(await c.update()).toBe(1);
  expect(snapshot()).toEqual(before);

  // Against a real server, because a fetch that follows redirects would never show one.
  const target = await release("0.6.0");
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      return path.startsWith("/install/") ? Response.redirect(path.replace("/install/", "/elsewhere/"), 302) : new Response(target.served.get(path.slice("/elsewhere/".length)) as string);
    },
  });
  try {
    const deps = { home, pin: target.pin, signers: target.trust, program: "", check: spawnRun, fetch: (r: Request) => fetch(r), prompt: async () => "", run: async () => 0, which: () => null, print: () => {} };
    await expect(update(deps, { service: `http://127.0.0.1:${server.port}` })).rejects.toThrow("HTTP 302");
  } finally {
    await server.stop(true);
  }
  expect(snapshot()).toEqual(before);
}, SLOW);

signing(title("an install interrupted before the switch leaves the installed version whole, and the next one finishes"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const before = snapshot();
  c.state.release = await release("0.6.0", { opencode: "2.6.0" });
  // A folder in the way of a new file stops the install as it begins to switch. Neither file may change alone.
  for (const blocked of ["config/opencode.jsonc.new", "bin/irl.new"]) {
    mkdirSync(join(home, blocked));
    expect(await c.update()).toBe(1);
    rmSync(join(home, blocked), { recursive: true });
    for (const path of ["bin/irl", "bin/irl-update", "config/opencode.jsonc", "install.json", "plugin/0.5.0/server.js", "opencode/2.5.1/opencode"]) expect(text(path), path).toBe(before[path]!);
  }
  expect(await c.update()).toBe(0);
  expect(record()).toMatchObject({ version: "0.6.0", previous: { version: "0.5.0" } });
}, SLOW);

signing(title("a server that offers its own keys, an older release, and a failed new installer change nothing"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const before = snapshot();
  c.state.release = await release("0.6.0", { by: "x", trust: "xa" });
  await expect(c.update()).rejects.toThrow("The release signature did not verify.");
  // The one-liner of such a server meets the installed keys too.
  await expect(c.install()).rejects.toThrow("The release signature did not verify.");

  c.state.release = await release("0.4.0");
  expect(await c.update()).toBe(1);
  expect(c.state.printed.at(-1)).toBe("The lab's release 0.4.0 is older than this installation (0.5.0). Nothing was changed.");
  expect(await c.install()).toBe(1);
  expect(c.state.printed.at(-1)).toBe("The lab's release 0.4.0 is older than this installation (0.5.0). Nothing was changed.");

  c.state.release = await release("0.6.0");
  c.state.installerFails = true;
  expect(await c.update()).toBe(3);
  expect(snapshot()).toEqual(before);
  // Without its own keys an installation trusts nothing.
  rmSync(join(home, "trust"), { recursive: true });
  await expect(c.update()).rejects.toThrow("The release signature did not verify.");
}, SLOW);

signing(title("one of two keys is replaced, also for a laptop that skipped the replacing release"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  // Key a stays and signs. Key c replaces key b. This laptop skips 0.6.0.
  await release("0.6.0", { by: "a", trust: "ac" });
  c.state.release = await release("0.7.0", { by: "a", trust: "ac" });
  expect(await c.update()).toBe(0);
  c.state.release = await release("0.8.0", { by: "b", trust: "ab" });
  await expect(c.update()).rejects.toThrow("The release signature did not verify.");
  c.state.release = await release("0.8.0", { by: "c", trust: "ac" });
  expect(await c.update()).toBe(0);
  // The same version again never changes the keys.
  c.state.release = await release("0.8.0", { by: "c", trust: "cb" });
  expect(await c.install()).toBe(0);
  expect(text("trust/allowed_signers")).not.toContain(readFileSync(join(keys, "b.pub"), "utf8").split(" ")[1]!);
}, SLOW);

signing(title("after both keys are replaced, irl-update works again once the person has written the new keys into the trust file"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  mkdirSync(join(home, "data"), { recursive: true });
  writeFileSync(join(home, "data/conversations"), "kept");
  c.state.release = await release("0.6.0", { by: "c", trust: "cx" });
  await expect(c.update()).rejects.toThrow("The release signature did not verify.");
  // As PowerShell's Set-Content writes it.
  writeFileSync(join(home, "trust/allowed_signers"), signers("cx").replace(/ ?\n/g, "\r\n"));
  expect(await c.update()).toBe(0);
  expect(record().version).toBe("0.6.0");
  expect(text("data/conversations")).toBe("kept");
  expect(text("trust/allowed_signers")).toBe(signers("cx").replace(/ \n/g, "\n"));
}, SLOW);

signing(title("irl-update --previous goes back without the network, and irl-update returns to the newest release"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  expect(await c.update("--previous")).toBe(1);
  expect(c.state.printed.at(-1)).toBe("No earlier version is kept on this computer.");
  c.state.release = await release("0.6.0", { opencode: "2.6.0" });
  await c.update();
  c.state.fetched = [];
  expect(await c.update("--previous")).toBe(0);
  expect(c.state.fetched).toEqual([]);
  expect(c.state.printed.at(-1)).toBe("IRL Agent is back on 0.5.0. Run irl-update to return to the newest release.");
  expect(record()).toMatchObject({ version: "0.5.0", opencode: "2.5.1", previous: { version: "0.6.0" } });
  expect(config().plugins[0]).toMatchObject({ package: join(home, "plugin/0.5.0"), options: { client_version: "0.5.0" } });
  expect(text("bin/irl")).toContain("/opencode/2.5.1/opencode");
  expect(await c.update("--previous")).toBe(1);
  expect(await c.update()).toBe(0);
  expect(record()).toMatchObject({ version: "0.6.0", previous: { version: "0.5.0" } });
}, SLOW);

signing(title("after --previous an older release than the newest installed one stays refused, so a replaced key never returns"), async () => {
  const c = computer(await release("1.0.0"));
  await c.install();
  // Key c replaces the stolen key b.
  const newest = await release("2.0.0", { trust: "ac" });
  c.state.release = newest;
  expect(await c.update()).toBe(0);
  expect(await c.update("--previous")).toBe(0);
  c.state.release = await release("1.5.0", { trust: "ab" });
  const before = snapshot();
  for (const attempt of [() => c.update(), () => c.install()]) {
    expect(await attempt()).toBe(1);
    expect(c.state.printed.at(-1)).toBe("The lab's release 1.5.0 is older than this installation (2.0.0). Nothing was changed.");
  }
  expect(snapshot()).toEqual(before);
  // Installing the version it runs again does not forget the newest one, even when that one's files are gone.
  rmSync(join(home, "plugin/2.0.0"), { recursive: true });
  c.state.release = await release("1.0.0");
  expect(await c.install()).toBe(0);
  c.state.release = await release("1.5.0", { trust: "ab" });
  expect(await c.update()).toBe(1);
  c.state.release = await release("9.0.0", { by: "b" });
  await expect(c.update()).rejects.toThrow("The release signature did not verify.");
  c.state.release = newest;
  expect(await c.update()).toBe(0);
  expect(record()).toMatchObject({ version: "2.0.0", previous: { version: "1.0.0" } });
}, SLOW);

signing(title("a first install stopped at the questions is finished by the next run"), async () => {
  for (const finish of ["install", "update"] as const) {
    home = join(root, `stopped ${finish}`, ".irl-agent");
    const c = computer(await release("0.5.0", { platform: "windows-x64" }), { platform: "win32", which: ["claude", "code"] });
    c.state.stopAt = VSCODE_QUESTION;
    await expect(c.install()).rejects.toThrow("stopped");
    expect(record().vscode).toBeNull();
    c.state.stopAt = "";
    c.state.questions = [];
    c.state.commands = [];
    expect(await c[finish]()).toBe(0);
    expect(c.state.questions).toEqual([VSCODE_QUESTION]);
    expect(c.state.commands.some((cmd) => cmd[0]!.includes("powershell"))).toBe(true);
    expect(c.state.printed.at(-1)).toBe("Open a new terminal, then run irl.");
    expect(record().vscode).toBe(false);
    c.state.questions = [];
    expect(await c.update()).toBe(0);
    expect(c.state.questions).toEqual([]);
  }
}, SLOW);

signing(title("a first install stopped while VS Code takes the extension is finished by the next run"), async () => {
  const c = computer(await release("0.5.0"), { answer: "y" });
  c.state.stopAt = "/bin/code";
  await expect(c.install()).rejects.toThrow("stopped");
  expect(record().vscode).toBeNull();
  c.state.stopAt = "";
  expect(await c.update()).toBe(0);
  expect(record().vscode).toBe(true);
}, SLOW);

signing(title("irl-update finishes a --previous that stopped before install.json was written"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  c.state.release = await release("0.6.0", { opencode: "2.6.0" });
  await c.update();
  const before = snapshot();
  activate(home, { version: "0.5.0", opencode: "2.5.1", service_url: LAB }, "darwin");
  expect(snapshot()).not.toEqual(before);
  expect(await c.update()).toBe(0);
  expect(c.state.printed.at(-1)).toBe("IRL Agent 0.6.0 is up to date.");
  expect(snapshot()).toEqual(before);
}, SLOW);

test("a folder that cannot take its place leaves the old one there", () => {
  const to = join(root, "replaced");
  mkdirSync(to);
  writeFileSync(join(to, "file"), "old");
  expect(() => replace(join(root, "missing"), to)).toThrow("ENOENT");
  expect(readFileSync(join(to, "file"), "utf8")).toBe("old");
  expect(existsSync(`${to}.old`)).toBe(false);
});

test("the launcher of another window that gives the updater its name back in the middle of the swap does not stop it", () => {
  const to = join(root, "swap/irl-update.exe");
  mkdirSync(dirname(to));
  writeFileSync(to, "old");
  writeFileSync(`${to}.new`, "new");
  const real = renameSync;
  let held = 2;
  // Windows: a virus scanner holds the new file, irl.cmd renames the old one back and starts it, and nothing replaces a running program.
  const spy = spyOn(fs, "renameSync").mockImplementation((from, at) => {
    if (from === `${to}.new` && held-- > 0 && existsSync(`${to}.old`)) real(`${to}.old`, to);
    if (from === `${to}.new` && existsSync(to)) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    real(from, at);
  });
  const { platform } = process;
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    replace(`${to}.new`, to);
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    spy.mockRestore();
  }
  expect([readFileSync(to, "utf8"), readdirSync(dirname(to))]).toEqual(["new", ["irl-update.exe"]]);
});

signing(title("irl-update --service saves a new address, also for an equal version"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  expect(await c.update("--service", "https://new.example.test")).toBe(0);
  expect(c.state.printed.at(-1)).toBe("IRL Agent 0.5.0 is up to date.");
  expect(record().service_url).toBe("https://new.example.test");
  expect(config().providers.irl.settings.baseURL).toBe("https://new.example.test/v1");
  expect(config().plugins[0].options.service_url).toBe("https://new.example.test");
  c.state.fetched = [];
  c.state.release = await release("0.6.0");
  expect(await c.update("--service", "https://third.example.test/")).toBe(0);
  expect(record().service_url).toBe("https://third.example.test");
  expect(c.state.fetched.every((u) => u.startsWith("https://third.example.test/"))).toBe(true);
  await expect(c.update("--service", "http://plain.example.test")).rejects.toThrow("https");
}, SLOW);

signing(title("an installation of the setup script is taken over in place"), async () => {
  const r = await release("0.5.0");
  const c = computer(r);
  // The layout that Phases 3 and 4 wrote.
  const old: Record<string, string> = {
    "plugin/server.js": "old",
    "plugin/tui.tsx": "old",
    "plugin/rpc.ts": "old",
    "plugin/src/rpc.ts": "old",
    "opencode/2.5.1/opencode": "old",
    "bin/irl": "old",
    "config/opencode.jsonc": "{}",
    "config/opencode.json": '{"own":1}',
    "config/cli.json": '{"theme":"own"}',
    "data/irl/device": "key",
    "state/s": "s",
    "cache/c": "c",
  };
  for (const [path, data] of Object.entries(old)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), data);
  }
  expect(await c.update()).toBe(1);
  expect(c.state.printed).toEqual(["This installation was made from the repository. Update it with the setup script."]);
  expect(snapshot()).toEqual(old);
  expect(await c.install()).toBe(0);
  expect(readdirSync(join(home, "plugin"))).toEqual(["0.5.0"]);
  const after = snapshot();
  for (const kept of ["config/opencode.json", "config/cli.json", "data/irl/device", "state/s", "cache/c"]) expect(after[kept], kept).toBe(old[kept]!);
  expect(record().previous).toBeNull();
}, SLOW);

signing(title("the setup script takes an installation back, and irl-update then leaves it alone"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const pluginDir = join(root, `plugin-${homes}`);
  mkdirSync(join(pluginDir, "src"), { recursive: true });
  mkdirSync(join(pluginDir, "dist"));
  writeFileSync(join(pluginDir, "dist/server.js"), "dev");
  const r = await release("0.3.0");
  await runSetup({
    serviceUrl: LAB, home, pin: r.pin, pluginDir, platform: "darwin", arch: "arm64",
    fetch: async () => new Response(archiveOf("2.5.1")),
    prompt: async () => "", which: () => "/bin/claude", print: () => {},
    run: async (cmd) => (cmd[0] === "unzip" && writeFileSync(join(cmd.at(-1)!, "opencode"), "new"), 0),
  });
  expect(config().plugins[0].package).toBe(join(home, "plugin/0.3.0"));
  expect(await c.update()).toBe(1);
}, SLOW);

signing(title("on Windows an update replaces irl-update.exe by renaming it, and installs irl.cmd"), async () => {
  const c = computer(await release("0.5.0", { platform: "windows-x64" }), { platform: "win32" });
  expect(await c.install()).toBe(0);
  expect(Object.keys(snapshot()).filter((p) => /^(bin|opencode)\//.test(p))).toEqual(["bin/irl-update.exe", "bin/irl.cmd", "opencode/2.5.1/opencode.exe"]);
  expect(record().platform).toBe("windows-x64");
  writeFileSync(join(home, "bin/irl-update.exe.old"), "left by the last update");
  c.state.commands = [];
  c.state.release = await release("0.6.0", { platform: "windows-x64" });
  expect(await c.update()).toBe(0);
  expect(readdirSync(join(home, "bin")).sort()).toEqual(["irl-update.exe", "irl.cmd"]);
  expect(text("bin/irl-update.exe")).toBe("installer 0.6.0");
  // PATH is changed at the first install only.
  expect(c.state.commands.filter((cmd) => cmd[0]!.includes("powershell"))).toEqual([]);
}, SLOW);

test("the command line refuses half a set of options", async () => {
  const deps = { pin: {} as Pin } as InstallerDeps;
  for (const argv of [["--manifest", "x"], ["--service", LAB, "--signature", "x"], ["--service", LAB, "--manifest", "m", "--signature", "s", "--previous"]]) await expect(run({ ...deps, program: join(root, "x/bin/irl-update") }, argv)).rejects.toThrow("Usage:");
  await expect(run({ ...deps, program: join(root, "x/bin/irl-update") }, ["--previous", "--service", LAB])).rejects.toThrow("without --service");
  for (const argv of [["--auto", "--previous"], ["--auto", "--remove-path"], ["--auto", "--service", LAB]]) await expect(run({ ...deps, program: join(root, "x/bin/irl-update") }, argv)).rejects.toThrow("Use --auto alone.");
});

signing(title("PA-445: a signature check that does not end changes nothing and says where to try again"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const before = snapshot();
  c.state.release = await release("0.6.0");
  c.state.check = () => new Promise(() => {});
  c.state.checkLimitMs = 50;
  await expect(c.update()).rejects.toThrow("Nothing was changed. Try again in a terminal on this computer itself, not over SSH.");
  expect(snapshot()).toEqual(before);
}, SLOW);

signing(title("PA-441: while irl is open an update, an older version and a new address wait for a yes, and otherwise nothing is asked"), async () => {
  const windows = process.platform === "win32";
  // `ps` escapes such letters in a C locale, which a shell without a language has.
  home = join(root, `Zoë ${++homes}`, ".irl-agent");
  const r = await release("0.5.0", windows ? { platform: "windows-x64" } : {});
  const c = computer(r, { platform: windows ? "win32" : "darwin" });
  c.state.check = (cmd, args, o) => spawnRun(cmd, args, { ...o, env: { LC_ALL: "C", ...o?.env } });
  await c.install();
  c.state.printed = [];
  const steps: string[][] = [[], ["--previous"], ["--service", "https://other.example.test"]];
  // A real program that runs from this installation's folder.
  const program = join(home, "opencode/2.5.1", windows ? "opencode.exe" : "opencode");
  rmSync(program);
  copyFileSync(process.execPath, program);
  chmodSync(program, 0o755);
  const open = () => Bun.spawn([program, "-e", "console.log(1); setInterval(() => {}, 1000)"], { stdout: "pipe", env: { ...process.env } });
  c.state.release = await release("0.6.0", windows ? { platform: "windows-x64" } : {});
  for (const step of steps) {
    c.state.questions = [];
    c.state.answer = "";
    const child = open();
    try {
      await child.stdout.getReader().read();
      const before = { record: record(), config: config() };
      expect(await c.update(...step), step.join(" ")).toBe(1);
      expect({ record: record(), config: config() }).toEqual(before);
      expect(c.state.questions).toEqual([OPEN_QUESTION]);
      // Only a newer release is downloaded.
      const downloading = step.length === 0 ? ["Downloading IRL Agent 0.6.0."] : [];
      expect(c.state.printed.splice(0)).toEqual([...downloading, "IRL Agent is open on this computer.", "Nothing was changed. Close irl, then run the same command again."]);
      // On Windows a running program's folder cannot be replaced, which these versions share.
      c.state.answer = "y";
      expect(await c.update(...step), step.join(" ")).toBe(0);
      expect(c.state.questions).toEqual([OPEN_QUESTION, OPEN_QUESTION]);
      // Up to date at the same address: an open window has nothing to load.
      if (step[0] === "--service") {
        expect(await c.update()).toBe(0);
        expect(c.state.questions).toHaveLength(2);
      }
    } finally {
      child.kill();
      await child.exited;
    }
    // Closed again: back to the newest version, without a question.
    c.state.questions = [];
    expect(await c.update()).toBe(0);
    expect(c.state.questions).toEqual([]);
    c.state.printed = [];
  }
}, SLOW);

signing(title("PA-441: without ps the update asks too, and an irl of another installation does not count"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  c.state.release = await release("0.6.0");
  c.state.printed = [];
  const ps = (stdout: string, status = 0): Run => (cmd, args, o) => (cmd === "ps" ? Promise.resolve({ status, stdout, stderr: "" }) : spawnRun(cmd, args, o));
  c.state.check = ps("", 127);
  expect(await c.update()).toBe(1);
  expect(c.state.printed).toEqual(["Downloading IRL Agent 0.6.0.", "IRL Agent may be open on this computer.", "Nothing was changed. Close irl, then run the same command again."]);
  // One that hangs tells as little.
  c.state.check = (cmd, args, o) => (cmd === "ps" ? new Promise(() => {}) : spawnRun(cmd, args, o));
  c.state.checkLimitMs = 2000;
  expect(await c.update()).toBe(1);
  expect(c.state.printed.splice(0)).toContain("IRL Agent may be open on this computer.");
  c.state.checkLimitMs = undefined;
  if (process.platform === "win32") return;
  // Opened while the release was downloaded, and started through a link to the folder.
  symlinkSync(dirname(home), `${dirname(home)} link`);
  c.state.fetched = [];
  c.state.questions = [];
  c.state.check = (cmd, args, o) => ps(c.state.fetched.some((u) => u.endsWith("/server.js")) ? `${dirname(home)} link/.irl-agent/opencode/2.5.1/opencode --standalone\n` : "")(cmd, args, o);
  const before = snapshot();
  expect(await c.update()).toBe(1);
  expect([c.state.questions, snapshot()]).toEqual([[OPEN_QUESTION], before]);
  c.state.questions = [];
  c.state.check = ps(`/home/other/.irl-agent/opencode/2.5.1/opencode\nvi ${home}/opencode/2.5.1/opencode\n${home}/bin/irl-update\n`);
  expect(await c.update()).toBe(0);
  expect(c.state.questions).toEqual([]);
}, SLOW);

/** `ps` that prints this, or fails. ssh-keygen stays the real one. */
const ps = (stdout: string, status = 0): Run => (cmd, args, o) => (cmd === "ps" ? Promise.resolve({ status, stdout, stderr: "" }) : spawnRun(cmd, args, o));
/** An `irl` of this installation that is open. The Windows way to find one has its own test above. */
const openIrl = () => ps(`${home}/opencode/2.5.1/opencode --standalone\n`);
const WAITING = "Another window is updating IRL Agent. This one waits for it. Press Ctrl+C to stop waiting.";
/** Notes the version whose automatic install failed. */
const failed = () => join(home, "trust/irl-update.failed");
const UPDATING = (version: string) => `Updating IRL Agent to ${version}. Press Ctrl+C to skip it this time.`;

signing(title("D-64: --auto installs a newer release without a question, and a check that finds none is silent and starts no program"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  Object.assign(c.state, { questions: [], printed: [], fetched: [], commands: [], release: await release("0.6.0", { opencode: "2.6.0" }) });
  expect(await c.update("--auto")).toBe(0);
  expect(record()).toMatchObject({ version: "0.6.0", opencode: "2.6.0", previous: { version: "0.5.0" } });
  expect(c.state.questions).toEqual([]);
  expect(c.state.printed).toEqual([UPDATING("0.6.0"), "IRL Agent 0.6.0 is installed."]);
  expect(c.state.commands.find((cmd) => cmd[0]!.endsWith("irl-install"))!.at(-1)).toBe("--auto");

  const before = snapshot();
  c.state.check = () => Promise.reject(new Error("no program is needed"));
  // An equal release, and an older one.
  for (const same of [c.state.release, await release("0.4.0")]) {
    Object.assign(c.state, { printed: [], fetched: [], release: same });
    expect(await c.update("--auto")).toBe(1);
    expect([c.state.printed, c.state.fetched]).toEqual([[], [`${LAB}/install/release.txt`]]);
  }
  expect(snapshot()).toEqual(before);
}, SLOW);

signing(title("D-64: after --previous, --auto leaves the release that the person left, and installs a newer one"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  c.state.release = await release("0.6.0");
  await c.update();
  await c.update("--previous");
  c.state.printed = [];
  expect(await c.update("--auto")).toBe(1);
  expect([record().version, c.state.printed]).toEqual(["0.5.0", []]);
  c.state.release = await release("0.7.0");
  expect(await c.update("--auto")).toBe(0);
  expect(record()).toMatchObject({ version: "0.7.0", previous: { version: "0.5.0" } });
}, SLOW);

signing(title("D-64: --auto names the cause of a failure in one line, says nothing offline, and changes nothing"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const newer = await release("0.6.0");
  const broken = (path: string, body?: string) => {
    const served = new Map(newer.served);
    if (body === undefined) served.delete(path);
    else served.set(path, body);
    return { ...newer, served };
  };
  const before = snapshot();
  const cases: [Release, string[]][] = [
    [broken("release.txt"), ["IRL Agent was not updated. The lab service did not send release.txt (HTTP 404). Nothing was changed."]],
    [broken("release.txt", "<html>"), ["IRL Agent was not updated. The release signature did not verify. Nothing was changed."]],
    [await release("0.6.0", { by: "x", trust: "xa" }), ["IRL Agent was not updated. The release signature did not verify. Nothing was changed."]],
    [broken("releases/0.6.0/client/darwin-arm64/irl-install", "changed"), [UPDATING("0.6.0"), "IRL Agent was not updated. client/darwin-arm64/irl-install does not match the signed release. Nothing was changed. It is tried again tomorrow, or at once with irl-update."]],
    [broken("releases/0.6.0/client/plugin/server.js", "changed"), [UPDATING("0.6.0"), "IRL Agent was not updated. client/plugin/server.js does not match the signed release. Nothing was changed. It is tried again tomorrow, or at once with irl-update."]],
  ];
  for (const [bad, said] of cases) {
    Object.assign(c.state, { release: bad, printed: [] });
    expect(await c.update("--auto")).toBe(1);
    expect(c.state.printed).toEqual(said);
    // Only a failure after the check is remembered.
    expect(existsSync(failed())).toBe(said.length === 2);
    rmSync(failed(), { force: true });
    expect(snapshot()).toEqual(before);
  }
  // A signature check that does not end is cut short too.
  Object.assign(c.state, { release: newer, printed: [], check: () => new Promise(() => {}), checkLimitMs: 300 });
  expect(await c.update("--auto")).toBe(1);
  expect(c.state.printed).toHaveLength(1);
  expect(c.state.printed[0]).toStartWith("IRL Agent was not updated. ssh-keygen did not finish");

  // Real connections: a service that never answers, one that stops in the middle, one that redirects, and none at all.
  const printed: string[] = [];
  const deps: InstallerDeps = { home, pin: newer.pin, signers: newer.trust, program: join(home, "bin/irl-update"), check: spawnRun, fetch: (r) => fetch(r), prompt: async () => "", run: async () => 0, which: () => null, print: (l) => void printed.push(l) };
  const against = async (answer: (() => Response | Promise<Response>) | null, checkLimitMs = 20_000) => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer ?? (() => new Response()) });
    if (!answer) await server.stop(true);
    writeFileSync(join(home, "install.json"), JSON.stringify({ ...record(), service_url: `http://127.0.0.1:${server.port}` }));
    try {
      const start = performance.now();
      expect(await run({ ...deps, checkLimitMs }, ["--auto"])).toBe(1);
      // Without the limit, the first two would not end at all.
      expect(performance.now() - start).toBeLessThan(15_000);
      return printed.splice(0);
    } finally {
      await server.stop(true);
    }
  };
  expect(await against(() => new Promise(() => {}), 300)).toEqual([]);
  expect(await against(() => new Response(new ReadableStream({ start: (s) => s.enqueue(new TextEncoder().encode("irl-release 1\n")) })), 300)).toEqual([]);
  expect(await against(null)).toEqual([]);
  expect(await against(() => Response.redirect("/elsewhere", 302))).toEqual(["IRL Agent was not updated. The lab service did not send release.txt (HTTP 302). Nothing was changed."]);
}, SLOW);

signing(title("D-64: --auto neither installs nor asks while a program of this installation really runs, and installs once it has ended"), async () => {
  const windows = process.platform === "win32";
  const platform = windows ? "windows-x64" : "darwin-arm64";
  const c = computer(await release("0.5.0", { platform }), { platform: windows ? "win32" : "darwin" });
  await c.install();
  const program = join(home, "opencode/2.5.1", windows ? "opencode.exe" : "opencode");
  rmSync(program);
  copyFileSync(process.execPath, program);
  chmodSync(program, 0o755);
  Object.assign(c.state, { questions: [], printed: [], fetched: [], release: await release("0.6.0", { platform }) });
  const child = Bun.spawn([program, "-e", "console.log(1); setInterval(() => {}, 1000)"], { stdout: "pipe", env: { ...process.env } });
  try {
    await child.stdout.getReader().read();
    expect(await c.update("--auto")).toBe(1);
    expect([record().version, c.state.printed, c.state.questions]).toEqual(["0.5.0", [], []]);
    expect(c.state.fetched.some((u) => u.includes("irl-install"))).toBe(false);
  } finally {
    child.kill();
    await child.exited;
  }
  expect(await c.update("--auto")).toBe(0);
  expect([record().version, c.state.questions]).toEqual(["0.6.0", []]);
}, SLOW);

posixSigning(title("D-64: --auto neither installs nor asks while ps names an open irl, or cannot tell"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const before = snapshot();
  Object.assign(c.state, { questions: [], release: await release("0.6.0") });
  for (const check of [openIrl(), ps("", 127)]) {
    Object.assign(c.state, { printed: [], fetched: [], check });
    expect(await c.update("--auto")).toBe(1);
    expect(c.state.printed).toEqual([]);
    expect(c.state.fetched.some((u) => u.endsWith("irl-install"))).toBe(false);
    expect(snapshot()).toEqual(before);
  }
  // Opened while the release was downloaded.
  Object.assign(c.state, { printed: [], fetched: [], check: ((...command) => (c.state.fetched.some((u) => u.endsWith("/server.js")) ? openIrl() : ps(""))(...command)) as Run });
  expect(await c.update("--auto")).toBe(2);
  expect(c.state.printed).toEqual([UPDATING("0.6.0"), "IRL Agent was opened in another window, so it was not updated. The next start tries again."]);
  expect(c.state.questions).toEqual([]);
  expect(record().version).toBe("0.5.0");
  expect(text("bin/irl")).toBe(before["bin/irl"]!);
  // That is no failure, so the next start tries again.
  Object.assign(c.state, { printed: [], check: ps("") });
  expect(await c.update("--auto")).toBe(0);
}, SLOW);

signing(title("D-64: a version whose install failed is not tried again by itself for a day, and irl-update always tries it"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const good = await release("0.6.0");
  const bad = { ...good, served: new Map(good.served).set("releases/0.6.0/client/plugin/server.js", "changed") };
  const auto = async () => {
    Object.assign(c.state, { printed: [], fetched: [] });
    return [await c.update("--auto"), c.state.printed.length, c.state.fetched.length > 1];
  };
  c.state.release = bad;
  expect(await auto()).toEqual([1, 2, true]);
  expect(await auto()).toEqual([1, 0, false]);
  // Another version is not held back, and neither is this one a day later.
  c.state.release = { ...(await release("0.6.1")), served: new Map() };
  c.state.release.served.set("release.txt", (await release("0.6.1")).served.get("release.txt")!);
  expect(await auto()).toEqual([1, 1, true]);
  c.state.release = bad;
  const old = Date.now() / 1000 - 25 * 3600;
  utimesSync(failed(), old, old);
  expect(await auto()).toEqual([1, 2, true]);
  // By hand it is tried at once, and a success clears the record.
  expect(await c.update()).toBe(1);
  expect(existsSync(failed())).toBe(true);
  c.state.release = good;
  expect(await auto()).toEqual([1, 0, false]);
  expect(await c.update()).toBe(0);
  expect(existsSync(failed())).toBe(false);
  expect(record().version).toBe("0.6.0");
}, SLOW);

signing(title("D-64: a stray file in IRL_HOME stops an update before the installer is downloaded"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  writeFileSync(join(home, "notes.txt"), "own");
  for (const argv of [[], ["--auto"]]) {
    Object.assign(c.state, { printed: [], fetched: [], release: await release("0.6.0") });
    const said = await c.update(...argv).then(() => c.state.printed.join(), (e: Error) => e.message);
    expect(said).toContain("it holds other files");
    expect(c.state.fetched.some((u) => u.endsWith("irl-install"))).toBe(false);
  }
}, SLOW);

signing(title("D-64: an automatic download that receives nothing for a while ends, and a slow one does not"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const next = await release("0.6.0");
  const path = "releases/0.6.0/client/darwin-arm64/irl-install";
  const body = new TextEncoder().encode(next.served.get(path) as string);
  let stalls = true;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const wanted = new URL(req.url).pathname.slice("/install/".length);
      if (wanted !== path) return new Response(next.served.get(wanted) as string);
      return new Response(
        new ReadableStream({
          async start(s) {
            for (const byte of body) {
              s.enqueue(new Uint8Array([byte]));
              if (stalls) return;
              await Bun.sleep(100);
            }
            s.close();
          },
        }),
      );
    },
  });
  try {
    writeFileSync(join(home, "install.json"), JSON.stringify({ ...record(), service_url: `http://127.0.0.1:${server.port}` }));
    const printed: string[] = [];
    let started = 0;
    const deps: InstallerDeps = { home, pin: next.pin, signers: next.trust, program: join(home, "bin/irl-update"), platform: "darwin", arch: "arm64", check: ps(""), checkLimitMs: 20_000, stallLimitMs: 1000, fetch: (r) => fetch(r), prompt: async () => "", run: async () => (started++, 0), which: () => null, print: (l) => void printed.push(l) };
    expect(await run(deps, ["--auto"])).toBe(1);
    expect(printed).toEqual([UPDATING("0.6.0"), "IRL Agent was not updated. The download stopped. Nothing was changed. It is tried again tomorrow, or at once with irl-update."]);
    rmSync(failed());
    // In all it takes longer than the limit.
    stalls = false;
    expect(await run(deps, ["--auto"])).toBe(0);
    expect(started).toBe(1);
  } finally {
    await server.stop(true);
  }
}, SLOW);

/** Writes irl.ts, which is irl-update and the installer it starts, each a process of its own. Unpacking waits for the file `go`. */
function processes(dir: string): void {
  const src = (path: string) => JSON.stringify(join(CLIENT, "..", path));
  writeFileSync(
    join(dir, "irl.ts"),
    `import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from ${src("client/src/install.ts")};
import { spawnRun } from ${src("shared/src/run.ts")};
const [program, ...argv] = process.argv.slice(2);
const { pin, signers, archive, unzip } = await Bun.file(join(import.meta.dir, "release.json")).json();
process.exitCode = await run({
  pin, signers, program: program!, platform: "darwin", arch: "arm64", checkLimitMs: 20_000,
  check: async (cmd, args, o) => (cmd === "ps" ? { status: 0, stdout: "", stderr: "" } : spawnRun(cmd, args, o)),
  fetch: async (r) => (r.url.startsWith("https://github.com/") ? new Response(archive) : fetch(r)),
  prompt: async () => "", which: () => null, print: (l) => console.log(l),
  run: async (cmd) => {
    if (cmd[0] !== "unzip") return Bun.spawn([process.execPath, import.meta.path, ...cmd], { stdio: ["ignore", "inherit", "inherit"] }).exited;
    console.log("unpacking");
    while (!existsSync(join(import.meta.dir, "go"))) await Bun.sleep(20);
    writeFileSync(join(cmd.at(-1)!, "opencode"), "new");
    return unzip;
  },
}, argv);
`,
  );
}

posixSigning(title("D-64: Ctrl+C while the new version is unpacked skips the update when it ends the unpacking, and otherwise the update completes"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const next = await release("0.6.0", { opencode: "2.6.0" });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => new Response(next.served.get(new URL(req.url).pathname.slice("/install/".length)) as string) });
  const dir = mkdtempSync(join(root, "ctrl-c "));
  processes(dir);
  writeFileSync(join(home, "install.json"), JSON.stringify({ ...record(), service_url: `http://127.0.0.1:${server.port}` }));
  try {
    // First the signal ends unzip too. That is no failure, so the next start tries again, and there unzip goes on.
    for (const unzip of [130, 0]) {
      rmSync(join(dir, "go"), { force: true });
      writeFileSync(join(dir, "release.json"), JSON.stringify({ pin: next.pin, signers: next.trust, archive: archiveOf("2.6.0"), unzip }));
      // A group of its own, which gets the signal as the programs of a terminal do.
      const child = Bun.spawn([process.execPath, join(dir, "irl.ts"), join(home, "bin/irl-update"), "--auto"], { stdin: "ignore", stdout: "pipe", stderr: "inherit", detached: true });
      let said = "";
      for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
        said += chunk;
        if (!said.includes("unpacking") || existsSync(join(dir, "go"))) continue;
        process.kill(-child.pid, "SIGINT");
        await Bun.sleep(300);
        writeFileSync(join(dir, "go"), "");
      }
      expect(said).toContain("unpacking");
      expect([await child.exited, child.signalCode]).toEqual([unzip ? 2 : 0, null]);
      expect(existsSync(failed())).toBe(false);
      if (unzip) expect(record().version).toBe("0.5.0");
    }
    expect(record()).toMatchObject({ version: "0.6.0", previous: { version: "0.5.0" } });
    expect(text("opencode/2.6.0/opencode")).toBe("new");
    expect(text("bin/irl")).toContain("/opencode/2.6.0/opencode");
    expect(text("bin/irl-update")).toBe("installer 0.6.0");
  } finally {
    await server.stop(true);
  }
}, SLOW);

signing(title("D-64: when the first of two starts fails, the second does not repeat the attempt"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const next = await release("0.6.0");
  next.served.set("releases/0.6.0/client/plugin/server.js", "changed");
  Object.assign(c.state, { printed: [], fetched: [], release: next });
  expect(await Promise.all([c.update("--auto"), c.update("--auto")])).toEqual([1, 1]);
  expect(c.state.fetched.filter((u) => u.endsWith("irl-install"))).toHaveLength(1);
  expect(c.state.printed.filter((l) => l === WAITING)).toHaveLength(1);
}, SLOW);

signing(title("D-64: in a folder that cannot lock files irl-update works as before, and an automatic update says why it does not run"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  Object.assign(c.state, { printed: [], fetched: [], release: await release("0.6.0") });
  // As SQLite answers when the file system has no lock service.
  const lock = spyOn(Database.prototype, "run").mockImplementation(() => {
    throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
  });
  try {
    expect(await c.update("--auto")).toBe(1);
    expect(c.state.printed).toEqual(["IRL Agent was not updated. The folder of IRL Agent cannot lock files, so it does not update by itself. Run irl-update."]);
    expect(c.state.fetched.some((u) => u.endsWith("irl-install"))).toBe(false);
    expect(await c.update()).toBe(0);
  } finally {
    lock.mockRestore();
  }
  expect(record().version).toBe("0.6.0");
  expect(readdirSync(join(home, "trust")).sort()).toEqual(["allowed_signers", "irl-install.lock", "irl-update.lock"]);
}, SLOW);

signing(title("D-64: --auto leaves a first install with open questions and an installation from the repository alone"), async () => {
  const c = computer(await release("0.5.0"));
  c.state.stopAt = VSCODE_QUESTION;
  await expect(c.install()).rejects.toThrow("stopped");
  Object.assign(c.state, { stopAt: "", printed: [], fetched: [], release: await release("0.6.0") });
  expect(await c.update("--auto")).toBe(1);
  rmSync(join(home, "install.json"));
  expect(await c.update("--auto")).toBe(1);
  expect([c.state.printed, c.state.fetched]).toEqual([[], []]);
}, SLOW);

signing(title("D-64: of two starts at once one updates and the other waits, and a crash leaves no lock behind"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  Object.assign(c.state, { printed: [], fetched: [], release: await release("0.6.0") });
  expect((await Promise.all([c.update("--auto"), c.update("--auto")])).sort()).toEqual([0, 1]);
  expect(c.state.fetched.filter((u) => u.endsWith("irl-install"))).toHaveLength(1);
  expect(c.state.printed).toContain(WAITING);
  expect(record().version).toBe("0.6.0");

  // Another start that is only trying to get the lock, which SQLite does through a shared one, does not count as an update.
  const lock = join(home, "trust/irl-update.lock");
  const trying = new Database(lock);
  trying.run("BEGIN");
  trying.query("SELECT * FROM sqlite_master").all();
  Object.assign(c.state, { printed: [], release: await release("0.6.1") });
  expect(await c.update("--auto")).toBe(0);
  expect(c.state.printed).toEqual([UPDATING("0.6.1"), "IRL Agent 0.6.1 is installed."]);
  trying.close();

  // A process that is killed while it holds the lock.
  const holder = Bun.spawn([process.execPath, "-e", `const db = new (require("bun:sqlite").Database)(${JSON.stringify(lock)}); db.run("BEGIN IMMEDIATE"); console.log("held"); setInterval(() => db, 1000)`], { stdout: "pipe" });
  await holder.stdout.getReader().read();
  const db = new Database(lock);
  expect(() => db.run("BEGIN IMMEDIATE")).toThrow("locked");
  db.close();
  // An irl-update that a person starts waits for it too, and then goes on.
  Object.assign(c.state, { printed: [], release: await release("0.7.0") });
  const waiting = c.update();
  while (!c.state.printed.some((l) => l.startsWith("Another window"))) await Bun.sleep(20);
  expect(record().version).toBe("0.6.1");
  holder.kill("SIGKILL");
  expect(await waiting).toBe(0);
  expect(record().version).toBe("0.7.0");
}, SLOW);

/** A computer whose person has the home folder `person`, with these start-up files, and answers in a terminal. */
async function shellComputer(shell: string, files: Record<string, string> = {}, o: { answer?: string; terminal?: boolean; platform?: "darwin" | "linux"; env?: Record<string, string> } = {}) {
  const person = dirname(home);
  for (const [name, data] of Object.entries(files)) {
    mkdirSync(dirname(join(person, name)), { recursive: true });
    writeFileSync(join(person, name), data);
  }
  const platform = o.platform ?? "darwin";
  const c = computer(await release("0.5.0", { platform: `${platform}-arm64` }), {
    platform, answer: o.answer ?? "y", terminal: o.terminal ?? true, env: { HOME: person, SHELL: shell, PATH: "/usr/bin:/bin", ...o.env },
  });
  return { c, person, read: (name: string) => readFileSync(join(person, name), "utf8") };
}
const LINE = 'export PATH="$HOME/.irl-agent/bin:$PATH"';

posixSigning(title("PA-446: a yes adds one line to the shell's own file, after naming both, and --remove-path takes exactly that out"), async () => {
  const { c, person, read } = await shellComputer("/bin/zsh", { "dotfiles/zshrc": "alias a=b" });
  chmodSync(join(person, "dotfiles/zshrc"), 0o600);
  symlinkSync(join(person, "dotfiles/zshrc"), join(person, ".zshrc"));
  expect(await c.install()).toBe(0);
  expect(c.state.questions).toEqual([PATH_QUESTION, VSCODE_QUESTION]);
  expect(c.state.printed).toEqual([
    `To run irl by its name, its folder must be on your PATH. The installer can add this line to ${join(person, ".zshrc")}:`,
    `  ${LINE}`,
    "Open a new terminal, then run irl.",
  ]);
  expect(read(".zshrc")).toBe(`alias a=b\n${LINE}\n`);
  expect(lstatSync(join(person, ".zshrc")).isSymbolicLink()).toBe(true);
  expect(statSync(join(person, ".zshrc")).mode & 0o777).toBe(0o600);
  const found = Bun.spawnSync(["sh", "-c", '. "$HOME/.zshrc"; command -v irl'], { env: { HOME: person, PATH: "/usr/bin:/bin" } });
  expect(found.stdout.toString().trim()).toBe(join(home, "bin/irl"));

  // An update asks nothing and keeps the record.
  c.state.release = await release("0.6.0");
  c.state.questions = [];
  expect(await c.update()).toBe(0);
  expect(c.state.questions).toEqual([]);
  expect(record().path).toEqual({ file: join(person, ".zshrc"), added: `\n${LINE}\n`, created: false });

  // Nor does the first update of an installation from before the offer.
  const { path, ...old } = record();
  const withLine = read(".zshrc");
  writeFileSync(join(person, ".zshrc"), "alias a=b");
  writeFileSync(join(home, "install.json"), JSON.stringify(old));
  c.state.release = await release("0.7.0");
  expect(await c.update()).toBe(0);
  expect([c.state.questions, record().path]).toEqual([[], undefined]);
  expect(read(".zshrc")).toBe("alias a=b");
  writeFileSync(join(person, ".zshrc"), withLine);
  writeFileSync(join(home, "install.json"), JSON.stringify({ ...record(), path }));

  // What the person added since stays.
  writeFileSync(join(person, ".zshrc"), `${read(".zshrc")}alias c=d\n`);
  expect(await c.update("--remove-path")).toBe(0);
  expect(read(".zshrc")).toBe("alias a=b\nalias c=d\n");
  expect(lstatSync(join(person, ".zshrc")).isSymbolicLink()).toBe(true);
  expect(statSync(join(person, ".zshrc")).mode & 0o777).toBe(0o600);
  c.state.printed = [];
  expect(await c.update("--remove-path")).toBe(0);
  expect(c.state.printed).toEqual(["The installer added no line to a start-up file of your shell."]);
}, SLOW);

posixSigning(title("PA-446: every other answer changes nothing and is remembered, and without a terminal nothing is asked"), async () => {
  const { c, person, read } = await shellComputer("/bin/zsh", { ".zshrc": "x\n" }, { answer: "yes please" });
  // Stopped after the answer: the next run does not ask it again.
  c.state.stopAt = VSCODE_QUESTION;
  await expect(c.install()).rejects.toThrow("stopped");
  expect(record()).toMatchObject({ path: false, vscode: null });
  c.state.stopAt = "";
  c.state.questions = [];
  expect(await c.install()).toBe(0);
  expect(c.state.questions).toEqual([VSCODE_QUESTION]);
  expect(read(".zshrc")).toBe("x\n");
  expect(c.state.printed.at(-1)).toBe(`Add ${join(home, "bin")} to your PATH, then run irl.`);

  rmSync(home, { recursive: true });
  const silent = await shellComputer("/bin/zsh", {}, { terminal: false });
  expect(await silent.c.install()).toBe(0);
  expect(silent.c.state.questions).toEqual([VSCODE_QUESTION]);
  expect([read(".zshrc"), record().path]).toEqual(["x\n", undefined]);
  expect(readdirSync(person).sort()).toEqual([".irl-agent", ".zshrc"]);
}, SLOW);

posixSigning(title("PA-446: each shell has its own file and line, and a file the installer made is deleted again"), async () => {
  const cases = [
    { shell: "/bin/zsh", file: "z/.zshrc", files: { "z/.zshrc": "" }, env: (p: string) => ({ ZDOTDIR: join(p, "z") }), line: LINE },
    { shell: "/bin/bash", file: ".bash_profile", files: {}, line: LINE, created: true },
    { shell: "/bin/bash", file: ".profile", files: { ".profile": "p\n", ".bashrc": "b\n" }, line: LINE },
    { shell: "/usr/bin/bash", platform: "linux" as const, file: ".bashrc", files: { ".profile": "p\n", ".bashrc": "b\n" }, line: LINE },
    { shell: "/usr/bin/fish", platform: "linux" as const, file: ".config/fish/config.fish", files: { ".config/fish/config.fish": "f\n" }, line: 'set -gx PATH "$HOME/.irl-agent/bin" $PATH' },
  ];
  for (const { shell, file, files, line, platform, env, created } of cases) {
    home = join(root, `Person A ${++homes}`, ".irl-agent");
    const { c, person, read } = await shellComputer(shell, files as unknown as Record<string, string>, { platform, env: env?.(dirname(home)) });
    expect(await c.install()).toBe(0);
    expect(read(file), file).toBe(`${(files as unknown as Record<string, string>)[file] ?? ""}${line}\n`);
    expect(await c.update("--remove-path")).toBe(0);
    if (created) expect(existsSync(join(person, file))).toBe(false);
    for (const [name, data] of Object.entries(files)) expect(read(name), name).toBe(data);
  }
}, SLOW);

posixSigning(title("PA-446: nothing is asked when irl is found already or the shell is unknown, and a file that cannot be changed stops no install"), async () => {
  const quiet = [
    { shell: "/bin/zsh", files: { ".zshrc": `${LINE}\n` }, env: {} },
    { shell: "/bin/zsh", files: {}, env: (p: string) => ({ PATH: `/bin:${p}/.irl-agent/bin` }) },
    { shell: "/bin/csh", files: {}, env: {} },
  ];
  for (const { shell, files, env } of quiet) {
    home = join(root, `Person A ${++homes}`, ".irl-agent");
    const { c } = await shellComputer(shell, files as Record<string, string>, { env: typeof env === "function" ? env(dirname(home)) : (env as Record<string, string>) });
    expect(await c.install()).toBe(0);
    expect(c.state.questions).toEqual([VSCODE_QUESTION]);
  }
  // Without a record --remove-path would not know the line, so the file is changed only after it is written.
  home = join(root, `Person A ${++homes}`, ".irl-agent");
  const full = await shellComputer("/bin/zsh", { ".zshrc": "x\n" });
  full.c.state.onQuestion = (q) => (q === PATH_QUESTION ? mkdirSync(join(home, "install.json.new")) : rmSync(join(home, "install.json.new"), { recursive: true }));
  expect(await full.c.install()).toBe(0);
  expect([full.read(".zshrc"), record().path]).toEqual(["x\n", false]);
  // A folder in the file's place, and a link that leads nowhere.
  for (const broken of [(p: string) => mkdirSync(p, { recursive: true }), (p: string) => (mkdirSync(dirname(p), { recursive: true }), symlinkSync(join(root, "nowhere"), p))]) {
    home = join(root, `Person A ${++homes}`, ".irl-agent");
    broken(join(dirname(home), ".zshrc"));
    const { c, person } = await shellComputer("/bin/zsh");
    expect(await c.install()).toBe(0);
    expect(c.state.printed.some((l) => l.startsWith(`${join(person, ".zshrc")} was not changed: `))).toBe(true);
    expect(record()).toMatchObject({ vscode: true });
    expect(record().path || false).toBe(false);
  }
  expect(existsSync(join(root, "nowhere"))).toBe(false);
}, SLOW);

posixSigning(title("PA-446: a folder name with quotes and dollar signs is added as it is, and one with a colon is not offered"), async () => {
  const person = join(root, `Person A ${++homes}`);
  home = join(person, "it's $HOME `x`");
  const { c, read } = await shellComputer("/bin/zsh", {}, { env: { HOME: person } });
  expect(await c.install()).toBe(0);
  expect(read(".zshrc")).toStartWith("export PATH='");
  const found = Bun.spawnSync(["sh", "-c", '. "$HOME/.zshrc"; command -v irl'], { env: { HOME: person, PATH: "/usr/bin:/bin" } });
  expect(found.stdout.toString().trim()).toBe(join(home, "bin/irl"));
  home = join(root, `Person:A ${homes}`, ".irl-agent");
  const colon = await shellComputer("/bin/zsh");
  expect(await colon.c.install()).toBe(0);
  expect(colon.c.state.questions).toEqual([VSCODE_QUESTION]);
}, SLOW);

/** VS Code that answers `code --list-extensions` with this. ssh-keygen stays the real one, and ps lists nothing. */
const listing = (stdout: string, status = 0): Run => (cmd, args, o) => (cmd === "/bin/code" ? Promise.resolve({ status, stdout, stderr: "" }) : ps("")(cmd, args, o));
const installsExtension = (commands: string[][]) => commands.some((cmd) => cmd[1] === "--install-extension");

signing(title("a person who took the extension out of VS Code does not get it back, and when VS Code cannot tell the earlier yes stands"), async () => {
  const cases = [
    { check: listing("other.extension\n"), kept: false },
    { check: listing("other.extension\r\nIRL.irl-agent\r\n"), kept: true },
    { check: listing("", 1), kept: true },
  ];
  for (const { check, kept } of cases)
    for (const argv of [[], ["--auto"]]) {
      home = join(root, `Person A ${++homes}`, ".irl-agent");
      const c = computer(await release("0.5.0"), { answer: "y" });
      await c.install();
      Object.assign(c.state, { commands: [], questions: [], check, release: await release("0.6.0") });
      expect(await c.update(...argv)).toBe(0);
      expect([installsExtension(c.state.commands), record().vscode, record().open]).toEqual([kept, kept, undefined]);
      expect(c.state.questions).toEqual([]);
    }
}, SLOW);

signing(title("an extension that could not be installed is no removed one: irl-update and the next release try it again"), async () => {
  for (const which of [["claude"], ["claude", "code"]]) {
    home = join(root, `Person A ${++homes}`, ".irl-agent");
    const o = { answer: "y", which };
    const c = computer(await release("0.5.0"), o);
    Object.assign(c.state, { codeStatus: 1, check: listing("") });
    await c.install();
    expect([record().vscode, record().open]).toEqual([true, "extension"]);
    if (!which.includes("code")) {
      // Nothing could be finished, so nothing is downloaded again.
      expect(await c.update()).toBe(0);
      expect(c.state.printed.at(-1)).toBe("IRL Agent 0.5.0 is up to date.");
    }
    c.state.release = await release("0.6.0");
    expect(await c.update("--auto")).toBe(0);
    expect([record().version, record().vscode, record().open]).toEqual(["0.6.0", true, "extension"]);
    o.which = ["claude", "code"];
    Object.assign(c.state, { codeStatus: 0, commands: [], questions: [] });
    expect(await c.update()).toBe(0);
    expect([installsExtension(c.state.commands), record().vscode, record().open]).toEqual([true, true, undefined]);
    expect(c.state.questions).toEqual([]);
  }
}, SLOW);

signing(title("an installation without a terminal stores no answer, updates by itself, and is asked by the next irl-update in a terminal"), async () => {
  const silent = computer(await release("0.5.0"), { terminal: false });
  expect(await silent.install()).toBe(0);
  // An irl-update of 0.7.0 or earlier takes this for a no.
  expect(record()).toMatchObject({ vscode: false, open: "question" });
  Object.assign(silent.state, { questions: [], release: await release("0.6.0") });
  expect(await silent.update("--auto")).toBe(0);
  expect(record()).toMatchObject({ version: "0.6.0", vscode: false, open: "question" });
  expect(await silent.update()).toBe(0);
  expect(silent.state.printed.at(-1)).toBe("IRL Agent 0.6.0 is up to date.");
  expect(silent.state.questions).toEqual([]);

  // An automatic update asks nothing in a terminal either.
  const c = computer(await release("0.7.0"), { terminal: true });
  expect(await c.update("--auto")).toBe(0);
  expect([c.state.questions, record().open]).toEqual([[], "question"]);
  expect(await c.update()).toBe(0);
  expect(c.state.questions).toEqual([VSCODE_QUESTION]);
  expect([record().vscode, record().open]).toEqual([false, undefined]);
  expect(await c.update()).toBe(0);
  expect(c.state.printed.at(-1)).toBe("IRL Agent 0.7.0 is up to date.");
  expect(c.state.questions).toHaveLength(1);
}, SLOW);

signing(title("D-64: when slow requests use up the time of the check, --auto is as quiet as offline and does not name ssh-keygen"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const before = snapshot();
  Object.assign(c.state, { printed: [], release: await release("0.6.0"), fetchMs: 60, checkLimitMs: 100, check: () => new Promise(() => {}) });
  expect(await c.update("--auto")).toBe(1);
  expect(c.state.printed).toEqual([]);
  expect(snapshot()).toEqual(before);
}, SLOW);

signing(title("an update whose updater cannot be written leaves the installed version, and the next run finishes it"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  c.state.release = await release("0.6.0", { opencode: "2.6.0" });
  // A folder in the way, as good as a full disk.
  mkdirSync(join(home, "bin/irl-update.new"));
  expect(await c.update()).toBe(1);
  expect([record().version, text("bin/irl-update")]).toEqual(["0.5.0", "installer 0.5.0"]);
  expect(text("bin/irl")).toContain("/opencode/2.5.1/opencode");
  rmSync(join(home, "bin/irl-update.new"), { recursive: true });
  expect(await c.update("--auto")).toBe(0);
  expect([record().version, text("bin/irl-update")]).toEqual(["0.6.0", "installer 0.6.0"]);
}, SLOW);

signing(title("an update that stopped at the VS Code extension is not up to date, and irl-update finishes it"), async () => {
  const c = computer(await release("0.5.0"), { answer: "y" });
  await c.install();
  Object.assign(c.state, { stopAt: "/bin/code", release: await release("0.6.0") });
  expect(await c.update()).toBe(1);
  expect(record().version).toBe("0.6.0");
  // VS Code does not list it, because it is still to be installed.
  Object.assign(c.state, { stopAt: "", commands: [], questions: [], check: listing("") });
  expect(await c.update()).toBe(0);
  expect(installsExtension(c.state.commands)).toBe(true);
  expect([record().vscode, record().open, record().previous.version]).toEqual([true, undefined, "0.5.0"]);
  expect(c.state.questions).toEqual([]);
  expect(await c.update()).toBe(0);
  expect(c.state.printed.at(-1)).toBe("IRL Agent 0.6.0 is up to date.");
}, SLOW);

signing(title("a first install that stops before its updater or its launcher is in place leaves no irl that never updates"), async () => {
  for (const blocked of ["bin/irl-update.new", "bin/irl.new"]) {
    home = join(root, `Person A ${++homes}`, ".irl-agent");
    const c = computer(await release("0.5.0"));
    mkdirSync(join(home, blocked), { recursive: true });
    await expect(c.install()).rejects.toThrow();
    expect(existsSync(join(home, "bin/irl"))).toBe(false);
    rmSync(join(home, blocked), { recursive: true });
    // With the updater in place, that finishes it too.
    expect(await (blocked === "bin/irl.new" ? c.update() : c.install())).toBe(0);
    expect([existsSync(join(home, "bin/irl")), text("bin/irl-update"), record().vscode]).toEqual([true, "installer 0.5.0", false]);
  }
}, SLOW);

signing(title("irl-update repairs an installation whose version's folder is gone"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  // As after a stop between the two renames of `replace`.
  renameSync(join(home, "plugin/0.5.0"), join(home, "plugin/0.5.0.old"));
  expect(await c.update()).toBe(0);
  expect(text("plugin/0.5.0/server.js")).toBe("// server 0.5.0");
  expect(readdirSync(join(home, "plugin"))).toEqual(["0.5.0"]);
}, SLOW);

const LOCKS = ["irl-update.lock", "irl-install.lock"];
for (const [name, locks, code] of [["the same version", LOCKS, 0], ["--remove-path", LOCKS, 0], ["--previous", LOCKS, 0], ["the setup script", LOCKS, 0], ["the installer of --auto", LOCKS.slice(1), 2]] as const)
  signing(title(`${name} waits while another process holds a lock, and changes nothing before`), async () => {
    for (const lock of locks) {
      home = join(root, `Person A ${++homes}`, ".irl-agent");
      const c = computer(await release("0.5.0"));
      await c.install();
      c.state.release = await release("0.6.0");
      await c.update();
      const pluginDir = join(root, `plugin-${homes}`);
      mkdirSync(join(pluginDir, "src"), { recursive: true });
      mkdirSync(join(pluginDir, "dist"));
      writeFileSync(join(pluginDir, "dist/server.js"), "dev");
      const write = async (): Promise<number> => {
        if (name === "the same version") return c.update();
        if (name === "the installer of --auto") return c.install(undefined, true);
        if (name !== "the setup script") return c.update(name);
        const done = await runSetup({
          serviceUrl: LAB, home, pin: c.state.release.pin, pluginDir, platform: "darwin", arch: "arm64",
          fetch: async () => new Response(archiveOf("2.5.1")),
          prompt: async () => "", which: () => "/bin/claude", print: (l) => void c.state.printed.push(l),
          run: async (cmd) => (cmd[0] === "unzip" && writeFileSync(join(cmd.at(-1)!, "opencode"), "new"), 0),
        });
        return done ? 0 : 1;
      };
      const db = new Database(join(home, "trust", lock));
      db.run("BEGIN IMMEDIATE");
      c.state.printed = [];
      // Without the files of the locks themselves.
      const files = () => Object.entries(snapshot()).filter(([path]) => !path.startsWith("trust/irl-"));
      const before = files();
      let done = false;
      const result = write().finally(() => (done = true));
      while (!done && !c.state.printed.includes(WAITING)) await Bun.sleep(5);
      expect([done, files()], lock).toEqual([false, before]);
      db.close();
      expect(await result, lock).toBe(code);
    }
  }, SLOW);

posixSigning(title("when irl-update alone is killed, the next start waits for the installer that goes on, and does not repeat its work"), async () => {
  const c = computer(await release("0.5.0"));
  await c.install();
  const next = await release("0.6.0", { opencode: "2.6.0" });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => new Response(next.served.get(new URL(req.url).pathname.slice("/install/".length)) as string) });
  const dir = mkdtempSync(join(root, "killed "));
  processes(dir);
  writeFileSync(join(dir, "release.json"), JSON.stringify({ pin: next.pin, signers: next.trust, archive: archiveOf("2.6.0"), unzip: 0 }));
  writeFileSync(join(home, "install.json"), JSON.stringify({ ...record(), service_url: `http://127.0.0.1:${server.port}` }));
  try {
    const child = Bun.spawn([process.execPath, join(dir, "irl.ts"), join(home, "bin/irl-update"), "--auto"], { stdin: "ignore", stdout: "pipe", stderr: "inherit" });
    const out = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    for (let said = ""; !said.includes("unpacking"); ) {
      const { done, value } = await out.read();
      if (done) throw new Error(`It ended early: ${said}`);
      said += value;
    }
    child.kill("SIGKILL");
    await child.exited;
    Object.assign(c.state, { printed: [], fetched: [], release: next });
    let done = false;
    const second = c.update("--auto").finally(() => (done = true));
    while (!done && !c.state.printed.includes(WAITING)) await Bun.sleep(20);
    expect([done, record().version]).toEqual([false, "0.5.0"]);
    writeFileSync(join(dir, "go"), "");
    expect(await second).toBe(1);
    expect(c.state.fetched.some((u) => u.endsWith("irl-install"))).toBe(false);
    expect([record().version, text("bin/irl-update")]).toEqual(["0.6.0", "installer 0.6.0"]);
  } finally {
    writeFileSync(join(dir, "go"), "");
    await server.stop(true);
  }
}, SLOW);

posixSigning(title("PA-446: a yes whose line was never written, because the installer stopped before it, is carried out by the next run"), async () => {
  const { c, person, read } = await shellComputer("/bin/zsh", { ".zshrc": "x\n" });
  c.state.stopAt = VSCODE_QUESTION;
  await expect(c.install()).rejects.toThrow("stopped");
  writeFileSync(join(person, ".zshrc"), "x\n");
  Object.assign(c.state, { stopAt: "", questions: [] });
  expect(await c.update()).toBe(0);
  expect(c.state.questions).toEqual([VSCODE_QUESTION]);
  expect(read(".zshrc")).toBe(`x\n${LINE}\n`);
}, SLOW);
