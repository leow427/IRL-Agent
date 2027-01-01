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
  answer = async () => new Response("ok");
  outside = startOutside(t.ctx, { url: URL, fetchImpl: ((url: string, init: RequestInit) => (sent.push({ url, init }), answer(init))) as unknown as typeof fetch });
});
afterEach(() => {
  outside.stop();
  t.cleanup();
});
const bodies = () => sent.map((s) => s.init.body);
const retry = async (n = 1) => {
  for (let i = 0; i < n; i++) {
    t.clock.advance(OUTSIDE_RETRY_MS);
    await flush();
  }
};

test("a message is the plain text, sent to the address and nowhere else", async () => {
  outside.send("The disk is 80 percent full.");
  await flush();
  expect(sent).toMatchObject([{ url: URL, init: { method: "POST", body: "The disk is 80 percent full.", redirect: "error", headers: { title: "IRL Agent" } } }]);
});

test("messages wait for the one before and are tried again until they arrive, and the failure is logged once without the address", async () => {
  answer = async () => new Response("no", { status: 503 });
  outside.send("one");
  outside.send("two");
  await flush();
  await retry(2);
  expect(bodies()).toEqual(["one", "one", "one"]);
  answer = async () => Promise.reject(Object.assign(new Error(URL), { code: "ECONNREFUSED" }));
  await retry();
  answer = async () => new Response("ok");
  await retry();
  expect(bodies().slice(4)).toEqual(["one", "two"]);
  const logged = t.logLines.filter((l) => l.includes("outside."));
  expect(logged.map((l) => [JSON.parse(l).event, JSON.parse(l).reason])).toEqual([["outside.unreachable", "status 503"]]);
  expect(t.logLines.join()).not.toContain("made-up-topic");
});

test("a request that never ends is given up, and a message is dropped after a day", async () => {
  answer = (init) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
  outside.send("one");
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
  outside.send("two");
  await flush();
  await retry();
  expect(bodies().slice(before)).toEqual(["two", "two"]);
});

test("nothing is sent after a stop", async () => {
  answer = async () => new Response("no", { status: 500 });
  outside.send("one");
  await flush();
  outside.stop();
  outside.send("two");
  await retry(2);
  expect(bodies()).toEqual(["one"]);
});
