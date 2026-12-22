import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { formatManifest, spawnRun } from "@irl/shared";
import { MIGRATIONS } from "../../src/db/migrations";

const BOOTSTRAP = join(import.meta.dir, "../../../client/bootstrap");

/** A folder with a space in its path, as a profile folder may have one, and new signing keys in it. */
export async function releaseRoot(...keys: string[]): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "irl release "));
  for (const name of keys) {
    const r = await spawnRun("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", join(root, name)]);
    if (r.status !== 0) throw new Error(r.stderr);
  }
  return root;
}

export const signerLine = (root: string, key: string) => `irl-release ${readFileSync(join(root, `${key}.pub`), "utf8").trim()}\n`;

/** A release folder with these files and the bootstrap templates, and its manifest. */
export function makeRelease(root: string, version: string, extra: Record<string, string | Uint8Array>) {
  const releaseDir = mkdtempSync(join(root, "release "));
  const files: Record<string, string | Uint8Array> = { "service/irl-service.exe": "service", ...extra };
  for (const name of ["install.sh", "install.ps1"]) files[`client/bootstrap/${name}.template`] = readFileSync(join(BOOTSTRAP, `${name}.template`));
  const listed = Object.entries(files).map(([path, data]) => {
    mkdirSync(dirname(join(releaseDir, path)), { recursive: true });
    writeFileSync(join(releaseDir, path), data);
    return { path, sha256: createHash("sha256").update(data).digest("hex") };
  });
  return { releaseDir, manifest: new TextEncoder().encode(formatManifest({ version, commit: "0".repeat(40), opencode: "2.5.1", schema: MIGRATIONS.length, files: listed })) };
}

/** The signature over the manifest by one of the root's keys. */
export async function sign(root: string, key: string, manifest: Uint8Array): Promise<Uint8Array> {
  const file = join(mkdtempSync(join(root, "sign ")), "release.txt");
  writeFileSync(file, manifest);
  const r = await spawnRun("ssh-keygen", ["-Y", "sign", "-f", join(root, key), "-n", "irl-release", file]);
  if (r.status !== 0) throw new Error(r.stderr);
  return readFileSync(`${file}.sig`);
}
