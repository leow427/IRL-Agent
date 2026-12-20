import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keyFingerprint, parseAllowedSigners } from "@irl/shared";
import { publishClient } from "../../src/ops/publish";
import { createTestContext } from "../support/harness";
import { makeRelease, releaseRoot, sign, signerLine } from "../support/release";

const windows = process.platform === "win32";
const POWERSHELL = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
// dash where there is one, because it accepts the least beyond POSIX.
const SH = Bun.which("dash") ?? Bun.which("sh") ?? "";
const missing = !Bun.which("ssh-keygen") ? "ssh-keygen is not installed" : windows ? (existsSync(POWERSHELL) ? "" : "needs Windows PowerShell") : SH && Bun.which("curl") ? "" : "needs sh and curl";
const run = test.skipIf(missing !== "");
const title = (text: string) => `${windows ? "install.ps1" : "install.sh"}: ${text}${missing && ` (skipped: ${missing})`}`;
const SLOW = 60_000;

const PLATFORM = `client/${windows ? "windows" : process.platform}-${process.arch}/irl-install${windows ? ".exe" : ""}`;
// The stand-in for the installer records how it was started.
const FAKE_SH = `#!/bin/sh
{ printf '%s\\n' "$@"; echo "cwd $(pwd)"; if [ -n "\${FAKE_READ:-}" ]; then read -r line || line=nothing; echo "read $line"; fi; } > "$RECORD"
cp "$4" "$RECORD.manifest"
exit "\${FAKE_EXIT:-0}"
`;
const FAKE_TS = `import { copyFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
writeFileSync(process.env.RECORD!, [...args, "cwd " + process.cwd(), ""].join("\\n"));
if (args[3]) copyFileSync(args[3], process.env.RECORD + ".manifest");
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

// Windows PowerShell analyses every installed module when it finds no cache of that, which takes 20 seconds on CI.
const windowsEnv = {
  PSModuleAnalysisCachePath: process.env.PSModuleAnalysisCachePath ?? `${process.env.LOCALAPPDATA}\\Microsoft\\Windows\\PowerShell\\ModuleAnalysisCache`,
  ProgramData: process.env.ProgramData ?? "C:\\ProgramData",
};

let root: string;
let installer: Uint8Array | string = FAKE_SH;
let t: ReturnType<typeof createTestContext>;
let server: Bun.Server<undefined>;
let url: string;
let installDir: string;
/** The folder the person is in, the folder for temporary files, and the file that the stand-in writes. */
let work: string;
let temp: string;
let record: string;

beforeAll(async () => {
  if (missing) return;
  root = await releaseRoot("a", "b", "x");
  if (windows) {
    const source = join(root, "fake.ts");
    writeFileSync(source, FAKE_TS);
    const built = Bun.spawnSync([process.execPath, "build", "--compile", source, "--outfile", join(root, "fake.exe")]);
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
    installer = readFileSync(join(root, "fake.exe"));
  }
  installDir = join(root, "install");
  mkdirSync(installDir);
  t = createTestContext({ install_dir: installDir });
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: t.app.fetch });
  url = `http://127.0.0.1:${server.port}`;
}, SLOW);
afterAll(async () => {
  if (missing) return;
  await server.stop(true);
  t.cleanup();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});
beforeEach(() => {
  if (missing) return;
  const person = mkdtempSync(join(root, "Person A "));
  [work, temp, record] = [join(person, "work"), join(person, "temp files"), join(person, "record")];
  mkdirSync(work);
  mkdirSync(temp);
});

/** Each test builds its own release 0.5.0, so the one before it goes first. */
async function publish(o: { by?: string; files?: Record<string, string | Uint8Array> } = {}): Promise<Uint8Array> {
  rmSync(join(installDir, "release.txt"), { force: true });
  const trust = signerLine(root, "a") + signerLine(root, "b");
  const { releaseDir, manifest } = makeRelease(root, "0.5.0", o.files ?? { [PLATFORM]: installer, "trust/allowed_signers": trust });
  publishClient({ releaseDir, installDir, publicUrl: url, manifest, signature: await sign(root, o.by ?? "a", manifest) });
  return manifest;
}

