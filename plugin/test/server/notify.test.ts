import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call } from "../../../service/test/support/harness";
import { seedBooking } from "../../../service/test/support/sharing-harness";
import { flush, until } from "../../../service/test/support/wait";
import { createFileStorage } from "../../src/core/file-storage";
import { notifyToToast, type ToastEvent } from "../../src/core/notify";
import type { StreamEvent } from "../../src/core/replies";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";
import { CHAT, pluginService, type PluginService, pluginWindow } from "../support/plugin";
import { state, status } from "../support/status-fixtures";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const MIN = 60_000;
const NOW = Date.parse(status().now);

test("booking warnings, removals from the queue and cancelled bookings become toasts", async () => {
  const t = startTestService();
  cleanups.push(() => t.cleanup());
  const b = t.user("Person B");
  // The clock starts at 9:00 AM lab time: a booking of Person B's at 9:30 AM, and another at 11:00 AM.
  const next = seedBooking(t, b.user.id, t.clock.now() + 30 * MIN, t.clock.now() + 60 * MIN);
  const later = seedBooking(t, b.user.id, t.clock.now() + 120 * MIN, t.clock.now() + 180 * MIN);
  // Another on Thursday: its toast names the day (PA-108).
  const thursday = seedBooking(t, b.user.id, t.clock.now() + 48 * 60 * MIN, t.clock.now() + 49 * 60 * MIN);
  t.setKey(b.key);
  const current = await t.api.status();
  expect(current.next_booking?.id).toBe(next.id);

  const dataDir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  await createFileStorage(dataDir, t.clock).set("device", b.key);
  // The event stream is a fake the test writes to. Every other request reaches the real service.
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const fetch = async (req: Request) => {
    if (new URL(req.url).pathname !== "/api/client/events") return t.app.fetch(req);
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (stream = c) });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  const send = (e: StreamEvent) => stream!.enqueue(new TextEncoder().encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
  const host = createFakeHost({ options: { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION } });
  cleanups.push(
    await createServerSetup({ clock: t.clock, fetch, env: { IRL_DATA_DIR: dataDir }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT })(host.ctx),
  );
  await until(() => stream !== null);
  const sent = () => host.rpcEvents().filter((e) => e.name === "toast").map((e) => e.data as ToastEvent);
  const toasts = () => sent().map(({ event: _, ...toast }) => toast);

  send({ type: "status", status: current });
  // PA-109: the minutes are counted from now, not from the warning's lead.
  send({ type: "card", card: { type: "booking_warning", starts_at: current.next_booking!.start_at, minutes_before: 60, kind: "booking" } });
  send({ type: "card", card: { type: "still_there", release_at: null } });
  send({ type: "queue_removed", reason: "contact_timeout" });
  send({ type: "booking_cancelled", booking_id: later.id, by: "admin" });
  send({ type: "booking_cancelled", booking_id: 999, by: "maintenance" });
  send({ type: "booking_cancelled", booking_id: thursday.id, by: "maintenance" });
  await until(() => toasts().length === 5);
  expect(toasts().slice(0, 2)).toEqual([
    { message: "A booking starts at 9:30 AM. Your turn ends in 30 minutes.", variant: "warning" },
    { message: "You left the queue: no contact for 2 minutes.", variant: "warning" },
  ]);
  // PA-402: each names its event as the service sent it, the same in every folder's instance.
  const { instance } = (await host.rpcCall("irl", "snapshot", {})) as { instance: number };
  expect(sent()[1]!.event).toEqual({ id: JSON.stringify({ type: "queue_removed", reason: "contact_timeout" }), instance });
  expect(new Set(sent().map((t) => t.event!.id)).size).toBe(5);
  // OpenCode applies the contract's schema, which the fake host does not.
  const allowed = Object.keys(IRL_RPC_CONTRACT.events.toast.schema.properties);
  for (const t of sent()) expect(allowed).toEqual(expect.arrayContaining(Object.keys(t)));
  // The cancelled bookings' toasts wait for the person's bookings, so they may arrive in either order. A booking the
  // list does not hold is named without its time.
  expect(toasts().slice(2)).toContainEqual({ message: "Your booking at 11:00 AM was cancelled by an admin. The time is credited back.", variant: "warning" });
  expect(toasts().slice(2)).toContainEqual({ message: "One of your bookings was cancelled for maintenance. The time is credited back.", variant: "warning" });
  expect(toasts().slice(2)).toContainEqual({ message: "Your booking at Thu 3, 9:00 AM was cancelled for maintenance. The time is credited back.", variant: "warning" });
});

