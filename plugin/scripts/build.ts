import { join } from "node:path";

const root = join(import.meta.dir, "..");

/** PA-87: the server part with @irl/shared and zod inside, and the host's modules outside. */
export async function buildServer(outdir: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(root, "src/server/index.ts")],
    target: "bun",
    format: "esm",
    outdir,
    naming: "server.js",
    external: ["@opencode/plugin", "@opencode/plugin/*", "effect", "effect/*"],
  });
  if (!result.success) throw new AggregateError(result.logs, "The server part did not build.");
}

if (import.meta.main) await buildServer(join(root, "dist"));
