import { resolve } from "node:path";

/**
 * Whether a path, or text holding one, names an `.opencode` or a `.git` folder. From inside one, no path of a file names
 * it any more, so no shipped rule would ask. macOS and Windows ignore the case of file names.
 */
const namesGuarded = (text: string) => text.split(/[\\/"]/).some((part) => /^\.(?:opencode|git)$/i.test(part.trim()));

/** `~` before a separator. Only Windows takes a backslash for one, as in OpenCode's `resolvePath`. */
const HOME = process.platform === "win32" ? /^~(?=$|[\\/])/ : /^~(?=$|\/)/;

/**
 * Whether the input of OpenCode's session move tool leads to an `.opencode` or `.git` folder or inside one. The path is resolved
 * as OpenCode v2.5.1 does (core/src/session/move.ts): against the session's folder `from`, with `~` expanded. Links are
 * followed when the target exists. Without `from` or a readable path, only what was typed is looked at.
 */
export async function entersGuardedFolder(
  input: unknown,
  at: { from: string | undefined; home: string; realpath: (path: string) => Promise<string> },
): Promise<boolean> {
  const directory = (input as { directory?: unknown } | null | undefined)?.directory;
  if (typeof directory !== "string") return namesGuarded(typeof input === "string" ? input : (JSON.stringify(input) ?? ""));
  if (at.from === undefined) return namesGuarded(directory);
  const path = resolve(at.from, directory.trim().replace(HOME, () => at.home));
  return namesGuarded(path) || namesGuarded(await at.realpath(path).catch(() => ""));
}

/**
 * Whether the input of OpenCode's worktree tool names a folder outside its worktree folder. OpenCode v2.5.1 joins the
 * name to that folder (core/src/worktree.ts) and checks no permission.
 */
export function leavesWorktreeFolder(input: unknown): boolean {
  const name = (input as { name?: unknown } | null | undefined)?.name;
  const text = typeof name === "string" ? name : (JSON.stringify(input) ?? "");
  return text.split(/[\\/"]/).some((part) => part.trim() === "..");
}
