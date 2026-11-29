import { afterEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type CliIo } from "../src/cli";
import { FakeClock } from "../src/measure/clock";
import { markerFor, markerPatterns } from "../src/markers/markers";
import { createNodeScanFs, nodeScanFs, sanitizePath, scanForMarkers, type ScanFs } from "../src/markers/scan";

const SEED = "seed-0123456789ab";
const MARKERS = [0, 1, 2].map((i) => markerFor(SEED, i));
const MIB = 1024 * 1024;

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "irl-scan-"));
  dirs.push(d);
  return d;
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const filler = (n: number) => new Uint8Array(n).fill(0x2e);

test("scan finds a marker split across a chunk boundary, in both encodings", async () => {
  const dir = await tempDir();
  await writeFile(join(dir, "a.bin"), concat(filler(5), markerPatterns(MARKERS[1]!).utf8, filler(7)));
  await mkdir(join(dir, "sub"));
  await writeFile(join(dir, "sub", "b.bin"), concat(filler(3), markerPatterns(MARKERS[2]!).utf16le, filler(3)));
  await writeFile(join(dir, "c.bin"), filler(40));
  const result = await scanForMarkers({ roots: [dir], since: new Date(0), markers: MARKERS, chunkBytes: 8, sanitize: (p) => p.replace(dir, "<tmp>") });
  expect(result.hits.sort((a, b) => a.markerIndex - b.markerIndex)).toEqual([
    { path: join("<tmp>", "a.bin"), markerIndex: 1, encoding: "utf8" },
    { path: join("<tmp>", "sub", "b.bin"), markerIndex: 2, encoding: "utf16le" },
  ]);
  expect(result.filesScanned).toBe(3);
  expect(result.bytesScanned).toBe(5 + 25 + 7 + 3 + 50 + 3 + 40);
  expect(result.skipped).toBe(0);
  expect(result.roots).toEqual(["<tmp>"]);
  expect(result.since).toBe(new Date(0).toISOString());
});

test("scan reports a file once even when its marker repeats", async () => {
  const dir = await tempDir();
  const m = markerPatterns(MARKERS[0]!).utf8;
  await writeFile(join(dir, "a.bin"), concat(m, filler(30), m, m));
  const result = await scanForMarkers({ roots: [dir], since: null, markers: MARKERS, chunkBytes: 16, sanitize: (p) => p });
  expect(result.hits).toHaveLength(1);
});

test("scan ignores old files under roots but scans listed files whatever their age", async () => {
  const dir = await tempDir();
  const old = new Date("2020-01-01T00:00:00Z");
  const underRoot = join(dir, "root", "old.bin");
  const listed = join(dir, "pagefile.sys");
  await mkdir(join(dir, "root"));
  await writeFile(underRoot, markerPatterns(MARKERS[0]!).utf8);
  await writeFile(listed, markerPatterns(MARKERS[0]!).utf16le);
  await utimes(underRoot, old, old);
  await utimes(listed, old, old);
  const result = await scanForMarkers({ roots: [join(dir, "root")], files: [listed], since: new Date("2024-01-01T00:00:00Z"), markers: MARKERS, sanitize: (p) => p });
  expect(result.hits).toEqual([{ path: listed, markerIndex: 0, encoding: "utf16le" }]);
  expect(result.filesScanned).toBe(1);
  expect(result.files).toEqual([listed]);
});

test("scan reads a listed file that also lies under a root only once", async () => {
  const dir = await tempDir();
  const listed = join(dir, "hiberfil.sys");
  await writeFile(listed, markerPatterns(MARKERS[1]!).utf8);
  const result = await scanForMarkers({ roots: [dir], files: [listed], since: new Date(0), markers: MARKERS, sanitize: (p) => p });
  expect(result.hits).toEqual([{ path: listed, markerIndex: 1, encoding: "utf8" }]);
  expect(result.filesScanned).toBe(1);
  expect(result.bytesScanned).toBe(25);
});

test("scan does not follow a real directory link (a junction on Windows)", async () => {
  const dir = await tempDir();
  await mkdir(join(dir, "real"));
  await writeFile(join(dir, "real", "a.bin"), markerPatterns(MARKERS[0]!).utf8);
  // "junction" needs no privilege on Windows and is ignored elsewhere, where a symbolic link is made.
  await symlink(join(dir, "real"), join(dir, "link"), "junction");
  const result = await scanForMarkers({ roots: [dir], since: null, markers: MARKERS, sanitize: (p) => p });
  expect(result.hits).toEqual([{ path: join(dir, "real", "a.bin"), markerIndex: 0, encoding: "utf8" }]);
  expect(result.filesScanned).toBe(1);
  expect(result.skipped).toBe(0);
});

