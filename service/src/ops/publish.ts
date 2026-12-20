import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { keyFingerprint, parseAllowedSigners, parseManifest } from "@irl/shared";
import { removeIfFree, rename, writeNew, writeWhole } from "../../../client/src/home";
import { parseServiceUrl } from "../../../plugin/src/core/service-url";

// Bytes that are not UTF-8 throw, and a byte order mark stays, so that the parsers refuse it.
export const decode = (data: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);

/** Fills a bootstrap's placeholders. Both shells read the values inside quotes, so only plain characters are let in. */
export function renderBootstrap(template: string, o: { publicUrl: string; signers: string }): string {
  const service = parseServiceUrl(o.publicUrl).origin;
  if (!/^https?:\/\/[A-Za-z0-9.:[\]_-]+\/?$/.test(o.publicUrl)) throw new Error("public_url holds a character that the install scripts cannot carry.");
  const keys = parseAllowedSigners(o.signers);
  const values: Record<string, string> = { SERVICE_URL: service, KEYS: keys.join("\n"), FINGERPRINTS: keys.map(keyFingerprint).join(", ") };
  // sh fails on a carriage return.
  return template.replaceAll("\r\n", "\n").replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The install script has an unknown placeholder: ${name}.`);
    return value;
  });
}

/** The release that /install/ serves, or null when there is none that can be read. */
export function published(installDir: string): { version: string; manifest: Uint8Array } | null {
  try {
    const manifest = readFileSync(join(installDir, "release.txt"));
    return { version: parseManifest(decode(manifest)).version, manifest };
  } catch {
    return null;
  }
}

/**
 * Makes a release the one that /install/ serves. The caller has verified the signature over exactly these manifest
 * bytes. Every file is checked against the manifest as it is copied. The signature lies in the version's folder, so the
 * rename of release.txt alone makes the release current, and no manifest is ever served beside another one's signature.
 */
export function publishClient(o: { releaseDir: string; installDir: string; publicUrl: string; manifest: Uint8Array; signature: Uint8Array }): void {
  const m = parseManifest(decode(o.manifest));
  const read = (path: string): Uint8Array => {
    const sha256 = m.files.find((f) => f.path === path)?.sha256;
    if (!sha256) throw new Error(`The release does not hold ${path}.`);
    const data = readFileSync(join(o.releaseDir, path));
    if (createHash("sha256").update(data).digest("hex") !== sha256) throw new Error(`${path} does not match the signed release.`);
    return data;
  };
  const values = { publicUrl: o.publicUrl, signers: decode(read("trust/allowed_signers")) };
  const bootstrap = (name: string): [string, string] => [name, renderBootstrap(decode(read(`client/bootstrap/${name}.template`)), values)];
  const current: [string, string | Uint8Array][] = [["release.txt", o.manifest], bootstrap("install.sh"), bootstrap("install.ps1")];

  const before = published(o.installDir);
  // Its files would change under the manifest that is served, and a laptop that has this version would never update.
  if (before?.version === m.version && !Buffer.from(o.manifest).equals(before.manifest)) throw new Error(`Another build of release ${m.version} is already published. Give this one a new version.`);
  const releases = join(o.installDir, "releases");
  for (const { path } of m.files) if (/^(client|trust)\//.test(path)) writeWhole(join(releases, m.version, path), read(path));
  writeWhole(join(releases, m.version, "release.txt.sig"), o.signature);
  for (const [name, data] of current) writeNew(join(o.installDir, name), data);
  for (const [name] of current) rename(join(o.installDir, `${name}.new`), join(o.installDir, name));

  // A laptop may still be downloading the release before this one.
  if (before === null || before.version === m.version) return;
  for (const name of readdirSync(releases)) if (name !== m.version && name !== before.version) removeIfFree(join(releases, name));
}
