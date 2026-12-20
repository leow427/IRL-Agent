import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnRun } from "../src/run";

const evaluate = (code: string, ...args: string[]) => ["-e", code, ...args];

test("spawnRun passes arguments without a shell and returns the exit status", async () => {
  const argument = `two words "double" 'single' $HOME %PATH% & ; *`;
  const r = await spawnRun(
    process.execPath,
    evaluate("process.stdout.write(process.argv.at(-1)); process.stderr.write('problem'); process.exit(3)", argument),
  );
  expect(r).toEqual({ status: 3, stdout: argument, stderr: "problem" });
});

test("spawnRun feeds stdin and reports 127 for a program that does not exist", async () => {
  const hex = evaluate("process.stdout.write(Buffer.from(await Bun.stdin.arrayBuffer()).toString('hex'))");
  // Bytes that a text re-encoding would change.
  expect(await spawnRun(process.execPath, hex, { stdin: new Uint8Array([0xef, 0xbb, 0xbf, 0x0d, 0x0a, 0x00, 0xff]) })).toEqual({ status: 0, stdout: "efbbbf0d0a00ff", stderr: "" });
  expect((await spawnRun(process.execPath, hex)).stdout).toBe("");
  expect((await spawnRun("irl-no-such-program", [])).status).toBe(127);
});

test("spawnRun's env adds to the process's environment", async () => {
  const r = await spawnRun(process.execPath, evaluate("process.stdout.write(JSON.stringify([process.env.IRL_PATH, process.env.PATH]))"), { env: { IRL_PATH: "x" } });
  expect(JSON.parse(r.stdout)).toEqual(["x", process.env.PATH!]);
});

test("spawnRun never runs a program from the working directory by its bare name", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "irl-run-")));
  const back = process.cwd();
  const name = "irl-planted";
  writeFileSync(join(dir, name), "#!/bin/sh\necho planted\n", { mode: 0o755 });
  writeFileSync(join(dir, `${name}.cmd`), "@echo planted\r\n");
  try {
    process.chdir(dir);
    expect((await spawnRun(name, [])).status).toBe(127);
    // The same program runs once its folder is on the PATH the caller gives.
    expect((await spawnRun(name, [], { env: { PATH: dir } })).stdout.trim()).toBe("planted");
  } finally {
    process.chdir(back);
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "win32")("on Windows only the low byte of an exit status arrives", async () => {
  expect((await spawnRun("cmd.exe", ["/d", "/c", "exit 1060"])).status).toBe(36);
});
