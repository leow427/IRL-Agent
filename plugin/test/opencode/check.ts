/**
 * The client on the real OpenCode program, required before each release: `bun run check:opencode [scenario ...]`.
 * docs/runbooks/release.md says when, and what to do when a scenario fails.
 *
 * It runs on macOS and Linux and needs tmux, git, ssh-keygen, openssl and the pinned OpenCode, from PATH or from the
 * variable IRL_CHECK_OPENCODE. All it writes is in one temporary folder. SHOW=1 prints the screen at the end of each scenario.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pin from "../../../client/pin.json";
import { type Scenario, scenarios } from "./scenarios";
import { cleanEnv, killPrograms, prepareReleases } from "./window";

const SCENARIO_LIMIT_MS = 5 * 60_000;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const names = process.argv.slice(2);
const unknown = names.filter((n) => !Object.hasOwn(scenarios, n));
if (unknown.length > 0) fail(`There is no scenario ${unknown.join(", ")}. The scenarios are: ${Object.keys(scenarios).join(", ")}.`);
if (process.platform === "win32") fail("This check runs on macOS and Linux. On Windows the acceptance run covers the client.");
for (const tool of ["tmux", "git", "ssh-keygen", "openssl"]) if (!Bun.which(tool)) fail(`${tool} is not installed.`);
// Not the variable OPENCODE, which OpenCode sets to 1 for the commands that it runs.
const given = process.env.IRL_CHECK_OPENCODE;
const found = Bun.which(given ?? "opencode");
if (!found) fail(given ? `IRL_CHECK_OPENCODE names ${given}, which is not a program.` : "OpenCode was not found. Name its program in the variable IRL_CHECK_OPENCODE.");
const opencode = realpathSync(found);

const root = realpathSync(mkdtempSync(join(tmpdir(), "irl-check-")));
// Also after Ctrl+C, a closed terminal or an error nobody caught.
process.on("exit", () => {
  killPrograms(root);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(130));
// The service's test database and the installer's downloads go there too.
process.env.TMPDIR = root;
mkdirSync(join(root, "home"));

const version = /\d+\.\d+\.\d+\S*/.exec(Bun.spawnSync([opencode, "--version"], { env: cleanEnv(root) }).stdout.toString())?.[0];
if (version !== pin.opencode.version) fail(`${opencode} is OpenCode ${version ?? "of an unknown version"}. client/pin.json names ${pin.opencode.version}.`);
console.log(`OpenCode ${version}`);

const releases = await prepareReleases(root, opencode, pin);
const chosen: Array<[string, Scenario]> = Object.entries(scenarios).filter(([name]) => names.length === 0 || names.includes(name));
const failed: string[] = [];
for (const [name, scenario] of chosen) {
  const began = Date.now();
  const error = await scenario(releases, SCENARIO_LIMIT_MS);
  console.log(`${error === null ? "ok  " : "FAIL"} ${name} (${Math.round((Date.now() - began) / 1000)} s)`);
  if (error !== null) failed.push(name), console.log(error);
}
if (failed.length > 0) fail(`FAILED on OpenCode ${version}: ${failed.join(", ")} (${failed.length} of ${chosen.length})`);
console.log(`PASSED on OpenCode ${version}: ${chosen.length} of ${chosen.length}`);
process.exit(0);
