import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limited, spawnRun, TIMED_OUT } from "../src/run";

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

test("spawnRun sends tens of megabytes through stdin unchanged", async () => {
  const bytes = new Uint8Array(40 * 2 ** 20).map((_, i) => i * 31 + (i >> 16));
  const hash = evaluate("const h = new Bun.CryptoHasher('sha256'); for await (const c of Bun.stdin.stream()) h.update(c); process.stdout.write(h.digest('hex'))");
  expect(await spawnRun(process.execPath, hash, { stdin: bytes })).toEqual({ status: 0, stdout: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"), stderr: "" });
});

test("spawnRun's signal ends the program", async () => {
  const stop = new AbortController();
  const r = spawnRun(process.execPath, evaluate("setInterval(() => {}, 1000)"), { signal: stop.signal });
  stop.abort();
  await r;
  // One aborted before the start runs nothing.
  expect((await spawnRun(process.execPath, evaluate("process.stdout.write('ran')"), { signal: stop.signal })).stdout).toBe("");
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

test.skipIf(process.platform === "win32")("a command that ignores the request to stop ends too", async () => {
  const began = performance.now();
  const ended = spawnRun("/bin/sh", ["-c", "trap '' TERM; echo ready; while :; do sleep 0.05; done"], { signal: AbortSignal.timeout(300) });
  expect(await Promise.race([ended.then(() => "ended"), Bun.sleep(3000).then(() => "still runs")])).toBe("ended");
  expect(performance.now() - began).toBeLessThan(3000);
});

test("limited ends a command that does not finish, also when `run` itself never returns", async () => {
  expect(await limited(spawnRun, 50)(process.execPath, evaluate("setInterval(() => {}, 1000)"))).toMatchObject({ status: TIMED_OUT });
  expect(await limited(() => new Promise(() => {}), 50)("x", [])).toEqual({ status: TIMED_OUT, stdout: "", stderr: "It did not end within 0.05 seconds." });
  expect(await limited(async () => ({ status: 0, stdout: "ok", stderr: "" }))("x", [])).toEqual({ status: 0, stdout: "ok", stderr: "" });
});