/** Types the one-liner in `work`. On Windows, `around` is the session's text, in which LINE stands for it. */
async function oneLiner(o: { env?: Record<string, string>; around?: string; terminal?: string } = {}) {
  // The service runs in this process, so nothing here may block it.
  const base = windows
    ? { ...windowsEnv, SystemRoot: process.env.SystemRoot!, PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE!, USERPROFILE: work, LOCALAPPDATA: work, TEMP: temp, TMP: temp, PATH: process.env.PATH! }
    : { HOME: work, TMPDIR: temp, PATH: process.env.PATH! };
  const env = { ...base, RECORD: record, ...o.env };
  const line = windows ? `irm ${url}/install/install.ps1 | iex` : `curl -fsSL ${url}/install/install.sh | ${SH}`;
  const command = (o.around ?? (windows ? "try { LINE } catch { [Console]::Error.WriteLine($_); exit 1 }" : "LINE")).replace("LINE", line);
  const cmd = windows ? [POWERSHELL, "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")] : [SH, "-c", command];
  if (o.terminal !== undefined) {
    let out = "";
    const child = Bun.spawn(cmd, { cwd: work, env, terminal: { data: (_, data) => void (out += new TextDecoder().decode(data)) } });
    child.terminal!.write(o.terminal);
    return { code: await child.exited, out, err: "" };
  }
  // Detached, so that it has no terminal, also when a person runs the tests from one.
  const child = Bun.spawn(cmd, { cwd: work, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: !windows });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err };
}
const started = () => existsSync(record);

/** Nothing ran, the person reads this sentence, and no file stays behind. */
async function expectRefused(message: string, o: Parameters<typeof oneLiner>[0] = {}) {
  const r = await oneLiner(o);
  expect(r.err).toContain(message);
  expect(r.code).not.toBe(0);
  expect(started()).toBe(false);
  expect(readdirSync(temp)).toEqual([]);
}

run(title("a signed release installs, and the manifest arrives byte for byte"), async () => {
  const manifest = await publish();
  const r = await oneLiner();
  expect(r.code, r.err).toBe(0);
  const keys = parseAllowedSigners(signerLine(root, "a") + signerLine(root, "b"));
  expect(r.out).toContain(`Release keys: ${keys.map(keyFingerprint).join(", ")}.`);
  const [service, at, manifestFlag, manifestPath, signatureFlag, signaturePath] = readFileSync(record, "utf8").split(/\r?\n/);
  expect([service, at, manifestFlag, signatureFlag]).toEqual(["--service", url, "--manifest", "--signature"]);
  expect(manifestPath).toContain("temp files");
  expect(signaturePath).toBe(`${manifestPath}.sig`);
  expect(readFileSync(`${record}.manifest`)).toEqual(Buffer.from(manifest));
  expect(readdirSync(temp)).toEqual([]);
}, SLOW);

run(title("a release signed by the second key installs"), async () => {
  await publish({ by: "b" });
  expect((await oneLiner()).code).toBe(0);
  expect(started()).toBe(true);
}, SLOW);

run(title("a bad signature runs nothing"), async () => {
  const message = "The release signature did not verify. Nothing was installed.";
  await publish({ by: "x" });
  await expectRefused(message);
}, SLOW);

run(title("a changed manifest runs nothing"), async () => {
  const message = "The release signature did not verify. Nothing was installed.";
  const manifest = await publish();
  writeFileSync(join(installDir, "release.txt"), Buffer.from(manifest).toString().replaceAll("\n", "\r\n"));
  await expectRefused(message);
  writeFileSync(join(installDir, "release.txt"), Buffer.from(manifest).toString().replace("schema 10", "schema 11"));
  await expectRefused(message);
}, SLOW);

run(title("a changed installer does not run"), async () => {
  await publish();
  const served = join(installDir, "releases/0.5.0", PLATFORM);
  writeFileSync(served, Buffer.concat([readFileSync(served), Buffer.from("\n")]));
  await expectRefused("The installer did not match the signed release. Nothing was installed.");
}, SLOW);

run(title("a release without this platform, and a service without a release, install nothing"), async () => {
  await publish({ files: { "client/plan9-x64/irl-install": "other", "trust/allowed_signers": signerLine(root, "a") } });
  await expectRefused(`IRL Agent has no build for ${windows ? "Windows" : ""}`);
  rmSync(join(installDir, "release.txt"));
  // Windows PowerShell shows the body of the answer, and curl its status.
  await expectRefused(windows ? "Not found." : "404");
}, SLOW);