test("F-1: a warning for a booking the status does not list yet still names a booking", () => {
  const s = state();
  expect(s.status?.next_booking).toBeNull();
  const toast = notifyToToast({ type: "card", card: { type: "booking_warning", starts_at: status().now, minutes_before: 5, kind: "booking" } }, s, () => null, NOW);
  expect(toast?.message).toStartWith("A booking starts at");
});

test("a still-there card, a turn's events and a toast without the lab's time zone are not toasts", () => {
  const s = state();
  expect(notifyToToast({ type: "card", card: { type: "still_there", release_at: null } }, s, () => null, NOW)).toBeNull();
  expect(notifyToToast({ type: "offer", expires_at: null }, s, () => null, NOW)).toBeNull();
  expect(notifyToToast({ type: "turn_ended", turn_id: 1, reason: "quiet", grace_until: null }, s, () => null, NOW)).toBeNull();
  // Without a status the lab's zone is unknown: a warning is dropped, a cancelled booking is named without its time.
  const offline = state({ status: null });
  expect(notifyToToast({ type: "card", card: { type: "booking_warning", starts_at: status().now, minutes_before: 5, kind: "booking" } }, offline, () => null, NOW)).toBeNull();
  expect(notifyToToast({ type: "booking_cancelled", booking_id: 1, by: "admin" }, offline, () => status().now, NOW)).toEqual({
    message: "One of your bookings was cancelled by an admin. The time is credited back.",
    variant: "warning",
  });
});

test("the cards' buttons reach the service: I'm here starts the booking, I'm still here answers the card, Release ends it", async () => {
  const t = startTestService();
  cleanups.push(() => t.cleanup());
  const b = t.user("Person B");
  // Person B's booking starts now, so it is reserved for B (S-14).
  seedBooking(t, b.user.id, t.clock.now(), t.clock.now() + 60 * MIN);
  const dataDir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  await createFileStorage(dataDir, t.clock).set("device", b.key);
  const host = createFakeHost({ options: { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION } });
  cleanups.push(
    await createServerSetup({ clock: t.clock, fetch: async (req) => t.app.fetch(req), env: { IRL_DATA_DIR: dataDir }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT })(
      host.ctx,
    ),
  );
  const call = (op: string) => host.rpcCall("irl", "call", { op, input: {} }) as Promise<{ ok: boolean; output?: any; code?: string }>;
  t.setKey(b.key);
  expect((await t.api.status()).machine.reserved?.yours).toBe(true);
  // Nothing is showing a still-there card yet.
  expect(await call("still_here")).toMatchObject({ ok: false });

  expect(await call("here")).toMatchObject({ ok: true, output: { turn: { kind: "booked" } } });
  // 25 quiet minutes later the still-there card shows (S-09).
  t.clock.advance(25 * MIN);
  expect((await t.api.status()).cards.map((c) => c.type)).toContain("still_there");
  const still = await call("still_here");
  expect(still.ok).toBe(true);
  expect(Date.parse(still.output.quiet_release_at)).toBeGreaterThan(t.clock.now());
  expect((await t.api.status()).cards.map((c) => c.type)).not.toContain("still_there");

  expect(await call("release")).toEqual({ ok: true, output: { released: true } });
  expect((await t.api.status()).your_turn).toBeNull();
});

const EVENTS = "/api/client/events";
const BOOKINGS = "/api/client/bookings";
type Window = Awaited<ReturnType<typeof pluginWindow>>;

/** Person B's laptop with no window open yet, and an admin who cancels B's bookings. */
async function laptop() {
  const s = await pluginService(cleanups);
  const admin = { kind: "admin", userId: s.t.user("Person A").user.id } as const;
  const run = async (ms: number) => {
    await flush();
    for (let done = 0; done < ms; done += 250) {
      s.t.clock.advance(250);
      await flush();
    }
  };
  /** A booking of B's, from now plus `from` minutes. */
  const booking = (from: number) => seedBooking(s.t, s.b.user.id, s.t.clock.now() + from * MIN, s.t.clock.now() + (from + 30) * MIN);
  const cancel = (id: number) => s.t.sharing.scheduler.cancelBooking(id, admin, { kind: "setup" });
  /** The streams end and none opens until `back`. */
  const offline = () => {
    s.net.down.add(EVENTS).add("/api/client/status");
    for (const cut of s.cuts.splice(0)) cut();
  };
  const back = () => (s.net.down.delete(EVENTS), s.net.down.delete("/api/client/status"));
  /** Opens a window as the TUI part does, which reads the state once it listens. */
  const open = async () => {
    const w = await pluginWindow(s, cleanups);
    await w.snapshot();
    await settled(run);
    return w;
  };
  return { s, run, booking, cancel, offline, back, open };
}
/** Lets the requests of an opening and the writes of the state file finish. */
async function settled(run: (ms: number) => Promise<void>) {
  for (let i = 0; i < 20; i++) {
    await run(250);
    await Bun.sleep(1);
  }
}
const told = (w: Window, word = "cancelled") => w.host.rpcEvents().filter((e) => e.name === "toast").map((e) => (e.data as ToastEvent).message).filter((m) => m.includes(word));

