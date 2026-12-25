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

test("a poll of which the connection had already closed takes no question with it", async () => {
  void relay.poll([], never());
  const [first, second] = [relay.ask(ASK), relay.ask({ type: "sign_in", code: "second" })];
  expect(await relay.poll([], AbortSignal.abort())).toEqual([]);
  // Only the first went out, with the poll that waited.
  expect((await relay.poll([], never())).map((q) => q.ask)).toEqual([{ type: "sign_in", code: "second" }]);
  clock.advance(ANSWER_WAIT_MS);
  expect(await Promise.all([first, second])).toEqual([{ type: "no_answer" }, { type: "no_answer" }]);
});

test("after a poll that was lost without closing, only questions that may be carried out twice are asked again", async () => {
  const session = "a".repeat(43);
  const [view, signOut, cancel] = [{ type: "view", session }, { type: "sign_out", session }, { type: "cancel", session, id: 1 }] as const;
  // The site hands them over, and the workstation never gets them.
  void relay.poll([], never());
  const lost = [view, signOut, cancel, ASK].map((ask) => relay.ask(ask));
  void (await relay.poll([], never()));
  const next = await relay.poll([], never());
  expect(next.map((q) => q.ask)).toEqual([view, signOut]);
  void relay.poll(next.map(({ id }) => ({ id, answer: { type: "signed_out" } })), never());
  expect(await Promise.all(lost.slice(0, 2))).toEqual([{ type: "signed_out" }, { type: "signed_out" }]);
  // The others may have been carried out, so nothing more is claimed.
  clock.advance(ANSWER_WAIT_MS);
  expect(await Promise.all(lost.slice(2))).toEqual([{ type: "no_answer" }, { type: "no_answer" }]);
});
