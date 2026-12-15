import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderConfig } from "../src/render-config";

const config = join(import.meta.dir, "../config");
const template = readFileSync(join(config, "opencode.jsonc.template"), "utf8");

test("the shipped configuration matches section 9.3 and PA-74", () => {
  const pluginDir = join("C:\\irl \"home\"", "plugin");
  const c = JSON.parse(renderConfig(template, { serviceUrl: new URL("https://irl.example.test"), pluginDir, irlVersion: "0.3.0" }));
  expect(c.model).toBe("irl/irl");
  expect(c.websearch).toBe(false);
  expect(c.permissions).toEqual([
    { action: "shell", resource: "*", effect: "ask" },
    { action: "external_directory", resource: "*", effect: "ask" },
    { action: "webfetch", resource: "*", effect: "ask" },
  ]);
  expect(c.policies).toEqual([{ action: "experimental.server.pair", resource: "*", effect: "deny" }]);
  expect(c.experimental).toEqual({ location_idle_timeout: false });
  const irl = c.providers.irl;
  expect(irl.package).toBe("@opencode/ai/providers/openai-compatible");
  expect(irl.settings).toEqual({ baseURL: "https://irl.example.test/v1", headerTimeout: false });
  // F-4: an apiKey would override the plugin's Authorization header.
  expect(JSON.stringify(irl)).not.toContain("apiKey");
  expect(irl.models).toEqual({ irl: { name: "IRL model" } });
  // Section 9.3: OpenCode's own memory stays off.
  expect(JSON.stringify(c)).not.toContain("home_memory");
  // A folder with quotes and backslashes survives the JSON text.
  expect(c.plugins).toEqual([
    { package: pluginDir, options: { service_url: "https://irl.example.test", client_version: "0.3.0", greeting_typing: true } },
  ]);
});

test("PA-69: cli.json sets the transcript verbosity to medium", () => {
  expect(JSON.parse(readFileSync(join(config, "cli.json"), "utf8"))).toEqual({ session: { verbosity: "medium" } });
});

test("renderConfig refuses a service URL that parseServiceUrl refuses", () => {
  for (const bad of ["http://irl.example.test", "https://irl.example.test/x", "https://u:p@irl.example.test"])
    expect(() => renderConfig(template, { serviceUrl: new URL(bad), pluginDir: "/irl/plugin", irlVersion: "0.3.0" })).toThrow();
  // A loopback service keeps its port.
  const c = JSON.parse(renderConfig(template, { serviceUrl: new URL("http://127.0.0.1:8787"), pluginDir: "/irl/plugin", irlVersion: "0.3.0" }));
  expect(c.providers.irl.settings.baseURL).toBe("http://127.0.0.1:8787/v1");
});
