import { afterEach, expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { call } from "../../../service/test/support/harness";
import { flush, until } from "../../../service/test/support/wait";
import { activeCard } from "../../src/view/cards";
import { BASE, CHAT, IRL, pluginService, pluginWindow } from "../support/plugin";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const HOUR = 3_600_000;
const SIGNED_OUT = "Sign in to IRL Agent to see the lab's bookings and queue.";
const OTHER_ACCOUNT = "The account that opened this screen is no longer signed in. Open it again.";

async function setup() {
  const s = await pluginService(cleanups);
  const w = await pluginWindow(s, cleanups);
  // A whole hour at least an hour ahead is on a step of any lab zone and past the lead time.
  const start = Math.ceil((s.t.clock.now() + HOUR) / HOUR) * HOUR;
  return { s, w, start, userId: s.b.user.id, iso: (ms: number) => new Date(ms).toISOString() };
}

test("the booking operations act for the signed-in account through the service", async () => {
  const { w, start, userId, iso } = await setup();
  const booked = await w.call("book", { user_id: userId, start_at: iso(start), end_at: iso(start + HOUR) });
  expect(booked).toMatchObject({ ok: true, output: { booking: { yours: true, state: "scheduled" } } });
  const id = booked.output.booking.id as number;
  expect((await w.call("own_bookings", {})).output.bookings.map((b: { id: number }) => b.id)).toEqual([id]);
  expect((await w.call("calendar", {})).output.bookings.map((b: { id: number }) => b.id)).toEqual([id]);
  expect(await w.call("extend", { user_id: userId, id, end_at: iso(start + 2 * HOUR) })).toMatchObject({ ok: true, output: { booking: { end_at: iso(start + 2 * HOUR) } } });
  // The service's refusal reaches the screen with its own copy.
  expect(await w.call("book", { user_id: userId, start_at: iso(start + 30 * 60_000), end_at: iso(start + HOUR) })).toMatchObject({
    ok: false,
    code: "booking_refused",
    message: "That time overlaps another booking. Nothing was booked.",
  });
  expect(await w.call("cancel_booking", { user_id: userId, id })).toEqual({ ok: true, output: {} });
  expect((await w.call("calendar", {})).output.bookings).toEqual([]);
  expect(await w.call("join_queue", { user_id: userId })).toMatchObject({ ok: true, output: { position: 1 } });
  expect(await w.call("leave_queue", { user_id: userId })).toEqual({ ok: true, output: { left: true } });
});

test("PA-117 and PA-120: a change names the account the screen showed, and a replaced key shows and changes nothing of the old account", async () => {
  const { s, w, start, userId, iso } = await setup();
  const book = (user_id: number) => w.call("book", { user_id, start_at: iso(start), end_at: iso(start + HOUR) });
  for (const [op, input] of [
    ["book", { user_id: userId + 1, start_at: iso(start), end_at: iso(start + HOUR) }],
    ["extend", { user_id: userId + 1, id: 1, end_at: iso(start + HOUR) }],
    ["cancel_booking", { user_id: userId + 1, id: 1 }],
    ["join_queue", { user_id: userId + 1 }],
    ["leave_queue", { user_id: userId + 1 }],
    ["release", { user_id: userId + 1 }],
  ] as const) {
    expect(await w.call(op, input)).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  }
  expect((await w.call("own_bookings", {})).output.bookings).toEqual([]);
  // Another window stores Person C's key: the old account's screen can no longer book, and no list is shown until
  // the service names the new account.
  const c = s.t.user("Person C");
  await s.storage.set("device", c.key);
  expect(await book(userId)).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  // `/release` confirmed for Person B ends nothing of Person C's.
  const sentBefore = s.sent.length;
  expect(await w.call("release", { user_id: userId })).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  expect(s.sent.slice(sentBefore).filter((r) => r.path === "/api/client/release")).toEqual([]);
  expect(await w.call("own_bookings", {})).toEqual({ ok: false, code: "invalid_state", message: SIGNED_OUT });
  while ((await w.snapshot()).account?.userId !== c.user.id) await Bun.sleep(1);
  expect(await book(c.user.id)).toMatchObject({ ok: true, output: { booking: { yours: true } } });
  expect(s.t.ctx.db.all<{ owner_user_id: number }>("SELECT owner_user_id FROM bookings")).toEqual([{ owner_user_id: c.user.id }]);
});

test("signed out, the booking operations refuse and send nothing to the service", async () => {
  const s = await pluginService(cleanups);
  await s.storage.remove("device");
  await s.storage.remove("account");
  const w = await pluginWindow(s, cleanups);
  const before = s.sent.length;
  expect(await w.call("calendar", {})).toEqual({ ok: false, code: "invalid_state", message: SIGNED_OUT });
  expect(await w.call("own_bookings", {})).toEqual({ ok: false, code: "invalid_state", message: SIGNED_OUT });
  expect(await w.call("join_queue", { user_id: 1 })).toEqual({ ok: false, code: "invalid_state", message: OTHER_ACCOUNT });
  expect(s.sent.slice(before).filter((r) => r.path.includes("/api/client/"))).toEqual([]);
});

test("a release passes on the turn it names, and one that names none ends the turn there is", async () => {
  const { s, w, userId } = await setup();
  s.t.ctx.turns.admit(userId);
  const started = new Date(s.t.ctx.turns.current()!.startedAt).toISOString();
  const other = new Date(Date.parse(started) - 60_000).toISOString();
  for (const user of [{ user_id: userId }, {}]) {
    expect(await w.call("release", { ...user, turn_started_at: other })).toMatchObject({ ok: false, code: "invalid_state" });
    expect(s.t.ctx.turns.current()?.holderUserId).toBe(userId);
  }
  expect(await w.call("release", { user_id: userId, turn_started_at: started })).toEqual({ ok: true, output: { released: true } });
  s.t.ctx.turns.admit(userId);
  expect(await w.call("release", {})).toEqual({ ok: true, output: { released: true } });
});

test("PA-105: a paused agent does not start on an offer, and Start now on the offer's card starts the turn and wakes it", async () => {
  const { s, w, userId } = await setup();
  const a = s.t.user("Person A");
  const body = JSON.stringify({ model: "irl", messages: [{ role: "user", content: "hello" }] });
  const chats = () => s.sent.filter((r) => r.path === CHAT).length;
  const settled = async () => {
    for (let i = 0; i < 8; i++) (s.t.clock.advance(250), await flush());
  };
  while ((await w.snapshot()).status === null) await settled();
  s.t.ctx.turns.admit(a.user.id);
  const event: Plugin.SessionHttpRequest = { sessionID: "ses_root", agent: "build", model: IRL, kind: "primary", request: new Request(`${BASE}${CHAT}`, { method: "POST", body }) };
  const held = w.host.fireSession("http.request", event);
  await until(() => chats() === 1);
  await settled();
  expect(await w.call("join_queue", { user_id: userId })).toMatchObject({ ok: true });
  await call(s.t.app, "POST", "/api/client/release", { key: a.key });
  await settled();
  const offered = await w.snapshot();
  expect([offered.hold?.mode, activeCard(offered)?.type, chats()]).toEqual(["paused", "offer", 1]);

  expect(await w.call("here", {})).toMatchObject({ ok: true });
  await settled();
  await held;
  expect([(await w.snapshot()).hold, chats(), event.response?.status]).toEqual([null, 2, 200]);
  expect(s.t.ctx.turns.current()?.holderUserId).toBe(userId);
});
