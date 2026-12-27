import { afterEach, expect, onTestFinished, spyOn, test } from "bun:test";
import * as fsp from "node:fs/promises";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { until } from "../../../service/test/support/wait";
import { BUSY, createMemoryStore, SETTINGS_UNREADABLE, UNREADABLE } from "../../src/core/memory/file";
import { emptyNotes, type Notes } from "../../src/core/memory/notes";
import { trackFileWork } from "../support/file-work";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "irl-memory-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const add = (note: string) => (n: Notes): Notes => ({ ...n, coding: [...n.coding, note] });
const notesFile = (dir: string, userId = 7) => join(dir, "memory", `account-${userId}.md`);

test("PA-91: the file is 0600 in a 0700 folder", async () => {
  // Modes do not apply on Windows.
  if (process.platform === "win32") return;
  const dir = tempDir();
  const m = createMemoryStore(dir, 7, new FakeClock());
  await m.update(add("Uses tabs."));
  await m.setEnabled(false);
  expect(statSync(join(dir, "memory")).mode & 0o777).toBe(0o700);
  expect(statSync(notesFile(dir)).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "memory", "settings.json")).mode & 0o777).toBe(0o600);
});

test("Review Focus 3: two stores saving at once both keep their note", async () => {
  const files = trackFileWork();
  onTestFinished(files.restore);
  files.stallOnce();
  const dir = tempDir();
  const clock = new FakeClock();
  // Two TUI windows' server parts on one account.
  const a = createMemoryStore(dir, 7, clock);
  const b = createMemoryStore(dir, 7, clock);
  let done = false;
  const all = Promise.all([a.update(add("From window A.")), b.update(add("From window B.")), a.update(add("Again from A."))]).then((r) => ((done = true), r));
  // A store that meets the other's lock retries on the fake clock, so time moves on only while one waits and no file work is under way.
  while (!done) {
    await until(() => done || clock.pendingTimers() > 0);
    await files.idle();
    if (!done) clock.advance(50);
  }
  for (const r of await all) expect(r).toHaveProperty("notes");
  expect((await a.read()).coding.toSorted()).toEqual(["Again from A.", "From window A.", "From window B."]);
  expect(existsSync(join(dir, "memory", "notes.lock"))).toBe(false);
  // No temporary file is left behind, since it holds the person's notes.
  expect(readdirSync(join(dir, "memory")).toSorted()).toEqual(["account-7.md"]);
});

test("a save waits for another window's lock and then keeps both notes", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const m = createMemoryStore(dir, 7, clock);
  await m.update(add("First."));
  // Another window holds the lock, freshly taken.
  const lock = join(dir, "memory", "notes.lock");
  writeFileSync(lock, `${clock.now()}\nother`);
  let result: unknown;
  const saving = m.update(add("Second.")).then((r) => void (result = r));
  await until(() => clock.pendingTimers() === 1);
  clock.advance(50);
  await until(() => clock.pendingTimers() === 1);
  expect(result).toBeUndefined();
  // The other window writes its note and lets go.
  const other = createMemoryStore(dir, 7, new FakeClock());
  writeFileSync(notesFile(dir), "# IRL Agent memory\n\n## Coding style\n- First.\n- From the other window.\n");
  rmSync(lock);
  clock.advance(50);
  await saving;
  expect(result).toHaveProperty("notes");
  expect((await other.read()).coding).toEqual(["First.", "From the other window.", "Second."]);
});

test("a lock held for 5 seconds refuses the save as busy", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const m = createMemoryStore(dir, 7, clock);
  mkdirSync(join(dir, "memory"), { recursive: true });
  writeFileSync(join(dir, "memory", "notes.lock"), `${clock.now()}\nother`);
  let result: unknown;
  const saving = m.update(add("Note.")).then((r) => void (result = r));
  while (result === undefined) {
    await until(() => result !== undefined || clock.pendingTimers() > 0);
    if (result === undefined) clock.advance(50);
  }
  await saving;
  expect(result).toEqual({ error: BUSY });
  expect(existsSync(notesFile(dir))).toBe(false);
});

test("a file that does not parse is left untouched", async () => {
  const dir = tempDir();
  const m = createMemoryStore(dir, 7, new FakeClock());
  mkdirSync(join(dir, "memory"), { recursive: true });
  const broken = "# IRL Agent memory\n\nMy own heading\n- a note\n";
  writeFileSync(notesFile(dir), broken);
  expect(await m.update(add("New."))).toEqual({ error: UNREADABLE });
  expect(readFileSync(notesFile(dir), "utf8")).toBe(broken);
  await expect(m.read()).rejects.toMatchObject({ line: 3 });
  // Forgetting everything still works, and removes the file and any copy a killed write left.
  writeFileSync(join(dir, "memory", "account-7.x.tmp"), "- a note left by a killed write");
  writeFileSync(join(dir, "memory", "account-70.x.tmp"), "another account's write in progress");
  expect(await m.forget()).toBeUndefined();
  expect(existsSync(notesFile(dir))).toBe(false);
  expect(existsSync(join(dir, "memory", "account-7.x.tmp"))).toBe(false);
  expect(existsSync(join(dir, "memory", "account-70.x.tmp"))).toBe(true);
  expect(await m.read()).toEqual(emptyNotes());
});

