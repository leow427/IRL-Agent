import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tell } from "../../src/server/tell";

test("a line is added to the terminal that the launcher names", async () => {
  const dir = mkdtempSync(join(tmpdir(), "irl-tell-"));
  try {
    writeFileSync(join(dir, "tty"), "before\n");
    await tell(join(dir, "tty"), "IRL · 2nd in line");
    expect(readFileSync(join(dir, "tty"), "utf8")).toBe("before\nIRL · 2nd in line\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The person's window with `irl run` in it. As OpenCode does, it starts a server that has a hidden console of its own.
// With an inherited stream, a program would share the console of its parent. It then prints what its own console shows,
// and the console's code page, which must still be UTF-8 (65001) for the reply.
const WINDOW = `
const { dlopen, ptr } = require("bun:ffi");
const { symbols: k } = dlopen("kernel32.dll", {
  CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr" },
  GetConsoleOutputCP: { returns: "u32" },
  ReadConsoleOutputCharacterW: { args: ["ptr", "ptr", "u32", "u32", "ptr"], returns: "i32" },
});
const server = 'const { tell } = await import(process.argv[1]); await tell("\\\\\\\\\\\\\\\\.\\\\\\\\CONOUT$", "IRL · 1st in line"); await tell("\\\\\\\\\\\\\\\\.\\\\\\\\CONOUT$", "IRL · Zoë")';
await Bun.spawn([process.execPath, "-e", server, process.argv[1]], { windowsHide: true, stdio: ["ignore", "ignore", "ignore"] }).exited;
const screen = Buffer.alloc(2000);
k.ReadConsoleOutputCharacterW(k.CreateFileW(ptr(Buffer.from("CONOUT$\\0", "utf16le")), 0xc0000000, 3, null, 3, 0, null), ptr(screen), 1000, 0, ptr(new Uint32Array(1)));
console.log(screen.toString("utf16le").replace(/[\\0 ]+/g, " ").trim(), k.GetConsoleOutputCP());
`;

test.skipIf(process.platform !== "win32")("on Windows a line of the server process is shown in the window of `irl run`", async () => {
  const run = Bun.spawn([process.execPath, "-e", WINDOW, join(import.meta.dir, "../../src/server/tell.ts")], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  expect((await new Response(run.stdout).text()).trim()).toBe("IRL · 1st in line IRL · Zoë 65001");
});
