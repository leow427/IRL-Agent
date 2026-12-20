import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { createLogger } from "../src/log";
import { installSignalHandlers } from "../src/main";
import { FakeClock } from "./support/fake-clock";

test.each(["SIGINT", "SIGTERM", "SIGBREAK"])("the first signal (%s) stops the service once and exits 0, and later ones do nothing", (signal) => {
  const proc = new EventEmitter();
  const steps: string[] = [];
  const log = createLogger((line) => {
    const l = JSON.parse(line);
    steps.push(l.signal ? `${l.event} ${l.signal}` : l.event);
  }, new FakeClock());
  installSignalHandlers(proc, () => void steps.push("stop"), (code) => void steps.push(`exit ${code}`), log);
  for (const s of [signal, signal, "SIGINT", "SIGTERM"]) proc.emit(s);
  expect(steps).toEqual([`service.stopping ${signal}`, "stop", "service.stopped", "exit 0"]);
});
