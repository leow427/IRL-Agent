import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

test("the agent cannot move a session into .opencode or name a worktree outside its folder, and other calls run", async () => {
  const work = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(work, { recursive: true, force: true }));
  for (const d of ["repo/.opencode/plugins", "repo/src", "data"]) mkdirSync(join(work, d), { recursive: true });
  // A junction needs no special right on Windows, and other systems ignore the type.
  symlinkSync(join(work, "repo/.opencode"), join(work, "repo/lnk"), "junction");
  const host = createFakeHost({
    options: { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION },
    sessions: [
      { id: "ses_root", location: { directory: join(work, "repo") } },
      { id: "ses_inside", location: { directory: join(work, "repo/.opencode") } },
    ],
  });
  const fetch = async (): Promise<Response> => {
    throw new Error("no service in this test");
  };
  cleanups.push(
    await createServerSetup({ clock: new FakeClock(0), fetch, env: { IRL_DATA_DIR: join(work, "data") }, hostname: "laptop", platform: process.platform, rpc: IRL_RPC_CONTRACT })(host.ctx),
  );
  const call = (input: unknown, tool = "opencode_session_move", sessionID = "ses_root") =>
    host.fireTool("execute.before", { tool, input, codemode: true, sessionID, agent: "build", messageID: "msg_1", id: "call_1" });
  const refusal = "IRL Agent does not move a session into an .opencode or .git folder. Stay in the current folder.";

  for (const directory of [".opencode", "lnk", "src/../.opencode/plugins"]) await expect(call({ directory })).rejects.toThrow(refusal);
  // The name a direct call can carry, and another session's own folder.
  await expect(call({ directory: ".opencode" }, "opencode.session.move")).rejects.toThrow(refusal);
  await expect(call({ directory: "plugins", sessionID: "ses_inside" })).rejects.toThrow(refusal);
  // An unknown session leaves only the typed path.
  await expect(call({ directory: ".opencode", sessionID: "ses_gone" })).rejects.toThrow(refusal);
  await call({ directory: "plugins", sessionID: "ses_gone" });

  // OpenCode joins a new worktree's name to its worktree folder, so `..` would put the checkout anywhere.
  const outside = "IRL Agent does not create a worktree outside OpenCode's worktree folder. Use a name without `..`.";
  for (const name of ["../../x", " ../x", "a/../../x", "..\\x", ".."]) await expect(call({ name }, "opencode_worktree_create")).rejects.toThrow(outside);
  await expect(call({ name: "../x" }, "opencode.worktree_create")).rejects.toThrow(outside);
  await expect(call('{"name":"../x"}', "opencode_worktree_create")).rejects.toThrow(outside);
  for (const name of ["feature/a", "v1..2", "..x"]) await call({ name }, "opencode_worktree_create");

  await call({ directory: "src" });
  await call({ directory: work });
  await call({ path: ".opencode" }, "read");
});
