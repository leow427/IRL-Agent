import { spawn } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Leaves its own console, joins the one of the process in the first argument, and writes the second argument there. */
const WRITE = `
const { dlopen, ptr } = require("bun:ffi");
const wide = (text) => ptr(Buffer.from(text + "\\0", "utf16le"));
const { symbols: k } = dlopen("kernel32.dll", {
  FreeConsole: { returns: "i32" },
  AttachConsole: { args: ["u32"], returns: "i32" },
  CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr" },
  WriteConsoleW: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
});
k.FreeConsole();
if (k.AttachConsole(Number(process.argv[1]))) {
  const text = process.argv[2] + "\\r\\n";
  k.WriteConsoleW(k.CreateFileW(wide("CONOUT$"), 0xc0000000, 3, null, 3, 0, null), wide(text), text.length, ptr(new Uint32Array(1)), null);
  // Bun ends with the code page it began with, which would garble what the run writes afterwards.
  k.FreeConsole();
}`;

/**
 * Writes a line to the terminal of `irl run`, whose name the launcher gives. OpenCode starts this process with a hidden
 * console of its own on Windows, so the name of the console leads there and not to the person's window. A program of its
 * own therefore writes the line in the console of this process's parent, which is `irl run`. This process cannot change
 * its console itself: Ctrl+C would then end it, and its later programs would open windows.
 */
export function tell(terminal: string, text: string): Promise<void> {
  if (!terminal.startsWith("\\\\.\\")) return appendFile(terminal, `${text}\n`);
  return new Promise((done, failed) => {
    // OpenCode's program is Bun with this variable. It reads settings from its folder, so that is never the project's.
    const env = { SystemRoot: process.env.SystemRoot, BUN_BE_BUN: "1" };
    spawn(process.execPath, ["-e", WRITE, String(process.ppid), text], { cwd: dirname(process.execPath), env, stdio: "ignore", windowsHide: true })
      .on("error", failed)
      .on("exit", () => done());
  });
}
