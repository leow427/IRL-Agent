import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** The extension as VS Code loads it: CommonJS for Node, with VS Code's own `vscode` module outside. */
export async function buildExtension(outdir: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(root, "src/extension.ts")],
    target: "node",
    format: "cjs",
    outdir,
    naming: "extension.js",
    external: ["vscode"],
  });
  if (!result.success) throw new AggregateError(result.logs, "The extension did not build.");
}

if (import.meta.main) await buildExtension(join(root, "dist"));
