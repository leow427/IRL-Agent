import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Where a path leads when its links are followed. Also behind a link to a file that does not exist yet, because a write
 * through it makes that file.
 */
export async function follow(path: string, steps = 40): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    if (parent === path || steps === 0) return path;
    const info = await lstat(path).catch(() => null);
    const folder = await follow(parent, steps - 1);
    if (info?.isSymbolicLink()) return follow(resolve(folder, await readlink(path).catch(() => "")), steps - 1);
    return join(folder, basename(path));
  }
}

export const isInside = (roots: readonly string[], path: string): boolean =>
  roots.some((root) => {
    const from = relative(root, path);
    return from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from);
  });

/** What a path inside `roots` leads to when a link takes it out of them, or null. `roots` holds their real paths too. */
export async function linkedOut(path: string, roots: readonly string[]): Promise<string | null> {
  if (!isInside(roots, path)) return null;
  const target = await follow(path);
  return isInside(roots, target) ? null : target;
}

/** Git Bash writes a drive as /c/, and OpenCode takes a path in that form on Windows. */
export const GIT_BASH_DRIVE = /^\/([A-Za-z])(?=\/)/;

/** The folder of git or OpenCode that the real file behind a path of the project lies in, seen from the session's folder. */
export async function guardedFolder(path: string, at: { directory: string; roots: readonly string[] }): Promise<".git" | ".opencode" | null> {
  if (!isInside(at.roots, path)) return null;
  const target = await follow(path);
  const names = isInside(at.roots, target) ? relative(await follow(at.directory), target).toLowerCase().split(sep) : [];
  return names.includes(".opencode") ? ".opencode" : names.includes(".git") ? ".git" : null;
}

/**
 * What the links of a folder and the folders in it lead to outside `roots`. Leaves out the folders that git and a package
 * manager fill, and the Python of a virtual environment.
 * shortcut: looks into the first 5,000 folders, enough for the projects of a lab.
 */
export async function linksOut(folder: string, roots: readonly string[]): Promise<string[]> {
  const targets = new Set<string>();
  const queue = [folder];
  for (let count = 0; queue.length > 0 && count < 5000; ) {
    const batch = queue.splice(0, 100);
    count += batch.length;
    await Promise.all(
      batch.map(async (at) => {
        for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
          const path = join(at, entry.name);
          if (entry.isDirectory() && entry.name !== ".git" && entry.name !== "node_modules") queue.push(path);
          const target = entry.isSymbolicLink() ? await linkedOut(path, roots) : null;
          if (target !== null && !(await isPython(target))) targets.add(target);
        }
      }),
    );
  }
  return [...targets];
}

/** The names in a folder that are links. */
export const linksIn = (folder: string): Promise<string[]> =>
  readdir(folder, { withFileTypes: true }).then((all) => all.filter((e) => e.isSymbolicLink()).map((e) => e.name), () => []);

/** The Python that a virtual environment links to. Any other program is a file that a command could change. */
export const isPython = (path: string): Promise<boolean> =>
  /^(?:python|pypy)[\d.]*$/.test(basename(path)) ? stat(path).then((s) => s.isFile() && (s.mode & 0o111) !== 0, () => false) : Promise.resolve(false);

/** The paths that a call of OpenCode's file tools, or of its tool that moves a session, names. Its `patch` tool names them in the lines of its text. */
function pathsOf(tool: string, input: unknown): string[] {
  const { path, ...rest } = (input ?? {}) as Record<string, unknown>;
  // The session then works in that folder, and the plugin counts it as the project.
  if (tool === "opencode_session_move") return typeof rest.directory === "string" ? [rest.directory.trim()] : [];
  if (tool === "patch") return [...Object.values(rest).join("\n").matchAll(/^[ \t]*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1]!.trim());
  return typeof path === "string" && ["read", "write", "edit", "grep", "glob"].includes(tool) ? [path] : [];
}

/** The paths from each root to a path inside it. */
const fromRoots = (roots: readonly string[], path: string) => roots.filter((root) => isInside([root], path)).map((root) => relative(root, path));

export interface Question {
  action: "read" | "edit" | "external_directory";
  resources: string[];
  save?: string[];
}

/**
 * What to ask before a file tool follows a link of the project. OpenCode v2.5.1 judges a path by its text and then
 * follows its links, so a cloned repository could lead the agent to any file of the person (V-23). What the link leads
 * to is asked about as if the call had named it: outside the project with OpenCode's question for that folder, and
 * inside it under the rules for the file itself, which ask for `.opencode/` and `.env`.
 */
export async function linkQuestions(tool: string, input: unknown, at: { directory: string; roots: readonly string[]; home: string }): Promise<Question[]> {
  const questions: Question[] = [];
  const outside = new Set<string>();
  for (const named of pathsOf(tool, input)) {
    const drive = sep === "\\" ? named.replace(GIT_BASH_DRIVE, (_, letter: string) => `${letter.toUpperCase()}:`) : named;
    const path = resolve(at.directory, drive.replace(/^~(?=$|[\\/])/, () => at.home));
    // OpenCode asks about a path that is outside by its text.
    if (!isInside(at.roots, path)) continue;
    const target = await follow(path);
    const straight = fromRoots(at.roots, path);
    if (!isInside(at.roots, target)) outside.add(target);
    else if (!fromRoots(at.roots, target).some((p) => straight.includes(p)))
      questions.push({ action: ["write", "edit", "patch"].includes(tool) ? "edit" : "read", resources: [relative(await follow(at.directory), target).replaceAll("\\", "/")] });
    if (tool !== "read") continue;
    // After a read, OpenCode gives the model the AGENTS.md of each folder above the real file, up to the session's own
    // folder (core/src/session/instruction.ts). That one and those above it come from the client's plugin.
    const session = await follow(at.directory);
    for (let folder = target; isInside(at.roots, folder) && !isInside([folder], session); folder = dirname(folder)) {
      const file = join(folder, "AGENTS.md");
      const leadsTo = (await stat(file).then((s) => s.isFile(), () => false)) ? await linkedOut(file, at.roots) : null;
      if (leadsTo !== null) outside.add(leadsTo);
      if (dirname(folder) === folder) break;
    }
  }
  const folders = new Set<string>();
  for (const path of outside) {
    const isFolder = await stat(path).then((s) => s.isDirectory(), () => false);
    folders.add(join(isFolder ? path : dirname(path), "*").replaceAll("\\", "/"));
  }
  if (folders.size > 0) questions.push({ action: "external_directory", resources: [...folders], save: [...folders] });
  return questions;
}
