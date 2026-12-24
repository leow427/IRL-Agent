import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { outsideFolders } from "../../src/core/outside-folders";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A computer that holds these folders, and no file the check can see. */
const computer = (rules: typeof posix, folders: string[]) => async (path: string) =>
  folders.some((f) => f === path || f.startsWith(path.endsWith(rules.sep) ? path : path + rules.sep)) ? ("folder" as const) : null;

const laptop = {
  directory: "/home/p/repo/src",
  roots: ["/home/p/repo/src", "/home/p/repo", "/tmp/opencode"],
  home: "/home/p",
  env: { TMPDIR: "/var/t", SECRET: "/srv" },
  rules: posix,
  look: computer(posix, ["/home/p/repo/src/a", "/home/p/My Files", "/home/p/.ssh", "/etc", "/usr/include", "/var/t", "/dev", "/tmp/opencode", "/srv"]),
};
const windows = {
  directory: "C:\\Users\\P Q\\repo",
  roots: ["C:\\Users\\P Q\\repo"],
  home: "C:\\Users\\P Q",
  env: { USERPROFILE: "C:\\Users\\P Q", TEMP: "C:\\T" },
  rules: win32,
  look: computer(win32, ["C:\\Users\\P Q\\repo\\a", "C:\\Users\\P Q\\.ssh", "C:\\T", "D:\\data"]),
};
const on = (at: typeof laptop) => (command: string, workdir?: string) => outsideFolders({ command, workdir }, at);

test("a command that stays in the project, in OpenCode's scratch folder or on a device names no folder outside", async () => {
  for (const command of [
    "npm test",
    "ls -la a ./a ../README.md ..",
    "cat /home/p/repo/README.md '/home/p/repo/src/a/b.c' > /tmp/opencode/out.txt",
    "make 2>/dev/null >/dev/null | tail -n 5",
    "arduino-cli upload -p /dev/ttyUSB0 .",
    "cd a && cat ../b.c ../../README.md",
    "git diff main..arm && git log HEAD~2..HEAD && go test ./...",
    // Patterns, routes and arithmetic look like paths, and no such folder exists.
    "sed -n '/setup/,/loop/p' motor.ino",
    'grep -rn "/api/users" .',
    "awk '/speed/ {print $1 / 2}' log.txt",
    // The body is text for the program, as in a script file.
    "python3 - << 'PY'\nprint(10 // 3, '/etc/passwd', '../../x')\nPY\necho done",
    "git commit -m 'Read /etc/app and ../../x'",
    "echo $UNKNOWN/etc ${UNKNOWN}/etc",
  ])
    expect([command, await on(laptop)(command)]).toEqual([command, []]);
});

test("a command that names a path outside the project gives the folder, once each", async () => {
  for (const [command, folders] of [
    ["cat /etc/passwd", ["/etc/*"]],
    ["ls /etc", ["/etc/*"]],
    ["ls /", ["/*"]],
    ["cat ~/.ssh/id", ["/home/p/.ssh/*"]],
    ["ls ~", ["/home/p/*"]],
    ['cat "$HOME/.ssh/id" ${HOME}/.ssh/x', ["/home/p/.ssh/*"]],
    ["cp a.c ../../other.c", ["/home/p/*"]],
    ["echo x >../../out.txt", ["/home/p/*"]],
    ["cat /home/p/repo-old/a", ["/home/p/repo-old/*"]],
    ["cat '/home/p/My Files/a.txt' /home/p/My\\ Files/b.txt", ["/home/p/My Files/*"]],
    ["cp /etc/*.conf .", ["/etc/*"]],
    ["gcc -I/usr/include --sysroot=/srv main.c", ["/usr/include/*", "/srv/*"]],
    ["tar -C ../.. -xf a.tar", ["/home/p/*"]],
    ["ls $TMPDIR", ["/var/t/*"]],
    ["bash -c 'cat ~/.ssh/id'", ["/home/p/.ssh/*"]],
    ["cat <<E\nx\nE\ncat /etc/hosts", ["/etc/*"]],
    ["cat a \\\n  /etc/hosts", ["/etc/*"]],
    ["cd a && cat ../../../x", ["/home/p/*"]],
  ] as const)
    expect([command, await on(laptop)(command)]).toEqual([command, [...folders]]);
  // A relative path starts at the folder the command runs in.
  expect(await on(laptop)("cat ../../x", "a")).toEqual([]);
  expect(await on(laptop)("cat ../x", "/home/p/repo")).toEqual(["/home/p/*"]);
});

