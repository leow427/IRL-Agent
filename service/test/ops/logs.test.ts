import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logFilesToDelete, pruneLogs } from "../../src/ops/logs";
import { scheduleRetention } from "../../src/records/retention";
import { FakeClock } from "../support/fake-clock";
import { createTestContext } from "../support/harness";

let dir = "";
let cleanup = () => {};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "irl-logs-"));
});
afterEach(() => {
  cleanup();
  cleanup = () => {};
  rmSync(dir, { recursive: true, force: true });
});

function context(logs_dir: string | undefined, now: number) {
  const t = createTestContext({ logs_dir }, { clock: new FakeClock(now) });
  cleanup = t.cleanup;
  return { ...t, logged: () => t.logLines.map((l) => JSON.parse(l)).filter((l) => l.event.startsWith("logs.")) };
}

test("only WinSW and watchdog log files more than 14 days old are deleted", () => {
  const old = ["irl-agent_20261127.out.log", "irl-agent_20261127.err.log", "irl-agent.20261127.out.log", "watchdog.20261127.log"];
  expect(logFilesToDelete([...old, "irl-agent_20261128.out.log", "irl-agent_20261212.err.log"], "2026-12-12")).toEqual(old);
  const others = ["irl-agent.wrapper.log", "notes.txt", "irl-agent_2026112.out.log", "irl-agent_20261101.out.log.bak", "x-irl-agent_20261101.out.log"];
  expect(logFilesToDelete(others, "2026-12-12")).toEqual([]);
});

test("Review Focus 5: pruning uses the lab's date when it runs", () => {
  for (const day of ["20261127", "20261128"]) writeFileSync(join(dir, `irl-agent_${day}.out.log`), "");
  // Still 2026-12-12 in Chicago. The UTC day would delete the second file too.
  const t = context(dir, Date.UTC(2026, 11, 13, 4));
  pruneLogs(t.ctx);
  expect(readdirSync(dir)).toEqual(["irl-agent_20261128.out.log"]);
  expect(t.logged()).toEqual([expect.objectContaining({ level: "info", event: "logs.pruned", count: 1 })]);
});

test("no logs_dir means no pruning and no error", () => {
  const t = context(undefined, Date.UTC(2026, 11, 12, 18));
  pruneLogs(t.ctx);
  expect(t.logged()).toEqual([]);
});

test("a file that cannot be deleted does not keep the others, and the log names no path", () => {
  // unlink refuses a folder, as it refuses a file that another program holds open on Windows.
  mkdirSync(join(dir, "irl-agent_20261101.out.log"));
  writeFileSync(join(dir, "irl-agent_20261102.out.log"), "");
  const t = context(dir, Date.UTC(2026, 11, 12, 18));
  pruneLogs(t.ctx);
  expect(readdirSync(dir)).toEqual(["irl-agent_20261101.out.log"]);
  expect(t.logged().map((l) => l.event)).toEqual(["logs.pruned", "logs.prune_failed"]);
  expect(JSON.stringify(t.logged())).not.toContain(dir);
});

test("the daily retention run prunes logs, and a missing folder does not stop the next run", () => {
  const missing = join(dir, "logs");
  const t = context(missing, Date.UTC(2026, 11, 12, 18));
  const cancel = scheduleRetention(t.ctx);
  expect(t.logged()).toEqual([expect.objectContaining({ level: "error", event: "logs.prune_failed" })]);
  mkdirSync(missing);
  writeFileSync(join(missing, "irl-agent_20261101.out.log"), "");
  t.clock.advance(86_400_000);
  expect(readdirSync(missing)).toEqual([]);
  cancel();
});
