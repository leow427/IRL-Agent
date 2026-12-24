/** The programs of a release, compiled for this computer. Inside them every path of their own source is virtual. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launcherName, opencodeName, platformName } from "../../client/src/home";
import { type Pin, zip } from "../../client/src/setup";
import { formatManifest } from "../../shared/src/release/manifest";
import { parseAllowedSigners } from "../../shared/src/release/verify";
import { spawnRun } from "../../shared/src/run";
import { compile, INSTALLER, SERVICE_PROGRAMS } from "../src/build";
import { missing } from "./support";

const ROOT = join(import.meta.dir, "../..");
const SLOW = 60_000;
const exe = process.platform === "win32" ? ".exe" : "";
let dir: string;
let config: string;

beforeAll(() => {
  // In full: CI's temporary folder on Windows has a short name, which the configuration refuses.
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl compiled ")));
  mkdirSync(join(dir, "work"));
  config = join(dir, "config.json");
  const secrets = join(dir, "secrets");
  writeFileSync(
    config,
    JSON.stringify({
      ...JSON.parse(readFileSync(join(ROOT, "service/config.example.json"), "utf8")),
      listen: { port: 0, health_port: 0 },
      data_dir: join(dir, "data"),
      secrets_dir: secrets,
      // Nothing answers on this port.
      engine: { base_url: "http://127.0.0.1:1", api_key_file: join(secrets, "engine-api-key"), upstream_model: "test" },
    }),
  );
  // A folder where somebody left these files for a program with more rights to load.
  writeFileSync(join(dir, ".env"), "FROM_DOTENV=1\n");
  writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
  writeFileSync(join(dir, "preload.ts"), 'import { writeFileSync } from "node:fs";\nwriteFileSync("preloaded", "");\n');
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

/** Compiled as a release does it, but with the Bun that runs the tests, so that nothing is downloaded. */
async function program(entry: string, name: string): Promise<string> {
  const outfile = join(dir, name + exe);
  const quiet = async (cmd: string[], cwd?: string) => Bun.spawn(cmd, { cwd, stdout: "ignore", stderr: "inherit" }).exited;
  await compile(quiet, { entry, outfile, target: "bun", work: join(dir, "work") });
  return outfile;
}
async function start(cmd: string[], windowsVerbatimArguments = false) {
  const child = Bun.spawn(cmd, { cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsVerbatimArguments });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(existsSync(join(dir, "preloaded"))).toBe(false);
  return { code, out, err };
}

