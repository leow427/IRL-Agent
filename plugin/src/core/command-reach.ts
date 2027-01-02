import type { posix } from "node:path";
import { GIT_BASH_DRIVE } from "./links";
import { asksByName, findsFiles, firstWords, gitCommand, plainName, programsIn, runsUnseen, writes } from "./risky";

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
  /** The disk takes `RM` for `rm`, as on macOS and Windows. */
  anyCase: boolean;
  /** What a path inside `roots` leads to when a link takes it out of them, or null. A Python counts as inside, unless the command `changes` it. */
  linkedOut: (path: string, changes: boolean) => Promise<string | null>;
  /** The names in a folder that are links. */
  linksIn: (folder: string) => Promise<string[]>;
  /** What all links of the project lead to outside it. */
  linksOut: () => Promise<string[]>;
  /** The folder of git or OpenCode that the real file behind a path of the project lies in, or null. */
  guarded: (path: string) => Promise<".git" | ".opencode" | null>;
}

export interface Reach {
  /** The folders outside the project that the command names, as patterns of OpenCode's `external_directory` permission. */
  folders: string[];
  /** What the shipped rule `*.opencode*` must see and the text that OpenCode matches does not hold, in a form it matches. */
  opencode: string[];
  /** The commands that ask whatever the rules say. */
  risky: string[];
  /** The commands whose program the rules do not recognize as it is written, in the form that they know. */
  plain: string[];
  /** It runs `irl run` or `opencode run`, which starts another agent (D-65). */
  startsAgent: boolean;
}

interface Word {
  text: string;
  /** This is no word but the character that ends a command. */
  boundary: boolean;
  /** A variable stood in it. */
  expanded: boolean;
  /** The output of the command goes into it. */
  output: boolean;
}

/** The variables that hold a folder. Others keep their name, because a list such as PATH is no path. */
const FOLDER_VARIABLES = new Set(["HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"]);
const DOLLAR = /\$(?:env:(\w+)|\{(?:env:)?(\w+)\}|(\w+))/iy;
const PERCENT = /%(\w+)%/y;
/** Text in `$'...'`, which a shell takes as it is when it holds no backslash. */
const DOLLAR_QUOTE = /\$'((?:[^'\\]|\\[\s\S])*)'/y;
/** A variable that a command sets, and the words that can stand before one. */
const ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/;
const DECLARES = /^(?:export|declare|local|readonly|typeset)$/;
/** Ends a word, and the ones in BOUNDARY end the command too. */
const SEPARATOR = /[\s;|&()<>{},]/;
const BOUNDARY = /[;|&(){}\n]/;
/** What a shell other than PowerShell makes several names of, as in `docs/{a,b}.md`. */
const BRACES = /\{([\w./~*?:@%+=,-]*,[\w./~*?:@%+=,-]*)\}/y;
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

/**
 * What a command reaches that OpenCode's own check does not see. OpenCode v2.5.1 looks only at the folder a command
 * starts in and at its `cd`, and it leaves that `cd` out of the text it matches (core/src/shell/parse.ts).
 *
 * A link inside the project that the command names is followed. When the command can come across links by itself, as
 * `find` does, each link that leads out of the project counts. This reads the text of the command, so it is a guard
 * against mistakes and no sandbox: what a script or a program that it starts does stays unseen.
 */
