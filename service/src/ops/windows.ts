import { win32 } from "node:path";
import type { Run, RunResult } from "@irl/shared";

/** A Windows program by its absolute path, so that no other folder can supply one of the same name. */
export const system32 = (program: string): string => win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", program);

/** How long one short command may take. */
const COMMAND_TIMEOUT_MS = 30_000;

/** Longer, because install-release and restore run on a machine that may still be scanning a new release. */
const SETUP_TIMEOUT_MS = 120_000;
/** The status of a command that was ended by its time limit. No program has it. */
export const TIMED_OUT = -1;

/** The same `run` with a time limit for each command. One that is ended reports a failure. */
export const limited =
  (run: Run, ms = COMMAND_TIMEOUT_MS): Run =>
  (cmd, args, o) => {
    const limit = AbortSignal.timeout(ms);
    const late = new Promise<RunResult>((done) =>
      limit.addEventListener("abort", () => done({ status: TIMED_OUT, stdout: "", stderr: `It did not end within ${ms / 1000} seconds.` }), { once: true }),
    );
    // Not only the signal: `run` waits for the output, which a program that the ended one had started can hold open.
    return Promise.race([run(cmd, args, { ...o, signal: o?.signal ? AbortSignal.any([o.signal, limit]) : limit }), late]);
  };
/** `limited` for the short commands of install-release and restore. */
export const setupLimited = (run: Run): Run => limited(run, SETUP_TIMEOUT_MS);

export const EVENT_SOURCE = "IRL Agent";

/** Writes to the Application log. `eventcreate` accepts IDs 1 to 1000. False when Windows refused. */
export async function writeEvent(run: Run, e: { id: number; type: "INFORMATION" | "WARNING" | "ERROR"; text: string }, signal?: AbortSignal): Promise<boolean> {
  const args = ["/L", "APPLICATION", "/SO", EVENT_SOURCE, "/ID", String(e.id), "/T", e.type, "/D", e.text];
  return (await setupLimited(run)(system32("eventcreate.exe"), args, { signal })).status === 0;
}

/**
 * Runs one Windows PowerShell 5.1 command and returns its output lines. Values reach it in `env`, never in its text. The
 * module path is Windows' own: PowerShell 7 hands its modules down, and a profile folder comes first otherwise.
 * `mayTakeLong`: no time limit.
 */
export async function powershell(run: Run, command: string, env: Record<string, string> = {}, mayTakeLong = false): Promise<string[]> {
  const text = `$ErrorActionPreference = 'Stop'; $env:PSModulePath = $PSHOME + '\\Modules'; ${command}`;
  const r = await (mayTakeLong ? run : setupLimited(run))(system32("WindowsPowerShell\\v1.0\\powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", text], { env });
  if (r.status !== 0) throw new Error(`A PowerShell command failed. ${r.stderr.trim()}`);
  return r.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
}

export const escapeXml = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