test("irl-setup and the service create and open the database, and find the version", async () => {
  // The same code as irl-setup with the right to run, which a test does not have everywhere.
  const entry = join(dir, "elevated.ts");
  const path = (p: string) => JSON.stringify(join(ROOT, p));
  writeFileSync(
    entry,
    `import { runSetup } from ${path("service/src/cli/setup.ts")};
import { parseConfig } from ${path("service/src/config.ts")};
import { systemClock } from ${path("service/src/clock.ts")};
if (process.argv[2] === "facts") {
  const raw = await Bun.file(process.argv[3]!).json();
  const backup = { destination_dir: ${JSON.stringify(join(dir, "backups"))}, recipients: ["age1pq1qqqq"] };
  console.log(JSON.stringify({ dotenv: process.env.FROM_DOTENV ?? null, age: parseConfig({ ...raw, backup }).backup!.age_path }));
} else process.exit(await runSetup(process.argv.slice(2), { readLine: async () => "", write: (t) => void process.stdout.write(t), isElevated: () => true, clock: systemClock }));
`,
  );
  const elevated = await program(entry, "elevated");
  const facts = await start([elevated, "facts", config]);
  expect(JSON.parse(facts.out)).toEqual({ dotenv: null, age: join(dir, "age.exe") });

  expect(await start([elevated, "init", "--config", config])).toMatchObject({ code: 0, err: "" });
  // Outside a repository, so it is read.
  const roster = join(dir, "staff.csv");
  writeFileSync(roster, "display_name,student_id,role\nPerson A,0000000,staff\n");
  expect(await start([elevated, "import-roster", "--config", config, "--dry-run", roster])).toMatchObject({ code: 0, err: "" });
  mkdirSync(join(dir, "clone/.git"), { recursive: true });
  const inside = await start([elevated, "import-roster", "--config", config, join(dir, "clone/staff.csv")]);
  expect(inside.out).toStartWith("Refused: the roster file is inside the repository");

  const service = Bun.spawn([await program(join(ROOT, SERVICE_PROGRAMS["irl-service.exe"]!), "irl-service"), "--config", config], { cwd: dir, stdout: "pipe", stderr: "inherit" });
  try {
    let log = "";
    for await (const chunk of service.stdout.pipeThrough(new TextDecoderStream())) {
      log += chunk;
      if (log.includes("service.started") && log.endsWith("\n")) break;
    }
    const started = log.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.event === "service.started");
    expect(started.version).toBe(JSON.parse(readFileSync(join(ROOT, "service/package.json"), "utf8")).version);
    expect((await fetch(`http://127.0.0.1:${started.port}/healthz`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${started.health_port}/health/detail`)).status).toBe(200);
  } finally {
    service.kill();
    await service.exited;
  }
}, SLOW);

test("the compiled irl-setup and irl-watchdog run their own command line and not the service's", async () => {
  const setup = await start([await program(join(ROOT, SERVICE_PROGRAMS["irl-setup.exe"]!), "irl-setup")]);
  // Without rights it refuses, and with them it wants a command.
  expect(setup.out).toMatch(/^(This command requires local administrator rights\.|usage:\s+bun run setup init)/);
  expect(setup.err).toBe("");
  const watchdog = await start([await program(join(ROOT, SERVICE_PROGRAMS["irl-watchdog.exe"]!), "irl-watchdog"), "--config", config]);
  expect(watchdog).toMatchObject({ code: 2, out: "", err: expect.stringContaining("The configuration needs admin_dir and the watchdog section.") });
}, SLOW);

test.skipIf(!Bun.which("ssh-keygen"))("the compiled installer holds the pin and the release keys", async () => {
  const installer = await program(join(ROOT, INSTALLER), "irl-install");
  const keys = parseAllowedSigners(readFileSync(join(ROOT, "release/allowed_signers"), "utf8"));
  const compiled = readFileSync(installer);
  for (const key of keys) expect(compiled.includes(key)).toBe(true);

  const keygen = async (...args: string[]) => expect((await spawnRun("ssh-keygen", args)).status).toBe(0);
  const [key, manifest, home] = [join(dir, "key"), join(dir, "release.txt"), join(dir, "home")];
  await keygen("-q", "-t", "ed25519", "-N", "", "-C", "", "-f", key);
  mkdirSync(join(home, "trust"), { recursive: true });
  writeFileSync(join(home, "trust/allowed_signers"), `irl-release ${readFileSync(`${key}.pub`, "utf8").trim()}\n`);
  const pin = JSON.parse(readFileSync(join(ROOT, "client/pin.json"), "utf8"));
  const sha256 = createHash("sha256").update(readFileSync(installer)).digest("hex");
  const files = [
    { path: `client/${platformName(process.platform, process.arch)}/irl-install${exe}`, sha256 },
    { path: "client/config/cli.json", sha256 },
  ];
  writeFileSync(manifest, formatManifest({ version: pin.irl_version, commit: "0".repeat(40), opencode: pin.opencode.version, schema: 1, files }));
  await keygen("-Y", "sign", "-f", key, "-n", "irl-release", manifest);

  // It asks the service for the first file only after it has found its own pin and program in the signed manifest.
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 404 }) });
  try {
    const r = await start([installer, "--service", `http://127.0.0.1:${server.port}`, "--manifest", manifest, "--signature", `${manifest}.sig`, "--home", home]);
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining(`The lab service did not send releases/${pin.irl_version}/client/config/cli.json (HTTP 404)`) });
  } finally {
    await server.stop(true);
  }
}, SLOW);

