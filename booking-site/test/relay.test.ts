import { SITE_POLL_HOLD_MS, type SiteAsk } from "@irl/shared";
import { beforeEach, expect, test } from "bun:test";
import { FakeClock } from "../../service/test/support/fake-clock";
import { ANSWER_WAIT_MS, createRelay, POLL_GAP_MS, type Relay } from "../src/relay";

const ASK: SiteAsk = { type: "sign_in", code: "ABCD-1234" };
const DONE = { type: "done" } as const;
let clock: FakeClock;
let relay: Relay;
beforeEach(() => {
  clock = new FakeClock();
  relay = createRelay(clock);
});
const never = () => new AbortController().signal;

test("a question goes out with the poll that waits, and its answer comes back with the next", async () => {
  const poll = relay.poll([], never());
  const asked = relay.ask(ASK);
  const [q] = await poll;
  expect(q!.ask).toEqual(ASK);
  // One that arrives between two polls waits for the next one.
  const second = relay.ask({ type: "sign_in", code: "second" });
  const next = await relay.poll([{ id: q!.id, answer: DONE }], never());
  expect(await asked).toEqual(DONE);
  expect(next.map((a) => a.ask)).toEqual([{ type: "sign_in", code: "second" }]);
  void relay.poll([{ id: next[0]!.id, answer: { type: "signed_out" } }, { id: crypto.randomUUID(), answer: DONE }], never());
  expect(await second).toEqual({ type: "signed_out" });
});

test("without a workstation a question is refused at once, and after the last poll only once it is overdue", async () => {
  expect(await relay.ask(ASK)).toEqual({ type: "offline" });
  const poll = relay.poll([], never());
  clock.advance(SITE_POLL_HOLD_MS);
  expect(await poll).toEqual([]);
  clock.advance(POLL_GAP_MS);
  expect(await relay.ask(ASK)).toEqual({ type: "offline" });
});

test("a question that nobody waits for any more is never handed over, and one that was says that it may have worked", async () => {
  const poll = relay.poll([], never());
  const sent = relay.ask(ASK);
  await poll;
  const unsent = relay.ask(ASK);
  clock.advance(ANSWER_WAIT_MS);
  expect(await sent).toEqual({ type: "no_answer" });
  expect(await unsent).toEqual({ type: "offline" });
  const next = relay.poll([], never());
  clock.advance(SITE_POLL_HOLD_MS);
  expect(await next).toEqual([]);
});

test("a poll whose connection closed gets no question, and a newer poll replaces an older one", async () => {
  const gone = new AbortController();
  const lost = relay.poll([], gone.signal);
  gone.abort();
  expect(await lost).toEqual([]);
  const old = relay.poll([], never());
  const current = relay.poll([], never());
  expect(await old).toEqual([]);
  void relay.ask(ASK);
  expect(await current).toHaveLength(1);
});
