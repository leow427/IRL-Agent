import { expect, test } from "bun:test";
import { entersGuardedFolder } from "../../src/core/session-move";

const links: Record<string, string> = {
  "/work/repo/lnk": "/work/repo/.opencode",
  "/own/lnk": "/work/repo/.opencode",
  "/own\\lnk": "/work/repo/.opencode",
  "/work/repo/src": "/work/repo/src",
};
const enters = (directory: unknown, from: string | undefined = "/work/repo") =>
  entersGuardedFolder({ directory }, { from, home: "/own", realpath: async (p) => links[p] ?? Promise.reject(new Error("ENOENT")) });

test.skipIf(process.platform === "win32")("a move to an .opencode or .git folder or inside one is found, in every form of the path", async () => {
  for (const directory of [".opencode", " .opencode ", "./.opencode/", ".opencode/plugins", "src/../.opencode", ".OpenCode", "/work/repo/.opencode/plugins/x", "~/.opencode", "lnk", " lnk ", "~/lnk", ".git", ".git/hooks", "src/../.GIT/hooks"])
    expect(await enters(directory)).toBe(true);
  // Relative to the session's folder, which may itself be inside one.
  expect(await enters("../.opencode", "/work/repo/sub")).toBe(true);
  expect(await enters("plugins", "/work/repo/.opencode")).toBe(true);
});

test.skipIf(process.platform === "win32")("other moves are not", async () => {
  for (const directory of ["src", "..", "/elsewhere/worktree", "~/code", "missing", ".opencode/../src", "x.opencode", ".opencode-old", "~\\lnk", ".github", "x.git"])
    expect(await enters(directory)).toBe(false);
  expect(await enters("..", "/work/repo/.opencode")).toBe(false);
});

test("without the session's folder or a readable path, only a path that names one of them is found", async () => {
  const unknown = (input: unknown) => entersGuardedFolder(input, { from: undefined, home: "/own", realpath: async (p) => p });
  expect(await unknown({ directory: ".opencode/plugins" })).toBe(true);
  expect(await unknown({ directory: "a\\.OPENCODE" })).toBe(true);
  expect(await unknown({ directory: "plugins" })).toBe(false);
  expect(await unknown('{"directory":".opencode"}')).toBe(true);
  expect(await unknown({ directory: ["src"] })).toBe(false);
  expect(await unknown(undefined)).toBe(false);
});