test("without a memory only a cancelled booking that would lie ahead is told, and later every new one", async () => {
  const { s, run, booking, cancel, offline, back, open } = await laptop();
  const [past, ahead, own, later] = [booking(30), booking(120), booking(200), booking(260)];
  cancel(past.id);
  cancel(ahead.id);
  s.t.sharing.scheduler.cancelBooking(own.id, { kind: "owner", userId: s.b.user.id });
  s.t.clock.advance(60 * MIN);
  const w = await open();
  expect(told(w)).toEqual(["Your booking at 11:00 AM was cancelled by an admin. The time is credited back."]);

  // Cancelled while the laptop sleeps, and read only after its time.
  offline();
  cancel(later.id);
  await run(1000);
  s.t.clock.advance(300 * MIN);
  back();
  await settled(run);
  await settled(run);
  expect(told(w)).toHaveLength(2);
  expect(told(w)[1]).toContain("Your booking at 1:20 PM was cancelled");
});

test("a cancellation told by a live event is not told again, in this window, another folder or after a restart", async () => {
  const { run, booking, cancel, offline, back, open } = await laptop();
  const b = booking(120);
  const [one, two] = [await open(), await open()];
  cancel(b.id);
  await settled(run);
  expect([told(one).length, told(two).length]).toEqual([1, 1]);
  offline();
  await run(1000);
  back();
  await settled(run);
  await settled(run);
  expect([told(one).length, told(two).length]).toEqual([1, 1]);
  expect(told(await open())).toEqual([]);
});

test("instances that open at once tell a missed cancellation with the ID of its live event, by which a window shows it once", async () => {
  const { s, run, booking, cancel } = await laptop();
  const b = booking(120);
  cancel(b.id);
  const windows = [await pluginWindow(s, cleanups), await pluginWindow(s, cleanups)];
  await Promise.all(windows.map((w) => w.snapshot()));
  await settled(run);
  const ids = windows.flatMap((w) => w.host.rpcEvents()).filter((e) => e.name === "toast").map((e) => (e.data as ToastEvent).event?.id);
  expect(new Set(ids)).toEqual(new Set([JSON.stringify({ type: "booking_cancelled", booking_id: b.id, by: "admin" })]));
  expect(windows.every((w) => told(w).length <= 1)).toBe(true);
});

test("bookings that cannot be read disturb nothing and are read at the next opening, and a run without the TUI part tells nobody", async () => {
  const { s, run, booking, cancel, offline, back, open } = await laptop();
  cancel(booking(120).id);
  // `irl run`: nothing listens for a toast.
  const headless = await pluginWindow(s, cleanups);
  await settled(run);
  await headless.cleanup();
  expect(told(headless)).toEqual([]);
  s.net.down.add(BOOKINGS);
  const w = await open();
  expect(await w.snapshot()).toMatchObject({ service: "ok", account: { displayName: "Person B" } });
  expect(told(w)).toEqual([]);
  s.net.down.delete(BOOKINGS);
  offline();
  await run(1000);
  back();
  await settled(run);
  await settled(run);
  expect(told(w)).toHaveLength(1);
});

test("S-12: a missed warning is told from the status, the shortest lead only, and none twice", async () => {
  const { s, run, offline, back, open } = await laptop();
  const w = await open();
  const theirs = seedBooking(s.t, s.t.user("Person C").user.id, s.t.clock.now() + 30 * MIN, s.t.clock.now() + 60 * MIN);
  const chat = async () => expect((await call(s.t.app, "POST", CHAT, { key: s.b.key, body: { model: "irl", messages: [{ role: "user", content: "hello" }] } })).status).toBe(200);
  await chat();
  const at = async (left: number) => {
    while (theirs.start_at - s.t.clock.now() > left) {
      await run(Math.min(MIN, theirs.start_at - s.t.clock.now() - left));
      await chat();
    }
  };
  // The warning of 5 minutes comes as an event, and the statuses after it carry it too.
  await at(4 * MIN);
  await settled(run);
  expect(told(w, "Your turn ends in")).toHaveLength(1);
  offline();
  await at(MIN - 5000);
  back();
  await settled(run);
  await settled(run);
  expect(told(w, "Your turn ends in")).toHaveLength(2);
  expect(told(w, "Your turn ends in 1 minute.")).toHaveLength(1);
  // Another folder's instance that starts now has nothing new to tell.
  expect(told(await open(), "Your turn ends in")).toEqual([]);
});
