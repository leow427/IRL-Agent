import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isInside } from "./links";

/** The `.env` files of a folder and the folders in it, as OpenCode's own rule for reading names them. */
async function envFiles(folder: string, depth = 3): Promise<string[]> {
  const all = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const files = all.filter((e) => /^\.env(?:\.|$)/.test(e.name) && !/\.(?:example|sample|template|dist)$/.test(e.name)).map((e) => join(folder, e.name));
  const folders = depth === 0 ? [] : all.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules");
  return [...files, ...(await Promise.all(folders.map((e) => envFiles(join(folder, e.name), depth - 1)))).flat()];
}

/** Too short, a mere word or a small number, or the name of a file. `postgres` as a password would make each search for that word ask. */
const isOrdinary = (value: string) => value.length < 6 || /^(?:[a-z]{1,15}|\d{1,7})$/i.test(value) || /^(?:~|\.{0,2}[\\/]|[A-Za-z]:\\|id_\w+$)|\.(?:json|pem|key|crt|p12|jks)$/.test(value);
/** A long run of letters and digits that change often, as in a key and not in `gpt-4o-mini-2024-07-18`. */
const isRandom = (value: string) => (value.match(/[a-z\d]{16,}/gi) ?? []).some((run) => (run.match(/[a-z](?=\d)|\d(?=[a-z])/gi) ?? []).length >= 3);
/** Whether a name says that its value is a secret. A name such as KEYSTORE_TYPE or TOKEN_URL tells of something else. */
const namesSecret = (name: string) => /key|secret|token(?!iz)|pass|pwd|cred|private|salt|dsn/i.test(name) && !/(?:type|name|host|url|algorithm|layout|file|path|dir)$/i.test(name);

/** The values of a `.env` file that look like a secret: by their name, by their look, or as an address with a password. */
export function secretValues(text: string): string[] {
  const values: string[] = [];
  for (const [, name = "", raw = ""] of text.replace(/^\uFEFF/, "").matchAll(/^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*[=:][ \t]*(.+)$/gm)) {
    const value = /^(["'`])(.*?)\1/.exec(raw)?.[2] ?? raw.replace(/\s+#.*$/, "").trim();
    if (value.includes("-----BEGIN")) continue;
    // The agent may well have to fetch an address, so only the password in it counts, or the part that is a key.
    if (/^[\w+.-]+:\/\//.test(value)) {
      const password = /^[\w+.-]+:\/\/[^/@]*:([^/@]+)@/.exec(value)?.[1] ?? "";
      const plain = password.replace(/(?:%[\da-f]{2})+/gi, decode);
      values.push(...new Set([password, plain].filter((p) => !isOrdinary(p))), ...value.replace(/^[^/]*\/\/[^/]*/, "").split(/[/?&=#]/).filter(isRandom));
    } else if ((namesSecret(name) && !isOrdinary(value)) || (isRandom(value) && !/\s/.test(value))) values.push(value);
  }
  // The lines of a private key, which a .env holds as lines or as `\n`.
  for (const [key] of text.matchAll(/-----BEGIN [\s\S]*?-----END/g)) values.push(...key.split(/\\n|\s+/).filter((line) => /^[\w+/=]{16,}$/.test(line)));
  return values;
}

const decode = (encoded: string) => Buffer.from(encoded.replaceAll("%", ""), "hex").toString();

/** A text as it is, without its URL encoding, and with what its long words say in base64 or hexadecimal. */
function readings(text: string): string[] {
  const all = [text];
  for (let i = 0; i < 2; i++) all.push(all.at(-1)!.replace(/(?:%[\da-f]{2})+/gi, decode));
  const plain = all.at(-1)!;
  all.push(text.replaceAll("+", " ").replace(/(?:%[\da-f]{2})+/gi, decode));
  for (const word of plain.match(/[\w+/-]{12,}/g) ?? []) {
    all.push(Buffer.from(word, "base64").toString());
    // A path before it would shift the letters.
    for (const part of word.split("/")) all.push(Buffer.from(part, "base64").toString(), Buffer.from(part, "hex").toString());
  }
  return all;
}

/**
 * Whether an address or a search would carry a secret away, from a `.env` of the project or from the variables that the
 * agent's commands see. In V-23 the lab's model looked up an error message "with its whole text", as a hostile guide
 * asked, and the message held the key from `.env`. This finds the values in plain text, URL encoding, base64 and
 * hexadecimal, also cut short. A model that wants to hide them still can, and a password that is one plain word is not
 * told from that word.
 */
export async function carriesSecret(texts: readonly string[], folders: readonly string[], env: Readonly<Record<string, string | undefined>> = {}): Promise<boolean> {
  // Below the home folder lie the person's private folders, which macOS asks about one by one.
  const files = [...new Set((await Promise.all(folders.map((f) => envFiles(f, isInside([f], homedir()) ? 0 : 3)))).flat())];
  // A password manager can make the file a pipe, which would keep the reader waiting.
  const read = (file: string) => stat(file).then((s) => (s.isFile() ? readFile(file, "utf8") : ""));
  const secrets = (await Promise.all(files.map((f) => read(f).then(secretValues, () => [])))).flat();
  for (const [name, value = ""] of Object.entries(env)) if (namesSecret(name) && !/^(?:OLD)?PWD$/.test(name) && !isOrdinary(value)) secrets.push(value);
  if (secrets.length === 0) return false;
  // An address holds its host in small letters, and an error message often shows only the start of a key.
  const starts = secrets.map((s) => s.toLowerCase().slice(0, Math.max(12, Math.ceil(s.length / 2))));
  return texts.flatMap(readings).some((t) => starts.some((s) => t.toLowerCase().includes(s)));
}