test.skipIf(!Bun.which("ssh-keygen") || missing !== "")("D-64: a real launcher updates the client of one compiled installer with that of the next, and opens it with the same arguments", async () => {
  const lab = join(dir, "lab");
  mkdirSync(lab);
  const key = join(lab, "key");
  const keygen = async (...args: string[]) => expect((await spawnRun("ssh-keygen", args)).status).toBe(0);
  await keygen("-q", "-t", "ed25519", "-N", "", "-C", "", "-f", key);
  const signers = `irl-release ${readFileSync(`${key}.pub`, "utf8").trim()}\n`;
  const platform = platformName(process.platform, process.arch);
  const served = new Map<string, Uint8Array>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const body = served.get(new URL(req.url).pathname);
      return new Response(body as BodyInit | undefined, { status: body ? 200 : 404 });
    },
  });
  try {
    // In OpenCode's place: a program that prints its version and arguments.
    const opencode = async (version: string) => {
      if (process.platform !== "win32") return new TextEncoder().encode(`#!/bin/sh\necho "OpenCode ${version}"\nfor a in "$@"; do echo "[$a]"; done\n`);
      const entry = join(lab, `opencode-${version}.ts`);
      writeFileSync(entry, `console.log(["OpenCode ${version}", ...process.argv.slice(2).map((a) => "[" + a + "]")].join("\\n"));`);
      return readFileSync(await program(entry, `opencode-${version}`));
    };
    // The repository's own installer, with another version, key and pin, and with this server in the place of GitHub.
    const publish = async (version: string, opencodeVersion: string) => {
      const source = join(lab, version);
      for (const path of ["client/src", "client/config", "client/launcher", "client/pin.json", "shared", "release/allowed_signers"]) cpSync(join(ROOT, path), join(source, path), { recursive: true, filter: (from) => !from.includes("node_modules") });
      const archive = zip({ [opencodeName(process.platform)]: await opencode(opencodeVersion) });
      served.set(`/opencode/v${opencodeVersion}/opencode.zip`, archive);
      const pin: Pin = { irl_version: version, opencode: { version: opencodeVersion, assets: { [platform]: { file: "opencode.zip", sha256: createHash("sha256").update(archive).digest("hex") } } } };
      writeFileSync(join(source, "client/pin.json"), JSON.stringify(pin));
      writeFileSync(join(source, "release/allowed_signers"), signers);
      const setup = readFileSync(join(source, "client/src/setup.ts"), "utf8");
      const github = "https://github.com/anomalyco/opencode/releases/download";
      expect(setup).toContain(github);
      writeFileSync(join(source, "client/src/setup.ts"), setup.replace(github, `http://127.0.0.1:${server.port}/opencode`));
      const installer = await program(join(source, INSTALLER), `irl-install-${version}`);
      const files = new Map<string, Uint8Array>([[`client/${platform}/irl-install${exe}`, readFileSync(installer)], ["client/plugin/server.js", new TextEncoder().encode(`// ${version}`)], ["trust/allowed_signers", new TextEncoder().encode(signers)]]);
      for (const path of ["client/config/opencode.jsonc.template", "client/config/cli.json", "client/launcher/irl", "client/launcher/irl.cmd"]) files.set(path, readFileSync(join(source, path)));
      const manifest = join(source, "release.txt");
      const listed = [...files].map(([path, data]) => ({ path, sha256: createHash("sha256").update(data).digest("hex") }));
      writeFileSync(manifest, formatManifest({ version, commit: "0".repeat(40), opencode: opencodeVersion, schema: 1, files: listed }));
      await keygen("-Y", "sign", "-f", key, "-n", "irl-release", manifest);
      for (const [path, data] of files) served.set(`/install/releases/${version}/${path}`, data);
      served.set(`/install/releases/${version}/release.txt.sig`, readFileSync(`${manifest}.sig`));
      served.set("/install/release.txt", readFileSync(manifest));
      return { installer, manifest };
    };

    const home = join(lab, "Person A", "irl-agent");
    mkdirSync(home, { recursive: true });
    // As after the questions of a first install, which would change the PATH of the person who runs this test on Windows.
    writeFileSync(join(home, "install.json"), JSON.stringify({ version: "0.0.1", opencode: "0.0.1", service_url: "http://127.0.0.1:1", platform, vscode: false, previous: null }));
    const first = await publish("1.0.0", "2.0.0");
    chmodSync(first.installer, 0o755);
    expect(await start([first.installer, "--service", `http://127.0.0.1:${server.port}`, "--manifest", first.manifest, "--signature", `${first.manifest}.sig`, "--home", home])).toMatchObject({ code: 0, err: "" });

    const irl = async () => {
      const launcher = join(home, "bin", launcherName(process.platform));
      const typed = [`${process.env.SystemRoot}\\System32\\cmd.exe`, "/d", "/s", "/c", `""${launcher}" --continue "two words""`];
      const r = await start(process.platform === "win32" ? typed : [launcher, "--continue", "two words"], process.platform === "win32");
      return { ...r, out: r.out.trim().split(/\r?\n/) };
    };
    const opened = (version: string) => [`OpenCode ${version}`, "[--standalone]", "[--continue]", "[two words]"];
    expect(await irl()).toEqual({ code: 0, out: opened("2.0.0"), err: "" });
    await publish("1.1.0", "2.1.0");
    // The installer has its real limit of 4 seconds here. A runner that stalls for longer opens the installed version, and
    // the next start tries again, as on a slow laptop.
    let updated = await irl();
    for (let i = 0; i < 4 && updated.out[0] === "OpenCode 2.0.0"; i++) updated = await irl();
    expect(updated).toMatchObject({ code: 0, out: opened("2.1.0") });
    expect(updated.err.trim().split(/\r?\n/)).toEqual(["Updating IRL Agent to 1.1.0. Press Ctrl+C to skip it this time.", "IRL Agent 1.1.0 is installed."]);
    expect(JSON.parse(readFileSync(join(home, "install.json"), "utf8"))).toMatchObject({ version: "1.1.0", previous: { version: "1.0.0" } });
    expect(readFileSync(join(home, "bin", `irl-update${exe}`)).equals(served.get(`/install/releases/1.1.0/client/${platform}/irl-install${exe}`)!)).toBe(true);
    expect(await irl()).toEqual({ code: 0, out: opened("2.1.0"), err: "" });
  } finally {
    await server.stop(true);
  }
}, 2 * SLOW);
