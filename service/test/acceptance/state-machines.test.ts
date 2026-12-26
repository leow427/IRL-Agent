import { expect, test } from "bun:test";
import { join } from "node:path";

test.each(["stall", "disconnect"])("the service goes on when a write fails as a reply ends by a %s", async (how) => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "failed-write.ts"), how], { stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  expect({ alive: out.includes("alive"), code }).toEqual({ alive: true, code: 0 });
}, 30_000);
