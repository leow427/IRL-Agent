import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { append, pathLine, planLine, remove } from "../src/shell-path";

const posix = test.skipIf(process.platform === "win32");
const dirs: string[] = [];
const tempDir = () => dirs[dirs.push(mkdtempSync(join(tmpdir(), "irl-shell-"))) - 1]!;
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

posix("PA-446: the start-up file and the line for a shell and a folder", () => {
  const HOME = tempDir();
  for (const name of [".bash_login", ".profile"]) writeFileSync(join(HOME, name), "");
  const bin = `${HOME}/.irl-agent/bin`;
  expect(pathLine(bin, { HOME, SHELL: "/bin/bash" }, "darwin")?.file).toBe(join(HOME, ".bash_login"));
  expect(pathLine(bin, { HOME, SHELL: "/bin/fish", XDG_CONFIG_HOME: "/x" }, "linux")?.file).toBe("/x/fish/config.fish");
  expect(pathLine("/it's\\a/bin", { HOME, SHELL: "/bin/fish" }, "linux")?.line).toBe("set -gx PATH '/it\\'s\\\\a/bin' $PATH");
  for (const bad of ["/a\nb/bin", "/a\rb/bin", "/a:b/bin"]) for (const shell of ["zsh", "bash", "fish"]) expect(pathLine(bad, { HOME, SHELL: `/bin/${shell}` }, "darwin")).toBeNull();
});

posix("PA-446: the line is found as a whole line wherever it is, and nothing else goes", () => {
  const LINE = 'export PATH="$HOME/.irl-agent/bin:$PATH"';
  // The file before the installer, the file at the removal, and the file after it. Null: the line is not found.
  const cases: Array<[string, string, string | null]> = [
    ["a\n", `a\n${LINE}`, "a\n"],
    ["a", `a\n${LINE}`, "a"],
    ["a\n", `a\n${LINE}\n# ${LINE}\n`, `a\n# ${LINE}\n`],
    ["a", `a\n${LINE}\n# ${LINE}\n`, `a\n# ${LINE}\n`],
    ["a", `${LINE}\na\n`, "a\n"],
    ["a\nb\n", `a\r\n${LINE}\r\nb\r\n`, "a\r\nb\r\n"],
    ["a", `a\r\n${LINE}\r\n`, "a"],
    ["ü", `ü\n${LINE}\né`, "ü\né"],
    ["a\n", `a\necho x; ${LINE}\n${LINE} # mine\n`, null],
    ["a\n", "a\n", null],
  ];
  for (const [before, now, after] of cases) {
    const file = join(tempDir(), "rc");
    writeFileSync(file, before);
    const plan = planLine(file, LINE);
    append(plan);
    writeFileSync(file, now);
    expect(remove(plan), now).toBe(after !== null);
    expect(readFileSync(file, "utf8")).toBe(after ?? now);
  }
});
