import type { SiteAsk, SitePollRequest } from "@irl/shared";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { answerAsk } from "../../src/booking-site/answer";
import { ASK_BURST, RETRY_MS, startBookingSiteLink } from "../../src/booking-site/link";
import { issueBrowserCode, signInBrowser } from "../../src/identity/browsers";
import { createSharingTestContext, seedBooking, type SharingTestContext } from "../support/sharing-harness";
import { flush } from "../support/wait";

const HOUR = 3_600_000;
const KEY = "k".repeat(43);
const NO_SESSION = "s".repeat(43);
let t: SharingTestContext;
let link: { stop(): void } | undefined;
beforeEach(() => {
  t = createSharingTestContext();
});
afterEach(() => {
  link?.stop();
  link = undefined;
  t.cleanup();
});

const iso = (ms: number) => new Date(ms).toISOString();
const session = (deviceId: number) => signInBrowser(t.ctx, issueBrowserCode(t.ctx, deviceId).code)!;

/** A site whose polls the test answers one at a time. */
function site() {
  const polls: Array<{ url: string; init: RequestInit; body: SitePollRequest; reply(r: Response | Error): void }> = [];
  const fetchImpl = ((url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      polls.push({ url, init, body: JSON.parse(init.body as string), reply: (r) => (r instanceof Error ? reject(r) : resolve(r)) });
    })) as unknown as typeof fetch;
  link = startBookingSiteLink(t.ctx, { url: "https://book.example.org/lab", key: KEY, fetchImpl });
  const next = async (r: Response | Error) => (polls.at(-1)!.reply(r), await flush());
  return { polls, next, ask: (...asks: SiteAsk[]) => next(Response.json({ asks: asks.map((ask) => ({ id: crypto.randomUUID(), ask })) })) };
}

test("the link posts to the site with the key, and answers go with the next poll", async () => {
  const s = site();
  expect(s.polls[0]).toMatchObject({ url: "https://book.example.org/lab/workstation", body: { answers: [] }, init: { method: "POST", redirect: "error" } });
  expect(new Headers(s.polls[0]!.init.headers).get("authorization")).toBe(`Bearer ${KEY}`);
  await s.ask({ type: "sign_in", code: "nothing" }, { type: "view", session: NO_SESSION });
  expect(s.polls).toHaveLength(2);
  expect(s.polls[1]!.body.answers.map((a) => a.answer)).toEqual([{ type: "signed_out" }, { type: "signed_out" }]);
});

test("after a failure it waits, says so once, and starts again without the old answers", async () => {
  const s = site();
  await s.ask({ type: "sign_in", code: "nothing" });
  expect(s.polls[1]!.body.answers).toHaveLength(1);
  for (const failure of [Object.assign(new TypeError("no network"), { code: "ECONNREFUSED" }), new Response("", { status: 502 }), new Response("<html>"), Response.json({ asks: [{ id: "1", ask: { type: "run", command: "x" } }] }), new Response("x".repeat(70_000))]) {
    const before = s.polls.length;
    await s.next(failure);
    expect(s.polls).toHaveLength(before);
    t.clock.advance(RETRY_MS);
    await flush();
    expect(s.polls).toHaveLength(before + 1);
    expect(s.polls.at(-1)!.body).toEqual({ answers: [] });
  }
  const logged = t.logLines.filter((l) => l.includes("booking_site.unreachable"));
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain('"reason":"ECONNREFUSED"');
  expect(t.logLines.join("\n")).not.toContain(KEY);
});

test("a poll that never ends is given up, and stop ends the link", async () => {
  const s = site();
  t.clock.advance(40_000);
  await flush();
  t.clock.advance(RETRY_MS);
  await flush();
  expect(s.polls).toHaveLength(2);
  link!.stop();
  await flush();
  t.clock.advance(HOUR);
  await flush();
  expect(s.polls).toHaveLength(2);
});

test("a site that answers at once without end gets a fixed share of the workstation", async () => {
  const s = site();
  for (let i = 0; i < ASK_BURST + 20; i++) await s.ask();
  expect(s.polls.length).toBeLessThanOrEqual(ASK_BURST + 2);
  const before = s.polls.length;
  t.clock.advance(1000);
  await flush();
  expect(s.polls.length).toBe(before + 1);
});

