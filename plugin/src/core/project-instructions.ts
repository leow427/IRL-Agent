import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/** OpenCode skips a larger file. */
const MAX_BYTES = 512 * 1024;
const FILE = "AGENTS.md";

const real = (path: string) => realpath(path).catch(() => path);

/** Whether `child` is `parent` or inside it. */
function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/**
 * The `AGENTS.md` files of a session's folder in OpenCode v2.5.1's text form, which OpenCode itself does not load when
 * the launcher turns the project's configuration off. The walk is OpenCode's (core/src/config/plugin/instruction.ts):
 * from the session's folder up to the home folder, or to the project root outside the home folder, nearest first.
 * `config` is the client's configuration folder, whose own file OpenCode loads. A file that cannot be read is left out.
 * Unlike OpenCode, a link inside the project is followed only to a file inside it, so a cloned repository cannot send
 * one of the person's other files to the model.
 */
export async function projectInstructions(at: { directory: string; project: string; home: string; config: string | undefined }): Promise<string[]> {
  const [start, root, home] = await Promise.all([real(at.directory), real(at.project), real(at.home)]);
  if (!contains(root, start)) return [];
  const stop = contains(home, start) ? home : root;
  const seen = new Set(at.config === undefined ? [] : [await real(join(at.config, FILE))]);
  const texts: string[] = [];
  for (let folder = start; contains(stop, folder); folder = dirname(folder)) {
    const path = join(folder, FILE);
    const target = await realpath(path).catch(() => null);
    if (target !== null && !seen.has(target) && (contains(root, target) || !contains(root, folder))) {
      seen.add(target);
      const content = await read(target);
      if (content !== null) texts.push(`Instructions from: ${path}\n${content}`);
    }
    if (dirname(folder) === folder) break;
  }
  return texts;
}

async function read(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_BYTES) return null;
    return new TextDecoder().decode(await readFile(path));
  } catch {
    return null;
  }
}