/** An in-memory ScanFs. Directories map names to entries; a file is its bytes, or "unreadable", and may fail stat or fail partway through reading. */
type Node = { dir: Record<string, Node> } | { file: Uint8Array | "unreadable"; size?: number; statFails?: boolean; failAfterChunks?: number } | { link: string };
function fakeFs(root: Record<string, Node>, calls: { read: [string, number][] }): ScanFs {
  const find = (path: string): Node | undefined => {
    let node: Node = { dir: root };
    for (const part of path.split(/[\\/]/).filter(Boolean)) {
      if (!("dir" in node)) return undefined;
      const next: Node | undefined = node.dir[part];
      if (!next) return undefined;
      node = next;
    }
    return node;
  };
  return {
    async readdir(dir) {
      const node = find(dir);
      if (!node || !("dir" in node)) throw Object.assign(new Error("not a directory"), { code: "ENOTDIR" });
      return Object.entries(node.dir).map(([name, n]) => ({ name, isDirectory: "dir" in n || "link" in n, isFile: "file" in n, isSymbolicLink: "link" in n }));
    },
    async stat(path) {
      const node = find(path);
      if (!node || !("file" in node)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
      if (node.statFails) throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
      return { mtimeMs: Date.now(), size: node.size ?? (node.file === "unreadable" ? 0 : node.file.length) };
    },
    async read(path, chunkBytes, onChunk) {
      calls.read.push([path, chunkBytes]);
      const node = find(path);
      if (!node || !("file" in node) || node.file === "unreadable") throw Object.assign(new Error(`EBUSY ${path}`), { code: "EBUSY" });
      for (let at = 0, n = 0; at < node.file.length; at += chunkBytes, n++) {
        if (n === node.failAfterChunks) throw Object.assign(new Error(`EIO ${path}`), { code: "EIO" });
        onChunk(node.file.subarray(at, at + chunkBytes));
      }
    },
  };
}

test("scan reads a large file in chunks only", async () => {
  const m = markerPatterns(MARKERS[2]!).utf8;
  const big = new Uint8Array(3 * MIB);
  big.set(m, 2 * MIB - 10);
  const calls = { read: [] as [string, number][] };
  const fs = fakeFs({ "pagefile.sys": { file: big } }, calls);
  const result = await scanForMarkers({ roots: [], files: ["/pagefile.sys"], since: null, markers: MARKERS, fs, sanitize: (p) => p });
  expect(result.hits).toEqual([{ path: "/pagefile.sys", markerIndex: 2, encoding: "utf8" }]);
  expect(calls.read).toEqual([["/pagefile.sys", MIB]]);
  expect(result.bytesScanned).toBe(3 * MIB);
});

test("scan does not follow links and counts unreadable files as skipped", async () => {
  const m = markerPatterns(MARKERS[0]!).utf8;
  const calls = { read: [] as [string, number][] };
  const fs: ScanFs = fakeFs(
    {
      c: {
        dir: {
          "Documents and Settings": { link: "/c/Users" },
          Users: { dir: { "ok.txt": { file: filler(10) } } },
          "pagefile-secret-name.sys": { file: "unreadable" },
        },
      },
    },
    calls,
  );
  // The link is reported as a directory too, and listing it yields the target, so following it would find the marker.
  const linkTarget = { dir: { "x.txt": { file: m } } };
  const realReaddir = fs.readdir.bind(fs);
  fs.readdir = async (dir) => (dir.endsWith("Documents and Settings") ? Object.entries(linkTarget.dir).map(([name]) => ({ name, isDirectory: false, isFile: true, isSymbolicLink: false })) : realReaddir(dir));
  const skips: [string, string][] = [];
  const result = await scanForMarkers({ roots: ["/c"], since: null, markers: MARKERS, fs, onSkip: (p, r) => skips.push([p, r]), sanitize: (p) => p });
  expect(result.hits).toEqual([]);
  expect(result.skipped).toBe(1);
  expect(result.filesScanned).toBe(1);
  expect(skips).toHaveLength(1);
  expect(skips[0]![0]).toContain("pagefile-secret-name.sys");
  expect(JSON.stringify(result)).not.toContain("pagefile-secret-name");
  expect(calls.read.map(([p]) => p).some((p) => p.includes("Documents and Settings"))).toBe(false);
});

test("scan counts a directory it cannot list as skipped and carries on", async () => {
  const fs = fakeFs({ c: { dir: { "ok.bin": { file: markerPatterns(MARKERS[1]!).utf8 } } } }, { read: [] });
  const skips: string[] = [];
  const result = await scanForMarkers({ roots: ["/missing", "/c"], since: null, markers: MARKERS, fs, onSkip: (p) => skips.push(p), sanitize: (p) => p });
  expect(result.skipped).toBe(1);
  expect(skips).toEqual(["/missing"]);
  expect(result.hits).toEqual([{ path: join("/c", "ok.bin"), markerIndex: 1, encoding: "utf8" }]);
});

test("sanitizePath hides the profile and the user name", () => {
  const env = { USERPROFILE: "C:\\Users\\example-user", USERNAME: "example-user" };
  expect(sanitizePath("c:\\users\\example-user\\AppData\\Local\\Strata\\x.log", env)).toBe("%USERPROFILE%\\AppData\\Local\\Strata\\x.log");
  expect(sanitizePath("D:\\data\\example-user\\f.txt", env)).toBe("D:\\data\\%USERNAME%\\f.txt");
  expect(sanitizePath("/mnt/win/Users/example-user/x", { USERPROFILE: "/mnt/win/Users/example-user", USERNAME: "example-user" })).toBe("%USERPROFILE%/x");
  expect(sanitizePath("/home/example-user/x", { HOME: "/home/example-user", USER: "example-user" })).toBe("$HOME/x");
  expect(sanitizePath("C:\\Users\\example-user2\\x", env)).toBe("C:\\Users\\<user>\\x");
  expect(sanitizePath("C:\\Windows\\x", {})).toBe("C:\\Windows\\x");
});

function makeIo(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const written = new Map<string, unknown>();
  const io: CliIo = {
    env,
    stdout: (l) => out.push(l),
    stderr: (l) => out.push(l),
    writeJson: async (path, value) => void written.set(path, JSON.parse(JSON.stringify(value))),
    clock: new FakeClock(0),
    sleep: async () => {},
  };
  return { io, out, written, everything: () => [...out, JSON.stringify([...written])].join("\n") };
}

test("cli: scan refuses a short seed, a root without --since, and no root or file", async () => {
  const cases: [string[], Record<string, string>][] = [
    [["--seed-env", "S", "--count", "3", "--file", "x", "--out", "o.json"], { S: "short-seed-123" }],
    [["--seed-env", "S", "--count", "3", "--root", "x", "--out", "o.json"], { S: SEED }],
    [["--seed-env", "S", "--count", "3", "--out", "o.json"], { S: SEED }],
    [["--seed-env", "S", "--count", "3", "--root", "x", "--since", "not-a-date", "--out", "o.json"], { S: SEED }],
    [["--seed-env", "S", "--count", "0", "--file", "x", "--out", "o.json"], { S: SEED }],
    [["--seed-env", "S", "--file", "x", "--out", "o.json"], { S: SEED }],
    [["--seed-env", "S", "--count", "3", "--file", "x"], { S: SEED }],
  ];
  for (const [argv, env] of cases) {
    const t = makeIo(env);
    expect(await main(["scan", ...argv], t.io)).toBe(2);
    expect(t.everything()).not.toContain("short-seed-123");
    expect(t.everything()).not.toContain(SEED);
    expect(t.written.size).toBe(0);
  }
});

test("cli: scan writes sanitized hits to --out, exits 1 on a hit, and never shows the seed or a marker", async () => {
  const dir = await tempDir();
  const profile = join(dir, "example-user");
  await mkdir(profile);
  await writeFile(join(profile, "a.log"), concat(filler(9), markerPatterns(MARKERS[2]!).utf8));
  const t = makeIo({ S: SEED, USERPROFILE: profile, USERNAME: "example-user" });
  const since = new Date(Date.now() - 60_000).toISOString();
  const code = await main(["scan", "--seed-env", "S", "--count", "3", "--since", since, "--root", dir, "--file", join(dir, "missing.sys"), "--out", "o.json"], t.io);
  expect(code).toBe(1);
  const result = t.written.get("o.json") as { hits: unknown[]; skipped: number; files: string[] };
  expect(result.hits).toEqual([{ path: join("%USERPROFILE%", "a.log"), markerIndex: 2, encoding: "utf8" }]);
  expect(result.skipped).toBe(1);
  expect(JSON.stringify(result)).not.toContain("example-user");
  expect(t.everything()).not.toContain(SEED);
  for (let i = 0; i < 3; i++) expect(t.everything()).not.toContain(markerFor(SEED, i));
});

test("cli: scan exits 0 when nothing is found", async () => {
  const dir = await tempDir();
  await writeFile(join(dir, "a.log"), "nothing here");
  const t = makeIo({ S: SEED });
  expect(await main(["scan", "--seed-env", "S", "--count", "3", "--since", "2000-01-01T00:00:00Z", "--root", dir, "--out", "o.json"], t.io)).toBe(0);
  expect((t.written.get("o.json") as { filesScanned: number }).filesScanned).toBe(1);
});

test("markers are found at every offset and chunk size, exactly once, in both encodings", async () => {
  const fs = (bytes: Uint8Array) => fakeFs({ "f.bin": { file: bytes } }, { read: [] });
  for (const encoding of ["utf8", "utf16le"] as const) {
    const pattern = markerPatterns(MARKERS[1]!)[encoding];
    for (let chunkBytes = 1; chunkBytes <= 51; chunkBytes++) {
      for (let offset = 0; offset <= chunkBytes + 50; offset++) {
        const result = await scanForMarkers({ roots: [], files: ["/f.bin"], since: null, markers: MARKERS, chunkBytes, fs: fs(concat(filler(offset), pattern, filler(3))), sanitize: (p) => p });
        if (result.hits.length !== 1) throw new Error(`${encoding} chunkBytes ${chunkBytes} offset ${offset}: ${result.hits.length} hits`);
        expect(result.hits[0]).toEqual({ path: "/f.bin", markerIndex: 1, encoding });
      }
    }
  }
});

test("a file whose stat fails under a root counts as skipped", async () => {
  const fs = fakeFs({ c: { dir: { "pagefile.sys": { file: filler(4), statFails: true }, "ok.bin": { file: markerPatterns(MARKERS[0]!).utf8 } } } }, { read: [] });
  const skips: [string, string][] = [];
  const result = await scanForMarkers({ roots: ["/c"], since: new Date(0), markers: MARKERS, fs, onSkip: (p, r) => skips.push([p, r]), sanitize: (p) => p });
  expect(result.skipped).toBe(1);
  expect(skips).toEqual([[join("/c", "pagefile.sys"), "EBUSY"]]);
  expect(result.hits).toEqual([{ path: join("/c", "ok.bin"), markerIndex: 0, encoding: "utf8" }]);
  expect(JSON.stringify(result)).not.toContain("pagefile");
});

test("a file that fails partway counts as skipped and keeps the hits found before the failure", async () => {
  const bytes = concat(markerPatterns(MARKERS[2]!).utf8, filler(100), markerPatterns(MARKERS[0]!).utf8);
  const fs = fakeFs({ "f.bin": { file: bytes, failAfterChunks: 2 } }, { read: [] });
  const skips: [string, string][] = [];
  const result = await scanForMarkers({ roots: [], files: ["/f.bin"], since: null, markers: MARKERS, chunkBytes: 16, fs, onSkip: (p, r) => skips.push([p, r]), sanitize: (p) => p });
  expect(result.skipped).toBe(1);
  expect(result.filesScanned).toBe(0);
  expect(result.bytesScanned).toBe(32);
  expect(skips).toEqual([["/f.bin", "EIO"]]);
  expect(result.hits).toEqual([{ path: "/f.bin", markerIndex: 2, encoding: "utf8" }]);
});

test("nodeScanFs reads a real file in chunks no larger than chunkBytes", async () => {
  const dir = await tempDir();
  const path = join(dir, "a.bin");
  const bytes = concat(filler(20), markerPatterns(MARKERS[0]!).utf8, filler(30));
  await writeFile(path, bytes);
  const sizes: number[] = [];
  const got: number[] = [];
  await nodeScanFs.read(path, 7, (b) => {
    sizes.push(b.length);
    got.push(...b);
  });
  expect(sizes.length).toBeGreaterThan(1);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(7);
  expect(got).toEqual([...bytes]);
});

test("sanitizePath escapes a user name with regex characters and ignores its case", () => {
  const env = { USERPROFILE: "C:\\Users\\Jo (Lab)", USERNAME: "Jo (Lab)" };
  expect(sanitizePath("D:\\data\\jo (lab)\\f.txt", env)).toBe("D:\\data\\%USERNAME%\\f.txt");
  expect(sanitizePath("D:\\data\\Jo Lab\\f.txt", env)).toBe("D:\\data\\Jo Lab\\f.txt");
  expect(sanitizePath("C:\\USERS\\JO (LAB)\\x", env)).toBe("%USERPROFILE%\\x");
  expect(sanitizePath("D:\\a.b\\x", { USERNAME: "a.b" })).toBe("D:\\%USERNAME%\\x");
  expect(sanitizePath("D:\\axb\\x", { USERNAME: "a.b" })).toBe("D:\\axb\\x");
});

test("cli: scan sanitizes the files list and prints skipped paths sanitized, with the error code only", async () => {
  const dir = await tempDir();
  const profile = join(dir, "example-user");
  await mkdir(profile);
  const missing = join(profile, "missing.sys");
  const t = makeIo({ S: SEED, USERPROFILE: profile, USERNAME: "example-user" });
  expect(await main(["scan", "--seed-env", "S", "--count", "3", "--file", missing, "--out", "o.json"], t.io)).toBe(0);
  expect((t.written.get("o.json") as { files: string[] }).files).toEqual([join("%USERPROFILE%", "missing.sys")]);
  const skipLines = t.out.filter((l) => l.startsWith("skipped "));
  expect(skipLines).toEqual([`skipped ${join("%USERPROFILE%", "missing.sys")} (ENOENT)`]);
  expect(t.everything()).not.toContain("example-user");
  expect(t.everything()).not.toContain("no such file");
});

test("nodeScanFs treats a directory that lstat calls a link as a link, and counts one lstat cannot read as skipped", async () => {
  const listed: string[] = [];
  const dirent = (name: string, isDirectory: boolean) => ({ name, isDirectory: () => isDirectory, isFile: () => !isDirectory, isSymbolicLink: () => false });
  // A driver such as ntfs3 may list a junction as a plain directory; lstat is what reports it as a link.
  const fs = createNodeScanFs({
    readdir: async (dir) => {
      listed.push(dir);
      return dir === "/root" ? [dirent("junction", true), dirent("locked", true)] : [dirent("x.bin", false)];
    },
    lstat: async (p) => {
      if (p.endsWith("locked")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      // Claims to be a directory as well: being a link must still win.
      return { isSymbolicLink: () => true, isDirectory: () => true, isFile: () => false };
    },
  });
  expect(await fs.readdir("/root")).toEqual([
    { name: "junction", isDirectory: false, isFile: false, isSymbolicLink: true },
    // Never followed; reported as a file, so its failed read counts it as skipped.
    { name: "locked", isDirectory: false, isFile: true, isSymbolicLink: false },
  ]);
  listed.length = 0;
  const skips: string[] = [];
  const result = await scanForMarkers({ roots: ["/root"], since: null, markers: MARKERS, fs, onSkip: (p) => skips.push(p), sanitize: (p) => p });
  expect(listed).toEqual(["/root"]);
  expect(skips).toEqual([join("/root", "locked")]);
  expect(result.skipped).toBe(1);
  expect(result.filesScanned).toBe(0);
});

test("nodeScanFs takes the type from lstat when readdir calls every entry a link, as Bun does on Windows for any reparse point", async () => {
  const dir = await tempDir();
  await mkdir(join(dir, "sub"));
  await writeFile(join(dir, "sub", "in-dir.bin"), markerPatterns(MARKERS[0]!).utf8);
  await writeFile(join(dir, "top.bin"), markerPatterns(MARKERS[1]!).utf8);
  await mkdir(join(dir, "elsewhere"));
  await writeFile(join(dir, "elsewhere", "far.bin"), markerPatterns(MARKERS[2]!).utf8);
  await symlink(join(dir, "elsewhere"), join(dir, "sub", "link"), "junction");
  const everyEntryALink = async (d: string) =>
    (await readdir(d, { withFileTypes: true })).map((e) => ({ name: e.name, isDirectory: () => false, isFile: () => false, isSymbolicLink: () => true }));
  const fs = createNodeScanFs({ readdir: everyEntryALink, lstat });
  const result = await scanForMarkers({ roots: [dir], since: null, markers: MARKERS, fs, sanitize: (p) => p.replace(dir, "<tmp>") });
  const found = result.hits.map((h) => `${h.path}:${h.markerIndex}`).sort();
  // sub is descended and top.bin is read, but the real link inside sub is not followed (far.bin is found once, directly).
  expect(found).toEqual([join("<tmp>", "elsewhere", "far.bin") + ":2", join("<tmp>", "sub", "in-dir.bin") + ":0", join("<tmp>", "top.bin") + ":1"]);
  expect(result.skipped).toBe(0);
  expect(result.filesScanned).toBe(3);
});

test("sanitizePath hides every account's folder under Users, whoever runs the scan", () => {
  const env = { USERPROFILE: "C:\\Users\\example-user", USERNAME: "example-user" };
  expect(sanitizePath("C:\\Users\\strata-svc\\AppData\\Local\\Temp\\a.tmp", env)).toBe("C:\\Users\\<user>\\AppData\\Local\\Temp\\a.tmp");
  expect(sanitizePath("c:\\USERS\\Strata-Svc\\x", env)).toBe("c:\\USERS\\<user>\\x");
  expect(sanitizePath("/mnt/win/Users/strata-svc/AppData/x", { USERPROFILE: "/mnt/win/Users/example-user", USERNAME: "example-user" })).toBe("/mnt/win/Users/<user>/AppData/x");
  expect(sanitizePath("/mnt/win/users/strata-svc", {})).toBe("/mnt/win/users/<user>");
  expect(sanitizePath("/Users/other/Library/x", {})).toBe("/Users/<user>/Library/x");
  // The current profile keeps its own label.
  expect(sanitizePath("C:\\USERS\\EXAMPLE-USER\\x", env)).toBe("%USERPROFILE%\\x");
  // Only a whole "Users" folder counts: neither a longer name nor the folder itself without a child.
  expect(sanitizePath("C:\\data\\MyUsersList\\x", env)).toBe("C:\\data\\MyUsersList\\x");
  expect(sanitizePath("C:\\data\\Users2\\x", env)).toBe("C:\\data\\Users2\\x");
  expect(sanitizePath("C:\\data\\MyUsers\\x", env)).toBe("C:\\data\\MyUsers\\x");
  expect(sanitizePath("C:\\Users", env)).toBe("C:\\Users");
  // A nested Users folder is hidden too.
  expect(sanitizePath("D:\\backup\\Users\\someone\\f.txt", env)).toBe("D:\\backup\\Users\\<user>\\f.txt");
});

test("cli: scan hides another account's folder in hits, files and skip lines", async () => {
  const dir = await tempDir();
  const other = join(dir, "Users", "strata-svc");
  await mkdir(other, { recursive: true });
  await writeFile(join(other, "a.log"), markerPatterns(MARKERS[0]!).utf8);
  const t = makeIo({ S: SEED });
  const code = await main(["scan", "--seed-env", "S", "--count", "3", "--since", "2000-01-01T00:00:00Z", "--root", other, "--file", join(other, "gone.sys"), "--out", "o.json"], t.io);
  expect(code).toBe(1);
  const result = t.written.get("o.json") as { hits: { path: string }[]; roots: string[]; files: string[] };
  // On Windows the temp folder itself lies under C:\Users\<account>, which is hidden as well.
  const hidden = join(sanitizePath(dir, {}), "Users", "<user>");
  expect(result.hits.map((h) => h.path)).toEqual([join(hidden, "a.log")]);
  expect(result.roots).toEqual([hidden]);
  expect(result.files).toEqual([join(hidden, "gone.sys")]);
  expect(t.out.filter((l) => l.startsWith("skipped "))).toEqual([`skipped ${join(hidden, "gone.sys")} (ENOENT)`]);
  expect(t.everything()).not.toContain("strata-svc");
});

test("cli: scan prints the seed check once, before scanning, and refuses a bad seed without one", async () => {
  const dir = await tempDir();
  await writeFile(join(dir, "a.log"), "nothing here");
  const t = makeIo({ S: SEED });
  expect(await main(["scan", "--seed-env", "S", "--count", "3", "--since", "2000-01-01T00:00:00Z", "--root", dir, "--out", "o.json"], t.io)).toBe(0);
  expect(t.out.filter((l) => l.startsWith("seed check:"))).toEqual(["seed check: d42832db"]);
  expect(t.out[0]).toBe("seed check: d42832db");
  expect(t.everything()).not.toContain(SEED);
  for (let i = 0; i < 3; i++) expect(t.everything()).not.toContain(markerFor(SEED, i));
  for (const env of [{ S: "0123456789abcde" }, {}]) {
    const bad = makeIo(env);
    expect(await main(["scan", "--seed-env", "S", "--count", "3", "--file", "x", "--out", "o.json"], bad.io)).toBe(2);
    expect(bad.everything()).not.toContain("seed check");
  }
});
