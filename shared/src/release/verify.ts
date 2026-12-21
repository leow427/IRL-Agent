import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Run } from "../run";
import type { ReleaseManifest } from "./manifest";

export const SIGNATURE_NAMESPACE = "irl-release";
export const SIGNER_PRINCIPAL = "irl-release";

// The fixed start is the key type inside the key's own data, so another type cannot pass under this name.
const SIGNER = new RegExp(`^(${SIGNER_PRINCIPAL} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43})(?:[ \\t].*)?$`);

/** The key lines of an allowed_signers file without their comments: the only form written to a trust file or a bootstrap. */
export function parseAllowedSigners(text: string): string[] {
  const keys: string[] = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (line === "" || line.startsWith("#")) continue;
    const key = SIGNER.exec(line)?.[1];
    // The line itself is not shown: it could be a private key.
    if (!key) throw new Error(`Line ${i + 1} of the allowed_signers file is not an ssh-ed25519 public key of ${SIGNER_PRINCIPAL}.`);
    keys.push(key);
  }
  if (keys.length === 0) throw new Error("The allowed_signers file holds no key.");
  return keys;
}

/** The fingerprint of a line from parseAllowedSigners, as `ssh-keygen -l` prints it. */
export function keyFingerprint(keyLine: string): string {
  const blob = Buffer.from(keyLine.split(" ")[2]!, "base64");
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

/** Whether a trusted key signed exactly these bytes. Pass the bytes as read from the file, never text. */
export async function verifyManifestSignature(o: {
  manifest: Uint8Array;
  signaturePath: string;
  allowedSignersPath: string;
  run: Run;
  sshKeygen?: string;
}): Promise<boolean> {
  const args = ["-Y", "verify", "-f", o.allowedSignersPath, "-I", SIGNER_PRINCIPAL, "-n", SIGNATURE_NAMESPACE, "-s", o.signaturePath];
  // ssh-keygen reads the message only from stdin, and in an SSH session to OpenSSH for Windows 9.5p2 it then never returns (Phase 5 run, F-2).
  const r = await o.run(o.sshKeygen ?? "ssh-keygen", args, { stdin: o.manifest });
  // The status alone is not enough: on Windows some failures arrive as 0 (RunResult).
  return r.status === 0 && r.stdout.startsWith(`Good "${SIGNATURE_NAMESPACE}" signature`);
}

/**
 * Whether the files under the prefixes are exactly the ones the manifest lists there. `path` is the first that is not,
 * or a prefix under which the manifest lists nothing. A link is never followed and counts as not listed, because what
 * it leads to could change after the check. A folder or file that cannot be read throws.
 */
export async function checkFiles(dir: string, m: ReleaseManifest, prefixes: readonly string[]): Promise<{ ok: true } | { ok: false; path: string }> {
  const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
  const empty = prefixes.find((p) => !m.files.some((f) => under(f.path, p)));
  if (empty !== undefined) return { ok: false, path: empty };
  const listed = new Map(m.files.filter((f) => prefixes.some((p) => under(f.path, p))).map((f) => [f.path, f.sha256]));
  const found = new Set<string>();

  /** Walks the folders that hold a prefix or lie under one, and returns the first entry that does not belong. */
  async function firstBad(folder: string): Promise<string | undefined> {
    for (const entry of await readdir(join(dir, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      const inside = prefixes.some((p) => under(path, p));
      if (entry.isDirectory()) {
        const bad = inside || prefixes.some((p) => under(p, path)) ? await firstBad(path) : undefined;
        if (bad !== undefined) return bad;
      } else if (inside) {
        if (!entry.isFile() || !listed.has(path)) return path;
        found.add(path);
      }
    }
  }
  const bad = await firstBad("");
  if (bad !== undefined) return { ok: false, path: bad };

  for (const [path, sha256] of listed) {
    if (!found.has(path) || createHash("sha256").update(await readFile(join(dir, path))).digest("hex") !== sha256) return { ok: false, path };
  }
  return { ok: true };
}
