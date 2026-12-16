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
    { action: "edit", resource: ".opencode/*", effect: "ask" },
    { action: "edit", resource: "*/.opencode/*", effect: "ask" },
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

/** OpenCode v2.5.1's `Wildcard.match` (core/src/util/wildcard.ts), which file rules use, ignoring case on macOS and Windows. */
function wildcard(input: string, pattern: string, ignoreCase: boolean) {
  let escaped = pattern.replaceAll("\\", "/").replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  if (escaped.endsWith(" .*")) escaped = escaped.slice(0, -3) + "( .*)?";
  return new RegExp("^" + escaped + "$", ignoreCase ? "si" : "s").test(input.replaceAll("\\", "/"));
}

test("every edit to a path inside .opencode/ asks, whatever form the tool's resource takes", () => {
  const c = JSON.parse(renderConfig(template, { serviceUrl: new URL("https://irl.example.test"), pluginDir: "/irl/plugin", irlVersion: "0.3.0" }));
  // The last matching rule wins, after OpenCode's default of allowing edits.
  const effect = (resource: string, ignoreCase = false) =>
    [{ action: "edit", resource: "*", effect: "allow" }, ...c.permissions]
      .findLast((r: { action: string; resource: string }) => r.action === "edit" && wildcard(resource, r.resource, ignoreCase))?.effect;
  // Edit, write, patch and the rest pass a path relative to the working folder, resolved lexically, or an absolute
  // path outside the project.
  for (const resource of [
    ".opencode/plugins/x/tui/index.js",
    "sub/.opencode/plugins/x/tui.js",
    "../.opencode/plugins/x/tui.js",
    "../../.opencode/themes/t.json",
    "/elsewhere/repo/.opencode/plugins/x/tui.js",
    "C:/repo/.opencode/plugins/x/tui.js",
    "C:\\repo\\.opencode\\plugins\\x\\tui.js",
  ])
    expect(effect(resource)).toBe("ask");
  // macOS and Windows match file paths without case, as their default file systems do.
  expect(effect(".OpenCode/plugins/x/tui.js", true)).toBe("ask");
  expect(effect("sub/.OPENCODE/plugins/x/tui.js", true)).toBe("ask");
  for (const resource of ["src/index.ts", "notes.opencode/x", ".opencode-old/x", "x.opencode/y"]) expect(effect(resource)).toBe("allow");
});

test("the Plan agent refuses every edit outside its own plan folder, as in plain OpenCode", () => {
  const c = JSON.parse(renderConfig(template, { serviceUrl: new URL("https://irl.example.test"), pluginDir: "/irl/plugin", irlVersion: "0.3.0" }));
  type Rule = { action: string; resource: string; effect: string };
  // OpenCode's order: the built-in rules (core/src/plugin/plan.ts), the top-level rules, then the agent's own, with ~ expanded.
  const builtIn: Rule[] = [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "edit", resource: "/own/.opencode/plan/*", effect: "allow" },
  ];
  const shipped = [...builtIn, ...c.permissions, ...(c.agents?.plan?.permissions ?? [])].map((r: Rule) => ({ ...r, resource: r.resource.replace(/^~\//, "/own/") }));
  const effect = (rules: Rule[], resource: string) => rules.findLast((r) => r.action === "edit" && wildcard(resource, r.resource, false))?.effect;
  for (const [resource, expected] of [
    ["/own/.opencode/plan/next.md", "allow"],
    [".opencode/plugins/x/tui.js", "deny"],
    ["sub/.opencode/plugins/x/tui.js", "deny"],
    ["../.opencode/plan/next.md", "deny"],
    ["/own/.opencode/plugins/x/tui.js", "deny"],
    ["/elsewhere/.opencode/plan/next.md", "deny"],
    ["src/index.ts", "deny"],
  ] as const) {
    expect(effect(builtIn, resource)).toBe(expected);
    expect(effect(shipped, resource)).toBe(expected);
  }
});

test("the agents OpenCode lets edit nothing still refuse every edit", () => {
  const c = JSON.parse(renderConfig(template, { serviceUrl: new URL("https://irl.example.test"), pluginDir: "/irl/plugin", irlVersion: "0.3.0" }));
  type Rule = { action: string; resource: string; effect: string };
  // Their built-in rules (core/src/plugin/agent.ts) deny every action and allow no edit again.
  const builtIn: Rule[] = [{ action: "*", resource: "*", effect: "deny" }];
  const effect = (rules: Rule[], resource: string) => rules.findLast((r) => wildcard("edit", r.action, false) && wildcard(resource, r.resource, false))?.effect;
  for (const agent of ["explore", "title", "summary"]) {
    const shipped = [...builtIn, ...c.permissions, ...(c.agents[agent]?.permissions ?? [])];
    for (const resource of [".opencode/plugins/x/tui.js", "../.opencode/plugins/x/tui.js", "/own/.opencode/plan/next.md", "src/index.ts"]) {
      expect(effect(builtIn, resource)).toBe("deny");
      expect(effect(shipped, resource)).toBe("deny");
    }
    // OpenCode offers an agent no edit tools only when the last rule for the action denies every path.
    expect(shipped.findLast((r) => wildcard("edit", r.action, false))).toEqual({ action: "edit", resource: "*", effect: "deny" });
  }
  // Every other agent keeps the shared rules.
  expect(Object.keys(c.agents).sort()).toEqual(["explore", "plan", "summary", "title"]);
});
