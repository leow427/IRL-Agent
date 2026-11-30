import { spawnSync } from "node:child_process";
import { win32 } from "node:path";

/** The High Mandatory Level SID, which only an elevated token carries. */
const HIGH_INTEGRITY_SID = "S-1-16-12288";

/** True when `whoami /groups` output lists the High Mandatory Level label. */
export const hasHighIntegrity = (groups: string): boolean => new RegExp(`(^|\\s)${HIGH_INTEGRITY_SID}(\\s|$)`, "m").test(groups);

export type RunCommand = (cmd: string, args: string[]) => { status: number | null; stdout: string };

const runCommand: RunCommand = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true });
  return { status: r.status, stdout: r.stdout ?? "" };
};

/**
 * Windows: the process token has a high integrity level (owner decision, replacing `net session`, which fails when
 * the Server service is stopped). This holds in an elevated console and in an SSH session as a local administrator.
 * Other platforms: running as root.
 */
export function isElevated(platform: string = process.platform, run: RunCommand = runCommand, getuid: () => number | undefined = () => process.getuid?.()): boolean {
  if (platform !== "win32") return getuid() === 0;
  // By absolute path: a Git Bash or Cygwin whoami earlier in PATH rejects /groups.
  const whoami = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");
  try {
    const r = run(whoami, ["/groups"]);
    return r.status === 0 && hasHighIntegrity(r.stdout);
  } catch {
    return false;
  }
}
