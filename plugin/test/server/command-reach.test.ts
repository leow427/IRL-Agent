import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { commandReach } from "../../src/core/command-reach";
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
const reach = (at: typeof laptop) => (command: string, workdir?: string) => commandReach({ command, workdir }, at);
const on = (at: typeof laptop) => async (command: string, workdir?: string) => (await reach(at)(command, workdir)).folders;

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
    "awk -F/ '{print $2}' log.txt",
    // The body is text for the program, as in a script file.
    "python3 - << 'PY'\nprint(10 // 3, '/etc/passwd', '../../x')\nPY\necho done",
    "git commit -m 'Read /etc/app and ../../x'",
    "echo $UNKNOWN/etc ${UNKNOWN}/etc",
    // A change of folder in brackets ends with them.
    "(cd a && make) && cat ../README.md",
    "cd a; make; cd ..; cat ../README.md",
    "cd a && cd - && cat ../README.md",
    "for d in a b; do cd $d; make; cd ..; done; cat ../README.md",
    "cat <<< foo\ncat a/x\nfoo",
    'git commit -m "$(cat <<\'E\'\nRead /etc/app and ../../x\nE\n)"',
    // OpenCode asks about this folder itself.
    "cd /etc && cat hosts",
    "cd ~/.ssh; ls",
    "make # like ../../x and /etc/hosts",
    // The text goes to a file, and no shell reads it.
    "cat > run.sh <<'E'\ncat /etc/hosts\nE",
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
    ["(cd a && make) && cat ../../x", ["/home/p/*"]],
    ["(cd a; (cd a)); cat ../../x", ["/home/p/*"]],
    ["echo cd a && cat ../../x", ["/home/p/*"]],
    ["pushd a && pushd ../b && popd && popd && cat ../../x", ["/home/p/*"]],
    ["cd -P a && cat ../../../x", ["/home/p/*"]],
    ["cd -- a && cat ../../../x", ["/home/p/*"]],
    ["if cd a; then cat ../../../x; fi", ["/home/p/*"]],
    // OpenCode sees no folder in a `cd` alone, and it looks at no command inside the text for another shell.
    ["cd; cat notes.txt", ["/home/p/*"]],
    ["bash -c 'cd /etc && cat hosts'", ["/etc/*"]],
    // OpenCode resolves no variable here, starts every `cd` at the first folder, and does not know this form.
    ["cd $HOME/.ssh && cat id", ["/home/p/.ssh/*"]],
    ['cd "$HOME" && ls', ["/home/p/*"]],
    ["cd .. && cd .. && cat x", ["/home/p/*"]],
    ["time cd /etc; cat hosts", ["/etc/*"]],
    ["# don't change this\ncat /etc/hosts", ["/etc/*"]],
    ["make # it's fine\ncat /etc/hosts", ["/etc/*"]],
    ["cat <<< foo\ncat /etc/x\nfoo", ["/etc/*"]],
    ["bash <<E\ncat ~/.ssh/id\nE", ["/home/p/.ssh/*"]],
    ["cd a && sudo sh -s <<'E'\nmake\ncat ../../../x\nE\nls", ["/home/p/*"]],
    ["cat <<E | bash\ncat /etc/hosts\nE", ["/etc/*"]],
    ['echo "$(cat /etc/hosts)"', ["/etc/*"]],
  ] as const)
    expect([command, await on(laptop)(command)]).toEqual([command, [...folders]]);
  // A relative path starts at the folder the command runs in.
  expect(await on(laptop)("cat ../../x", "a")).toEqual([]);
  expect(await on(laptop)("cat ../x", "/home/p/repo")).toEqual(["/home/p/*"]);
});

