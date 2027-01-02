import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The script runs on the key holder's Mac. Here the other computers are folders, and "encrypted" means a first line.
const script = join(import.meta.dir, "../../tools/fetch-backups.sh");
const root = mkdtempSync(join(tmpdir(), "irl-fetch-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("sv");
/** The names of the key file and of each backup carry the start of the key's SHA-256 (backup.ts). */
const KEY = "ab".repeat(32);
const ID = createHash("sha256").update(Buffer.from(KEY, "hex")).digest("hex").slice(0, 8);
const KEYS = `irl-keys-${ID}.age`;
const backup = (ago: number) => `irl-backup-${day(ago)}-0305-${ID}.db.age`;
const GOOD = "sealed\nSQLite format 3\0 and the rest";

function lab(name: string) {
  const at = (p: string) => join(root, name, p);
  for (const d of ["bin", "pc", "here", "second"]) mkdirSync(at(d), { recursive: true });
  const bin = (tool: string, body: string) => (writeFileSync(at(`bin/${tool}`), `#!/bin/bash\n${body}\n`), chmodSync(at(`bin/${tool}`), 0o755));
  // The last argument is the command. PowerShell's list is the only one that the workstation gets.
  bin("ssh", `cmd="\${@: -1}"; case $cmd in Get-ChildItem*) [ -e "${at("off")}" ] && exit 255; ls "${at("pc")}" | sed 's/$/\\r/';; *) bash -c "$cmd";; esac`);
  bin("scp", `from="\${@: -2:1}"; cp "\${from#*:}" "\${@: -1}"`);
  bin("rsync", `cp "${at("here")}"/irl-*.age "${at("second")}/"`);
  bin("age", `f="\${@: -1}"; [ "$(head -1 "$f")" = sealed ] || exit 1; tail -n +2 "$f"; ! grep -q damaged "$f"`);
  bin("osascript", `echo "\${@: -1}" >> "${at("told")}"`);
  const run = () => {
    const r = Bun.spawnSync(["bash", script, "pc", at("pc"), "key", at("here"), `second:${at("second")}`], {
      env: { ...process.env, PATH: `${at("bin")}:${process.env.PATH}`, FETCH_RETRY_SECONDS: "0" },
    });
    return { code: r.exitCode, out: r.stdout.toString() };
  };
  const put = (file: string, text = GOOD) => writeFileSync(at(`pc/${file}`), text);
  put(KEYS, `sealed\n${KEY}`);
  const files = (d: string) => readdirSync(at(d)).filter((f) => !f.startsWith(".")).sort();
  const backups = (d: string) => files(d).filter((f) => f !== KEYS);
  const told = () => (existsSync(at("told")) ? readFileSync(at("told"), "utf8") : "");
  return { at, run, put, files, backups, told };
}

const unix = test.skipIf(process.platform === "win32");

unix("every backup and the key file reach both machines, and one that the workstation deletes later stays", () => {
  const l = lab("copies");
  l.put(backup(1));
  l.put(backup(0));
  l.put("irl-backup-x;touch pwned.db.age");
  const first = l.run();
  expect(first.out).toContain(`ok: 3 new, newest ${backup(0)}`);
  expect(first.code).toBe(0);
  const all = [backup(1), backup(0), KEYS].sort();
  expect(l.files("here")).toEqual(all);
  expect(l.files("second")).toEqual(all);
  rmSync(l.at(`pc/${backup(1)}`));
  expect(l.run().code).toBe(0);
  expect(l.files("here")).toEqual(all);
  expect(l.files("second")).toEqual(all);
});

unix("a copy that does not open with the key, or is damaged at its end, is not kept and is told", () => {
  for (const [name, text] of [["foreign", "other\nSQLite format 3"], ["cut", `${GOOD} damaged`], ["empty", "sealed\n"]] as const) {
    const l = lab(name);
    l.put(backup(0), text);
    const r = l.run();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`${backup(0)} cannot be opened with the key`);
    expect(l.backups("here")).toEqual([]);
    expect(l.told()).toContain("cannot be opened");
  }
});

unix("copies older than ten weeks go from both machines, and the newest stays however old it is", () => {
  const l = lab("prune");
  for (const ago of [0, 69, 72, 100]) l.put(backup(ago));
  expect(l.run().code).toBe(0);
  expect(l.backups("here")).toEqual([backup(69), backup(0)]);
  expect(l.backups("second")).toEqual([backup(69), backup(0)]);

  const old = lab("prune-old");
  old.put(backup(100));
  const r = old.run();
  expect(r.code).toBe(1);
  expect(r.out).toContain("has made no backup for two days");
  expect(old.backups("here")).toEqual([backup(100)]);
});

unix("a workstation that is off is told only after three days without a good run", () => {
  const l = lab("off");
  l.put(backup(0));
  expect(l.run().code).toBe(0);
  writeFileSync(l.at("off"), "");
  expect(l.run()).toMatchObject({ code: 1, out: expect.stringContaining("the workstation did not answer") });
  expect(l.told()).toBe("");
  const then = Date.now() / 1000 - 4 * 86_400;
  utimesSync(l.at("here/.last-success"), then, then);
  expect(l.run().code).toBe(1);
  expect(l.told()).toContain("the workstation did not answer");
});

unix("one file that does not open holds up no other, and is told", () => {
  const l = lab("one-bad");
  l.put(backup(2), `${GOOD} damaged`);
  l.put(backup(1));
  l.put(backup(0));
  const r = l.run();
  expect(r.code).toBe(1);
  expect(r.out).toContain(`${backup(2)} cannot be opened with the key`);
  expect(l.backups("here")).toEqual([backup(1), backup(0)]);
  expect(l.backups("second")).toEqual([backup(1), backup(0)]);
});

unix("a false key file never takes the place of the real one", () => {
  const l = lab("false-key");
  l.put(backup(0));
  expect(l.run().code).toBe(0);
  l.put(KEYS, `sealed\n${"cd".repeat(32)}`);
  const r = l.run();
  expect(r.code).toBe(1);
  expect(r.out).toContain(`${KEYS} cannot be opened with the key`);
  for (const d of ["here", "second"]) expect(readFileSync(l.at(`${d}/${KEYS}`), "utf8")).toContain(KEY);
  // Encrypted again, for other key holders, it is taken.
  l.put(KEYS, `sealed\n${KEY}\n`);
  expect(l.run().code).toBe(0);
  expect(readFileSync(l.at(`second/${KEYS}`), "utf8")).toEndWith("\n");
});

unix("a backup that is dated in the future is not taken, so it cannot hide that the others stopped", () => {
  const l = lab("future");
  l.put(backup(5));
  l.put(backup(-30));
  const r = l.run();
  expect(r.code).toBe(1);
  expect(r.out).toContain(`no backup for two days (newest: ${backup(5)})`);
  expect(l.backups("here")).toEqual([backup(5)]);
});

unix("a key file that holds another key than the stored one is not taken, also when its name fits", () => {
  const l = lab("other-key");
  l.put(backup(0));
  // Two keys can share the 8 characters of the name. Here the stored one is the other.
  const stored = `sealed\n${"cd".repeat(32)}`;
  writeFileSync(l.at(`here/${KEYS}`), stored);
  const r = l.run();
  expect(r.code).toBe(1);
  expect(r.out).toContain(`${KEYS} holds another key than before`);
  for (const d of ["here", "second"]) expect(readFileSync(l.at(`${d}/${KEYS}`), "utf8")).toBe(stored);
});

unix("a backup without the key file that its restore needs is told", () => {
  const l = lab("no-key");
  rmSync(l.at(`pc/${KEYS}`));
  l.put(backup(0));
  const r = l.run();
  expect(r.code).toBe(1);
  expect(r.out).toContain(`${KEYS}, without which the newest backup cannot be restored, is missing`);
  expect(l.backups("second")).toEqual([backup(0)]);
});
