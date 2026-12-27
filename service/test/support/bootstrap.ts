import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const windows = process.platform === "win32";
const POWERSHELL = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
// dash where there is one, because it accepts the least beyond POSIX.
export const SH = Bun.which("dash") ?? Bun.which("sh") ?? "";
/** Why the one-liner cannot run on this computer, or "". */
export const missing = !Bun.which("ssh-keygen") ? "ssh-keygen is not installed" : windows ? (existsSync(POWERSHELL) ? "" : "needs Windows PowerShell") : SH && Bun.which("curl") ? "" : "needs sh and curl";

/** This computer's installer, by its path in a release. */
export const INSTALLER_PATH = `client/${windows ? "windows" : process.platform}-${process.arch}/irl-install${windows ? ".exe" : ""}`;
// The stand-in for the installer records how it was started, and keeps the manifest and the signature, which the bootstrap deletes.
const FAKE_SH = `#!/bin/sh
{ printf '%s\\n' "$@"; echo "cwd $(pwd)"; if [ -n "\${FAKE_READ:-}" ]; then read -r line || line=nothing; echo "read $line"; fi; } > "$RECORD"
cp "$4" "$RECORD.manifest"
cp "$6" "$RECORD.manifest.sig"
exit "\${FAKE_EXIT:-0}"
`;
// FAKE_HOLD leaves a program behind that keeps the folder of the bootstrap in use for two seconds.
const FAKE_TS = `import { spawn } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
writeFileSync(process.env.RECORD!, [...args, "cwd " + process.cwd(), ""].join("\\n"));
if (args[3]) copyFileSync(args[3], process.env.RECORD + ".manifest");
if (args[5]) copyFileSync(args[5], process.env.RECORD + ".manifest.sig");
if (process.env.FAKE_HOLD) spawn(process.env.SystemRoot + "/System32/ping.exe", ["-n", "3", "127.0.0.1"], { detached: true, stdio: "ignore" }).unref();
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

/** The stand-in for the installer. Windows needs a real program, which is compiled to `fake.exe` in `dir`. */
export function fakeInstaller(dir: string): Uint8Array | string {
  if (!windows) return FAKE_SH;
  const source = join(dir, "fake.ts");
  writeFileSync(source, FAKE_TS);
  const built = Bun.spawnSync([process.execPath, "build", "--compile", source, "--outfile", join(dir, "fake.exe")]);
  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  return readFileSync(join(dir, "fake.exe"));
}

// Windows PowerShell analyses every installed module when it finds no cache of that, which takes 20 seconds on CI.
const windowsEnv = {
  PSModuleAnalysisCachePath: process.env.PSModuleAnalysisCachePath ?? `${process.env.LOCALAPPDATA}\\Microsoft\\Windows\\PowerShell\\ModuleAnalysisCache`,
  ProgramData: process.env.ProgramData ?? "C:\\ProgramData",
};

/** The folder a person is in, the folder for temporary files, and the file that the stand-in writes. */
export type Person = { work: string; temp: string; record: string };

/** Types the one-liner of the service at `url` in `work`. On Windows, `around` is the session's text, in which LINE stands for it. */
export async function oneLiner(url: string, { work, temp, record }: Person, o: { env?: Record<string, string>; around?: string; terminal?: string } = {}) {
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
