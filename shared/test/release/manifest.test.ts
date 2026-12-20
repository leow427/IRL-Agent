import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatManifest, parseManifest, RELEASE_VERSION_FILES, type ReleaseManifest } from "../../src/release/manifest";

const A = "a".repeat(64);
const B = "b".repeat(64);
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TEXT = `irl-release 1
version 0.5.0
commit ${COMMIT}
opencode 2.5.1
schema 8
file ${B} client/Z
file ${A} client/a.b/irl-install
file ${A} service/irl-service.exe
`;
const refused = (text: string) => expect(() => parseManifest(text), JSON.stringify(text)).toThrow("release manifest");

test("formatManifest and parseManifest round-trip, with files sorted by path", () => {
  const m: ReleaseManifest = {
    version: "0.5.0",
    commit: COMMIT,
    opencode: "2.5.1",
    schema: 8,
    files: [
      { sha256: A, path: "service/irl-service.exe" },
      { sha256: A, path: "client/a.b/irl-install" },
      { sha256: B, path: "client/Z" },
    ],
  };
  expect(formatManifest(m)).toBe(TEXT);
  expect(m.files[0]!.path).toBe("service/irl-service.exe");
  expect(parseManifest(TEXT)).toEqual({ ...m, files: m.files.toReversed() });
});

test("Review Focus 2: a manifest with a CR or a byte order mark is refused", () => {
  refused(TEXT.replaceAll("\n", "\r\n"));
  refused(TEXT.replace("schema 8\n", "schema 8\r\n"));
  refused(`\uFEFF${TEXT}`);
});

test("unsafe paths are refused", () => {
  for (const path of ["../x", "a/..", "/abs", "a/", "a//b", "a/./b", "a\\b", ".", "..", "", "C:/x", "client/%2e%2e/x", "a b", "é"])
    refused(TEXT.replace("client/Z", path));
});

test("an unknown line, a repeated path, a bad version or a missing schema is refused", () => {
  refused(`${TEXT}extra 1\n`);
  refused(`${TEXT}\n`);
  refused(TEXT.replace("irl-release 1", "irl-release 2"));
  refused(`${TEXT}file ${B} service/irl-service.exe\n`);
  for (const version of ["0.5", "v0.5.0", "0.5.0-beta", "0.5.0 "]) {
    refused(TEXT.replace("version 0.5.0", `version ${version}`));
    refused(TEXT.replace("opencode 2.5.1", `opencode ${version}`));
  }
  for (const schema of ["0", "-1", "1.5", "08", "x", "9".repeat(20)]) refused(TEXT.replace("schema 8", `schema ${schema}`));
  for (const header of ["version 0.5.0\n", `commit ${COMMIT}\n`, "opencode 2.5.1\n", "schema 8\n"]) {
    refused(TEXT.replace(header, ""));
    refused(TEXT.replace(header, header + header));
  }
  refused(TEXT.replace(COMMIT, COMMIT.slice(1)));
  refused(TEXT.replace(B, B.slice(1)));
  // A cut download that ends inside the last line.
  refused(TEXT.slice(0, -1));
  refused("");
});

test("every release version file carries the same version", () => {
  const root = join(import.meta.dir, "../../..");
  const versions = RELEASE_VERSION_FILES.map(({ path, key }) => JSON.parse(readFileSync(join(root, path), "utf8"))[key]);
  expect(versions[0]).toMatch(/^\d+\.\d+\.\d+$/);
  expect(new Set(versions).size).toBe(1);
});