test("each account has its own notes and its own switch, and /memory changes raise the revision", async () => {
  const dir = tempDir();
  const clock = new FakeClock();
  const a = createMemoryStore(dir, 7, clock);
  const b = createMemoryStore(dir, 8, clock);
  await a.update(add("Person A's note."));
  expect(await b.read()).toEqual(emptyNotes());
  expect(await a.settings()).toEqual({ enabled: true, revision: 0 });
  // A save by the tool leaves the revision alone. A change made through /memory raises it.
  await a.update(add("Another."), { revise: true });
  expect(await a.settings()).toEqual({ enabled: true, revision: 1 });
  await a.setEnabled(false);
  expect(await a.settings()).toEqual({ enabled: false, revision: 2 });
  expect(await b.settings()).toEqual({ enabled: true, revision: 0 });
  await a.forget();
  expect(await a.settings()).toEqual({ enabled: false, revision: 3 });
  // A change for one account keeps the other's entry.
  await b.setEnabled(false);
  await a.setEnabled(true);
  expect(await b.settings()).toEqual({ enabled: false, revision: 1 });
});

test("a settings file that does not parse turns memory on for nobody, and no change overwrites it", async () => {
  const dir = tempDir();
  const a = createMemoryStore(dir, 7, new FakeClock());
  await a.update(add("Uses tabs."));
  const settings = join(dir, "memory", "settings.json");
  writeFileSync(settings, "not json");
  await expect(a.settings()).rejects.toThrow(SETTINGS_UNREADABLE);
  expect(await a.setEnabled(true)).toEqual({ error: SETTINGS_UNREADABLE });
  expect(await a.update(add("Uses spaces."), { revise: true })).toEqual({ error: SETTINGS_UNREADABLE });
  expect(await a.forget()).toEqual({ error: SETTINGS_UNREADABLE });
  expect(readFileSync(settings, "utf8")).toBe("not json");
  // The notes are unchanged, since the change could not tell the other windows.
  expect((await a.read()).coding).toEqual(["Uses tabs."]);
  // A save by the tool needs no settings.
  expect(await a.update(add("Writes tests first."))).toHaveProperty("notes");
  // Valid JSON that is not an object is no better.
  for (const text of ["[]", "true", "5"]) {
    writeFileSync(settings, text);
    await expect(a.settings()).rejects.toThrow(SETTINGS_UNREADABLE);
    expect(await a.setEnabled(false)).toEqual({ error: SETTINGS_UNREADABLE });
    expect(readFileSync(settings, "utf8")).toBe(text);
  }
});

test("a /memory change replaces the notes before it raises the revision, so no window reads the new revision with the old notes", async () => {
  const dir = tempDir();
  const m = createMemoryStore(dir, 7, new FakeClock());
  await m.update(add("Uses tabs."));
  const renamed: string[] = [];
  const real = fsp.rename;
  const spy = spyOn(fsp, "rename").mockImplementation((async (from: string, to: string) => {
    renamed.push(basename(to));
    return real(from, to);
  }) as never);
  try {
    await m.update(add("Uses spaces."), { revise: true });
  } finally {
    spy.mockRestore();
  }
  expect(renamed).toEqual(["account-7.md", "settings.json"]);
});

test("a settings file that cannot be read is an error, not memory on", async () => {
  // Modes do not apply on Windows.
  if (process.platform === "win32") return;
  const dir = tempDir();
  const a = createMemoryStore(dir, 7, new FakeClock());
  await a.setEnabled(false);
  const settings = join(dir, "memory", "settings.json");
  chmodSync(settings, 0o000);
  try {
    await expect(a.settings()).rejects.toMatchObject({ code: "EACCES" });
  } finally {
    chmodSync(settings, 0o600);
  }
});

test("a save removes the temporary files a killed write of this account left, and only this account's", async () => {
  const dir = tempDir();
  const m = createMemoryStore(dir, 7, new FakeClock());
  mkdirSync(join(dir, "memory"), { recursive: true });
  writeFileSync(join(dir, "memory", "account-7.x.tmp"), "left by a killed write");
  writeFileSync(join(dir, "memory", "account-70.x.tmp"), "another account's write in progress");
  await m.update(add("Uses tabs."));
  expect(readdirSync(join(dir, "memory")).toSorted()).toEqual(["account-7.md", "account-70.x.tmp"]);
});

test("a failed write removes its temporary file", async () => {
  const dir = tempDir();
  const m = createMemoryStore(dir, 7, new FakeClock());
  const spy = spyOn(fsp, "rename").mockImplementationOnce(async () => {
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  });
  try {
    await expect(m.update(add("Uses tabs."))).rejects.toMatchObject({ code: "ENOSPC" });
  } finally {
    spy.mockRestore();
  }
  expect(readdirSync(join(dir, "memory"))).toEqual([]);
});

test("a memory folder made with a wider mode is set back to 0700", async () => {
  // Modes do not apply on Windows.
  if (process.platform === "win32") return;
  const dir = tempDir();
  mkdirSync(join(dir, "memory"), { mode: 0o755 });
  chmodSync(join(dir, "memory"), 0o755);
  await createMemoryStore(dir, 7, new FakeClock()).update(add("Uses tabs."));
  expect(statSync(join(dir, "memory")).mode & 0o777).toBe(0o700);
});
