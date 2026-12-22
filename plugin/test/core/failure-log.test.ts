import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { createFailureLog, FAILURE_LOG_LIMIT, FAILURE_REPEAT_MS } from "../../src/core/failure-log";

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const linesOf = (dir: string) => readFileSync(join(dir, "failures.log"), "utf8").trimEnd().split("\n");

test("a failure is one line with the time, the operation and the code, and a repeat is written again only after a while", async () => {
  const dir = join(tempDir(), "data");
  const clock = new FakeClock();
  const log = createFailureLog(dir, clock);
  const time = () => new Date(clock.now()).toISOString();
  const first = `${time()} GET /api/client/status ECONNREFUSED`;
  for (let i = 0; i < 3; i++) log.record("GET /api/client/status", "ECONNREFUSED");
  log.record("GET /api/client/status", "timeout");
  await log.settled();
  expect(linesOf(dir)).toEqual([first, `${time()} GET /api/client/status timeout`]);
  clock.advance(FAILURE_REPEAT_MS);
  log.record("GET /api/client/status", "ECONNREFUSED");
  await log.settled();
  expect(linesOf(dir).length).toBe(3);
  if (process.platform !== "win32") expect(statSync(join(dir, "failures.log")).mode & 0o777).toBe(0o600);
});

test("the file keeps its newest lines and stays below its limit", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "failures.log"), `${"old line\n".repeat(FAILURE_LOG_LIMIT / 9)}last old line\n`);
  const log = createFailureLog(dir, new FakeClock());
  log.record("GET /v1/models", "ECONNRESET");
  await log.settled();
  const lines = linesOf(dir);
  expect(statSync(join(dir, "failures.log")).size).toBeLessThan(FAILURE_LOG_LIMIT);
  expect(lines[0]).toBe("old line");
  expect(lines.at(-2)).toBe("last old line");
  expect(lines.at(-1)).toEndWith("GET /v1/models ECONNRESET");
});

test("several instances write at once, and every line is whole", async () => {
  const dir = tempDir();
  const logs = Array.from({ length: 8 }, () => createFailureLog(dir, new FakeClock()));
  for (const [i, log] of logs.entries()) for (let n = 0; n < 20; n++) log.record(`GET /${i}`, `code_${n}`);
  await Promise.all(logs.map((l) => l.settled()));
  const lines = linesOf(dir);
  expect(lines.length).toBe(160);
  expect(lines.every((l) => /^\S+Z GET \/\d code_\d+$/.test(l))).toBe(true);
});

test("a failure to write is dropped", async () => {
  const dir = join(tempDir(), "file");
  writeFileSync(dir, "not a folder");
  const log = createFailureLog(dir, new FakeClock());
  log.record("GET /v1/models", "timeout");
  await log.settled();
  expect(existsSync(join(dir, "failures.log"))).toBe(false);
});
