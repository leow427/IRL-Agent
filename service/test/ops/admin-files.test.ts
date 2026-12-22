import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRealFolder, parseStamp, preUpgradeName, pruneAdminDir, toStamp } from "../../src/ops/admin-files";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 15);
let root = "";
let admin = "";
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-admin-")));
  admin = join(root, "admin");
  for (const d of ["pre-upgrade", "restore", "watchdog"]) mkdirSync(join(admin, d), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const prune = (now = NOW) => pruneAdminDir(admin, now, () => []);
/** A junction on Windows, which needs no rights there. */
const linkFolder = (target: string, at: string) => symlinkSync(target, at, "junction");

test("a stamp is a UTC time that reads back, and anything else is null", () => {
  expect(toStamp(Date.UTC(2026, 11, 12, 15, 4, 5, 678))).toBe("20261212T150405Z");
  expect(parseStamp("20261212T150405Z")).toBe(Date.UTC(2026, 11, 12, 15, 4, 5));
  for (const s of ["20260230T000000Z", "20261312T000000Z", "20261212T150405", "x20261212T150405Z"]) expect(parseStamp(s)).toBeNull();
  expect(preUpgradeName(null, "0.5.0", NOW)).toBe("irl-none-to-0.5.0-20261212T150000Z.db");
});

test("pre-upgrade copies older than 30 days go by the stamp in their name, and other names stay", () => {
  const dir = join(admin, "pre-upgrade");
  const old = NOW - 30 * DAY - 1000;
  const kept = [preUpgradeName("0.4.0", "0.5.0", NOW - 30 * DAY), `${preUpgradeName("0.4.0", "0.5.0", NOW)}.partial`, "notes.txt", `${preUpgradeName("0.4.0", "0.5.0", old)}.bak`].sort();
  for (const name of [...kept, preUpgradeName("0.4.0", "0.5.0", old), preUpgradeName(null, "0.5.0", old), `${preUpgradeName("0.4.0", "0.5.0", old - 1000)}.partial`]) writeFileSync(join(dir, name), "");
  expect(prune()).toEqual({ deleted: 3 });
  expect(readdirSync(dir).sort()).toEqual(kept);
});

test("an old replaced folder goes once it is empty, and never recursively", () => {
  const stamp = toStamp(NOW - 31 * DAY);
  const plain = join(admin, `replaced-${stamp}`);
  const nested = join(admin, `replaced-${toStamp(NOW - 32 * DAY)}`);
  const recent = join(admin, `replaced-${toStamp(NOW - DAY)}`);
  for (const d of [plain, join(nested, "inner"), recent]) mkdirSync(d, { recursive: true });
  for (const f of [join(plain, "irl.db"), join(nested, "inner", "x"), join(recent, "irl.db")]) writeFileSync(f, "");
  expect(prune()).toEqual({ deleted: 2 });
  expect([plain, join(nested, "inner", "x"), join(recent, "irl.db")].map((p) => existsSync(p))).toEqual([false, true, true]);
});

test("a restore file goes only when it was both created and changed more than a day ago", () => {
  const file = join(admin, "restore", "irl.db");
  writeFileSync(file, "");
  utimesSync(file, new Date(0), new Date(0));
  // Just copied here, with its old modification time. macOS moves the creation time back with it, so there it looks old.
  if (process.platform !== "darwin") expect(prune(Date.now())).toEqual({ deleted: 0 });
  else writeFileSync(file, "");
  expect(prune(Date.now() + 2 * DAY)).toEqual({ deleted: 1 });
});

test("Review Focus 1: links and files with a second name are left alone, and so are their targets", () => {
  const outside = join(root, "outside");
  mkdirSync(outside);
  const name = preUpgradeName("0.4.0", "0.5.0", NOW - 40 * DAY);
  writeFileSync(join(outside, name), "");
  writeFileSync(join(outside, "target"), "");
  linkSync(join(outside, "target"), join(admin, "restore", "second-name"));
  linkFolder(outside, join(admin, `replaced-${toStamp(NOW - 40 * DAY)}`));
  linkFolder(outside, join(admin, "restore", "folder"));
  rmSync(join(admin, "pre-upgrade"), { recursive: true });
  linkFolder(outside, join(admin, "pre-upgrade"));
  expect(prune(Date.now() + 40 * DAY)).toEqual({ deleted: 0 });
  expect(readdirSync(outside).sort()).toEqual([name, "target"].sort());
});

test.skipIf(process.platform !== "win32")("Review Focus 1: a junction to a volume path, which lstat reports as a folder, is not real", () => {
  const output = (cmd: string[]) => {
    const r = Bun.spawnSync(cmd);
    expect(r.exitCode).toBe(0);
    return r.stdout.toString().trim();
  };
  const volume = output(["mountvol.exe", admin.slice(0, 2), "/L"]);
  expect(volume).toStartWith("\\\\?\\Volume{");
  const link = join(root, "volume-link");
  output(["cmd.exe", "/d", "/c", "mklink", "/J", link, volume + admin.slice(3)]);
  // It leads to the folder.
  expect(readdirSync(link).sort()).toEqual(["pre-upgrade", "restore", "watchdog"]);
  expect(isRealFolder(link)).toBe(false);
  expect(isRealFolder(join(link, "restore"))).toBe(false);
});

test("a folder is real only when no folder above it is a link", () => {
  linkFolder(admin, join(root, "link"));
  expect(isRealFolder(join(admin, "restore"))).toBe(true);
  expect(isRealFolder(join(root, "link"))).toBe(false);
  expect(isRealFolder(join(root, "link", "restore"))).toBe(false);
  expect(isRealFolder(join(admin, "missing"))).toBe(false);
});
