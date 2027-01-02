import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type InstallerDeps, run } from "../src/install";
import { createTyping, SEND_QUESTION, WHAT_HAPPENED, WHERE_IT_GOES } from "../src/report";
import type { Pin } from "../src/setup";

const homes: string[] = [];
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});
const KEY = "irl_dev_made_up_key";
const RECORD = { version: "0.9.0", opencode: "2.5.1", service_url: "https://irl.example.test", platform: "darwin-arm64", vscode: false, previous: null };

/** An installation on which `irl report` runs. `text` is pasted at the start, and `answer` is typed once the question shows. */
function computer(o: { text?: string; answer?: string; state?: object | null; record?: string | null; whole?: boolean; status?: number; hangs?: boolean; terminal?: boolean; reply?: () => Response | Promise<Response> } = {}) {
  const home = mkdtempSync(join(tmpdir(), "irl-report-"));
  homes.push(home);
  const write = (path: string, text: string) => (mkdirSync(join(home, path, ".."), { recursive: true }), writeFileSync(join(home, path), text));
  if (o.record !== null) write("install.json", o.record ?? JSON.stringify(RECORD));
  if (o.state !== null) write("data/irl/state.json", JSON.stringify(o.state ?? { device: KEY, support_contact: "Person C, front desk" }));
  write("data/irl/failures.log", "2026-12-01T10:00:00.000Z GET /api/client/status ECONNREFUSED\n");
  if (o.whole !== false) write("plugin/0.9.0/installed/irl", ""), write("opencode/2.5.1/opencode", "");
  const seen = { printed: [] as string[], questions: 0, sent: [] as Array<{ url: string; redirect: string; auth: string | null; body: any }>, commands: [] as string[][] };
  const [input, output] = [new PassThrough(), new PassThrough()];
  output.on("data", (d) => {
    if (!String(d).includes(SEND_QUESTION)) return;
    seen.questions++;
    input.write(`${o.answer ?? "y"}\r`);
  });
  input.write(o.text ?? "The screen stayed empty.\r.\r");
  const deps: Omit<InstallerDeps, "home"> = {
    pin: { irl_version: "0.9.0", opencode: { version: "2.5.1", assets: {} } } as Pin,
    signers: "",
    program: join(home, "bin/irl-update"),
    platform: "darwin",
    arch: "arm64",
    env: { TERM_PROGRAM: "ghostty" },
    terminal: o.terminal ?? true,
    check: async (cmd, args) => (seen.commands.push([cmd, ...args]), o.hangs ? new Promise(() => {}) : { status: o.status ?? 0, stdout: "", stderr: "" }),
    checkLimitMs: o.hangs ? 300 : undefined,
    fetch: async (req) => {
      seen.sent.push({ url: req.url, redirect: req.redirect, auth: req.headers.get("authorization"), body: await req.json() });
      return o.reply ? o.reply() : Response.json({ id: 1 }, { status: 201 });
    },
    typing: () => createTyping(input, output),
    prompt: async () => "",
    run: async () => 0,
    which: () => null,
    print: (line) => void seen.printed.push(line),
  };
  return { home, seen, input, report: () => run(deps, ["--report"]), out: () => seen.printed.join("\n") };
}

test("irl report shows everything that it sends, and sends it after a yes with the key of the sign-in", async () => {
  const c = computer({ status: 137 });
  expect(await c.report()).toBe(0);
  expect(c.seen.printed[0]).toBe(WHAT_HAPPENED);
  expect(c.seen.questions).toBe(1);
  expect(c.seen.sent).toMatchObject([{ url: "https://irl.example.test/api/client/reports", redirect: "manual", auth: `Bearer ${KEY}`, body: { text: "The screen stayed empty." } }]);
  const { details } = c.seen.sent[0]!.body;
  for (const part of ["IRL Agent 0.9.0, OpenCode 2.5.1", "Terminal: ghostty", "Installation: complete", "opencode --version: fails with exit code 137", "GET /api/client/status ECONNREFUSED"]) expect(details).toContain(part);
  expect(c.out()).toContain(`The screen stayed empty.\n\n${details}\n`);
  // PA-519: the person knows that it can leave the lab before they say yes.
  expect(c.seen.printed.slice(-2)).toEqual([WHERE_IT_GOES, "Your report was sent. Thank you."]);
  // Neither the key nor the folder is shown or sent.
  for (const secret of [KEY, c.home]) expect(c.out() + JSON.stringify(c.seen.sent[0]!.body)).not.toContain(secret);
});

test("irl report sends nothing without a yes, and makes no report without a text or a terminal", async () => {
  for (const o of [{ answer: "" }, { answer: "no" }, { text: ".\r" }, { text: "  \r\r.\r" }]) {
    const c = computer(o);
    expect([o, await c.report(), c.seen.sent]).toEqual([o, 1, []]);
  }
  // A terminal that is closed ends it too.
  const closed = computer({ text: "It broke.\r" });
  closed.input.end();
  expect([await closed.report(), closed.seen.sent]).toEqual([1, []]);
  const c = computer({ terminal: false });
  expect(await c.report()).toBe(1);
  expect([c.seen.questions, c.seen.printed]).toEqual([0, ["irl report asks questions, so run it in a terminal. For help, ask: Person C, front desk"]]);
});