test("Windows paths, variables and switches", async () => {
  const at = on(windows as unknown as typeof laptop);
  for (const command of ["cmd /c dir /s", "Get-Content .\\a\\b.txt", "Get-Content 'C:\\Users\\P Q\\repo\\a\\b.txt'", "type c:/users/p` q/repo/x", "npm test",
    // A quoted path is no command of its own, and a pattern or a switch is no path.
    'cmd /c type "C:\\Users\\P Q\\repo\\a\\new.txt"', "Select-String '\\d+' x.txt", "cmd /c dir /s /b", "echo a // b", "cd /d a && type ..\\x"])
    expect([command, await at(command)]).toEqual([command, []]);
  for (const [command, folder] of [
    ["Get-Content ..\\x.txt", "C:/Users/P Q/*"],
    ["Get-Content D:\\data\\x.txt", "D:/data/*"],
    ["Get-Content $env:USERPROFILE\\.ssh\\id", "C:/Users/P Q/.ssh/*"],
    ['Get-Content "$HOME\\.ssh\\id"', "C:/Users/P Q/.ssh/*"],
    ["cmd /c 'type %TEMP%\\x'", "C:/T/*"],
    ["sl D:\\data; gc x.txt", "D:/data/*"],
    ["cat ~/.ssh/id", "C:/Users/P Q/.ssh/*"],
    ["cat /d/data/x", "D:/data/*"],
    ["Get-Content \\\\?\\D:\\data\\x.txt", "D:/data/*"],
    ["Copy-Item x \\\\server\\share\\y", "//server/share/*"],
    ["Copy-Item x //server/share/", "//server/share/*"],
    ["Get-Content \\Users\\other\\x.txt", "C:/Users/other/*"],
    ["Get-Content /Users/other/x.txt", "C:/Users/other/*"],
    ["cmd /c 'type \"C:\\Users\\P Q\\.ssh\\id\"'", "C:/Users/P Q/.ssh/*"],
  ] as const)
    expect([command, await at(command)]).toEqual([command, [folder]]);
});

test("a path on another computer is not opened to look at it, because Windows would sign in there first", async () => {
  const looked: string[] = [];
  const at = { ...windows, look: async (path: string) => (looked.push(path), null) } as unknown as typeof laptop;
  expect(await on(at)("Get-Content \\\\server\\share\\x")).toEqual(["//server/share/*"]);
  expect(await on(at)("cmd /c 'type \\\\server\\share\\a b.txt'")).toEqual(["//server/share/*"]);
  expect(looked.filter((path) => path.startsWith("\\\\"))).toEqual([]);
});

test("a command in .opencode, or one that names it in a form the shipped rule does not match, gives a text that the rule matches", async () => {
  const at = async (command: string, workdir?: string) => (await reach(laptop)(command, workdir)).opencode;
  expect(await at("cd .opencode/plugins && touch a.js")).toEqual(["cd .opencode/plugins"]);
  expect(await at("cd .. && cd .opencode; touch a.js")).toEqual(["cd ../.opencode"]);
  expect(await at("touch a.js", ".opencode/plugins")).toEqual(["cd .opencode/plugins"]);
  expect(await at("cp a.js .OpenCode/plugins/")).toEqual([".opencode/plugins/"]);
  expect(await at('cp a.js .open"code"/plugins/')).toEqual([".opencode/plugins/"]);
  expect(await at("bash -c 'cd .OpenCode && touch a.js'")).toEqual(["cd .opencode"]);
  // The rule matches the first two itself, and these are other folders.
  for (const command of ["touch .opencode/plugins/a.js", "bash -c 'cd .opencode && touch a.js'", "ls .opencode-old my.opencode", "cd a && touch x"]) expect([command, await at(command)]).toEqual([command, []]);
  // From a session inside the folder, its paths do not name it (ARCHITECTURE.md 9.7).
  expect((await commandReach({ command: "cd plugins && ls" }, { ...laptop, directory: "/home/p/repo/.opencode" })).opencode).toEqual([]);
  expect((await reach(windows as unknown as typeof laptop)("cd .OpenCode\\plugins; ni a.js")).opencode).toEqual(["cd .opencode/plugins"]);
  expect((await reach(windows as unknown as typeof laptop)("ni .OpenCode\\a.js")).opencode).toEqual([]);
});

test("D-65: a command that starts a second agent is told by its words", async () => {
  const starts = async (at: unknown, command: string) => (await reach(at as typeof laptop)(command)).startsAgent;
  for (const command of [
    'irl run "x"',
    "cd sub && opencode run x",
    "opencode -m a/b run x",
    "opencode --print-logs --model=a/b run x",
    "FOO=1 irl run x",
    "nohup opencode run x &",
    "(irl run a & irl run b)",
    "/usr/local/bin/opencode run x",
    "bash -c 'cd a && irl run x'",
    'echo "$(irl run x)"',
    "bash <<E\nirl run x\nE",
  ])
    expect([command, await starts(laptop, command)]).toEqual([command, true]);
  for (const command of ["C:\\irl\\bin\\irl.exe run x", '& "C:\\P Q\\irl.cmd" run x', "OpenCode.exe run x"])
    expect([command, await starts(windows, command)]).toEqual([command, true]);
  for (const command of [
    'grep -rn "opencode run" docs',
    'git commit -m "describe opencode run"',
    "echo irl run",
    "bun run irl",
    "npm run opencode",
    "opencode --version",
    "irl --help",
    "cat run",
    "opencode; time run",
    "opencode mcp add run",
    "my-irl run x",
    "cat > a.sh <<E\nirl run x\nE",
  ])
    expect([command, await starts(laptop, command)]).toEqual([command, false]);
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

  await call({ command: "touch a.js", workdir: "../.opencode" });
  expect(host.asked()[1]).toMatchObject({ action: "shell", resources: ["cd ../.opencode"], save: ["cd ../.opencode"] });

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
  // OpenCode asks for `execute` when a script needs no other approval. The script's result can be a prompt.
  expect(await host.evaluate({ ...command, action: "execute", metadata: { unattended: true } })).toBe("ask");
  // The other permissions keep the answer of the rules.
  expect(await host.evaluate({ ...command, action: "read", metadata: { unattended: true } })).toBe("allow");
});

