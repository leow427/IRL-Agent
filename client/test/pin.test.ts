import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pin from "../pin.json";

test("the pin names v2.5.1 and a SHA-256 for every platform archive", () => {
  expect(pin.irl_version).toBe("0.3.0");
  expect(pin.opencode.version).toBe("2.5.1");
  const assets = Object.entries(pin.opencode.assets);
  expect(assets.map(([platform]) => platform).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64"]);
  // PA-61: each checksum is the one the client tests recorded for that archive.
  const results = readFileSync(join(import.meta.dir, "../../docs/results/phase-3-client-tests.md"), "utf8");
  for (const [platform, asset] of assets) {
    expect(asset.file).toStartWith(`opencode-${platform}.`);
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(results).toMatch(new RegExp(`\\| \`${asset.file.replaceAll(".", "\\.")}\`[^|]*\\| \`${asset.sha256}\` \\|`));
  }
});
