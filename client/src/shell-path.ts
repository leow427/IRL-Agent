/** The line that puts `irl` on the PATH of a person's shell on macOS and Linux (PA-446). */
import { closeSync, existsSync, ftruncateSync, lstatSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";

/** What the installer added, as install.json keeps it. */
export interface PathLine {
  file: string;
  /** The exact text, with a line break before it when the file did not end in one. */
  added: string;
  /** Whether the installer made the file. */
  created: boolean;
}

type Env = Record<string, string | undefined>;

/** The start-up file and the line for the shell in use, or null when there is no safe one. */
export function pathLine(bin: string, env: Env, platform: NodeJS.Platform): { file: string; line: string } | null {
  const home = env.HOME;
  // PATH has no way to write a colon.
  if (!home || /[:\n\r]/.test(bin)) return null;
  const rest = bin.startsWith(`${home}/`) ? bin.slice(home.length) : "";
  const inHome = /^[\w./-]+$/.test(rest) ? `$HOME${rest}` : null;
  switch (basename(env.SHELL ?? "")) {
    case "zsh":
      return { file: join(env.ZDOTDIR || home, ".zshrc"), line: sh(bin, inHome) };
    case "bash": {
      // Terminals on macOS start a login shell, which reads only the first of these.
      const login = [".bash_profile", ".bash_login", ".profile"];
      const name = platform === "darwin" ? (login.find((n) => existsSync(join(home, n))) ?? login[0]!) : ".bashrc";
      return { file: join(home, name), line: sh(bin, inHome) };
    }
    case "fish":
      return {
        file: join(env.XDG_CONFIG_HOME || join(home, ".config"), "fish/config.fish"),
        line: `set -gx PATH ${inHome ? `"${inHome}"` : `'${bin.replace(/[\\']/g, "\\$&")}'`} $PATH`,
      };
    default:
      return null;
  }
}

const sh = (bin: string, inHome: string | null) => (inHome ? `export PATH="${inHome}:$PATH"` : `export PATH='${bin.replaceAll("'", "'\\''")}':"$PATH"`);

/** Whether the file has the line already. */
export const hasLine = (file: string, line: string) => existsSync(file) && readFileSync(file, "utf8").split("\n").includes(line);

/** What `append` will do. Nothing is changed yet. */
export function planLine(file: string, line: string): PathLine {
  const created = !existsSync(file);
  if (!created && !statSync(file).isFile()) throw new Error(`${file} is not a file.`);
  const text = created ? "" : readFileSync(file);
  return { file, added: `${text.length > 0 && text.at(-1) !== 10 ? "\n" : ""}${line}\n`, created };
}

/** Writes at the end of the file itself, so that its permissions and a link to it stay. */
export function append(p: PathLine): void {
  // "wx" refuses a link that leads nowhere.
  writeFileSync(p.file, p.added, { flag: p.created ? "wx" : "a" });
}

/** Takes the added line out, wherever it is now and whatever ends it. False when no whole line is equal to it. */
export function remove(p: PathLine): boolean {
  if (!existsSync(p.file)) return false;
  // One character for each byte, so that nothing else in the file changes.
  const text = readFileSync(p.file, "latin1");
  const line = Buffer.from(p.added.trim()).toString("latin1");
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const i = lines.findIndex((l) => l.replace(/\r?\n$|\r$/, "") === line);
  if (i < 0) return false;
  const before = lines.slice(0, i).join("");
  const tail = Buffer.from(lines.slice(i + 1).join(""), "latin1");
  // The line break that the installer put before its line goes too, unless something follows.
  const at = tail.length === 0 && p.added.startsWith("\n") ? before.replace(/\r?\n$/, "").length : before.length;
  if (p.created && at + tail.length === 0 && !lstatSync(p.file).isSymbolicLink()) {
    unlinkSync(p.file);
    return true;
  }
  const fd = openSync(p.file, "r+");
  try {
    writeSync(fd, tail, 0, tail.length, at);
    ftruncateSync(fd, at + tail.length);
  } finally {
    closeSync(fd);
  }
  return true;
}