run(title("a program in the current folder is never started"), async () => {
  await publish();
  const planted = join(work, "planted");
  for (const name of ["ssh-keygen", "ssh", ...(windows ? [] : ["curl", "uname", "mktemp", "sed"])]) {
    if (windows) copyFileSync(join(root, "fake.exe"), join(work, `${name}.exe`));
    else writeFileSync(join(work, name), `#!/bin/sh\necho ${name} >> "${planted}"\n`, { mode: 0o755 });
  }
  if (windows) {
    // Without Windows' own OpenSSH the bootstrap has only PATH to go by, and nothing there is a full path. The text of
    // the script changes and not the variable, which PowerShell itself needs.
    const around = `$script = (irm ${url}/install/install.ps1).Replace('$env:SystemRoot', 'C:\\none'); try { $script | iex } catch { [Console]::Error.WriteLine($_); exit 1 }`;
    await expectRefused("OpenSSH is older than 8.1", { env: { PATH: ".;;work" }, around });
    return;
  }
  // Only the script, because the person's own shell looks up the curl of the one-liner.
  const script = join(temp, "install.sh");
  copyFileSync(join(installDir, "install.sh"), script);
  const r = await oneLiner({ env: { PATH: `.::${process.env.PATH}` }, around: `exec ${SH} "${script}"` });
  expect(r.code).toBe(0);
  expect(started()).toBe(true);
  expect(existsSync(planted)).toBe(false);
}, SLOW);

const unix = test.skipIf(missing !== "" || windows);
const ps = test.skipIf(missing !== "" || !windows);

unix(title("OpenSSH before 8.1 is refused, and later versions are not"), async () => {
  await publish();
  const bin = join(work, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh-keygen"), `#!/bin/sh\nexec '${Bun.which("ssh-keygen")}' "$@"\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}` };
  const message = "This computer's OpenSSH is older than 8.1, which the release signature needs. Update OpenSSH and run this again.";
  await expectRefused(message, { env });
  for (const [version, ok] of [["7.9p1 Debian-10", false], ["8.0p1", false], ["8.1p1", true], ["10.0p2, LibreSSL 3.3.6", true]] as const) {
    writeFileSync(join(bin, "ssh"), `#!/bin/sh\necho "OpenSSH_${version}" >&2\n`, { mode: 0o755 });
    if (ok) expect((await oneLiner({ env })).code, version).toBe(0);
    else await expectRefused(message, { env });
  }
}, SLOW);

unix(title("the installer reads its answers from the terminal, and runs without one"), async () => {
  await publish();
  const env = { FAKE_READ: "1" };
  expect((await oneLiner({ env, terminal: "y\n" })).code).toBe(0);
  expect(readFileSync(record, "utf8")).toContain("read y\n");
  expect((await oneLiner({ env })).code).toBe(0);
  expect(readFileSync(record, "utf8")).toContain("read nothing\n");
}, SLOW);

unix(title("a failed installer fails the script, and a script cut off anywhere runs nothing"), async () => {
  await publish();
  expect((await oneLiner({ env: { FAKE_EXIT: "3" } })).code).toBe(3);
  rmSync(record);
  const script = readFileSync(join(installDir, "install.sh"), "utf8");
  for (let end = 0; end < script.length - "irl_install\n".length; end += 97) {
    const child = Bun.spawn([SH], { cwd: work, env: { PATH: process.env.PATH!, TMPDIR: temp, RECORD: record }, stdin: Buffer.from(script.slice(0, end)), stdout: "ignore", stderr: "ignore" });
    await child.exited;
  }
  expect(started()).toBe(false);
  expect(readdirSync(temp)).toEqual([]);
}, SLOW);

/** A session with its own settings, which the one-liner must leave as they are. */
async function session(env: Record<string, string>) {
  const around = [
    "Set-StrictMode -Version Latest; $ErrorActionPreference = 'Continue'; $ProgressPreference = 'SilentlyContinue'; $service = 'mine'; $before = (Get-Variable).Name",
    "try { LINE } catch { \"caught $_\" }",
    '"alive $ErrorActionPreference $ProgressPreference $service"',
    "\"new: $((Get-Variable).Name | Where-Object { $before -notcontains $_ -and $_ -notin 'before', '_', 'PSItem', 'Error', 'StackTrace', 'Matches' })\"",
  ].join("\n");
  await publish();
  const r = await oneLiner({ env, around });
  expect(r.out, r.err).toMatch(/alive Continue SilentlyContinue mine\r?\nnew: \r?\n/);
  expect(started()).toBe(true);
  expect(readdirSync(temp)).toEqual([]);
  return r.out;
}

ps(title("a session keeps its own variables and preferences"), async () => {
  expect(await session({})).not.toContain("caught");
}, SLOW);

ps(title("a session survives a failure"), async () => {
  expect(await session({ FAKE_EXIT: "3" })).toContain("caught The installer stopped with exit code 3.");
}, SLOW);