export async function commandReach(input: { command: string; workdir?: string }, at: Place): Promise<Reach> {
  const { rules } = at;
  const windows = rules.sep === "\\";
  const folders = new Set<string>();
  const opencode = new Set<string>();
  const risky = new Set<string>();
  const plain = new Set<string>();
  let startsAgent = false;
  /** The variables that the command itself sets, or null for one that it sets to several things. */
  const own = new Map<string, string | null>();
  /** A path of the command can hold something that is known only while it runs. */
  let unknown = false;
  const seen = windows ? input.command.toLowerCase() : input.command;
  const ruleSeesOpencode = seen.includes(".opencode");

  const variable = (text: string, index: number): { raw: string; value: string } | null => {
    for (const pattern of windows ? [DOLLAR, PERCENT] : [DOLLAR]) {
      pattern.lastIndex = index;
      const match = pattern.exec(text);
      if (!match) continue;
      const named = match[1] ?? match[2] ?? match[3] ?? "";
      const name = named.toUpperCase();
      // `$PWD` is the folder that the command is in by then, so a path goes on from there.
      const value = name === "PWD" ? "." : name === "HOME" ? at.home : FOLDER_VARIABLES.has(name) ? at.env[name] : undefined;
      // What a command sets, it can also set in ways that are not read here.
      unknown ||= value === undefined || own.has(named);
      return { raw: match[0], value: value ?? own.get(named) ?? match[0] };
    }
    return null;
  };

  /** The words of a command without their quotes and comments, and between two commands the character that parts them. */
  const words = (text: string): Word[] => {
    const found: Word[] = [];
    let word = "";
    /** The names so far that `word` goes on with. More than one only after braces. */
    let starts = [""];
    let expanded = false;
    let output = false;
    let quote = "";
    let braces: RegExpExecArray | null = null;
    const end = () => {
      const count = found.length;
      const set = ASSIGNMENT.exec(word);
      const before = found.at(-1);
      if (set && (!before || before.boundary || ASSIGNMENT.test(before.text) || DECLARES.test(before.text))) own.set(set[1]!, own.has(set[1]!) ? null : set[2]!);
      for (const start of starts) if (start + word !== "") found.push({ text: start + word, boundary: false, expanded, output });
      if (found.length > count) output = false;
      word = "";
      starts = [""];
      expanded = false;
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (c === "#" && quote === "" && /^$|[\s;|&()]/.test(text[i - 1] ?? "")) {
        while (i + 1 < text.length && text[i + 1] !== "\n") i++;
        continue;
      }
      // In bash, `{}` is a word, as `find` and `xargs` take it.
      if (!windows && quote === "" && c === "{" && text[i + 1] === "}") {
        word += "{}";
        i++;
        continue;
      }
      DOLLAR_QUOTE.lastIndex = i;
      const quoted = !windows && quote === "" ? DOLLAR_QUOTE.exec(text) : null;
      if (quoted) {
        const readable = !quoted[1]!.includes("\\");
        word += readable ? quoted[1]! : quoted[0];
        unknown ||= !readable;
        i += quoted[0].length - 1;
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
      else if (!windows && c === "{" && ((BRACES.lastIndex = i), (braces = BRACES.exec(text))) && starts.length < 100) {
        const names = braces[1]!.split(",");
        starts = starts.flatMap((start) => names.map((name) => start + word + name));
        word = "";
        i += braces[0].length - 1;
      } else if (SEPARATOR.test(c)) {
        end();
        output ||= c === ">";
        if (BOUNDARY.test(c)) found.push({ text: c, boundary: true, expanded: false, output: false });
      } else word += c;
    }
    end();
    return found;
  };
  const runsShell = (list: Word[]) => list.some((word) => !word.boundary && SHELL.test(word.text));

  /** A path on another computer. Windows signs in there to look at one, so it is never looked at. */
  const network = (path: string) => windows && /^[\\/]{2}/.test(path);

  /** The path in a word, without the pattern at its end. */
  const pathIn = (word: string) => {
    // A colon elsewhere than after a drive separates two paths, as in `-v /a:/b`.
    const path = windows ? word.replace(/^\\\\[?.]\\/, "").replace(GIT_BASH_DRIVE, (_, drive: string) => `${drive.toUpperCase()}:`) : word.split(":")[0]!;
    const user = windows ? path : path.replace(/^~(?=[A-Za-z_])/, () => `${rules.dirname(at.home)}/`);
    return user.replace(/^~(?=$|[\\/])/, () => at.home).replace(/[*?[][\s\S]*$/, "");
  };
  /** The full path that a word names, or null when it names none or one below the folder it starts at. */
  const locate = (word: string, base: string): string | null => {
    const path = pathIn(word);
    if (network(path) && !/^[\\/]{2}[^\\/]+[\\/]+[^\\/]/.test(path)) return null;
    const full = windows ? /^(?:[A-Za-z]:)?[\\/]/.test(path) : path.startsWith("/");
    return full || path.split(windows ? /[\\/]/ : "/").includes("..") ? rules.resolve(base, path) : null;
  };
  /** A pattern, a web route or a switch also starts with a slash. A path from the root starts with a folder that exists. */
  const startsAtFolder = async (word: string, path: string) => {
    if (network(path)) return true;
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

  /**
   * Adds what the links inside the project lead to that a word names, by itself or with a pattern such as `docs/*`. Gives
   * back whether the word leads into the folder of git or OpenCode in a way that the rules do not see.
   */
  const addLinked = async (word: string, base: string, changes: boolean): Promise<boolean> => {
    if (network(word) || /[\n\0]/.test(word)) return false;
    const named = pathIn(word);
    const pattern = word.slice(word.search(/[*?[]/)).split(/[\\/]/)[0]!;
    // The name of a file can hold the signs of a pattern, as in `app/[slug]/page.tsx`.
    const paths = [rules.resolve(base, named), ...(named === word ? [] : [rules.resolve(base, word)])];
    const folder = /[\\/]$|^$/.test(named) ? paths[0]! : rules.dirname(paths[0]!);
    // A folder outside is asked about by its name.
    if (/[*?[]/.test(word) && inside(folder)) {
      const start = /[\\/]$|^$/.test(named) ? "" : rules.basename(named);
      // In a pattern, every sign but the three stands for itself. A set such as [ab] counts as any one sign.
      // With many stars it would take long to compare, so each link counts.
      const names = pattern.split(/\*+/).length > 4 ? /^/ : new RegExp(`^${`${start}${pattern}`.replace(/\[[^\]]*\]?/g, "?").replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*+/g, ".*").replaceAll("?", ".")}$`, "s");
      paths.push(...(await at.linksIn(folder)).filter((name) => names.test(name)).map((name) => rules.join(folder, name)));
    }
    let hidden = false;
    for (const path of paths) {
      const target = await at.linkedOut(path, changes);
      if (target !== null) await add(target);
      const guarded = await at.guarded(path);
      if (guarded !== null) hidden ||= (guarded === ".git" && changes) || !rules.relative(at.directory, path).split(rules.sep).includes(guarded);
    }
    return hidden;
  };

  /** The commands after this one run in `path`. OpenCode matches the text for another shell with the `cd` in it. */
  const enter = async (path: string, hidden: boolean) => {
    const from = rules.relative(at.directory, path).replaceAll("\\", "/");
    if (inside(path)) {
      if (OPENCODE.test(from)) {
        if (!(hidden && ruleSeesOpencode)) opencode.add(`cd ${from.replace(OPENCODE, ".opencode")}`);
      } else if (!network(path) && (await at.guarded(path)) !== null) risky.add(`cd ${from}`);
    }
    return path;
  };

  const nameOf = (word: string) => plainName(word, windows, at.anyCase);
  /** Judges one command by its words, from the name of its program on. `after` is what parts it from the one before. */
  const judge = (command: string[], leadsIn: boolean, after: string, unseenInput: boolean) => {
    if (command.length === 0) return;
    if (leadsIn) risky.add([nameOf(command[0]!), ...command.slice(1)].join(" "));
    for (const [word = "", ...args] of programsIn(command, nameOf)) {
      const name = nameOf(word);
      const text = [name, ...args].join(" ");
      if (AGENT.test(word) && firstWords(args).some((i) => args[i] === "run")) startsAgent = true;
      // In PowerShell a variable alone is a value, and `&` before it runs it.
      const isValue = windows && name.startsWith("$") && after !== "&";
      if (asksByName(name, args) || (!isValue && runsUnseen(name, args, unseenInput))) risky.add(text);
      // The rule for a web address asks whatever the name of the program is.
      else if (args.length > 0 && !(text.includes("://") && seen.includes("://")) && (!seen.includes(`${name} `) || (name === "git" && !seen.includes(` ${gitCommand(args).command}`)))) plain.add(text);
    }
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
    /** The words of the command being read, from its name on. */
    let current: string[] = [];
    let leadsIn = false;
    /** What parts this command from the one before. After `|`, the output of that one goes into this one. */
    let after = "";
    const move = async (path: string) => {
      previous = base;
      base = await enter(path, hidden);
      state = "named";
    };
    for (const { text: word, boundary, expanded, output } of [...list, { text: "\n", boundary: true, expanded: false, output: false }]) {
      if (boundary) {
        // A `cd` alone goes home, and OpenCode asks nothing about it.
        if (state === "moving") {
          await move(at.home);
          await add(base);
        }
        judge(current, leadsIn, after, after === "|" && bodies.length === 0);
        after = word;
        current = [];
        leadsIn = false;
        if (word === "(") outer.push(base);
        if (word === ")") base = outer.pop() ?? base;
        state = "start";
        timed = false;
        continue;
      }
      if (word.startsWith(BODY)) {
        await read(bodies[Number(word.slice(1))] ?? "", base, true);
        continue;
      }
      if (state === "moving") {
        if (word !== "-") await addLinked(word, base, false);
        if (word === "-") await move(previous);
        else if (!word.startsWith("-") && !(windows && /^\/d$/i.test(word))) {
          const from = (folder: string) => locate(word, folder) ?? rules.resolve(folder, word);
          await move(from(base));
          // OpenCode asks about this folder itself when it finds the same one. It knows no variable, and it starts every
          // `cd` of a line at the first folder.
          if (hidden || expanded || !opencodeReads || from(first) !== base) await add(base);
        }
        continue;
      }
      if (word === "time") timed = true;
      // A flag here belongs to the word before the name, as in `time -p make`.
      const isName = state === "start" && !BEFORE_NAME.test(word) && !word.startsWith("-");
      if (isName) {
        state = "named";
        if (CHANGES_FOLDER.test(word)) {
          opencodeReads = OPENCODE_READS.test(word) && !timed;
          if (/^push/i.test(word)) pushed.push(base);
          if (/^pop/i.test(word)) await move(pushed.pop() ?? base);
          else state = "moving";
          continue;
        }
      }
      if (isName || current.length > 0) current.push(word);
      // `bash -c "..."` holds a command of its own.
      if (shell && /\s/.test(word) && !(await isPath(word, base))) {
        await read(word, base, true);
        continue;
      }
      if (!ruleSeesOpencode && OPENCODE.test(word)) opencode.add(word.replace(OPENCODE, ".opencode"));
      // Double quotes can hold `$(...)`, which OpenCode reads itself.
      const substitution = word.indexOf("$(");
      if (substitution >= 0) await read(word.slice(substitution + 1), base, false);
      // The rules of the shipped configuration ask about a web address.
      if (word.includes("://")) continue;
      // A path can follow `--name=` or a flag of one letter, as in `-I/usr/include`. In `-F/` the slash is a separator.
      for (const part of new Set([word, word.slice(word.indexOf("=") + 1), word.replace(windows ? /^-\w+:|^-\w/ : /^-\w/, "")])) {
        const path = part === "/" && part !== word ? null : locate(part, base);
        if (path !== null && (await startsAtFolder(part, path))) await add(path);
        // A program that is started through a link, as in a virtual environment, gives nothing of its file away.
        if (isName || /^--?(?:exclude|x$)/.test(word) || /^--?(?:exclude|x$)/.test(current.at(-2) ?? "")) continue;
        if (await addLinked(part, base, output || (current.length > 0 && programsIn(current, nameOf).some((p) => writes(nameOf(p[0]!)))))) leadsIn = true;
      }
    }
  };

  const workdir = input.workdir ?? "";
  const first = await enter(locate(workdir, at.directory) ?? rules.resolve(at.directory, workdir), false);
  await addLinked(workdir, at.directory, false);
  await read(input.command, first, false);
  if (unknown || findsFiles(input.command)) for (const target of await at.linksOut()) await add(target);
  return { folders: [...folders], opencode: [...opencode], risky: [...risky], plain: [...plain], startsAgent };
}