test("a pasted text of several lines, empty ones among them, is the report, and none of it answers the question or is left for the shell", async () => {
  const long = "x".repeat(3000);
  // A line with only a dot can be a part of it. What follows is dropped then.
  const c = computer({ text: `It printed:\r\n\terror: a\r\n\r\ny\r\n${long}\r\n . \r\nno\r\nrm made-up\r\nhalf a line` });
  expect(await c.report()).toBe(0);
  expect(c.seen.sent[0]!.body.text).toBe(`It printed:\n error: a\n\ny\n${long}`);
  expect(c.input.readableLength).toBe(0);
});

test("irl report says that it checks OpenCode before it waits for one that hangs, and no key pressed meanwhile answers the question", async () => {
  const c = computer({ hangs: true });
  const done = c.report();
  await Bun.sleep(50);
  expect(c.seen.printed.at(-1)).toBe("Checking whether OpenCode starts…");
  // Enter, pressed while it waits, does not answer the question that comes.
  c.input.write("\r");
  expect(await done).toBe(0);
  expect(c.seen.sent[0]!.body.details).toContain("opencode --version: does not answer");
});

test("a report that cannot be sent is left on the screen with why and whom to give it to", async () => {
  const refused = () => Response.json({ error: { code: "account_disabled", message: "This device is not signed in." } }, { status: 401 });
  const cases: Array<[Parameters<typeof computer>[0], string, number]> = [
    [{ reply: () => Promise.reject(new Error("down")) }, "The lab service did not answer. Check that this computer is on the makerspace Wi-Fi.", 1],
    [{ reply: refused }, "This device is not signed in.", 1],
    [{ reply: () => new Response("<html>", { status: 302 }) }, "The lab service answered with HTTP 302.", 1],
    [{ state: { support_contact: "Person C, front desk" } }, "This computer is not signed in to IRL Agent.", 0],
    [{ record: "{" }, "This installation does not say where the lab service is.", 0],
  ];
  for (const [o, why, sent] of cases) {
    const c = computer(o);
    expect(await c.report()).toBe(1);
    expect(c.seen.sent).toHaveLength(sent);
    expect(c.out()).toContain("The screen stayed empty.\n\nIRL Agent 0.9.0, OpenCode 2.5.1\n");
    expect(c.seen.printed.slice(-2)).toEqual([`The report was not sent. ${why}`, "Copy the lines above and give them to: Person C, front desk"]);
  }
  // A broken installation without any saved state.
  const c = computer({ state: null, record: null, whole: false });
  expect(await c.report()).toBe(1);
  expect(c.out()).toContain("Installation: its record is missing or cannot be read");
  expect(c.seen.printed.at(-1)).toBe("Copy the lines above and give them to: an admin of the lab");
});

test("--report stands alone", async () => {
  for (const other of [["--previous"], ["--remove-path"], ["--service", "https://irl.example.test"]])
    await expect(run({ program: "/x/bin/irl-update" } as InstallerDeps, ["--report", ...other])).rejects.toThrow("Use --report alone.");
});

test("in a real terminal a pasted text arrives whole, and the program ends", async () => {
  const c = computer();
  const sent: Array<{ text: string }> = [];
  await using service = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => (sent.push((await req.json()) as { text: string }), Response.json({ id: 1 }, { status: 201 })) });
  writeFileSync(join(c.home, "install.json"), JSON.stringify({ ...RECORD, service_url: `http://127.0.0.1:${service.port}` }));
  const long = "x".repeat(1500);
  const pasted = `It printed:\r\r${long}\ry\r`;
  if (process.platform === "win32") {
    // Bun has no pseudo terminal there.
    const window = Bun.spawn([process.execPath, join(import.meta.dir, "support/windows-console.ts"), c.home, pasted], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const said = (await new Response(window.stdout).text()) + (await new Response(window.stderr).text());
    expect([await window.exited, said]).toEqual([0, ""]);
  } else {
    let screen = "";
    await using terminal = new Bun.Terminal({ cols: 200, rows: 40, data: (_, d) => void (screen += new TextDecoder().decode(d)) });
    const program = Bun.spawn([process.execPath, join(import.meta.dir, "../src/install.ts"), "--home", c.home, "--report"], { terminal });
    const shows = async (text: string) => {
      for (const end = Date.now() + 20_000; !screen.includes(text); await Bun.sleep(20)) if (Date.now() > end) throw new Error(`No "${text}" on the screen: ${screen}`);
    };
    await shows("> ");
    terminal.write(pasted);
    await Bun.sleep(300);
    terminal.write(".\r");
    await shows("[y/N]");
    terminal.write("y\r");
    expect(await program.exited).toBe(0);
    expect(screen).toContain("Your report was sent. Thank you.");
  }
  expect(sent.map((r) => r.text)).toEqual([`It printed:\n\n${long}\ny`]);
}, 60_000);
