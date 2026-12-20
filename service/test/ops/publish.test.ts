import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyFingerprint, parseAllowedSigners } from "@irl/shared";
import { publishClient, renderBootstrap } from "../../src/ops/publish";
import { makeRelease } from "../support/release";

// Has the shape of an ssh-ed25519 public key, but is filler and belongs to nobody.
const key = (letter: string) => `irl-release ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${letter.repeat(43)}`;
const SIGNERS = `# The keys\n${key("B")} Person A\n${key("C")}\n`;
const LAB = "https://irl.example.test";

let root: string;
let installDir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "irl-publish-"));
  installDir = join(root, "install");
  mkdirSync(installDir);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const release = (version: string) => makeRelease(root, version, { "trust/allowed_signers": SIGNERS, "client/plugin/server.js": `// ${version}` });
const publish = (r: ReturnType<typeof release>, publicUrl = LAB) =>
  publishClient({ releaseDir: r.releaseDir, installDir, publicUrl, manifest: r.manifest, signature: new TextEncoder().encode(`signature of ${/^version (.*)$/m.exec(new TextDecoder().decode(r.manifest))![1]}`) });
const text = (path: string) => readFileSync(join(installDir, path), "utf8");
const versions = () => readdirSync(join(installDir, "releases")).sort();

test("publishing copies the client and trust files, and makes the release current", () => {
  const r = release("0.5.0");
  publish(r);
  expect(readFileSync(join(installDir, "release.txt"))).toEqual(Buffer.from(r.manifest));
  expect(text("releases/0.5.0/release.txt.sig")).toBe("signature of 0.5.0");
  expect(existsSync(join(installDir, "release.txt.sig"))).toBe(false);
  expect(text("releases/0.5.0/client/plugin/server.js")).toBe("// 0.5.0");
  expect(text("releases/0.5.0/trust/allowed_signers")).toBe(SIGNERS);
  expect(existsSync(join(installDir, "releases/0.5.0/service"))).toBe(false);
  expect(readdirSync(installDir, { recursive: true }).filter((name) => String(name).endsWith(".new"))).toEqual([]);
  const keys = parseAllowedSigners(SIGNERS);
  for (const name of ["install.sh", "install.ps1"]) {
    expect(text(name)).toContain(`'${LAB}'`);
    expect(text(name)).toContain(`\n${keys.join("\n")}\n`);
    expect(text(name)).toContain(`Release keys: ${keys.map(keyFingerprint).join(", ")}.`);
    // A byte order mark or a local character would depend on how each shell reads the download.
    expect(text(name)).toMatch(/^[\n\x20-\x7e]*$/);
    expect(text(name)).not.toContain("{{");
  }
});

test("the release before stays, and older ones are removed", () => {
  for (const version of ["0.5.0", "0.5.1"]) publish(release(version));
  expect(versions()).toEqual(["0.5.0", "0.5.1"]);
  // The same release again, such as after a change of public_url.
  publish(release("0.5.1"), "https://new.example.test");
  expect(versions()).toEqual(["0.5.0", "0.5.1"]);
  expect(text("install.sh")).toContain("https://new.example.test");
  publish(release("0.6.0"));
  expect(versions()).toEqual(["0.5.1", "0.6.0"]);
  // After a rollback that published the release before again.
  publish(release("0.5.1"));
  expect(versions()).toEqual(["0.5.1", "0.6.0"]);
  expect(text("release.txt")).toContain("version 0.5.1\n");
  expect(text("releases/0.5.1/release.txt.sig")).toBe("signature of 0.5.1");
});

test("a switch that is blocked leaves the old manifest with its own signature", () => {
  publish(release("0.5.0"));
  mkdirSync(join(installDir, "release.txt.new"));
  expect(() => publish(release("0.5.1"))).toThrow();
  expect(text("release.txt")).toContain("version 0.5.0\n");
  expect(text("releases/0.5.0/release.txt.sig")).toBe("signature of 0.5.0");
});

test("another build of the published version is refused and changes nothing", () => {
  publish(release("0.5.0"));
  const other = makeRelease(root, "0.5.0", { "trust/allowed_signers": SIGNERS, "client/plugin/server.js": "// other" });
  expect(() => publish(other)).toThrow("Another build of release 0.5.0 is already published.");
  expect(text("releases/0.5.0/client/plugin/server.js")).toBe("// 0.5.0");
});

test("a copy that fails leaves the old release current", () => {
  publish(release("0.5.0"));
  const before = ["release.txt", "releases/0.5.0/release.txt.sig", "install.sh", "install.ps1"].map(text);
  const changed = release("0.5.1");
  writeFileSync(join(changed.releaseDir, "client/plugin/server.js"), "// changed");
  expect(() => publish(changed)).toThrow("client/plugin/server.js does not match the signed release.");
  const missing = release("0.5.1");
  rmSync(join(missing.releaseDir, "client/plugin/server.js"));
  expect(() => publish(missing)).toThrow();
  expect(() => publish(release("0.5.1"), "http://irl.example.test")).toThrow("https");
  expect(["release.txt", "releases/0.5.0/release.txt.sig", "install.sh", "install.ps1"].map(text)).toEqual(before);
  expect(text("releases/0.5.0/client/plugin/server.js")).toBe("// 0.5.0");
  publish(release("0.5.1"));
  expect(text("release.txt")).toContain("version 0.5.1\n");
});

test("a bootstrap refuses an address that could leave its quotes, and a bad key file", () => {
  const render = (publicUrl: string, signers = SIGNERS) => renderBootstrap("{{SERVICE_URL}}", { publicUrl, signers });
  for (const host of ["a'b", 'a"b', "a`b", "a$b", "a$(id)", "a;b", "a&b", "a\u2019b", "a b", "a\\b"]) expect(() => render(`https://${host}.example.test`), host).toThrow();
  for (const url of ["http://irl.example.test", `${LAB}/path`, ` ${LAB}`, `${LAB}\n`, "irl.example.test"]) expect(() => render(url), url).toThrow();
  expect(render(`${LAB}:8443/`)).toBe(`${LAB}:8443`);
  expect(() => render(LAB, "# no key\n")).toThrow("holds no key");
  expect(() => render(LAB, `${key("B")}\nirl-release ssh-rsa AAAA\n`)).toThrow("Line 2");
  expect(() => renderBootstrap("{{OTHER}}", { publicUrl: LAB, signers: SIGNERS })).toThrow("OTHER");
  expect(renderBootstrap("a\r\nb\r\n", { publicUrl: LAB, signers: SIGNERS })).toBe("a\nb\n");
});
