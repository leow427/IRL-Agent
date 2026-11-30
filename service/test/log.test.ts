import { expect, test } from "bun:test";
import { createLogger } from "../src/log";
import { FakeClock } from "./support/fake-clock";

test("writes one JSON line with ts, level and event", () => {
  const lines: string[] = [];
  const log = createLogger((l) => lines.push(l), new FakeClock(0));
  log.info("service.started", { port: 8787 });
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain("\n");
  expect(JSON.parse(lines[0]!)).toEqual({ ts: "1970-01-01T00:00:00.000Z", level: "info", event: "service.started", port: 8787 });
});

test("warn and error set their level and fields cannot override ts, level or event", () => {
  const lines: string[] = [];
  const log = createLogger((l) => lines.push(l), new FakeClock(0));
  log.warn("a");
  log.error("b", { level: "info", event: "x", ts: "y", ok: false, n: null });
  expect(JSON.parse(lines[0]!)).toEqual({ ts: "1970-01-01T00:00:00.000Z", level: "warn", event: "a" });
  expect(JSON.parse(lines[1]!)).toEqual({ ts: "1970-01-01T00:00:00.000Z", level: "error", event: "b", ok: false, n: null });
});
