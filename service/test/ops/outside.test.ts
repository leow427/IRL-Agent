import { afterEach, beforeEach, expect, test } from "bun:test";
import { OUTSIDE_KEPT_MS, OUTSIDE_RETRY_MS, startOutside } from "../../src/ops/outside";
import { createTestContext } from "../support/harness";
import { flush } from "../support/wait";

const URL = "https://push.example.org/made-up-topic";
let t: ReturnType<typeof createTestContext>;
let outside: ReturnType<typeof startOutside>;
let sent: Array<{ url: string; init: RequestInit }>;
let answer: (init: RequestInit) => Promise<Response>;
beforeEach(() => {
  t = createTestContext();
  sent = [];
  answer = async () => taken();
  outside = startOutside(t.ctx, { url: URL, fetchImpl: ((url: string, init: RequestInit) => (sent.push({ url, init }), answer(init))) as unknown as typeof fetch });
});
afterEach(() => {
  outside.stop();
  t.cleanup();
});
/** What Formspree answers a program. */
const taken = () => Response.json({ next: "/thanks", ok: true });
const bodies = () => sent.map((s) => JSON.parse(s.init.body as string).message);
const retry = async (n = 1) => {
  for (let i = 0; i < n; i++) {
    t.clock.advance(OUTSIDE_RETRY_MS);
    await flush();
  }
};

test("a message is a subject and a text as JSON, sent to the address and nowhere else", async () => {
  outside.alert("The disk is 80 percent full.");
  await flush();
  // Formspree answers a program only when it asks for JSON.
  expect(sent).toMatchObject([{ url: URL, init: { method: "POST", redirect: "error", headers: { accept: "application/json", "content-type": "application/json" } } }]);
  expect(JSON.parse(sent[0]!.init.body as string)).toEqual({ subject: "IRL Agent: message from the workstation", message: "The disk is 80 percent full." });
});

test("PA-519: a report goes out whole with its number, is tried once, and says whether it arrived", async () => {
  const report = { id: 7, text: "How do I book?\n\nI see no calendar.", details: "IRL Agent 0.9.0\nLinux" };
  expect(await outside.report(report)).toBe(true);
  expect(JSON.parse(sent[0]!.init.body as string)).toEqual({
    subject: "IRL Agent: report 7",
    message: "How do I book?\n\nI see no calendar.\n\nIRL Agent 0.9.0\nLinux\n\nTo see who sent it, type /admin in IRL Agent and press p.",
  });
  answer = async () => new Response("no", { status: 403 });
  expect(await outside.report(report)).toBe(false);
  await retry(2);
  expect(sent.length).toBe(2);
  expect(t.logLines.filter((l) => l.includes("outside.unreachable")).length).toBe(1);
  expect(t.logLines.join()).not.toContain("calendar");
});

test("PA-519: a web page in place of Formspree's answer, for example a CAPTCHA, is no delivery", async () => {
  answer = async () => new Response("<html>", { headers: { "content-type": "text/html" } });
  expect(await outside.report({ id: 7, text: "x", details: "" })).toBe(false);
  expect(t.logLines.filter((l) => l.includes("outside.")).map((l) => JSON.parse(l).reason)).toEqual(["NOT_JSON"]);
});

test("messages wait for the one before and are tried again until they arrive, and the failure is logged once without the address", async () => {
  answer = async () => new Response("no", { status: 503 });
  outside.alert("one");
  outside.alert("two");
  await flush();
  await retry(2);
  expect(bodies()).toEqual(["one", "one", "one"]);
  answer = async () => Promise.reject(Object.assign(new Error(URL), { code: "ECONNREFUSED" }));
  await retry();
  answer = async () => taken();
  await retry();
  expect(bodies().slice(4)).toEqual(["one", "two"]);
  const logged = t.logLines.filter((l) => l.includes("outside."));
  expect(logged.map((l) => [JSON.parse(l).event, JSON.parse(l).reason])).toEqual([["outside.unreachable", "status 503"]]);
  expect(t.logLines.join()).not.toContain("made-up-topic");
});

test("a request that never ends is given up, and a message is dropped after a day", async () => {
  answer = (init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
  outside.alert("one");
  await flush();
  t.clock.advance(30_000);
  await flush();
  await retry();
  expect(bodies()).toEqual(["one", "one"]);
  answer = async () => new Response("no", { status: 500 });
  t.clock.advance(30_000);
  await flush();
  await retry(Math.ceil(OUTSIDE_KEPT_MS / OUTSIDE_RETRY_MS) + 1);
  const before = sent.length;
  outside.alert("two");
  await flush();
  await retry();
  expect(bodies().slice(before)).toEqual(["two", "two"]);
});

test("nothing is sent after a stop", async () => {
  answer = async () => new Response("no", { status: 500 });
  outside.alert("one");
  await flush();
  outside.stop();
  outside.alert("two");
  await retry(2);
  expect(bodies()).toEqual(["one"]);
});
