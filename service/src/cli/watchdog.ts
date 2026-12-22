import { uptime } from "node:os";
import { parseArgs } from "node:util";
import { spawnRun } from "@irl/shared";
import { WATCHDOG_HEADER } from "../ops/health-detail";
import { answers, readHealth, runWatchdog } from "../ops/watchdog";

let config: string | undefined;
try {
  config = parseArgs({ options: { config: { type: "string" } } }).values.config;
} catch {
  // The usage line below says it.
}
if (!config) {
  console.error("usage: irl-watchdog --config <path>");
  process.exit(2);
}
process.exit(
  await runWatchdog(config, {
    run: spawnRun,
    now: Date.now,
    uptimeMs: () => uptime() * 1000,
    sleep: Bun.sleep,
    readHealth: (port) => readHealth(port, undefined, { [WATCHDOG_HEADER]: "1" }),
    answers,
    error: console.error,
  }),
);
