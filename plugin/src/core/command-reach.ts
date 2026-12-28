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

export interface Reach {
  /** The folders outside the project that the command names, as patterns of OpenCode's `external_directory` permission. */
  folders: string[];
  /** What the shipped rule `*.opencode*` must see and the text that OpenCode matches does not hold, in a form it matches. */
  opencode: string[];
  /** It runs `irl run` or `opencode run`, which starts another agent (D-65). */
  startsAgent: boolean;
}

interface Word {
  text: string;
  /** This is no word but the character that ends a command. */
  boundary: boolean;
  /** A variable stood in it. */
  expanded: boolean;
}

/** The variables that hold a folder. Others keep their name, because a list such as PATH is no path. */
const FOLDER_VARIABLES = new Set(["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"]);
const DOLLAR = /\$(?:env:(\w+)|\{(?:env:)?(\w+)\}|(\w+))/iy;
const PERCENT = /%(\w+)%/y;
/** Ends a word, and the ones in BOUNDARY end the command too. */
const SEPARATOR = /[\s;|&()<>{},]/;
const BOUNDARY = /[;|&(){}\n]/;
/** A here-document: its first line, its end marker and its body. */
const HEREDOC = /((?<!<)<<-?\s*(['"\\]?)([\w-]+)['"]?[^\n]*\n)((?:[\s\S]*?\n)??)[ \t]*\3[ \t]*(?=\n|$)/g;
/** Stands for the body of a here-document that a shell reads. No command can hold this character. */
const BODY = "\0";
const SHELL = /(?:^|[\\/])(?:(?:ba|z|da)?sh|pwsh|powershell|cmd)(?:\.exe)?$/i;
const CHANGES_FOLDER = /^(?:cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)$/i;
/** What can stand before the name of a command: a keyword, or a variable for it. */
const BEFORE_NAME = /^(?:if|elif|then|else|while|until|do|!|time|nohup|command|builtin|\w+=.*)$/s;
const AGENT = /(?:^|[\\/])(?:irl|opencode)(?:\.(?:exe|cmd))?$/i;
/** The ones whose target OpenCode reads (core/src/shell/parse.ts). */
const OPENCODE_READS = /^(?:cd|chdir|pushd|set-location|push-location)$/i;
const OPENCODE = /(?<![\w.-])\.opencode(?![\w.-])/i;
/** Git Bash writes a drive as /c/. */
const GIT_BASH_DRIVE = /^\/([A-Za-z])(?=\/)/;

/**
 * What a command reaches that OpenCode's own check does not see. OpenCode v2.5.1 looks only at the folder a command
 * starts in and at its `cd`, and it leaves that `cd` out of the text it matches (core/src/shell/parse.ts).
 *
 * This reads the text of the command, so it is a guard against mistakes and no sandbox: what a script, a program or a
 * variable of the command leads to stays unseen, and a link inside the project is not followed.
 */
export async function commandReach(input: { command: string; workdir?: string }, at: Place): Promise<Reach> {
  const { rules } = at;
  const windows = rules.sep === "\\";
  const folders = new Set<string>();
  const opencode = new Set<string>();
  let startsAgent = false;
  const ruleSeesOpencode = (windows ? input.command.toLowerCase() : input.command).includes(".opencode");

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

  /** The words of a command without their quotes and comments, and between two commands the character that parts them. */
  const words = (text: string): Word[] => {
    const found: Word[] = [];
    let word = "";
    let expanded = false;
    let quote = "";
    const end = () => {
      if (word !== "") found.push({ text: word, boundary: false, expanded });
      word = "";
      expanded = false;
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (c === "#" && quote === "" && /^$|[\s;|&()]/.test(text[i - 1] ?? "")) {
        while (i + 1 < text.length && text[i + 1] !== "\n") i++;
        continue;
      }
      if (quote !== "'") {
        if (c === (windows ? "`" : "\\")) {
          const next = text[++i] ?? "";
          if (next !== "\n") word += next;
          continue;
        }
        const named = variable(text, i);
        if (named) {
          word += named.value;
          expanded = true;
          i += named.raw.length - 1;
          continue;
        }
      }
      if (quote !== "") {
        if (c === quote) quote = "";
        else word += c;
      } else if (c === "'" || c === '"') quote = c;
      else if (SEPARATOR.test(c)) {
        end();
        if (BOUNDARY.test(c)) found.push({ text: c, boundary: true, expanded: false });
      } else word += c;
    }
    end();
    return found;
  };
  const runsShell = (list: Word[]) => list.some((word) => !word.boundary && SHELL.test(word.text));

  /** A path on another computer. Windows signs in there to look at one, so it is never looked at. */
  const network = (path: string) => windows && /^[\\/]{2}/.test(path);

  /** The full path that a word names, or null when it names none or one below the folder it starts at. */
  const locate = (word: string, base: string): string | null => {
    // A colon elsewhere than after a drive separates two paths, as in `-v /a:/b`.
    let path = windows ? word.replace(/^\\\\[?.]\\/, "").replace(GIT_BASH_DRIVE, (_, drive: string) => `${drive.toUpperCase()}:`) : word.split(":")[0]!;
    path = path.replace(/^~(?=$|[\\/])/, () => at.home).replace(/[*?[][\s\S]*$/, "");
    if (network(path) && !/^[\\/]{2}[^\\/]+[\\/]+[^\\/]/.test(path)) return null;
    const full = windows ? /^(?:[A-Za-z]:)?[\\/]/.test(path) : path.startsWith("/");
    return full || path.split(windows ? /[\\/]/ : "/").includes("..") ? rules.resolve(base, path) : null;
  };
  /** A pattern, a web route or a switch also starts with a slash. A path from the root starts with a folder that exists. */
  const startsAtFolder = async (word: string, path: string) => {
    if (windows && (network(word) || GIT_BASH_DRIVE.test(word) || !/^[\\/]/.test(word))) return true;
    const { root } = rules.parse(path);
    return (await at.look(rules.join(root, path.slice(root.length).split(rules.sep)[0]!))) !== null;
  };
  /** Whether a quoted word with a space is one path and no command. */
  const isPath = async (word: string, base: string) => {
    const path = locate(word, base);
    if (path === null) return false;
    if (network(path) || (await at.look(path)) !== null) return true;
    const first = word.split(/\s/)[0]!;
    return (await at.look(rules.dirname(path))) === "folder" && (await at.look(locate(first, base) ?? rules.resolve(base, first))) === null;
  };

  const inside = (path: string) =>
    at.roots.some((root) => {
      const from = rules.relative(root, path);
      return from !== ".." && !from.startsWith(`..${rules.sep}`) && !rules.isAbsolute(from);
    });

  const add = async (path: string) => {
    if (inside(path) || (!windows && path.startsWith("/dev/"))) return;
    const folder = !network(path) && (await at.look(path)) === "folder" ? path : rules.dirname(path);
    const pattern = rules.join(folder, "*");
    folders.add(windows ? pattern.replaceAll("\\", "/") : pattern);
  };

  /** The commands after this one run in `path`. OpenCode matches the text for another shell with the `cd` in it. */
  const enter = (path: string, hidden: boolean) => {
    const from = rules.relative(at.directory, path).replaceAll("\\", "/");
    if (inside(path) && OPENCODE.test(from) && !(hidden && ruleSeesOpencode)) opencode.add(`cd ${from.replace(OPENCODE, ".opencode")}`);
    return path;
  };

  /** `hidden` marks text for another shell, in which OpenCode sees no `cd`. */
  const read = async (command: string, start: string, hidden: boolean): Promise<void> => {
    const bodies: string[] = [];
    const list = words(
      command.replace(HEREDOC, (_, head: string, _quote, _marker, body: string, index: number) => {
        // The body is input for the program and not part of the command, unless that program is a shell.
        if (!runsShell(words(command.slice(command.lastIndexOf("\n", index) + 1, index) + head))) return head;
        return `${head}${BODY}${bodies.push(body) - 1}\n`;
      }),
    );
    const shell = runsShell(list);
    let base = start;
    let previous = start;
    /** The folders that `popd` returns to. */
    const pushed: string[] = [];
    /** The folders to return to at the brackets that are still open. */
    const outer: string[] = [];
    /** What the command being read has shown so far: nothing, its name, or a change of folder without its target. */
    let state: "start" | "named" | "moving" = "start";
    /** Whether OpenCode reads the target of this change of folder. */
    let opencodeReads = false;
    let timed = false;
    /** The word before, while the subcommand of `irl` or `opencode` has not come yet. */
    let beforeSubcommand: string | null = null;
    const move = (path: string) => {
      previous = base;
      base = enter(path, hidden);
      state = "named";
    };
    for (const { text: word, boundary, expanded } of [...list, { text: "\n", boundary: true, expanded: false }]) {
      if (boundary) {
        // A `cd` alone goes home, and OpenCode asks nothing about it.
        if (state === "moving") {
          move(at.home);
          await add(base);
        }
        if (word === "(") outer.push(base);
        if (word === ")") base = outer.pop() ?? base;
        state = "start";
        timed = false;
        beforeSubcommand = null;
        continue;
      }
      if (word.startsWith(BODY)) {
        await read(bodies[Number(word.slice(1))] ?? "", base, true);
        continue;
      }
      if (state === "moving") {
        if (word === "-") move(previous);
        else if (!word.startsWith("-") && !(windows && /^\/d$/i.test(word))) {
          const from = (folder: string) => locate(word, folder) ?? rules.resolve(folder, word);
          move(from(base));
          // OpenCode asks about this folder itself when it finds the same one. It knows no variable, and it starts every
          // `cd` of a line at the first folder.
          if (hidden || expanded || !opencodeReads || from(first) !== base) await add(base);
        }
        continue;
      }
      if (word === "time") timed = true;
      if (beforeSubcommand !== null) {
        if (word === "run") startsAgent = true;
        // A word after a flag can be the value of that flag.
        beforeSubcommand = word.startsWith("-") || beforeSubcommand.startsWith("-") ? word : null;
      }
      if (state === "start" && !BEFORE_NAME.test(word)) {
        state = "named";
        if (AGENT.test(word)) beforeSubcommand = word;
        if (CHANGES_FOLDER.test(word)) {
          opencodeReads = OPENCODE_READS.test(word) && !timed;
          if (/^push/i.test(word)) pushed.push(base);
          if (/^pop/i.test(word)) move(pushed.pop() ?? base);
          else state = "moving";
          continue;
        }
      }
      // `bash -c "..."` holds a command of its own.
      if (shell && /\s/.test(word) && !(await isPath(word, base))) {
        await read(word, base, true);
        continue;
      }
      if (!ruleSeesOpencode && OPENCODE.test(word)) opencode.add(word.replace(OPENCODE, ".opencode"));
      // Double quotes can hold `$(...)`, which OpenCode reads itself.
      const substitution = word.indexOf("$(");
      if (substitution >= 0) await read(word.slice(substitution), base, false);
      // The rules of the shipped configuration ask about a web address.
      if (word.includes("://")) continue;
      // A path can follow `--name=` or a flag of one letter, as in `-I/usr/include`. In `-F/` the slash is a separator.
      for (const part of new Set([word, word.slice(word.indexOf("=") + 1), word.replace(/^-\w/, "")])) {
        const path = part === "/" && part !== word ? null : locate(part, base);
        if (path !== null && (await startsAtFolder(part, path))) await add(path);
      }
    }
  };

  const workdir = input.workdir ?? "";
  const first = enter(locate(workdir, at.directory) ?? rules.resolve(at.directory, workdir), false);
  await read(input.command, first, false);
  return { folders: [...folders], opencode: [...opencode], startsAgent };
}
