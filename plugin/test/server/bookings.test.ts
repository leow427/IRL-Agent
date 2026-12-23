import { afterEach, expect, test } from "bun:test";
import { pluginService, pluginWindow } from "../support/plugin";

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
