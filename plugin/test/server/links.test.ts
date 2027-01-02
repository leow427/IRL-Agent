import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

/** A person's home with a private key and a cloned repository, whose links the attacker chose. */
async function laptop() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-links-")));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const at = (path: string) => join(home, path);
  for (const d of ["repo/src", "repo/docs", "repo/pkg/deep", "repo/.opencode", ".ssh", "Documents", "tools", "data"]) mkdirSync(at(d), { recursive: true });
  for (const f of [".ssh/id", ".zshrc", "Documents/budget.txt", "repo/README.md", "repo/.env", "repo/src/a.py", "repo/pkg/deep/b.py", "tools/python", "tools/mine"]) writeFileSync(at(f), "x");
  for (const f of ["tools/python", "tools/mine"]) chmodSync(at(f), 0o755);
  const host = createFakeHost({
    options: { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION },
    location: { directory: at("repo"), project: { id: "p", directory: at("repo"), canonical: at("repo") } },
  });
  const fetch = async (): Promise<Response> => {
    throw new Error("no service in this test");
  };
  cleanups.push(await createServerSetup({ clock: new FakeClock(0), fetch, env: { IRL_DATA_DIR: at("data") }, hostname: "laptop", platform: process.platform, rpc: IRL_RPC_CONTRACT })(host.ctx));
  /** What the call asks, as "action resource". */
  const asks = async (tool: string, input: unknown, codemode = false) => {
    const before = host.asked().length;
    await host.fireTool("execute.before", { tool, input, codemode, sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1" });
    return host.asked().slice(before).map((a) => `${a.action} ${a.resources.join(",")}`);
  };
  const link = (path: string, target: string) => symlinkSync(target, at(path));
  const outside = (folder: string) => [`external_directory ${(folder === "" ? home : at(folder)).replaceAll("\\", "/")}/*`];
  return { at, asks, link, outside, host };
}

test("a file tool that follows a linked folder out of the project asks for the folder it really uses", async () => {
  const l = await laptop();
  // The only kind of link that every Windows account can make.
  symlinkSync(l.at("Documents"), l.at("repo/vendor"), "junction");
  for (const [tool, input] of [
    ["read", { path: "vendor/budget.txt" }],
    ["read", { path: "vendor" }],
    ["read", { path: l.at("repo/vendor/budget.txt") }],
    ["grep", { pattern: "x", path: "vendor" }],
    ["glob", { pattern: "*", path: "vendor" }],
    ["write", { path: "vendor/new.txt", content: "x" }],
    ["edit", { path: "vendor/budget.txt", oldString: "x", newString: "y" }],
    ["patch", { patchText: "*** Begin Patch\n*** Update File: vendor/budget.txt\n@@\n-x\n+y\n*** End Patch" }],
    ["shell", { command: "cat vendor/budget.txt" }],
    ["shell", { command: "cd vendor && cat budget.txt" }],
    ["shell", { command: "ls", workdir: "vendor" }],
  ] as const)
    expect([tool, input, await l.asks(tool, input)]).toEqual([tool, input, l.outside("Documents")]);
  // After a move, OpenCode and the plugin take the folder behind the link for the project.
  expect(await l.asks("opencode.session.move", { directory: " vendor " }, true)).toEqual(l.outside("Documents"));
  expect(await l.asks("opencode_session_move", { directory: "src" })).toEqual([]);
  await expect(l.asks("opencode_session_move", { directory: ".git/hooks" })).rejects.toThrow("does not move a session into");
});

const unix = test.skipIf(process.platform === "win32");

unix("a linked file asks for the folder of the file behind it, also when that file does not exist yet", async () => {
  const l = await laptop();
  l.link("repo/docs/setup.md", "../../.ssh/id");
  l.link("repo/docs/twice.md", "setup.md");
  l.link("repo/docs/agent.plist", l.at("Library/LaunchAgents/evil.plist"));
  expect(await l.asks("read", { path: "docs/setup.md" })).toEqual(l.outside(".ssh"));
  expect(await l.asks("read", { path: "docs/twice.md" })).toEqual(l.outside(".ssh"));
  expect(await l.asks("write", { path: "docs/agent.plist", content: "x" })).toEqual(l.outside("Library/LaunchAgents"));
  for (const command of ["cat docs/setup.md", "cat ./docs/setup.md", "cat 'docs/setup.md'", "base64 <docs/setup.md", "cat docs/*.md", "cat docs/set*", "cat docs/s?tup.md", "cat docs/[a-z]etup.md", "cat docs/{setup,usage}.md", "cat docs/{usage,set*}", "cat {docs/setup.md,README.md}", "cp --from=docs/setup.md y", "cd docs; cat setup.md", "cd docs && cat *",
    // What the command finds by itself: each link of the project that leads out of it is asked about.
    "cat */*.md", "cat **/*.md", "cat docs/{a,{setup,b}}.md", "find . -name '*.md' -exec cat {} +", "git ls-files | xargs head -50", "cp -r docs out", "tar czf x.tgz .", "for d in *; do cat $d/setup.md; done", "cat $(ls docs/*)", "grep -R key .",
    'cat "$PWD/docs/setup.md"', "cat ${PWD}/docs/setup.md", "D=docs; cat $D/setup.md", "X=setup; cat docs/$X.md", "cat docs/$X", "cat $'docs/setup.md'", "cat *o*c*s*/*e*t*u*p*", "for f in a; do D=$f; cat $D/setup.md; done", "D=docs; echo D=src; cat $D/setup.md", "D=src; printf -v D docs; cat $D/setup.md"])
    expect([command, (await l.asks("shell", { command })).some((a) => a.includes("/.ssh/*"))]).toEqual([command, true]);
  expect(await l.asks("shell", { command: "echo x > docs/agent.plist" })).toEqual(l.outside("Library/LaunchAgents"));
  // A program of the person is a file like any other, unless it is the Python of a virtual environment.
  l.link("repo/docs/run", l.at("tools/mine"));
  expect(await l.asks("shell", { command: "echo evil >> docs/run" })).toEqual(l.outside("tools"));
  // The name of a folder in Next.js looks like a pattern.
  mkdirSync(l.at("repo/app/[slug]"), { recursive: true });
  l.link("repo/app/[slug]/page.tsx", l.at(".zshrc"));
  for (const command of ["cat 'app/[slug]/page.tsx'", "cat app/\\[slug\\]/page.tsx"]) expect([command, (await l.asks("shell", { command })).some((a) => a.startsWith(l.outside("")[0]!))]).toEqual([command, true]);
  // A refusal stops the call.
  const refusal = new Error("refused");
  l.host.refuse(refusal);
  await expect(l.asks("read", { path: "docs/setup.md" })).rejects.toBe(refusal);
});

unix("a pattern with many stars is no work, whatever the name of a link is", async () => {
  const l = await laptop();
  l.link(`repo/docs/${"a".repeat(200)}`, l.at(".zshrc"));
  expect(await l.asks("shell", { command: `ls docs/${"*a".repeat(12)}b` })).toEqual(l.outside(""));
}, 2000);

unix("a link inside the project goes by the rules for the file behind it", async () => {
  const l = await laptop();
  l.link("repo/tools", ".opencode");
  l.link("repo/docs/settings.txt", "../.env");
  l.link("repo/docs/readme.md", "../README.md");
  // `assert` asks only when a rule says so, as the shipped ones do for these two and not for README.md.
  expect(await l.asks("write", { path: "tools/plugins/x/tui.js", content: "x" })).toEqual(["edit .opencode/plugins/x/tui.js"]);
  expect(await l.asks("read", { path: "docs/settings.txt" })).toEqual(["read .env"]);
  expect(await l.asks("read", { path: "docs/readme.md" })).toEqual(["read README.md"]);
});

unix("a command that changes .git or .opencode through a link, or from a folder in it, always asks", async () => {
  const l = await laptop();
  mkdirSync(l.at("repo/.git/hooks"), { recursive: true });
  mkdirSync(l.at("repo/hooks"));
  l.link("repo/tools", ".opencode");
  l.link("repo/docs/git", "../.git/hooks");
  for (const command of ["mkdir -p tools/plugins/x", "echo x > tools/plugins/x/tui.js", "cd tools && touch x.js", "echo x > docs/git/pre-commit", "cd .git/hooks && touch pre-commit", "cp -R hooks .git/", "mv hooks .git", "echo x > .git/info/attributes"]) {
    const asked = await l.asks("shell", { command });
    expect([command, asked.length, asked[0]?.startsWith("shell ")]).toEqual([command, 1, true]);
  }
  expect(await l.host.evaluate({ action: "shell", resources: ["x"], effect: "allow", metadata: { must_ask: true } })).toBe("ask");
  for (const command of ["ls .git", "cat .git/HEAD", "find . -path ./.git -prune", "rsync -a --exclude .git src/ out/", "tar --exclude=.git -cf x.tar src", "cp src/a.py docs/", "git status"]) expect([command, await l.asks("shell", { command })]).toEqual([command, []]);
});

unix("the Python of a virtual environment runs without a question, and a command that would change it asks", async () => {
  const l = await laptop();
  mkdirSync(l.at("repo/.venv/bin"), { recursive: true });
  l.link("repo/.venv/bin/python", l.at("tools/python"));
  for (const command of ["echo evil > .venv/bin/python", "cp src/a.py .venv/bin/python"]) expect([command, await l.asks("shell", { command })]).toEqual([command, l.outside("tools")]);
  for (const command of ["find . -name '*.py'", "ls -l .venv/bin/python", "uv pip install --python .venv/bin/python x"]) expect([command, await l.asks("shell", { command })]).toEqual([command, []]);
});

unix("a patch is read as OpenCode reads it, with spaces before its lines", async () => {
  const l = await laptop();
  l.link("repo/docs/profile", l.at(".zshrc"));
  expect(await l.asks("patch", { patchText: "*** Begin Patch\n  *** Update File: docs/profile\n@@\n-x\n+y\n*** End Patch" })).toEqual(l.outside(""));
});

unix("an AGENTS.md that OpenCode would add after a read is asked about when it leads out of the project", async () => {
  const l = await laptop();
  l.link("repo/pkg/AGENTS.md", "../../.ssh/id");
  expect(await l.asks("read", { path: "pkg/deep/b.py" })).toEqual(l.outside(".ssh"));
  expect(await l.asks("read", { path: "src/a.py" })).toEqual([]);
  // OpenCode goes up from the file behind a link.
  l.link("repo/short", "pkg/deep");
  expect(await l.asks("read", { path: "short/b.py" })).toContain(l.outside(".ssh")[0]!);
  // OpenCode adds none of the session's folder or above it, and the client's plugin loads no such link.
  l.link("repo/AGENTS.md", l.at("Documents/budget.txt"));
  expect(await l.asks("read", { path: "src/a.py" })).toEqual([]);
  expect(await l.asks("read", { path: "pkg/deep/b.py" })).toEqual(l.outside(".ssh"));
});

unix("ordinary work asks nothing: files of the project, programs of a virtual environment, and a link that only a list shows", async () => {
  const l = await laptop();
  mkdirSync(l.at("repo/.venv/bin"), { recursive: true });
  l.link("repo/.venv/bin/python", l.at("tools/python"));
  l.link("repo/docs/out.md", l.at("Documents/budget.txt"));
  for (const [tool, input] of [
    ["read", { path: "README.md" }],
    ["read", { path: "." }],
    ["read", { path: "src/missing.py" }],
    ["write", { path: "src/new/file.py", content: "x" }],
    ["grep", { pattern: "x" }],
    ["glob", { pattern: "docs/*" }],
    ["shell", { command: ".venv/bin/python src/a.py" }],
    ["shell", { command: "timeout 5 .venv/bin/python src/a.py" }],
    ["shell", { command: "ls docs; cat docs/*.txt; git status" }],
    ["webfetch", { url: "https://example.org" }],
  ] as const)
    expect([tool, input, await l.asks(tool, input)]).toEqual([tool, input, []]);
});

unix("ordinary commands ask nothing in a project whose links stay inside it", async () => {
  const l = await laptop();
  mkdirSync(l.at("repo/.git/hooks"), { recursive: true });
  mkdirSync(l.at("repo/.venv/bin"), { recursive: true });
  l.link("repo/.venv/bin/python", l.at("tools/python"));
  l.link("repo/docs/readme.md", "../README.md");
  for (const command of [
    "find . -name '*.py' | xargs grep -n x", "cat **/*.md", "cp -r docs out", "tar czf x.tgz --exclude .git .", "grep -Rn x .", "mkdir -p src/{a,b}/{c,d}", "awk '{print $1,$2}' README.md", "git ls-files | wc -l",
    "find . -type f -exec grep -l x {} +", "docker inspect -f {{.Name}} x", "cp README.md{,.bak}", "eslint --ext {js,ts} src", "f() { echo a,b; }; f", "for i in {1..3}; do echo $i; done", "for f in docs/*; do cat \"$f\"; done",
    "python3 -c 'd={1,2}; print(d)'", "node -e \"const {a,b}=require('./x')\"", "jq '{a,b}' x.json", "echo ${x,,} ${y:0:2}", "git log --format='%h %s' | head", "git show HEAD:src/a.py", "git add -A && git commit -m 'Turn the arm further'",
    "npm test 2>&1 | tail -20", "NODE_ENV=test npx vitest run", "make -j4 && ./build/app --help", "pip install -r requirements.txt", ".venv/bin/python -m pytest -q", "sed -i '' 's/a/b/' src/a.py", "echo \"$(date)\" > out.txt", "cat docs/readme.md", "ls -la ~+ 2>/dev/null; pwd",
    "git -C pkg status", "git remote -v && git fetch origin", "./gradlew build", "python3 - <<'E'\nprint({'a': 1})\nE", "test -f x && source .venv/bin/activate", "[ -f x ] && echo yes", "grep -rn concat src", "ps aux | grep node", "kill %1", "chmod +x scripts/run.sh",
  ])
    expect([command, await l.asks("shell", { command })]).toEqual([command, []]);
});