test("a web request that sends data asks, and one that only reads keeps the answer of the rules", async () => {
  const { host } = await client();
  const url = "https://example.test/x";
  const web = { action: "webfetch", resources: [url], effect: "allow" } as const;
  // The webfetch tool only reads, and names no method. `fetch` in a script names it in capitals.
  expect(await host.evaluate(web)).toBe("allow");
  expect(await host.evaluate({ ...web, metadata: { url, format: "markdown" } })).toBe("allow");
  for (const method of ["GET", "HEAD"]) expect([method, await host.evaluate({ ...web, metadata: { method, url } })]).toEqual([method, "allow"]);
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) expect([method, await host.evaluate({ ...web, metadata: { method, url } })]).toEqual([method, "ask"]);
  expect(await host.evaluate({ ...web, effect: "deny", metadata: { method: "POST", url } })).toBe("deny");
  expect(await host.evaluate({ ...web, action: "read", metadata: { method: "POST" } })).toBe("allow");
});

test("an automation with a prompt asks when it is made, because its commands run later with nobody present", async () => {
  const { host } = await client();
  const make = (action: unknown) => host.fireTool("execute.before", { tool: "automation.create", input: { name: "n", action }, codemode: true, sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1" });
  await make({ type: "shell", command: "ls" });
  await make(null);
  expect(host.asked()).toEqual([]);
  await make({ type: "prompt", prompt: "Run ./sync.sh" });
  expect(host.asked()).toEqual([
    { sessionID: "ses_1", agent: "build", action: "shell", resources: ["Later, with nobody present: Run ./sync.sh"], metadata: { unattended: true }, source: { type: "tool", messageID: "msg_1", id: "call_1" } },
  ]);
});

test("OpenCode's scratch folder needs no question, and every other folder keeps the answer of the rules", async () => {
  // In full: CI's temporary folder on Windows has a short name, and OpenCode and the plugin use the long one.
  const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-plugin-")));
  cleanups.push(() => rmSync(temp, { recursive: true, force: true }));
  mkdirSync(join(temp, "real/opencode/newplant"), { recursive: true });
  // On macOS the temporary folder is behind a link, and OpenCode tells the model the path behind it.
  symlinkSync(join(temp, "real"), join(temp, "link"), "junction");
  const names = ["TMPDIR", "TEMP", "TMP"];
  const before = names.map((name) => process.env[name]);
  cleanups.push(() => names.forEach((name, i) => (before[i] === undefined ? delete process.env[name] : (process.env[name] = before[i]))));
  for (const name of names) process.env[name] = join(temp, "link");
  const { host } = await client();
  const folder = (...parts: string[]) => join(temp, ...parts, "*").replaceAll("\\", "/");
  const ask = { action: "external_directory", effect: "ask" } as const;
  const scratch = folder("real/opencode/newplant");
  for (const resources of [[folder("real/opencode")], [scratch], [folder("link/opencode/newplant")], [scratch, folder("real/opencode")]])
    expect([resources, await host.evaluate({ ...ask, resources })]).toEqual([resources, "allow"]);
  const root = join(temp, "real/opencode").replaceAll("\\", "/");
  for (const pattern of [`${root}/../other/*`, `${root}/newplant/../../other/*`, `${root}/..`, `${root}/newplant/../*`])
    expect([pattern, await host.evaluate({ ...ask, resources: [pattern] })]).toEqual([pattern, "ask"]);
  // `*` is OpenCode's resource for a command that it cannot read.
  for (const resources of [["*"], [folder("real")], [folder("real/opencode-old")], [folder("other")], [scratch, folder("other")]])
    expect([resources, await host.evaluate({ ...ask, resources })]).toEqual([resources, "ask"]);
  expect(await host.evaluate({ ...ask, effect: "deny", resources: [scratch] })).toBe("deny");
  // The other rules still ask in that folder.
  for (const action of ["edit", "read", "shell"]) expect([action, await host.evaluate({ action, effect: "ask", resources: [scratch] })]).toEqual([action, "ask"]);
});
