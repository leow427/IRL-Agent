import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type InstallerDeps, run } from "../src/install";
import { SEND_QUESTION, WHAT_HAPPENED } from "../src/report";
import type { Pin } from "../src/setup";

const homes: string[] = [];
afterEach(() => {
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true });
});
const KEY = "irl_dev_made_up_key";
const RECORD = { version: "0.9.0", opencode: "2.5.1", service_url: "https://irl.example.test", platform: "darwin-arm64", vscode: false, previous: null };

/** An installation on which `irl report` runs. `answers` are typed one after the other. */
function computer(o: { answers?: string[]; state?: object | null; record?: string | null; whole?: boolean; status?: number; hangs?: boolean; terminal?: boolean; reply?: () => Response | Promise<Response> } = {}) {
  const home = mkdtempSync(join(tmpdir(), "irl-report-"));
  homes.push(home);
  const write = (path: string, text: string) => (mkdirSync(join(home, path, ".."), { recursive: true }), writeFileSync(join(home, path), text));
  if (o.record !== null) write("install.json", o.record ?? JSON.stringify(RECORD));
  if (o.state !== null) write("data/irl/state.json", JSON.stringify(o.state ?? { device: KEY, support_contact: "Person C, front desk" }));
  write("data/irl/failures.log", "2026-12-01T10:00:00.000Z GET /api/client/status ECONNREFUSED\n");
  if (o.whole !== false) write("plugin/0.9.0/installed/irl", ""), write("opencode/2.5.1/opencode", "");
  const seen = { printed: [] as string[], questions: [] as string[], sent: [] as Array<{ url: string; redirect: string; auth: string | null; body: any }>, commands: [] as string[][] };
  const answers = [...(o.answers ?? ["The screen stayed empty.", ".", "y"])];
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
    prompt: async (q) => (seen.questions.push(q), answers.shift() ?? ""),
    run: async () => 0,
    which: () => null,
    print: (line) => void seen.printed.push(line),
  };
  return { home, seen, answers, report: () => run(deps, ["--report"]), out: () => seen.printed.join("\n") };
}

test("irl report shows everything that it sends, and sends it after a yes with the key of the sign-in", async () => {
  const c = computer({ status: 137 });
  expect(await c.report()).toBe(0);
  expect(c.seen.printed[0]).toBe(WHAT_HAPPENED);
  expect(c.seen.questions).toEqual([">", ">", SEND_QUESTION]);
  expect(c.seen.sent).toMatchObject([{ url: "https://irl.example.test/api/client/reports", redirect: "manual", auth: `Bearer ${KEY}`, body: { text: "The screen stayed empty." } }]);
  const { details } = c.seen.sent[0]!.body;
  for (const part of ["IRL Agent 0.9.0, OpenCode 2.5.1", "Terminal: ghostty", "Installation: complete", "opencode --version: fails with exit code 137", "GET /api/client/status ECONNREFUSED"]) expect(details).toContain(part);
  expect(c.out()).toContain(`The screen stayed empty.\n\n${details}\n`);
  expect(c.seen.printed.at(-1)).toBe("Your report was sent. Thank you.");
  // Neither the key nor the folder is shown or sent.
  for (const secret of [KEY, c.home]) expect(c.out() + JSON.stringify(c.seen.sent[0]!.body)).not.toContain(secret);
});

test("irl report sends nothing without a yes, and makes no report without a text or a terminal", async () => {
  for (const answers of [["It broke.", ".", ""], ["It broke.", ".", "no"], ["."], ["  ", "\u001b", "."]]) {
    const c = computer({ answers });
    expect([answers, await c.report(), c.seen.sent]).toEqual([answers, 1, []]);
  }
  const c = computer({ terminal: false });
  expect(await c.report()).toBe(1);
  expect([c.seen.questions, c.seen.printed]).toEqual([[], ["irl report asks questions, so run it in a terminal. For help, ask: Person C, front desk"]]);
});

test("a pasted text of several lines, empty ones among them, is the report, and none of it answers the question or is left for the shell", async () => {
  const c = computer({ answers: ["It printed:", "  error: a", "", "y", "rm made-up\u001b", " . ", "y"] });
  expect(await c.report()).toBe(0);
  expect(c.seen.sent[0]!.body.text).toBe("It printed:\n  error: a\n\ny\nrm made-up");
  expect(c.answers).toEqual([]);
  // A terminal that was closed answers with empty lines for good.
  expect(await computer({ answers: [] }).report()).toBe(1);
});

test("irl report says that it checks OpenCode before it waits for one that hangs", async () => {
  const c = computer({ hangs: true });
  const done = c.report();
  await Bun.sleep(50);
  expect(c.seen.printed.at(-1)).toBe("Checking whether OpenCode starts…");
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
