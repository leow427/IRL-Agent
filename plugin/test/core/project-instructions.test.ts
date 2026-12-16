import { afterEach, beforeEach, expect, test } from "bun:test";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { projectInstructions } from "../../src/core/project-instructions";

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-agents-")));
  for (const d of ["home/work/repo/src/deep", "home/config", "outside/repo/src"]) mkdirSync(join(root, d), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (path: string) => join(root, path);
const write = (path: string, content: string | Uint8Array) => writeFileSync(at(path), content);
const from = (path: string, content: string) => `Instructions from: ${at(path)}\n${content}`;
const load = (directory: string, project: string, config?: string) =>
  projectInstructions({ directory: at(directory), project: at(project), home: at("home"), config: config && at(config) });

test("every folder from the session's up to the home folder counts, nearest first", async () => {
  write("AGENTS.md", "above home");
  write("home/AGENTS.md", "home");
  write("home/work/AGENTS.md", "work");
  write("home/work/repo/AGENTS.md", "repo\n");
  write("home/work/repo/src/AGENTS.md", "src");
  write("home/work/repo/src/deep/AGENTS.md", "below the session");
  expect(await load("home/work/repo/src", "home/work/repo")).toEqual([
    from("home/work/repo/src/AGENTS.md", "src"),
    from("home/work/repo/AGENTS.md", "repo\n"),
    from("home/work/AGENTS.md", "work"),
    from("home/AGENTS.md", "home"),
  ]);
});

test("outside the home folder the walk stops at the project root", async () => {
  write("outside/AGENTS.md", "above the project");
  write("outside/repo/AGENTS.md", "repo");
  expect(await load("outside/repo/src", "outside/repo")).toEqual([from("outside/repo/AGENTS.md", "repo")]);
  // OpenCode reads none when the session's folder is not in the project.
  expect(await load("outside/repo", "outside/repo/src")).toEqual([]);
});

test("a folder whose name only starts like the home folder's is outside it", async () => {
  mkdirSync(at("home2/repo"), { recursive: true });
  write("home2/AGENTS.md", "above the project");
  write("home2/repo/AGENTS.md", "repo");
  expect(await load("home2/repo", "home2/repo")).toEqual([from("home2/repo/AGENTS.md", "repo")]);
});

test("a file OpenCode would not accept gives no text, and no other file name counts", async () => {
  const repo = "home/work/repo";
  expect(await load(repo, repo)).toEqual([]);
  expect(await load("home/gone", "home/gone")).toEqual([]);
  write(`${repo}/CLAUDE.md`, "Claude Code's");
  mkdirSync(at(`${repo}/AGENTS.md`));
  expect(await load(repo, repo)).toEqual([]);
  rmSync(at(`${repo}/AGENTS.md`), { recursive: true });
  write(`${repo}/AGENTS.md`, "a".repeat(512 * 1024 + 1));
  expect(await load(repo, repo)).toEqual([]);
  write(`${repo}/AGENTS.md`, "a".repeat(512 * 1024));
  expect((await load(repo, repo))[0]).toHaveLength(from(`${repo}/AGENTS.md`, "").length + 512 * 1024);
});

test("bytes that are not UTF-8 are replaced, and a byte order mark is dropped, as in OpenCode", async () => {
  write("home/work/repo/AGENTS.md", new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xff, 0x62]));
  expect(await load("home/work/repo", "home/work/repo")).toEqual([from("home/work/repo/AGENTS.md", "a�b")]);
});

test("the person's own AGENTS.md in the client's configuration folder is left to OpenCode", async () => {
  write("home/config/AGENTS.md", "own");
  write("home/AGENTS.md", "home");
  expect(await load("home/config", "home/config", "home/config")).toEqual([from("home/AGENTS.md", "home")]);
});

test("a home folder reached through a link still ends the walk", async () => {
  write("AGENTS.md", "above home");
  write("home/AGENTS.md", "home");
  symlinkSync(at("home"), at("homelink"), "junction");
  const files = await projectInstructions({ directory: at("home/work/repo"), project: at("home/work/repo"), home: at("homelink"), config: undefined });
  expect(files).toEqual([from("home/AGENTS.md", "home")]);
});

/** Fails a call that never ends well before Bun's own limit. */
const soon = <T>(result: Promise<T>) => Promise.race([result, Bun.sleep(1000).then(() => "it hung" as const)]);

test("the walk ends at the filesystem root", async () => {
  const top = parse(root).root;
  expect(await soon(projectInstructions({ directory: top, project: top, home: at("home"), config: undefined }))).toBeArray();
});

test.skipIf(process.platform === "win32")("a named pipe is not read", async () => {
  const pipe = at("home/work/repo/AGENTS.md");
  expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
  try {
    expect(await soon(load("home/work/repo", "home/work/repo"))).toEqual([]);
  } finally {
    // Ends a read that waits for a writer.
    closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
  }
});

// A junction needs no special right on Windows, and other systems ignore the type.
test("a linked folder is read at its real path", async () => {
  write("home/work/repo/AGENTS.md", "repo");
  symlinkSync(at("home/work/repo"), at("outside/lnk"), "junction");
  expect(await load("outside/lnk", "outside/lnk")).toEqual([from("home/work/repo/AGENTS.md", "repo")]);
});

test("a folder link inside the project that leads out of it loads nothing of the project", async () => {
  write("home/work/repo/AGENTS.md", "repo");
  write("outside/AGENTS.md", "outside");
  symlinkSync(at("outside"), at("home/work/repo/lnk"), "junction");
  expect(await load("home/work/repo/lnk", "home/work/repo")).toEqual([]);
});

// A link to a file needs a special right on Windows.
test.skipIf(process.platform === "win32")("inside the project only a link that stays in the project is followed", async () => {
  const repo = "home/work/repo";
  write("home/secret", "secret");
  write("home/work/repo2", "secret");
  write(`${repo}/docs.md`, "docs");
  // The folder below the root reaches its own file, and the root's file leads out, also through a second link.
  symlinkSync("../docs.md", at(`${repo}/src/AGENTS.md`));
  symlinkSync("../../secret", at(`${repo}/hop`));
  symlinkSync("hop", at(`${repo}/AGENTS.md`));
  expect(await load(`${repo}/src`, repo)).toEqual([from(`${repo}/src/AGENTS.md`, "docs")]);
  // A name that only starts like the project's is outside it.
  rmSync(at(`${repo}/AGENTS.md`));
  symlinkSync("../repo2", at(`${repo}/AGENTS.md`));
  expect(await load(repo, repo)).toEqual([]);
});

test.skipIf(process.platform === "win32")("above the project a link may lead anywhere, and one file reached twice loads once", async () => {
  write("outside/shared.md", "shared");
  // The project's own link to the same file is refused and does not hide the person's.
  symlinkSync(at("outside/shared.md"), at("home/work/repo/AGENTS.md"));
  symlinkSync(at("outside/shared.md"), at("home/work/AGENTS.md"));
  symlinkSync(at("outside/shared.md"), at("home/AGENTS.md"));
  expect(await load("home/work/repo", "home/work/repo")).toEqual([from("home/work/AGENTS.md", "shared")]);
  // The home folder as the project root follows the project's rule.
  expect(await load("home", "home")).toEqual([]);
  rmSync(at("home/AGENTS.md"));
  symlinkSync(at("outside/missing.md"), at("home/AGENTS.md"));
  // The person's own file can be a link to a file on the way up.
  symlinkSync(at("outside/shared.md"), at("home/config/AGENTS.md"));
  expect(await load("home/work/repo", "home/work/repo", "home/config")).toEqual([]);
});
