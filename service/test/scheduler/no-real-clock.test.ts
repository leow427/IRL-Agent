import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "../../src");
const REAL_CLOCK = /Date\.now\(|new Date\(\)|performance\.now\(|(^|[^.\w])setTimeout\(|setInterval\(/m;

test("scheduler and stream code read time only through the injected clock", () => {
  const dir = join(SRC, "scheduler");
  // events.ts arrives with the event stream (Task 9); it is checked once it exists.
  const files = [...readdirSync(dir).map((f) => join(dir, f)), join(SRC, "http/routes/events.ts")].filter(existsSync);
  expect(files).toContain(join(dir, "scheduler.ts"));
  const offenders = files.filter((f) => REAL_CLOCK.test(readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});
