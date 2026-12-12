import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../scripts/build";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const HOST = [/^@opencode\/plugin(\/|$)/, /^effect(\/|$)/, /^node:/];

test("PA-87: the server bundle builds and imports only host modules", async () => {
  const out = mkdtempSync(join(tmpdir(), "irl-plugin-build-"));
  dirs.push(out);
  await buildServer(out);
  const code = readFileSync(join(out, "server.js"), "utf8");
  const imports = new Bun.Transpiler({ loader: "js" }).scanImports(code).map((i) => i.path);
  // The host module stays an import, not a bundled copy.
  expect(imports).toContain("@opencode/plugin");
  expect(imports.filter((p) => !HOST.some((h) => h.test(p)))).toEqual([]);
});
