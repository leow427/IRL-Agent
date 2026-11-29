import { lstat, open, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { markerPatterns } from "./markers";

export interface ScanFs {
  readdir(dir: string): Promise<{ name: string; isDirectory: boolean; isFile: boolean; isSymbolicLink: boolean }[]>;
  stat(path: string): Promise<{ mtimeMs: number; size: number }>;
  read(path: string, chunkBytes: number, onChunk: (b: Uint8Array) => void): Promise<void>;
}

type DirEntry = { name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean };

/** A ScanFs on node:fs/promises; `readdir` and `lstat` can be replaced, so the link check is testable. */
export function createNodeScanFs(
  deps: { readdir: (dir: string) => Promise<DirEntry[]>; lstat: (path: string) => Promise<{ isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }> } = {
    readdir: (dir) => readdir(dir, { withFileTypes: true }),
    lstat,
  },
): ScanFs {
  return {
    async readdir(dir) {
      const entries = await deps.readdir(dir);
      return Promise.all(
        entries.map(async (e) => {
          if (!e.isSymbolicLink() && !e.isDirectory()) return { name: e.name, isDirectory: false, isFile: e.isFile(), isSymbolicLink: false };
          // lstat decides for links and directories: it reports a Windows junction as a link even when readdir lists it as a
          // directory, and a plain reparse point (OneDrive, compressed or deduplicated files) as the file or directory it is,
          // where Bun's readdir on Windows calls every reparse point a link.
          try {
            const s = await deps.lstat(join(dir, e.name));
            const link = s.isSymbolicLink();
            return { name: e.name, isDirectory: !link && s.isDirectory(), isFile: !link && s.isFile(), isSymbolicLink: link };
          } catch {
            // Never followed; reported as a file so its failed read counts it as skipped instead of dropping it silently.
            return { name: e.name, isDirectory: false, isFile: true, isSymbolicLink: false };
          }
        }),
      );
    },
    async stat(path) {
      const s = await stat(path);
      return { mtimeMs: s.mtimeMs, size: s.size };
    },
    async read(path, chunkBytes, onChunk) {
      const fh = await open(path, "r");
      try {
        const buf = Buffer.alloc(chunkBytes);
        for (;;) {
          const { bytesRead } = await fh.read(buf, 0, chunkBytes, null);
          if (bytesRead === 0) break;
          onChunk(buf.subarray(0, bytesRead));
        }
      } finally {
        await fh.close();
      }
    },
  };
}

export const nodeScanFs: ScanFs = createNodeScanFs();

export interface ScanHit {
  path: string;
  markerIndex: number;
  encoding: "utf8" | "utf16le";
}

export interface ScanResult {
  since: string | null;
  roots: string[];
  files: string[];
  filesScanned: number;
  bytesScanned: number;
  skipped: number;
  hits: ScanHit[];
}

export const DEFAULT_CHUNK_BYTES = 1024 * 1024;

/**
 * Searches every file under `roots` modified since `since`, and every file in `files` whatever its age, for the
 * markers in UTF-8 and UTF-16LE. Never follows links, never loads a file whole, and counts what it cannot read as
 * skipped: skipped paths go to `onSkip` only. Hit, root and file paths pass through `sanitize`.
 */
export async function scanForMarkers(opts: {
  roots: string[];
  files?: string[];
  since: Date | null;
  markers: string[];
  chunkBytes?: number;
  fs?: ScanFs;
  onSkip?: (path: string, reason: string) => void;
  sanitize: (p: string) => string;
}): Promise<ScanResult> {
  const fs = opts.fs ?? nodeScanFs;
  const chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const sinceMs = opts.since?.getTime() ?? null;
  const patterns = opts.markers.flatMap((m, markerIndex) => {
    const p = markerPatterns(m);
    return [
      { markerIndex, encoding: "utf8" as const, bytes: Buffer.from(p.utf8) },
      { markerIndex, encoding: "utf16le" as const, bytes: Buffer.from(p.utf16le) },
    ];
  });
  // A marker split across two chunks is found because the last (longest pattern - 1) bytes carry over.
  const keep = Math.max(1, ...patterns.map((p) => p.bytes.length)) - 1;
  const result: ScanResult = {
    since: opts.since?.toISOString() ?? null,
    roots: opts.roots.map(opts.sanitize),
    files: (opts.files ?? []).map(opts.sanitize),
    filesScanned: 0,
    bytesScanned: 0,
    skipped: 0,
    hits: [],
  };
  // A listed file may also lie under a root (the page file under the system volume); it is read once.
  const scanned = new Set<string>();

  const skip = (path: string, e: unknown) => {
    result.skipped++;
    const code = (e as { code?: unknown } | null)?.code;
    // The error message may quote the path, so only the code is passed on.
    opts.onSkip?.(path, typeof code === "string" ? code : "unreadable");
  };

  async function scanFile(path: string): Promise<void> {
    if (scanned.has(resolve(path))) return;
    scanned.add(resolve(path));
    const found = new Set<number>();
    let carry = Buffer.alloc(0);
    try {
      await fs.read(path, chunkBytes, (chunk) => {
        result.bytesScanned += chunk.length;
        const view = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
        const buf = carry.length > 0 ? Buffer.concat([carry, view]) : view;
        patterns.forEach((p, k) => {
          if (!found.has(k) && buf.includes(p.bytes)) found.add(k);
        });
        // Copied, because the reader reuses its chunk buffer.
        carry = Buffer.from(buf.subarray(Math.max(0, buf.length - keep)));
      });
      result.filesScanned++;
    } catch (e) {
      skip(path, e);
    }
    // Hits found before a read failed still count.
    for (const k of found) {
      const { markerIndex, encoding } = patterns[k]!;
      result.hits.push({ path: opts.sanitize(path), markerIndex, encoding });
    }
  }

  async function walk(dir: string): Promise<void> {
    let entries: Awaited<ReturnType<ScanFs["readdir"]>>;
    try {
      entries = await fs.readdir(dir);
    } catch (e) {
      skip(dir, e);
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink) continue;
      if (entry.isDirectory) {
        await walk(path);
      } else if (entry.isFile) {
        if (sinceMs !== null) {
          let mtimeMs: number;
          try {
            mtimeMs = (await fs.stat(path)).mtimeMs;
          } catch (e) {
            skip(path, e);
            continue;
          }
          if (mtimeMs < sinceMs) continue;
        }
        await scanFile(path);
      }
    }
  }

  for (const root of opts.roots) await walk(root);
  // A page file keeps an old timestamp, so listed files are scanned whatever their age.
  for (const file of opts.files ?? []) await scanFile(file);
  return result;
}

/**
 * Replaces the user-profile prefix with `%USERPROFILE%` (or `$HOME`), then the folder after any whole `Users`
 * folder with `<user>` (another account, such as the one Strata runs under), then any other occurrence of the
 * user name with `%USERNAME%`. All ignore case.
 */
export function sanitizePath(p: string, env: { USERPROFILE?: string; USERNAME?: string; HOME?: string; USER?: string }): string {
  let label = "";
  let rest = p;
  for (const [value, name] of [
    [env.USERPROFILE, "%USERPROFILE%"],
    [env.HOME, "$HOME"],
  ] as const) {
    const prefix = value?.replace(/[\\/]+$/, "");
    if (!prefix) continue;
    const next = p.charAt(prefix.length);
    if (p.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() && (next === "" || next === "\\" || next === "/")) {
      label = name;
      rest = p.slice(prefix.length);
      break;
    }
  }
  rest = rest.replace(/(^|[\\/])(users[\\/])[^\\/]+/gi, (_m, sep: string, users: string) => `${sep}${users}<user>`);
  // Only the remainder, so a user name such as "user" cannot rewrite a label.
  const user = env.USERNAME || env.USER;
  if (user) rest = rest.replace(new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "%USERNAME%");
  return label + rest;
}