test("Windows paths, variables and switches", async () => {
  const at = on(windows as unknown as typeof laptop);
  for (const command of ["cmd /c dir /s", "Get-Content .\\a\\b.txt", "Get-Content 'C:\\Users\\P Q\\repo\\a\\b.txt'", "type c:/users/p` q/repo/x", "npm test"])
    expect([command, await at(command)]).toEqual([command, []]);
  for (const [command, folder] of [
    ["Get-Content ..\\x.txt", "C:/Users/P Q/*"],
    ["Get-Content D:\\data\\x.txt", "D:/data/*"],
    ["Get-Content $env:USERPROFILE\\.ssh\\id", "C:/Users/P Q/.ssh/*"],
    ['Get-Content "$HOME\\.ssh\\id"', "C:/Users/P Q/.ssh/*"],
    ["cmd /c 'type %TEMP%\\x'", "C:/T/*"],
    ["cat ~/.ssh/id", "C:/Users/P Q/.ssh/*"],
    ["cat /d/data/x", "D:/data/*"],
    ["Copy-Item x \\\\server\\share\\y", "//server/share/*"],
  ] as const)
    expect([command, await at(command)]).toEqual([command, [folder]]);
});

async function client() {
  const work = realpathSync(mkdtempSync(join(tmpdir(), "irl-plugin-")));
  cleanups.push(() => rmSync(work, { recursive: true, force: true }));
  for (const d of ["repo/src", "other", "data"]) mkdirSync(join(work, d), { recursive: true });
  writeFileSync(join(work, "other/x.txt"), "x");
  const host = createFakeHost({
    options: { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION },
    location: { directory: join(work, "repo/src"), project: { id: "p", directory: join(work, "repo"), canonical: join(work, "repo") } },
  });
  const fetch = async (): Promise<Response> => {
    throw new Error("no service in this test");
  };
  cleanups.push(
    await createServerSetup({ clock: new FakeClock(0), fetch, env: { IRL_DATA_DIR: join(work, "data") }, hostname: "laptop", platform: process.platform, rpc: IRL_RPC_CONTRACT })(host.ctx),
  );
  return { host, work };
}

test("the agent's command asks OpenCode's question for a folder outside the project before it runs, and a refusal stops it", async () => {
  const { host, work } = await client();
  const call = (input: unknown, tool = "shell") => host.fireTool("execute.before", { tool, input, codemode: false, sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1" });

  await call({ command: "cat ../README.md" });
  await call({ command: "cat ../../other/x.txt" }, "read");
  await call({ command: 5 });
  await call(null);
  expect(host.asked()).toEqual([]);

  await call({ command: "cat ../../other/x.txt" });
  const folder = `${join(work, "other").replaceAll("\\", "/")}/*`;
  expect(host.asked()).toEqual([
    { sessionID: "ses_1", agent: "build", action: "external_directory", resources: [folder], save: [folder], source: { type: "tool", messageID: "msg_1", id: "call_1" } },
  ]);

  const refusal = new Error("refused");
  host.refuse(refusal);
  await expect(call({ command: "cat ../../other/x.txt" })).rejects.toBe(refusal);
});

test("a command that an automation will run with nobody present always asks when it is made", async () => {
  const { host } = await client();
  const command = { action: "shell", resources: ["npm test"], effect: "allow" } as const;
  expect(await host.evaluate(command)).toBe("allow");
  expect(await host.evaluate({ ...command, metadata: { automation: "nightly", unattended: true } })).toBe("ask");
  expect(await host.evaluate({ ...command, effect: "deny", metadata: { unattended: true } })).toBe("deny");
  // The other permissions keep the answer of the rules.
  expect(await host.evaluate({ action: "read", resources: ["*"], effect: "allow", metadata: { unattended: true } })).toBe("allow");
});
