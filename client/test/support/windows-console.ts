/**
 * Runs `irl-update --report` from source for the installation in the first argument, in a hidden console window of its
 * own on Windows, and types there what a person pastes and answers. It is a program of its own, because it has to leave
 * the console of the test. It ends with the exit code of the report, and prints the screen when something does not come.
 */
import { dlopen, ptr } from "bun:ffi";
import { join } from "node:path";

const { symbols: k } = dlopen("kernel32.dll", {
  CreateProcessW: { args: ["ptr", "ptr", "ptr", "ptr", "i32", "u32", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
  FreeConsole: { args: [], returns: "i32" },
  AttachConsole: { args: ["u32"], returns: "i32" },
  CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "ptr" },
  WriteConsoleInputW: { args: ["ptr", "ptr", "u32", "ptr"], returns: "i32" },
  ReadConsoleOutputCharacterW: { args: ["ptr", "ptr", "u32", "u32", "ptr"], returns: "i32" },
  GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
});
const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

const command = wide([process.execPath, join(import.meta.dir, "../../src/install.ts"), "--home", process.argv[2]!, "--report"].map((a) => `"${a}"`).join(" "));
const startup = Buffer.alloc(104);
startup.writeUInt32LE(104, 0);
// STARTF_USESHOWWINDOW with SW_HIDE.
startup.writeUInt32LE(1, 60);
const started = Buffer.alloc(24);
const CREATE_NEW_CONSOLE = 0x10;
if (!k.CreateProcessW(null, ptr(command), null, null, 0, CREATE_NEW_CONSOLE, null, null, ptr(startup), ptr(started))) throw new Error("The report did not start.");
const program = Number(started.readBigUInt64LE(0)) as never;
k.FreeConsole();
for (let i = 0; !k.AttachConsole(started.readUInt32LE(16)); i++) {
  if (i > 100) throw new Error("The window of the report was not found.");
  await Bun.sleep(50);
}
const open = (name: string) => k.CreateFileW(ptr(wide(name)), 0xc0000000, 3, null, 3, 0, null);
const [keyboard, window] = [open("CONIN$"), open("CONOUT$")];

/** What the window shows, with each gap as one space and none at the end. */
function screen(): string {
  const text = Buffer.alloc(40_000);
  k.ReadConsoleOutputCharacterW(window, ptr(text), 20_000, 0, ptr(new Uint32Array(1)));
  return text.toString("utf16le").replace(/[\0 ]+/g, " ").trim();
}
function fail(message: string): never {
  console.log(`${message} The screen: ${screen()}`);
  process.kill(started.readUInt32LE(16));
  process.exit(99);
}
async function shows(text: string): Promise<void> {
  for (const end = Date.now() + 20_000; !screen().includes(text); await Bun.sleep(50)) if (Date.now() > end) fail(`"${text}" did not come.`);
}
/** Each character is a key that goes down and up. */
function type(text: string): void {
  const keys = Buffer.alloc(text.length * 2 * 20);
  [...text].forEach((c, i) => {
    for (const down of [1, 0]) {
      const at = (2 * i + 1 - down) * 20;
      keys.writeUInt16LE(1, at);
      keys.writeUInt32LE(down, at + 4);
      keys.writeUInt16LE(1, at + 8);
      keys.writeUInt16LE(c === "\r" ? 13 : 0, at + 10);
      keys.writeUInt16LE(c.charCodeAt(0), at + 14);
    }
  });
  k.WriteConsoleInputW(keyboard, ptr(keys), text.length * 2, ptr(new Uint32Array(1)));
}

await shows("only a dot. >");
type(process.argv[3]!);
await Bun.sleep(500);
type(".\r");
await shows("[y/N]");
type("y\r");
const code = new Uint32Array(1);
const STILL_ACTIVE = 259;
for (const end = Date.now() + 20_000; k.GetExitCodeProcess(program, ptr(code)), code[0] === STILL_ACTIVE; await Bun.sleep(50))
  if (Date.now() > end) fail("The report does not end.");
process.exit(code[0]);
