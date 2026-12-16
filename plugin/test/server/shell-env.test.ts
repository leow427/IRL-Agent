import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup, LAUNCHER_VARIABLES } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

test("PA-93: shell commands get the person's own folders back", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const host = createFakeHost({ options: { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION } });
  // Signed out: setup contacts no service.
  const fetch = async (): Promise<Response> => {
    throw new Error("no service in this test");
  };
  cleanups.push(
    await createServerSetup({ clock: new FakeClock(0), fetch, env: { IRL_DATA_DIR: dataDir }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT })(host.ctx),
  );

  // The environment the launcher leaves: the client's folders, and the person's own values recorded beside them.
  const event: Plugin.ShellCreateBefore = {
    command: "ls",
    cwd: "/work",
    timeout: 0,
    shell: "/bin/sh",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: "/own",
      XDG_DATA_HOME: "/irl/data",
      XDG_STATE_HOME: "/irl/state",
      XDG_CACHE_HOME: "/irl/cache",
      OPENCODE_CONFIG_DIR: "/irl/config",
      IRL_ORIGINAL_XDG_DATA_HOME: "/own/data",
      IRL_ORIGINAL_XDG_STATE_HOME: "",
      IRL_ORIGINAL_XDG_CACHE_HOME: "",
      IRL_ORIGINAL_OPENCODE_CONFIG_DIR: "/own/config",
      // The person's own OpenCode settings, which the launcher unset.
      IRL_ORIGINAL_OPENCODE_CONFIG: "/own/opencode.json",
      IRL_ORIGINAL_OPENCODE_CONFIG_CONTENT: '{"theme":"own"}',
      IRL_ORIGINAL_OPENCODE_CLI_CONFIG_CONTENT: '{"session":{}}',
      IRL_ORIGINAL_OPENCODE_DB: "/own/opencode.db",
      IRL_ORIGINAL_OPENCODE_FLAGS: "all",
      IRL_ORIGINAL_OPENCODE_MODELS_URL: "https://models.example.test",
      IRL_ORIGINAL_OPENCODE_MODELS_PATH: "/own/models.json",
      IRL_ORIGINAL_OPENCODE_CONFIG_PROJECT_DISABLE: "0",
      IRL_HOME: "/irl",
      IRL_DATA_DIR: "/irl/data/irl",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      TERM: "xterm-256color",
    },
  };
  await host.fireShell("create.before", event);

  // An empty recorded value means the person had none, so the variable is removed.
  const defined = Object.fromEntries(Object.entries(event.env).filter(([, v]) => v !== undefined));
  expect(defined).toEqual({
    PATH: "/usr/bin:/bin",
    HOME: "/own",
    XDG_DATA_HOME: "/own/data",
    OPENCODE_CONFIG_DIR: "/own/config",
    OPENCODE_CONFIG: "/own/opencode.json",
    OPENCODE_CONFIG_CONTENT: '{"theme":"own"}',
    OPENCODE_CLI_CONFIG_CONTENT: '{"session":{}}',
    OPENCODE_DB: "/own/opencode.db",
    OPENCODE_FLAGS: "all",
    OPENCODE_MODELS_URL: "https://models.example.test",
    OPENCODE_MODELS_PATH: "/own/models.json",
    OPENCODE_CONFIG_PROJECT_DISABLE: "0",
    TERM: "xterm-256color",
  });
});

test("the hook restores exactly the variables the launcher records", () => {
  const launcher = readFileSync(join(import.meta.dir, "../../../client/launcher/irl"), "utf8");
  const list = /^for name in ([^;]*); do$/m.exec(launcher.replaceAll("\\\n", " "))![1]!.split(/\s+/).filter(Boolean);
  expect(list).toEqual(LAUNCHER_VARIABLES);
});
