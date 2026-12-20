import type { Hono } from "hono";
import { realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { isSafePath } from "@irl/shared";
import { isInside } from "../../config";
import type { ServiceContext } from "../../context";
import type { AppEnv } from "../app";

const TEXT = /\.(txt|sig|sh|ps1|cmd|js|json|ts|tsx|md|template)$|\/(allowed_signers|irl|LICENSE)$/;

/** The file's real path, or null for anything but a regular file that lies in the folder. */
async function fileIn(folder: string, path: string): Promise<string | null> {
  if (!isSafePath(path)) return null;
  try {
    const [root, target] = await Promise.all([realpath(folder), realpath(join(folder, path))]);
    return isInside(root, target) && (await stat(target)).isFile() ? target : null;
  } catch {
    return null;
  }
}

/** The signed client release (PA-315). It needs no device key, because a person installs before signing in. */
export function registerInstall(app: Hono<AppEnv>, ctx: ServiceContext): void {
  app.get("/install/*", async (c) => {
    const folder = ctx.config.install_dir;
    const path = c.req.path.slice("/install/".length);
    const file = folder === undefined ? null : await fileIn(folder, path);
    if (file === null) return c.notFound();
    return new Response(Bun.file(file), {
      headers: {
        "Content-Type": TEXT.test(path) ? "text/plain; charset=utf-8" : "application/octet-stream",
        "Cache-Control": "no-store",
        // The dashboard, on the same origin, allows scripts from it (PA-335).
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