test("a session books and cancels for its own person only, by the lab's rules", () => {
  const [a, b] = [t.user("Person A"), t.user("Person B")];
  const [sa, sb] = [session(a.device.id), session(b.device.id)];
  const start = t.clock.now() + HOUR;
  const book = (s: string, from: number, to: number) => answerAsk(t.ctx, { type: "book", session: s, start_at: iso(from), end_at: iso(to) });
  expect(book(sa, start, start + HOUR)).toEqual({ type: "done" });
  expect(book(sb, start, start + HOUR)).toEqual({ type: "refused", message: "That time overlaps another booking. Nothing was booked." });
  expect(book(sb, start + HOUR, start + 7 * HOUR)).toMatchObject({ type: "refused", message: "You can book 5 hours a day, and you have 5 hours left on Tue 1. Nothing was booked." });
  const rows = t.ctx.db.all<{ id: number; owner_user_id: number }>("SELECT id, owner_user_id FROM bookings");
  expect(rows).toEqual([{ id: expect.any(Number), owner_user_id: a.user.id }]);
  expect(answerAsk(t.ctx, { type: "cancel", session: sb, id: rows[0]!.id })).toMatchObject({ type: "refused" });
  expect(answerAsk(t.ctx, { type: "cancel", session: NO_SESSION, id: rows[0]!.id })).toEqual({ type: "signed_out" });
  expect(answerAsk(t.ctx, { type: "cancel", session: sa, id: rows[0]!.id })).toEqual({ type: "done" });
  expect(answerAsk(t.ctx, { type: "sign_out", session: sa })).toEqual({ type: "signed_out" });
  expect(answerAsk(t.ctx, { type: "view", session: sa })).toEqual({ type: "signed_out" });
});

test("a view holds the calendar with names, no history and no project of another person", () => {
  const [a, b] = [t.user("Person A"), t.user("Person B")];
  const now = t.clock.now();
  t.ctx.db.run("INSERT INTO projects (name, active, created_at) VALUES ('Robot arm', 1, 0)");
  seedBooking(t, a.user.id, now - 3 * HOUR, now - 2 * HOUR, "completed");
  seedBooking(t, a.user.id, now + HOUR, now + 2 * HOUR);
  const theirs = seedBooking(t, b.user.id, now + 3 * HOUR, now + 4 * HOUR);
  t.ctx.db.run("UPDATE bookings SET project_id = 1 WHERE id = ?", theirs.id);
  const view = answerAsk(t.ctx, { type: "view", session: session(a.device.id) });
  if (view.type !== "view") throw new Error(view.type);
  expect(view.display_name).toBe("Person A");
  expect(view.calendar.bookings.map((x) => [x.owner.display_name, x.yours, x.project])).toEqual([["Person A", true, null], ["Person B", false, null]]);
  expect(view.own.bookings.map((x) => x.state)).toEqual(["scheduled"]);
  expect(view.projects.map((p) => p.name)).toEqual(["Robot arm"]);
});

test("a view says until when a booking can be started, and names a missed one for a day", () => {
  const [a, b] = [t.user("Person A"), t.user("Person B")];
  const [sa, sb] = [session(a.device.id), session(b.device.id)];
  const view = (s: string) => {
    const v = answerAsk(t.ctx, { type: "view", session: s });
    if (v.type !== "view") throw new Error(v.type);
    return v;
  };
  const start = t.clock.now() + HOUR;
  seedBooking(t, a.user.id, start, start + HOUR);
  expect(view(sa)).toMatchObject({ start_by: null, calendar: { rules: { no_show_minutes: 5 } } });
  t.clock.advance(HOUR + 60_000);
  expect(view(sa).start_by).toBe(iso(start + 5 * 60_000));
  // Only its owner is told.
  expect(view(sb).start_by).toBeNull();
  t.clock.advance(4 * 60_000);
  expect(view(sa)).toMatchObject({ start_by: null, own: { bookings: [{ state: "no_show" }] } });
  expect(view(sb).own.bookings).toEqual([]);
  t.clock.advance(24 * HOUR - 1);
  expect(view(sa).own.bookings).toHaveLength(1);
  t.clock.advance(1);
  expect(view(sa).own.bookings).toEqual([]);
});

test("a booking that is already cancelled is named so, and one that ended otherwise is not", () => {
  const a = t.user("Person A");
  const s = session(a.device.id);
  const now = t.clock.now();
  const cancel = (state: "cancelled" | "completed" | "no_show") => answerAsk(t.ctx, { type: "cancel", session: s, id: seedBooking(t, a.user.id, now - 2 * HOUR, now - HOUR, state).id });
  expect(cancel("cancelled")).toEqual({ type: "refused", message: "This booking is already cancelled." });
  expect(cancel("no_show")).toEqual({ type: "refused", message: "This booking was missed, so it can no longer be cancelled." });
  expect(cancel("completed")).toEqual({ type: "refused", message: "This booking can no longer be cancelled." });
});

test("a failure inside the service reaches the site as one plain sentence, and the log without the session", () => {
  const s = session(t.user("Person A").device.id);
  t.ctx.db.exec("DROP TABLE maintenance_blocks");
  expect(answerAsk(t.ctx, { type: "view", session: s })).toEqual({ type: "refused", message: "The workstation could not finish this. Check your bookings before you try again." });
  expect(t.logLines.filter((l) => l.includes("booking_site.ask_failed"))).toHaveLength(1);
  expect(t.logLines.join("\n")).not.toContain(s);
});
