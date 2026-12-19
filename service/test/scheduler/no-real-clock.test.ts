import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "../../src");
const REAL_CLOCK = /Date\.now\(|new Date\(\)|performance\.now\(|(^|[^.\w])setTimeout\(|setInterval\(/m;

test("scheduler, stream, telemetry and statistics code read time only through the injected clock", () => {
  const dir = join(SRC, "scheduler");
  const telemetry = join(SRC, "telemetry");
  const stats = join(SRC, "stats");
  // events.ts arrives with the event stream (Task 9); it is checked once it exists.
  const files = [...[dir, telemetry, stats].flatMap((d) => readdirSync(d).map((f) => join(d, f))), join(SRC, "http/routes/events.ts")].filter(existsSync);
  expect(files).toContain(join(dir, "scheduler.ts"));
  expect(files).toContain(join(telemetry, "index.ts"));
  expect(files).toContain(join(stats, "usage.ts"));
  const offenders = files.filter((f) => REAL_CLOCK.test(readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});
