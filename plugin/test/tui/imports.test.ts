import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../../src");
const HOST = /^(@opencode\/plugin\/.+|solid-js(\/.*)?|@opentui\/.+)$/;

/** Every import and export-from of a file, with whether it is type-only. */
function imports(file: string): Array<{ from: string; typeOnly: boolean }> {
  const text = readFileSync(file, "utf8");
  const found: Array<{ from: string; typeOnly: boolean }> = [];
  for (const m of text.matchAll(/^\s*(import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']+)["']/gms)) {
    // `import { type A, type B }` is type-only too.
    const names = m[3]!.replace(/^\{|\}$/g, "").split(",").map((n) => n.trim()).filter(Boolean);
    const allTypes = m[3]!.startsWith("{") && names.length > 0 && names.every((n) => n.startsWith("type "));
    found.push({ from: m[4]!, typeOnly: m[2] !== undefined || allTypes });
  }
  for (const m of text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.push({ from: m[1]!, typeOnly: false });
  for (const m of text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) found.push({ from: m[1]!, typeOnly: false });
  return found;
}

function resolveRelative(from: string, spec: string): string {
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    try {
      readFileSync(candidate);
      return candidate;
    } catch {}
  }
  throw new Error(`cannot resolve ${spec} from ${relative(SRC, from)}`);
}

test("PA-87: the TUI part imports only host modules and its own files at runtime", () => {
  const roots = [
    ...readdirSync(join(SRC, "tui")).map((f) => join(SRC, "tui", f)),
    ...readdirSync(join(SRC, "view")).map((f) => join(SRC, "view", f)),
    join(SRC, "rpc.ts"),
  ];
  expect(roots).toContain(join(SRC, "tui", "index.tsx"));
  // Relative runtime imports are followed, so a TUI file cannot reach a module such as zod through a file of its own.
  const seen = new Set<string>();
  const queue = [...roots];
  const offending: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { from, typeOnly } of imports(file)) {
      if (typeOnly) continue;
      if (from.startsWith(".")) queue.push(resolveRelative(file, from));
      else if (!HOST.test(from)) offending.push(`${relative(SRC, file)} imports ${from}`);
    }
  }
  expect(offending).toEqual([]);
  // The scan itself sees runtime imports.
  expect(imports(join(SRC, "tui", "index.tsx")).some((i) => !i.typeOnly && i.from === "@opencode/plugin/tui")).toBe(true);
});

test("PA-110: only .tsx files import solid-js or OpenTUI at runtime, since OpenCode resolves them for .tsx files only", () => {
  const roots = [
    ...readdirSync(join(SRC, "tui")).map((f) => join(SRC, "tui", f)),
    ...readdirSync(join(SRC, "view")).map((f) => join(SRC, "view", f)),
    join(SRC, "rpc.ts"),
  ];
  // Every file the TUI part loads, its own relative imports followed.
  const seen = new Set<string>();
  const queue = [...roots];
  const offending: string[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const { from, typeOnly } of imports(file)) {
      if (typeOnly) continue;
      if (from.startsWith(".")) queue.push(resolveRelative(file, from));
      else if (file.endsWith(".ts") && /^(solid-js(\/.*)?|@opentui\/.+)$/.test(from)) offending.push(`${relative(SRC, file)} imports ${from}`);
    }
  }
  expect(offending).toEqual([]);
  expect(seen.has(join(SRC, "tui", "card-keys.ts"))).toBe(true);
});
