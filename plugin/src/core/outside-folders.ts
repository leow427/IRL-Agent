import type { posix } from "node:path";

/** Where a command runs. `look` says what is at a path, or null when nothing is. */
export interface Place {
  /** The session's folder, where a command without a `workdir` runs. */
  directory: string;
  /** The folders that a command may use without a question. */
  roots: readonly string[];
  home: string;
  env: Readonly<Record<string, string | undefined>>;
  rules: typeof posix;
  look: (path: string) => Promise<"folder" | "file" | null>;
}

/** The variables that hold a folder. Others keep their name, because a list such as PATH is no path. */
const FOLDER_VARIABLES = new Set(["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"]);
const DOLLAR = /\$(?:env:(\w+)|\{(?:env:)?(\w+)\}|(\w+))/iy;
const PERCENT = /%(\w+)%/y;
const SEPARATOR = /[\s;|&()<>{},]/;
/** The text of a here-document, which is input for the program and not part of the command. */
const HEREDOC = /(<<-?\s*(['"]?)([\w-]+)\2[^\n]*\n)(?:[\s\S]*?\n)??[ \t]*\3[ \t]*(?=\n|$)/g;
const SHELL = /(?:^|[\\/])(?:(?:ba|z|da)?sh|pwsh|powershell|cmd)(?:\.exe)?$/i;
const CHANGES_FOLDER = /^(?:cd|chdir|pushd|sl|set-location|push-location)$/i;

/**
 * The folders outside the project that a command names, each as the pattern of OpenCode's `external_directory`
 * permission. OpenCode v2.5.1 looks only at the folder a command starts in and at its `cd` (core/src/shell/parse.ts).
 *
 * This reads the text of the command, so it is a guard against mistakes and no sandbox: what a script, a program or a
 * variable of the command leads to stays unseen, and a link inside the project is not followed.
 */
export async function outsideFolders(input: { command: string; workdir?: string }, at: Place): Promise<string[]> {
  const { rules } = at;
  const windows = rules.sep === "\\";
  const folders = new Set<string>();

  const variable = (text: string, index: number): { raw: string; value: string } | null => {
    for (const pattern of windows ? [DOLLAR, PERCENT] : [DOLLAR]) {
      pattern.lastIndex = index;
      const match = pattern.exec(text);
      if (!match) continue;
      const name = (match[1] ?? match[2] ?? match[3] ?? "").toUpperCase();
      const value = name === "HOME" ? at.home : FOLDER_VARIABLES.has(name) ? at.env[name] : undefined;
      return { raw: match[0], value: value ?? match[0] };
    }
    return null;
  };

  /** The words of a command without their quotes. */
  const words = (text: string): string[] => {
    const found: string[] = [];
    let word = "";
    let quote = "";
    const end = () => {
      if (word !== "") found.push(word);
      word = "";
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (quote !== "'") {
        if (c === (windows ? "`" : "\\")) {
          const next = text[++i] ?? "";
          if (next !== "\n") word += next;
          continue;
        }
        const named = variable(text, i);
        if (named) {
          word += named.value;
          i += named.raw.length - 1;
          continue;
        }
      }
      if (quote !== "") {
        if (c === quote) quote = "";
        else word += c;
      } else if (c === "'" || c === '"') quote = c;
      else if (SEPARATOR.test(c)) end();
      else word += c;
    }
    end();
    return found;
  };

  /** The full path that a word names, or null when it names none or one below the folder it starts at. */
  const locate = (word: string, base: string): string | null => {
    // Git Bash writes a drive as /c/. A colon elsewhere separates two paths, as in `-v /a:/b`.
    let path = windows ? word.replace(/^\/([A-Za-z])(?=\/)/, (_, drive: string) => `${drive.toUpperCase()}:`) : word.split(":")[0]!;
    path = path.replace(/^~(?=$|[\\/])/, () => at.home).replace(/[*?[][\s\S]*$/, "");
    const full = windows ? /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path) : path.startsWith("/");
    return full || path.split(windows ? /[\\/]/ : "/").includes("..") ? rules.resolve(base, path) : null;
  };

  const inside = (path: string) =>
    at.roots.some((root) => {
      const from = rules.relative(root, path);
      return from !== ".." && !from.startsWith(`..${rules.sep}`) && !rules.isAbsolute(from);
    });

  const add = async (path: string) => {
    if (inside(path)) return;
    if (!windows) {
      if (path.startsWith("/dev/")) return;
      // A search pattern or a web route also starts with a slash. A path starts with a folder that exists.
      if ((await at.look(`/${path.split("/")[1]}`)) === null) return;
    }
    const folder = (await at.look(path)) === "folder" ? path : rules.dirname(path);
    const pattern = rules.join(folder, "*");
    folders.add(windows ? pattern.replaceAll("\\", "/") : pattern);
  };

  const read = async (command: string, start: string): Promise<void> => {
    let base = start;
    const list = words(command.replace(HEREDOC, "$1"));
    const runsShell = list.some((word) => SHELL.test(word));
    for (const [i, word] of list.entries()) {
      // OpenCode asks about the folder of a `cd` itself.
      if (CHANGES_FOLDER.test(list[i - 1] ?? "")) {
        base = locate(word, base) ?? rules.resolve(base, word);
        continue;
      }
      // `bash -c "..."` holds a command of its own.
      if (runsShell && /\s/.test(word)) await read(word, base);
      // The rules of the shipped configuration ask about a web address.
      if (word.includes("://")) continue;
      // A path can follow `--name=` or a flag of one letter, as in `-I/usr/include`.
      for (const part of new Set([word, word.slice(word.indexOf("=") + 1), word.replace(/^-\w/, "")])) {
        const path = locate(part, base);
        if (path !== null) await add(path);
      }
    }
  };

  const workdir = input.workdir ?? "";
  await read(input.command, locate(workdir, at.directory) ?? rules.resolve(at.directory, workdir));
  return [...folders];
}
