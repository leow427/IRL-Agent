import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ReleaseManifest } from "../../src/release/manifest";
import { checkFiles, keyFingerprint, parseAllowedSigners, verifyManifestSignature } from "../../src/release/verify";
import { spawnRun } from "../../src/run";

const signing = test.skipIf(!Bun.which("ssh-keygen"));
const noKeygen = Bun.which("ssh-keygen") ? "" : " (skipped: ssh-keygen is not installed)";
const MANIFEST = new TextEncoder().encode("irl-release 1\nversion 0.5.0\n");
// Has the shape of an ssh-ed25519 public key, but is filler and belongs to nobody.
const BLOB = `AAAAC3NzaC1lZDI1NTE5AAAAI${"B".repeat(43)}`;

let dir: string;
beforeAll(async () => {
  // The space stands for a profile folder such as "Person A".
  dir = mkdtempSync(join(tmpdir(), "irl release "));
  if (noKeygen) return;
  for (const name of ["a", "b", "stranger"]) await keygen("-q", "-t", "ed25519", "-N", "", "-C", `key ${name}`, "-f", join(dir, name));
  writeFileSync(join(dir, "allowed"), `${parseAllowedSigners(signerLine("a") + signerLine("b")).join("\n")}\n`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function keygen(...args: string[]): Promise<string> {
  const r = await spawnRun("ssh-keygen", args);
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout;
}
const signerLine = (name: string) => `irl-release ${readFileSync(join(dir, `${name}.pub`), "utf8").trim()}\n`;

async function verifies(key: string, o: { namespace?: string; manifest?: Uint8Array } = {}): Promise<boolean> {
  const file = join(dir, "release.txt");
  writeFileSync(file, MANIFEST);
  rmSync(`${file}.sig`, { force: true });
  await keygen("-Y", "sign", "-f", join(dir, key), "-n", o.namespace ?? "irl-release", file);
  return verifyManifestSignature({ manifest: o.manifest ?? MANIFEST, signaturePath: `${file}.sig`, allowedSignersPath: join(dir, "allowed"), run: spawnRun });
}

signing(`a manifest signed by either trusted key verifies${noKeygen}`, async () => {
  expect(await verifies("a")).toBe(true);
  expect(await verifies("b")).toBe(true);
});

signing(`a manifest signed by an untrusted key is refused${noKeygen}`, async () => {
  expect(await verifies("stranger")).toBe(false);
});

signing(`a changed byte is refused${noKeygen}`, async () => {
  const changed = MANIFEST.slice();
  changed[changed.length - 2]! ^= 1;
  expect(await verifies("a", { manifest: changed })).toBe(false);
  expect(await verifies("a", { manifest: new TextEncoder().encode(new TextDecoder().decode(MANIFEST).replaceAll("\n", "\r\n")) })).toBe(false);
});

signing(`a signature made for another namespace is refused${noKeygen}`, async () => {
  expect(await verifies("a", { namespace: "file" })).toBe(false);
});

test("an exit status of 0 without ssh-keygen's own confirmation is refused", async () => {
  // On Windows a failure status such as 256 arrives as 0.
  const result = (stdout: string) =>
    verifyManifestSignature({ manifest: MANIFEST, signaturePath: "s", allowedSignersPath: "a", run: async () => ({ status: 0, stdout, stderr: "" }) });
  expect(await result("")).toBe(false);
  expect(await result('Good "file" signature for irl-release with ED25519 key SHA256:x\n')).toBe(false);
  expect(await result('Good "irl-release" signature for irl-release with ED25519 key SHA256:x\n')).toBe(true);
});

test("a missing ssh-keygen verifies nothing", async () => {
  const o = { manifest: MANIFEST, signaturePath: join(dir, "x.sig"), allowedSignersPath: join(dir, "allowed"), run: spawnRun };
  expect(await verifyManifestSignature({ ...o, sshKeygen: join(dir, "no-such-ssh-keygen") })).toBe(false);
});

test("parseAllowedSigners accepts ssh-ed25519 keys of the irl-release principal only, with no options, and strips comments", () => {
  const line = `irl-release ssh-ed25519 ${BLOB}`;
  expect(parseAllowedSigners(`# The two keys.\n\n${line} key of Person A's laptop; $(x)\n${line}\n`)).toEqual([line, line]);
  for (const bad of [
    `someone ssh-ed25519 ${BLOB}`,
    `irl-release,someone ssh-ed25519 ${BLOB}`,
    `* ssh-ed25519 ${BLOB}`,
    `irl-release sk-ssh-ed25519@openssh.com ${BLOB}`,
    "irl-release ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQ",
    // Another key type's data under the accepted name.
    `irl-release ssh-ed25519 AAAAB3NzaC1yc2EA${"B".repeat(52)}`,
    `irl-release ssh-ed25519 ${BLOB.slice(4)}`,
    `irl-release ssh-ed25519 ${BLOB}AAAA`,
    `irl-release cert-authority ssh-ed25519 ${BLOB}`,
    `irl-release namespaces="file" ssh-ed25519 ${BLOB}`,
    `ssh-ed25519 ${BLOB}`,
    "-----BEGIN OPENSSH PRIVATE KEY-----",
  ])
    expect(() => parseAllowedSigners(`${line}\n${bad}\n`), bad).toThrow("allowed_signers");
  for (const text of ["", "# The keys come later.\n", `${line}\r\n`, `\uFEFF${line}\n`]) expect(() => parseAllowedSigners(text)).toThrow("allowed_signers");
});

signing(`keyFingerprint matches ssh-keygen -l${noKeygen}`, async () => {
  const [key] = parseAllowedSigners(signerLine("a"));
  expect((await keygen("-l", "-f", join(dir, "a.pub"))).split(" ")[1]).toBe(keyFingerprint(key!));
});

function releaseFolder(files: Record<string, string>): { root: string; manifest: ReleaseManifest } {
  const root = mkdtempSync(join(dir, "files-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const listed = Object.entries(files).map(([path, text]) => ({ path, sha256: createHash("sha256").update(text).digest("hex") }));
  return { root, manifest: { version: "0.5.0", commit: "0".repeat(40), opencode: "2.5.1", schema: 8, files: listed } };
}

test("checkFiles finds a changed file and a file the manifest does not list", async () => {
  const { root, manifest } = releaseFolder({ "client/plugin/server.js": "server", "client-old/x": "x", "service/a.exe": "a" });
  const check = (...prefixes: string[]) => checkFiles(root, manifest, prefixes);
  expect(await check("client", "service")).toEqual({ ok: true });

  writeFileSync(join(root, "client/plugin/extra.js"), "");
  expect(await check("client")).toEqual({ ok: false, path: "client/plugin/extra.js" });
  // Only the named prefixes count, by whole path segments.
  expect(await check("service", "client-old")).toEqual({ ok: true });

  writeFileSync(join(root, "service/a.exe"), "b");
  expect(await check("service")).toEqual({ ok: false, path: "service/a.exe" });
  rmSync(join(root, "service/a.exe"));
  expect(await check("service")).toEqual({ ok: false, path: "service/a.exe" });
});

test("checkFiles refuses a prefix under which the manifest lists nothing", async () => {
  const { root, manifest } = releaseFolder({ "client/x": "x" });
  for (const prefix of ["client/", "Client", ".", "", "service"]) expect(await checkFiles(root, manifest, ["client", prefix])).toEqual({ ok: false, path: prefix });
});

// A link could lead somewhere else after the check. On Windows a junction needs no special rights, and a file link does.
test.skipIf(process.platform === "win32")("checkFiles refuses a link to a file", async () => {
  const { root, manifest } = releaseFolder({ "service/a.exe": "a", elsewhere: "a" });
  rmSync(join(root, "service/a.exe"));
  symlinkSync(join(root, "elsewhere"), join(root, "service/a.exe"));
  expect(await checkFiles(root, manifest, ["service"])).toEqual({ ok: false, path: "service/a.exe" });
});

test("checkFiles refuses a link to a folder, at a prefix or above one", async () => {
  const { root, manifest } = releaseFolder({ "service/bin/a.exe": "a", "other/bin/a.exe": "a" });
  rmSync(join(root, "service"), { recursive: true });
  symlinkSync(join(root, "other"), join(root, "service"), "junction");
  expect((await checkFiles(root, manifest, ["service"])).ok).toBe(false);
  expect((await checkFiles(root, manifest, ["service/bin"])).ok).toBe(false);
});

test("checkFiles does not follow links that loop", async () => {
  const { root, manifest } = releaseFolder({ "service/a.exe": "a" });
  for (const name of ["one", "two"]) symlinkSync(join(root, "service"), join(root, "service", name), "junction");
  const result = await checkFiles(root, manifest, ["service"]);
  expect(result.ok ? "" : result.path).toMatch(/^service\/(one|two)$/);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("checkFiles does not pass over a folder it cannot read", async () => {
  const { root, manifest } = releaseFolder({ "service/a.exe": "a", "service/closed/extra": "x" });
  manifest.files.pop();
  chmodSync(join(root, "service/closed"), 0);
  try {
    await expect(checkFiles(root, manifest, ["service"])).rejects.toThrow("EACCES");
  } finally {
    chmodSync(join(root, "service/closed"), 0o700);
  }
});
