import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MACHINE_BUSY_STATUS } from "@irl/shared";
import type { Plugin } from "@opencode/plugin";
import { removeDevice } from "../../../service/src/identity/devices";
import { NOTICE_DEFAULT, USAGE_RULES_DEFAULT } from "../../../service/src/settings";
import { MAX_STREAMS_PER_DEVICE } from "../../../service/src/scheduler/stream-hub";
import { sseCompletion } from "../../../service/test/support/fake-engine";
import { seedUser } from "../../../service/test/support/harness";
import { openStream } from "../../../service/test/support/sharing-harness";
import { flush } from "../../../service/test/support/wait";
import { createFileStorage } from "../../src/core/file-storage";
import * as signIn from "../../src/core/sign-in";
import type { ClientState } from "../../src/core/store";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { trackFileWork } from "../support/file-work";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
let files: ReturnType<typeof trackFileWork>;
beforeEach(() => void (files = trackFileWork()));
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  files.restore();
});

const BASE = "http://127.0.0.1:8787";
const OPTIONS = { service_url: BASE, client_version: TEST_CLIENT_VERSION };
const IRL: Plugin.ModelRef = { id: "irl", providerID: "irl" };
/** Person C's student ID, an account with no device yet. */
const STUDENT_ID = "0000001";

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The real service, with an engine that answers at once and Person C, who has no device, and every request sent. */
function service(opts?: Parameters<typeof startTestService>[0]) {
  const t = startTestService(opts);
  cleanups.push(() => t.cleanup());
  const completion = (sseCompletion("hi") as { events: string[] }).events.join("");
  t.ctx.engine = { chat: async () => new Response(completion, { headers: { "content-type": "text/event-stream" } }) };
  const c = seedUser(t.ctx, { displayName: "Person C", studentId: STUDENT_ID });
  const sent: Array<{ method: string; path: string; body: string }> = [];
  /** Runs before each request reaches the service. */
  /** `reply`, when it answers, stands in for the service. */
  const net = { before: async (_req: Request) => {}, reply: (_req: Request): Response | undefined => undefined };
  const fetch = async (req: Request) => {
    await net.before(req);
    const stand = net.reply(req);
    if (stand) return stand;
    sent.push({ method: req.method, path: new URL(req.url).pathname, body: req.method === "GET" ? "" : await req.clone().text() });
    return t.app.fetch(req);
  };
  return { t, c, sent, fetch, net };
}

/** One TUI window's server part on `dataDir`, with its fake host. */
async function window(s: ReturnType<typeof service>, dataDir: string, options: Record<string, unknown> = OPTIONS, hostname = "laptop", directory = "/work/project") {
  const location = { directory, project: { id: "project", directory, canonical: directory } };
  const host = createFakeHost({ options, location, sessions: [{ id: "ses_root", location: { directory: "/work/project" } }] });
  const cleanup = await createServerSetup({ clock: s.t.clock, fetch: s.fetch, env: { IRL_DATA_DIR: dataDir }, hostname, platform: "darwin", rpc: IRL_RPC_CONTRACT })(
    host.ctx,
  );
  cleanups.push(cleanup);
  const snapshot = () => host.rpcCall("irl", "snapshot", {}) as Promise<ClientState>;
  const call = (op: string, input: unknown) => host.rpcCall("irl", "call", { op, input }) as Promise<{ ok: boolean; output?: any; code?: string; message?: string }>;
  const request = async () => {
    const event: Plugin.SessionHttpRequest = {
      sessionID: "ses_root",
      agent: "build",
      model: IRL,
      kind: "primary",
      request: new Request(`${BASE}/v1/chat/completions`, { method: "POST", body: JSON.stringify({ model: "irl", messages: [{ role: "user", content: "hello" }] }) }),
    };
    await host.fireSession("http.request", event);
    return event.response!;
  };
  return { host, snapshot, call, request, cleanup };
}

/**
 * Moves the clock on by 100 ms once no file work is under way, so a stalled disk never uses up a time limit on the
 * clock, then lets what that started run.
 */
async function step(s: ReturnType<typeof service>): Promise<void> {
  await files.idle();
  s.t.clock.advance(100);
  await flush();
  await Bun.sleep(1);
}

/**
 * Moves the clock on in steps until `cond` holds. After 200 steps (20 seconds on the clock) the clock stands still, so
 * that slow I/O still under way can finish.
 */
async function advanceUntil(s: ReturnType<typeof service>, cond: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    await step(s);
  }
  for (const end = performance.now() + 3000; performance.now() < end; await Bun.sleep(1)) if (await cond()) return;
  throw new Error("the condition did not hold within 20 seconds on the clock");
}

/**
 * Lets at most 5 seconds pass on the clock, then waits with the clock still until `cond` holds, so real I/O that
 * finishes after the last step, such as a state file read, does not move the clock past 5 seconds.
 */
async function withinFiveSeconds(s: ReturnType<typeof service>, cond: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 50 && !(await cond()); i++) await step(s);
  while (!(await cond())) await Bun.sleep(1);
}

/** Lets the clock run for one second. */
async function settle(s: ReturnType<typeof service>): Promise<void> {
  for (let i = 0; i < 10; i++) await step(s);
}

const storage = (s: ReturnType<typeof service>, dir: string) => createFileStorage(dir, s.t.clock);
const devicesOf = (s: ReturnType<typeof service>, userId: number) => s.t.ctx.db.all("SELECT id FROM devices WHERE user_id = ?", userId).length;

test("a successful sign-in stores the key in the state file and never returns it to the TUI", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  expect((await w.snapshot()).service).toBe("signed_out");
  const result = await w.call("sign_in", { student_id: STUDENT_ID });
  expect(result).toEqual({ ok: true, output: { display_name: "Person C", first_device: true } });
  const key = await storage(s, dir).get("device");
  expect(key).toEqual(expect.stringMatching(/^irld_/));
  expect(await storage(s, dir).get("account")).toEqual({ userId: s.c.id, displayName: "Person C", role: "staff" });
  // 9.2: the device name is the host name and the platform is the laptop's.
  expect(JSON.parse(s.sent.find((r) => r.path === "/api/device/enroll")!.body)).toMatchObject({ device_name: "laptop", platform: "macOS" });
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  const state = await w.snapshot();
  expect(state.account).toEqual({ userId: s.c.id, displayName: "Person C", role: "staff", limitedUntil: null });
  expect(s.t.sharing.hub.count()).toBe(1);
  expect(JSON.stringify([result, state, w.host.rpcEvents()])).not.toContain(key as string);
});

test("a failed sign-in returns the service's message and stores nothing", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  const result = await w.call("sign_in", { student_id: "0000009" });
  expect(result.ok).toBe(false);
  expect(result.code).toBe("enrollment_failed");
  expect(result.message).toBe("Enrollment failed. Check the student ID, and enter a one-time code if your account requires one.");
  expect(await storage(s, dir).get("device")).toBeUndefined();
  expect(await storage(s, dir).get("account")).toBeUndefined();
  expect((await w.snapshot()).service).toBe("signed_out");
});

test("a code is sent only when one was typed", async () => {
  const s = service();
  const w = await window(s, tempDir());
  await w.call("sign_in", { student_id: "0000009", code: "" });
  await w.call("sign_in", { student_id: "0000009", code: "  " });
  await w.call("sign_in", { student_id: "0000009", code: "ABC123" });
  const bodies = s.sent.filter((r) => r.path === "/api/device/enroll").map((r) => JSON.parse(r.body));
  expect(bodies.map((b) => b.code)).toEqual([undefined, undefined, "ABC123"]);
  expect(bodies.every((b) => !("code" in b) || b.code === "ABC123")).toBe(true);
});

test("only an account's first device is greeted as new, and the notice and the usage rules can be read", async () => {
  const s = service();
  const first = await window(s, tempDir());
  expect((await first.call("sign_in", { student_id: STUDENT_ID })).output).toEqual({ display_name: "Person C", first_device: true });
  expect((await first.snapshot()).greeting).toEqual({ text: "Hello, Person C", typing: true });
  expect(await first.call("notice", {})).toEqual({ ok: true, output: { notice: NOTICE_DEFAULT, usage_rules: USAGE_RULES_DEFAULT } });
  // A second laptop is not the account's first device.
  s.t.clock.advance(60_000);
  const second = await window(s, tempDir());
  expect((await second.call("sign_in", { student_id: STUDENT_ID })).output).toEqual({ display_name: "Person C", first_device: false });
  expect((await second.snapshot()).greeting).toEqual({ text: "Hello again, Person C", typing: true });
});

test("a new-device notice shows once and is acknowledged", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  s.t.clock.advance(60_000);
  const other = s.t.secondDevice(a.user.id);
  const w = await window(s, dir);
  // Read with the account when the stream opens.
  await advanceUntil(s, async () => (await w.snapshot()).deviceNotices.length === 1);
  // The stream then delivers the same notice: it is not shown twice.
  expect(s.t.sharing.hub.count()).toBe(1);
  s.t.sharing.hub.tick();
  await settle(s);
  expect((await w.snapshot()).deviceNotices.map((d) => d.id)).toEqual([other.device.id]);
  expect(await w.call("ack_device_notices", {})).toEqual({ ok: true, output: {} });
  const ack = s.sent.find((r) => r.path === "/api/client/device-notices/ack")!;
  expect(JSON.parse(ack.body)).toEqual({ through: new Date(other.device.enrolled_at).toISOString() });
  expect((await w.snapshot()).deviceNotices).toEqual([]);
  s.t.setKey(a.key);
  expect((await s.t.api.deviceNotices()).notices).toEqual([]);
});

test("a device enrolled while the window is connected arrives over the stream, once", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok" && s.sent.some((r) => r.path === "/api/client/device-notices"));
  const reads = s.sent.filter((r) => r.path === "/api/client/device-notices").length;
  const other = s.t.secondDevice(a.user.id);
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).deviceNotices.length === 1);
  s.t.sharing.hub.tick();
  await settle(s);
  expect((await w.snapshot()).deviceNotices.map((d) => d.id)).toEqual([other.device.id]);
  // It came over the stream, not from a read of the notices.
  expect(s.sent.filter((r) => r.path === "/api/client/device-notices").length).toBe(reads);
});

test("PA-111: two pending notices each get their own acknowledgement, oldest first", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  s.t.clock.advance(60_000);
  const x = s.t.secondDevice(a.user.id);
  s.t.clock.advance(60_000);
  const y = s.t.secondDevice(a.user.id);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).deviceNotices.length === 2);
  expect((await w.snapshot()).deviceNotices.map((d) => d.id)).toEqual([x.device.id, y.device.id]);
  // "It was me" on the card for X acknowledges X only: Y keeps its own card.
  await w.call("ack_device_notices", {});
  expect((await w.snapshot()).deviceNotices.map((d) => d.id)).toEqual([y.device.id]);
  s.t.setKey(a.key);
  expect((await s.t.api.deviceNotices()).notices.map((d) => d.id)).toEqual([y.device.id]);
  await w.call("ack_device_notices", {});
  expect((await w.snapshot()).deviceNotices).toEqual([]);
  const acks = s.sent.filter((r) => r.path === "/api/client/device-notices/ack").map((r) => JSON.parse(r.body).through);
  expect(acks).toEqual([new Date(x.device.enrolled_at).toISOString(), new Date(y.device.enrolled_at).toISOString()]);
});

test("client_too_old shows the update dialog and stops sending", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  // Setup reports ok from the models reply. The stream's own requests, which read the key from the file first, are
  // done once the device notices are asked for at its opening, so none of them reaches the service after the 426.
  await advanceUntil(s, async () => s.sent.some((r) => r.path === "/api/client/device-notices"));
  s.t.ctx.settings.set("client.min_version", "9.0.0", { kind: "setup" });
  expect((await w.request()).status).toBe(426);
  const state = await w.snapshot();
  // The TUI shows the update dialog while the state says so.
  expect(state.service).toBe("client_too_old");
  await advanceUntil(s, async () => s.t.sharing.hub.count() === 0);
  const before = s.sent.length;
  const local = await w.request();
  expect(local.status).toBe(400);
  expect((await local.json()).error).toEqual({ code: "client_too_old", message: "Update: restart irl or run irl-update. The lab's model is paused until then." });
  s.t.clock.advance(60_000);
  await flush();
  expect(s.sent.length).toBe(before);
  // The key is kept: the installer updates the client, not the device.
  expect(await storage(s, dir).get("device")).toBe(a.key);
});

test("account_disabled clears the key and returns to signed out", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  await storage(s, dir).set("account", { userId: a.user.id, displayName: "Person A", role: "staff" });
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  removeDevice(s.t.ctx, a.device.id, { kind: "setup" });
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).service === "signed_out");
  const state = await w.snapshot();
  expect(state.account).toBeNull();
  expect(state.greeting).toBeNull();
  expect(await storage(s, dir).get("device")).toBeUndefined();
  expect(await storage(s, dir).get("account")).toBeUndefined();
});

test("two windows: a sign-in in one is adopted by the other without a second enrollment", async () => {
  const s = service();
  const dir = tempDir();
  const one = await window(s, dir);
  const two = await window(s, dir);
  expect(await one.call("sign_in", { student_id: STUDENT_ID })).toMatchObject({ ok: true });
  // The account arrives from the service after the key is adopted, so both are waited for, within the same 5 seconds.
  await withinFiveSeconds(s, async () => {
    const st = await two.snapshot();
    return st.service === "ok" && st.account?.displayName === "Person C";
  });
  // PA-111: the window's own dialog, still open, adopts the same key, and the window stays connected.
  expect(await two.call("sign_in", { student_id: STUDENT_ID })).toEqual({ ok: true, output: { display_name: "Person C", first_device: false } });
  expect((await two.snapshot()).service).toBe("ok");
  await settle(s);
  expect((await two.snapshot()).service).toBe("ok");
  expect(s.t.sharing.hub.count()).toBe(2);
  expect(devicesOf(s, s.c.id)).toBe(1);
  expect(s.sent.filter((r) => r.path === "/api/device/enroll").length).toBe(1);
});

test("two windows: account_disabled in one does not remove a key the other stored since", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  // The old device is removed. While this window's next request with the old key is on its way, another window signs
  // in again and stores a new key.
  const other = s.t.secondDevice(a.user.id);
  removeDevice(s.t.ctx, a.device.id, { kind: "setup" });
  let stored = false;
  s.net.before = async (req) => {
    if (stored || req.headers.get("authorization") !== `Bearer ${a.key}`) return;
    stored = true;
    await storage(s, dir).set("device", other.key);
  };
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => stored && (await w.snapshot()).account !== null && s.t.sharing.hub.count() === 1);
  await settle(s);
  // PA-111: the refusal was checked against the stored key, which the service accepts: kept, with no sign-out.
  expect(states(w)).not.toContain("signed_out");
  expect(await storage(s, dir).get("device")).toBe(other.key);
  expect((await w.snapshot()).service).toBe("ok");
});

test("a sign-in after a sign-out runs one stream, not two", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  expect(await w.call("sign_in", { student_id: STUDENT_ID })).toMatchObject({ ok: true });
  await advanceUntil(s, async () => s.t.sharing.hub.count() === 1);
  const device = s.t.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE user_id = ?", s.c.id)!;
  removeDevice(s.t.ctx, device.id, { kind: "setup" });
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).service === "signed_out");
  expect(await w.call("sign_in", { student_id: STUDENT_ID })).toMatchObject({ ok: true, output: { first_device: false } });
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  // Several reconnect and poll periods later there is still one stream.
  for (let i = 0; i < 30; i++) {
    s.t.clock.advance(1000);
    await flush();
    await Bun.sleep(1);
  }
  expect(s.t.sharing.hub.count()).toBe(1);
});

test("PA-79: a newer recommended version shows one toast per start", async () => {
  for (const [recommended, expected] of [
    ["0.4.0", "0.4.0"],
    ["0.10.0", "0.10.0"],
    ["0.3.0", null],
    ["0.2.9", null],
  ] as const) {
    const s = service({ settings: { "client.recommended_version": recommended } });
    const dir = tempDir();
    await storage(s, dir).set("device", s.t.user("Person A").key);
    const w = await window(s, dir);
    // The version is read with the account, before the device notices.
    await advanceUntil(s, async () => s.sent.some((r) => r.path === "/api/client/device-notices"));
    // The TUI shows the toast once per start, when it first sees the version in the state.
    expect((await w.snapshot()).updateAvailable).toBe(expected);
  }
});

test("the student ID is not in any stored value, event or log", async () => {
  const logged: unknown[] = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    const spy = spyOn(console, m).mockImplementation((...args: unknown[]) => void logged.push(args));
    cleanups.push(() => spy.mockRestore());
  }
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  await w.call("sign_in", { student_id: "0000009" });
  await w.call("sign_in", { student_id: STUDENT_ID });
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  const stored = readFileSync(join(dir, "state.json"), "utf8");
  expect(stored).not.toContain(STUDENT_ID);
  expect(stored).not.toContain("0000009");
  const seen = JSON.stringify([await w.snapshot(), w.host.rpcEvents(), logged]);
  expect(seen).not.toContain(STUDENT_ID);
  expect(seen).not.toContain("0000009");
});

test("after a first sign-in the published limits are fetched and applied", async () => {
  const s = service();
  const w = await window(s, tempDir());
  expect((await w.snapshot()).limits).toBeNull();
  await w.call("sign_in", { student_id: STUDENT_ID });
  await advanceUntil(s, async () => (await w.snapshot()).limits !== null);
  expect((await w.snapshot()).limits).toEqual({ context: 32_768, output: 4096 });
  expect(w.host.reloads()).toBeGreaterThanOrEqual(1);
});

test("greeting_typing false reaches the TUI through the state", async () => {
  const s = service();
  const dir = tempDir();
  await storage(s, dir).set("device", s.t.user("Person A").key);
  const w = await window(s, dir, { ...OPTIONS, greeting_typing: false });
  await advanceUntil(s, async () => (await w.snapshot()).greeting !== null);
  expect((await w.snapshot()).greeting).toEqual({ text: "Hello again, Person A", typing: false });
});

test("PA-90: the stored display name greets at once, and the greeting stays until the first IRL request", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  await storage(s, dir).set("account", { userId: a.user.id, displayName: "Person A", role: "staff" });
  // The service cannot be reached: the stored name is used.
  const offline = createFakeHost({ options: OPTIONS });
  const running = createServerSetup({ clock: s.t.clock, fetch: () => Promise.reject(new TypeError("network down")), env: { IRL_DATA_DIR: dir }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT })(offline.ctx);
  cleanups.push(await running);
  const state = (await offline.rpcCall("irl", "snapshot", {})) as ClientState;
  expect(state.service).toBe("unreachable");
  expect(state.greeting).toEqual({ text: "Hello again, Person A", typing: true });
  expect(state.account?.displayName).toBe("Person A");

  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  await w.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  expect((await w.snapshot()).greeting).not.toBeNull();
  expect((await w.request()).status).toBe(200);
  expect((await w.snapshot()).greeting).toBeNull();
});

test("PA-78: a laptop that has greeted this account once says Hello again, even after its first enrollment", async () => {
  const s = service();
  const dir = tempDir();
  await storage(s, dir).set(`greeted:${s.c.id}`, true);
  const w = await window(s, dir);
  expect((await w.call("sign_in", { student_id: STUDENT_ID })).output).toEqual({ display_name: "Person C", first_device: false });
  expect((await w.snapshot()).greeting?.text).toBe("Hello again, Person C");
  // The window takes an account without a greeting as greeted, so no state before the first request may show one.
  const named = w.host.rpcEvents().filter((e) => e.name === "state").map((e) => e.data as ClientState).filter((s) => s.account !== null);
  expect(named.length).toBeGreaterThan(0);
  for (const s of named) expect(s.greeting).not.toBeNull();
});

/** A refusal of the key from one reply, as a request sent with an older key gets it. */
const staleRefusal = (s: ReturnType<typeof service>) => {
  let once = true;
  s.net.reply = (req) => {
    if (!once || new URL(req.url).pathname !== "/api/client/release") return undefined;
    once = false;
    return Response.json({ error: { code: "account_disabled", message: "This device was removed." } }, { status: 401 });
  };
};
const states = (w: Awaited<ReturnType<typeof window>>) => w.host.rpcEvents().filter((e) => e.name === "state").map((e) => (e.data as ClientState).service);

test("PA-111: a refusal of a key the service still accepts keeps the key, with no sign-out", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  staleRefusal(s);
  const before = states(w).length;
  expect((await w.call("release", {})).code).toBe("account_disabled");
  await settle(s);
  expect(states(w).slice(before)).not.toContain("signed_out");
  expect((await w.snapshot()).service).toBe("ok");
  expect(await storage(s, dir).get("device")).toBe(a.key);
  expect(s.t.sharing.hub.count()).toBe(1);
});

test("PA-111: a stale refusal after a new sign-in keeps the new key", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  await w.call("sign_in", { student_id: STUDENT_ID });
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  const first = s.t.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE user_id = ?", s.c.id)!;
  removeDevice(s.t.ctx, first.id, { kind: "setup" });
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).service === "signed_out");
  expect(await storage(s, dir).get("device")).toBeUndefined();
  await w.call("sign_in", { student_id: STUDENT_ID });
  const fresh = await storage(s, dir).get("device");
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  // A reply to a request sent with the removed key arrives now.
  staleRefusal(s);
  const before = states(w).length;
  await w.call("release", {});
  await settle(s);
  expect(states(w).slice(before)).not.toContain("signed_out");
  expect(await storage(s, dir).get("device")).toBe(fresh);
  expect((await w.snapshot()).service).toBe("ok");
});

test("the greeting stays ended when the stream reconnects after the first IRL request", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).greeting !== null);
  expect((await w.request()).status).toBe(200);
  expect((await w.snapshot()).greeting).toBeNull();
  const reads = s.sent.filter((r) => r.path === "/api/client/me").length;
  // As many newer streams of the same device as the service allows close this window's, which reconnects and reads the account again.
  const others: Array<{ close(): void }> = [];
  for (let i = 0; i < MAX_STREAMS_PER_DEVICE; i++) others.push(await openStream(s.t, a.key));
  cleanups.push(() => others.forEach((o) => o.close()));
  await advanceUntil(s, async () => s.sent.filter((r) => r.path === "/api/client/me").length > reads);
  await settle(s);
  expect((await w.snapshot()).greeting).toBeNull();
});

test("PA-112: another person's first sign-in on a laptop someone else used still gets Hello and the notice", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  expect((await w.call("sign_in", { student_id: STUDENT_ID })).output).toEqual({ display_name: "Person C", first_device: true });
  // Person C's device is removed and Person D, new to the lab, signs in on the same laptop.
  const d = seedUser(s.t.ctx, { displayName: "Person D", studentId: "0000002" });
  const device = s.t.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE user_id = ?", s.c.id)!;
  removeDevice(s.t.ctx, device.id, { kind: "setup" });
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).service === "signed_out");
  expect((await w.call("sign_in", { student_id: "0000002" })).output).toEqual({ display_name: "Person D", first_device: true });
  expect((await w.snapshot()).greeting?.text).toBe("Hello, Person D");
  expect(await storage(s, dir).get(`greeted:${d.id}`)).toBe(true);
});

test("9.2: the device name is the host name cut to 64 characters", async () => {
  const s = service();
  const w = await window(s, tempDir(), OPTIONS, "h".repeat(80));
  await w.call("sign_in", { student_id: STUDENT_ID });
  expect(JSON.parse(s.sent.find((r) => r.path === "/api/device/enroll")!.body).device_name).toBe("h".repeat(64));
});

test("a refusal of the old key while a newer one is being stored adopts the newer key, with no sign-out", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  const other = s.t.secondDevice(a.user.id);
  removeDevice(s.t.ctx, a.device.id, { kind: "setup" });
  // The check of the old key is in flight when another window stores its new key.
  let stored = false;
  s.net.before = async (req) => {
    if (stored || new URL(req.url).pathname !== "/api/client/me" || req.headers.get("authorization") !== `Bearer ${a.key}`) return;
    stored = true;
    await storage(s, dir).set("device", other.key);
  };
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => stored && (await w.snapshot()).service === "ok" && s.t.sharing.hub.count() === 1);
  await settle(s);
  expect(states(w)).not.toContain("signed_out");
  expect(await storage(s, dir).get("device")).toBe(other.key);
  expect((await w.snapshot()).service).toBe("ok");
});

test("a sign-in finds a key another window stored after its own check, and adopts it without enrolling", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  const w = await window(s, dir);
  // Once the window is signed out, a removed key is stored, and another window stores a working one while this window
  // checks the removed one.
  const old = s.t.secondDevice(a.user.id);
  removeDevice(s.t.ctx, old.device.id, { kind: "setup" });
  await storage(s, dir).set("device", old.key);
  let stored = false;
  s.net.before = async (req) => {
    if (stored || new URL(req.url).pathname !== "/api/client/me" || req.headers.get("authorization") !== `Bearer ${old.key}`) return;
    stored = true;
    await storage(s, dir).set("device", a.key);
  };
  expect(await w.call("sign_in", { student_id: "0000000" })).toEqual({ ok: true, output: { display_name: "Person A", first_device: false } });
  expect(stored).toBe(true);
  expect(s.sent.filter((r) => r.path === "/api/device/enroll")).toEqual([]);
  expect(await storage(s, dir).get("device")).toBe(a.key);
});

test("PA-402: a request made right after another folder's instance signed in adopts the key, even when it is held", async () => {
  const s = service();
  const dir = tempDir();
  const one = await window(s, dir);
  const two = await window(s, dir);
  expect((await one.call("sign_in", { student_id: STUDENT_ID })).ok).toBe(true);
  expect((await two.snapshot()).service).toBe("signed_out");
  const before = states(two).length;
  s.net.reply = (req) =>
    new URL(req.url).pathname === "/v1/chat/completions" ? Response.json({ error: { code: "machine_busy", message: "In use." } }, { status: MACHINE_BUSY_STATUS }) : undefined;
  void two.request();
  // No time passes on the clock, so the 5-second check of the state file does not help.
  while ((await two.snapshot()).hold === null) await Bun.sleep(1);
  expect(states(two).slice(before)).not.toContain("signed_out");
  while ((await two.snapshot()).account?.userId !== s.c.id) await Bun.sleep(1);
  // PA-90: that request ended the greeting.
  expect((await two.snapshot()).greeting).toBeNull();
});

test("PA-402: a request cancelled in one folder leaves the queue only once none waits in the other", async () => {
  const s = service();
  const dir = tempDir();
  await storage(s, dir).set("device", s.t.user("Person A").key);
  let leaves = 0;
  s.net.reply = (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/v1/chat/completions") return Response.json({ error: { code: "machine_busy", message: "In use." } }, { status: MACHINE_BUSY_STATUS });
    // Without a status, nothing but the test ends the wait.
    if (path === "/api/client/status") return new Response(null, { status: 503 });
    if (path !== "/api/client/queue") return undefined;
    if (req.method === "POST") return Response.json({ position: 1, offered: false });
    leaves++;
    return Response.json({ left: true });
  };
  const one = await window(s, dir);
  const two = await window(s, dir, OPTIONS, "laptop", "/work/two");
  for (const w of [one, two]) {
    await w.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
    void w.request();
    while ((await w.snapshot()).hold?.mode !== "waiting") await Bun.sleep(1);
  }
  await one.call("cancel_hold", {});
  expect([leaves, (await two.snapshot()).hold?.mode]).toEqual([0, "waiting"]);
  await two.call("cancel_hold", {});
  expect(leaves).toBe(1);
});

test("PA-443: a folder's instance that ends leaves its held request to the one that still runs the step", async () => {
  const s = service();
  const dir = tempDir();
  await storage(s, dir).set("device", s.t.user("Person A").key);
  let leaves = 0;
  s.net.reply = (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/v1/chat/completions") return Response.json({ error: { code: "machine_busy", message: "In use." } }, { status: MACHINE_BUSY_STATUS });
    if (path === "/api/client/status") return new Response(null, { status: 503 });
    if (path !== "/api/client/queue") return undefined;
    if (req.method === "POST") return Response.json({ position: 1, offered: false });
    leaves++;
    return Response.json({ left: true });
  };
  const mode = async (w: Awaited<ReturnType<typeof window>>) => (await w.snapshot()).hold?.mode;
  const one = await window(s, dir);
  await one.host.fireSession("prompt", { sessionID: "ses_root", messageID: "msg_1", prompt: { text: "hello" }, delivery: "steer" });
  const answer = one.request();
  while ((await mode(one)) !== "waiting") await Bun.sleep(1);
  const two = await window(s, dir);
  expect([await mode(one), await mode(two)]).toEqual([undefined, "waiting"]);
  await two.cleanup();
  expect([await mode(one), leaves]).toEqual(["waiting", 0]);
  await one.cleanup();
  expect([(await answer).status, leaves]).toEqual([400, 1]);
});

test("PA-402: an instance built again for a folder has a later number, in its states and its snapshot", async () => {
  const s = service();
  const dir = tempDir();
  const numbers: number[] = [];
  for (let i = 0; i < 2; i++) {
    const w = await window(s, dir);
    const { instance } = (await w.snapshot()) as ClientState & { instance: number };
    await w.call("sign_in", { student_id: STUDENT_ID });
    // The first stream keeps the limits. On this clock the next instance would wait for that write without end.
    while ((await storage(s, dir).get("limits")) === undefined) await Bun.sleep(1);
    for (const e of w.host.rpcEvents().filter((e) => e.name === "state")) expect((e.data as { instance: number }).instance).toBe(instance);
    numbers.push(instance);
  }
  expect(numbers[1]!).toBeGreaterThan(numbers[0]!);
});

test("a disposed window does not start its live status again when a key check settles", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  // A refusal starts a check of the stored key, whose answer arrives after the window closed.
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  s.net.before = async (req) => {
    if (new URL(req.url).pathname === "/api/client/me") await gate;
  };
  staleRefusal(s);
  void w.call("release", {});
  await settle(s);
  await w.cleanup();
  await advanceUntil(s, async () => s.t.sharing.hub.count() === 0);
  release();
  await settle(s);
  for (let i = 0; i < 5; i++) await settle(s);
  expect(s.t.sharing.hub.count()).toBe(0);
  expect(s.sent.filter((r) => r.path === "/api/client/events").length).toBe(1);
});

test("a 426 that reaches only a model request pauses the lab's model, the stream still open", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  s.net.reply = (req) =>
    new URL(req.url).pathname === "/v1/chat/completions" ? Response.json({ error: { code: "client_too_old", message: "Update." } }, { status: 426 }) : undefined;
  expect((await w.request()).status).toBe(426);
  expect((await w.snapshot()).service).toBe("client_too_old");
  // The live status stopped: a status the service pushes for this person no longer arrives.
  await advanceUntil(s, async () => s.t.sharing.hub.count() === 0);
  s.t.setKey(a.key);
  await s.t.api.joinQueue();
  await settle(s);
  expect((await w.snapshot()).service).toBe("client_too_old");
  expect(s.t.sharing.hub.count()).toBe(0);
});

test("a 426 that reaches only an RPC operation pauses the lab's model, the stream still open", async () => {
  const s = service();
  const dir = tempDir();
  await storage(s, dir).set("device", s.t.user("Person A").key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  s.net.reply = (req) =>
    new URL(req.url).pathname === "/api/client/release" ? Response.json({ error: { code: "client_too_old", message: "Update." } }, { status: 426 }) : undefined;
  expect((await w.call("release", {})).code).toBe("client_too_old");
  expect((await w.snapshot()).service).toBe("client_too_old");
});

test("PA-111: a notice pending at start and one delivered later are acknowledged oldest first", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  s.t.clock.advance(60_000);
  const x = s.t.secondDevice(a.user.id);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).deviceNotices.length === 1);
  const y = s.t.secondDevice(a.user.id);
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).deviceNotices.length === 2);
  expect((await w.snapshot()).deviceNotices.map((n) => n.id)).toEqual([x.device.id, y.device.id]);
  await w.call("ack_device_notices", {});
  const ack = s.sent.find((r) => r.path === "/api/client/device-notices/ack")!;
  expect(JSON.parse(ack.body)).toEqual({ through: new Date(x.device.enrolled_at).toISOString() });
  expect((await w.snapshot()).deviceNotices.map((n) => n.id)).toEqual([y.device.id]);
});

test("a 401 on a model request signs out and stops the stream, and a key stored later is adopted within 5 seconds", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok");
  // The service refuses the key on a model request and on the check, while its stream stays open on the service's side.
  let refusing = true;
  s.net.reply = (req) =>
    refusing && ["/v1/chat/completions", "/api/client/me"].includes(new URL(req.url).pathname)
      ? Response.json({ error: { code: "account_disabled", message: "This device was removed." } }, { status: 401 })
      : undefined;
  expect((await w.request()).status).toBe(401);
  await advanceUntil(s, async () => (await w.snapshot()).service === "signed_out");
  refusing = false;
  // No tick of the hub has run: the window closed its own stream.
  await advanceUntil(s, async () => s.t.sharing.hub.count() === 0);
  expect(await storage(s, dir).get("device")).toBeUndefined();
  // Another window signs in and stores a working key.
  await storage(s, dir).set("device", s.t.secondDevice(a.user.id).key);
  await withinFiveSeconds(s, async () => (await w.snapshot()).service === "ok");
});

test("an adopted key shows no account until the service names it, so a stored account of an earlier key is never shown", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  // Another window stores Person B's key, while the stored account is still Person C's from before.
  const b = s.t.user("Person B");
  await storage(s, dir).set("account", { userId: s.c.id, displayName: "Person C", role: "staff" });
  await storage(s, dir).set("device", b.key);
  await advanceUntil(s, async () => (await w.snapshot()).account?.displayName === "Person B");
  const states = w.host.rpcEvents().filter((e) => e.name === "state").map((e) => e.data as ClientState);
  expect(states.some((st) => st.account?.userId === s.c.id)).toBe(false);
});

test("a refusal of the old key while another person's key is being stored shows no account until the new key's is read", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).account?.userId === a.user.id && (await w.snapshot()).service === "ok");
  // Person C, on a device of their own.
  const b = { user: s.c, ...s.t.secondDevice(s.c.id) };
  removeDevice(s.t.ctx, a.device.id, { kind: "setup" });
  // The check of the old key is in flight when another window signs Person B in.
  let mark = -1;
  s.net.before = async (req) => {
    if (mark >= 0 || new URL(req.url).pathname !== "/api/client/me" || req.headers.get("authorization") !== `Bearer ${a.key}`) return;
    mark = w.host.rpcEvents().length;
    await storage(s, dir).set("device", b.key);
  };
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => mark >= 0 && (await w.snapshot()).account?.userId === b.user.id);
  const after = w.host.rpcEvents().slice(mark).filter((e) => e.name === "state").map((e) => e.data as ClientState);
  // From the moment the window takes Person B's key, Person A's account is not shown again.
  const adopted = after.findIndex((st) => st.service === "connecting");
  expect(adopted).toBeGreaterThanOrEqual(0);
  expect(after.slice(adopted).some((st) => st.account?.userId === a.user.id)).toBe(false);
});

test("a key another window stored in place of this window's is adopted at the next request, with its own account, stream and notices", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  // Person A has a new-device notice pending.
  s.t.clock.advance(60_000);
  const notice = s.t.secondDevice(a.user.id);
  const w = await window(s, dir);
  await advanceUntil(s, async () => {
    const st = await w.snapshot();
    return st.account?.userId === a.user.id && st.service === "ok" && st.status !== null && st.deviceNotices.length === 1;
  });
  const b = { user: s.c, ...s.t.secondDevice(s.c.id) };
  await storage(s, dir).set("device", b.key);
  const mark = w.host.rpcEvents().length;
  let sentWith = null as string | null;
  const streams: Array<string | null> = [];
  s.net.before = async (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/v1/chat/completions") sentWith = req.headers.get("authorization");
    if (path === "/api/client/events") streams.push(req.headers.get("authorization"));
  };
  expect((await w.request()).status).toBe(200);
  await advanceUntil(s, async () => {
    const st = await w.snapshot();
    return st.account?.userId === b.user.id && st.service === "ok" && s.t.sharing.hub.count() === 1 && streams.length > 0;
  });
  // The live status opened again with the new key, and the old one's stream closed.
  expect(streams).toEqual([`Bearer ${b.key}`]);
  const after = w.host.rpcEvents().slice(mark).filter((e) => e.name === "state").map((e) => e.data as ClientState);
  // From the moment the window takes Person C's key, Person A's account is not shown again.
  const adopted = after.findIndex((st) => st.service === "connecting");
  expect(adopted).toBeGreaterThanOrEqual(0);
  expect(after.slice(adopted).some((st) => st.account?.userId === a.user.id)).toBe(false);
  // Nothing else of Person A's stays: the status, the greeting and the notice are cleared with the account.
  expect(after[adopted]).toMatchObject({ status: null, greeting: null, deviceNotices: [] });
  expect(after.slice(adopted).some((st) => st.deviceNotices.some((n) => n.id === notice.device.id))).toBe(false);
  expect(sentWith).toBe(`Bearer ${b.key}`);
  // So Person A's notice is never acknowledged with Person C's key.
  expect(await w.call("ack_device_notices", {})).toEqual({ ok: true, output: {} });
  expect(s.sent.some((r) => r.path === "/api/client/device-notices/ack")).toBe(false);
});

/** Every write of the state file fails while a folder stands in the place of its lock, as with a full disk. */
function unwritable(dir: string) {
  mkdirSync(join(dir, "state.lock"));
  return () => rmdirSync(join(dir, "state.lock"));
}

test("a refused key that cannot be removed from the state file signs the window out, and is not tried again", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  const w = await window(s, dir);
  await advanceUntil(s, async () => (await w.snapshot()).service === "ok" && s.sent.some((r) => r.path === "/api/client/device-notices"));
  const repair = unwritable(dir);
  removeDevice(s.t.ctx, a.device.id, { kind: "setup" });
  const before = s.sent.length;
  s.t.sharing.hub.tick();
  await advanceUntil(s, async () => (await w.snapshot()).service === "signed_out");
  for (let i = 0; i < 15; i++) await settle(s);
  // One check of the key and the few requests around it, and none while the window reads the file every 5 seconds.
  expect(s.sent.length - before).toBeLessThan(8);
  expect(states(w).slice(states(w).indexOf("signed_out"))).not.toContain("connecting");
  // A model request asks the person to sign in, and sends nothing with that key.
  const sent = s.sent.length;
  expect((await w.request()).status).toBe(401);
  expect(s.sent.length).toBe(sent);
  expect(w.host.rpcEvents().filter((e) => e.name === "ask").map((e) => e.data)).toContainEqual({ kind: "sign_in", data: {} });
  expect((await w.snapshot()).service).toBe("signed_out");
  // A key that another window stores is still picked up.
  repair();
  await storage(s, dir).set("device", s.t.secondDevice(a.user.id).key);
  await withinFiveSeconds(s, async () => (await w.snapshot()).service === "ok");
});

test("a device whose key cannot be stored is removed again, and the next sign-in leaves one device", async () => {
  const s = service();
  const dir = tempDir();
  const w = await window(s, dir);
  const repair = unwritable(dir);
  let failed: { ok: boolean } | null = null;
  void w.call("sign_in", { student_id: STUDENT_ID }).then((r) => (failed = r));
  await advanceUntil(s, async () => failed !== null);
  expect(failed!.ok).toBe(false);
  expect(s.sent.filter((r) => r.path === "/api/device/enroll").length).toBe(1);
  expect(devicesOf(s, s.c.id)).toBe(0);
  expect((await w.snapshot()).service).toBe("signed_out");
  repair();
  expect(await w.call("sign_in", { student_id: STUDENT_ID })).toMatchObject({ ok: true });
  expect(devicesOf(s, s.c.id)).toBe(1);
});

/** Two windows sign in, and neither is enrolled before both have found no key. */
async function signInTogether(s: ReturnType<typeof service>) {
  // The windows' answers name only an internal error, so the cause is kept for the message of a failed test.
  const thrown: string[] = [];
  const { createAccount } = signIn;
  const spy = spyOn(signIn, "createAccount").mockImplementation((d) => {
    const account = createAccount(d);
    return { ...account, signIn: (input) => account.signIn(input).catch((e: unknown) => (thrown.push(String(e)), Promise.reject(e))) };
  });
  cleanups.push(() => spy.mockRestore());
  const dir = tempDir();
  const windows = [await window(s, dir), await window(s, dir)];
  let waiting = 0;
  let open: () => void = () => {};
  const both = new Promise<void>((resolve) => (open = resolve));
  s.net.before = async (req) => {
    if (new URL(req.url).pathname !== "/api/device/enroll") return;
    if (++waiting === 2) open();
    await both;
  };
  let results: Array<{ ok: boolean }> | null = null;
  void Promise.all(windows.map((w) => w.call("sign_in", { student_id: STUDENT_ID }))).then((r) => (results = r));
  await advanceUntil(s, async () => results !== null);
  expect({ thrown, ok: results!.map((r) => r.ok) }).toEqual({ thrown: [], ok: [true, true] });
  return windows;
}

test("two windows that sign in at the same moment leave one device, whose key both use", async () => {
  const s = service();
  const windows = await signInTogether(s);
  expect(devicesOf(s, s.c.id)).toBe(1);
  await advanceUntil(s, async () => (await Promise.all(windows.map((w) => w.snapshot()))).every((v) => v.service === "ok" && v.account?.displayName === "Person C"));
  await settle(s);
  for (const w of windows) expect((await w.snapshot()).service).toBe("ok");
});

test("two windows that sign in at the same moment both succeed while the disk stalls", async () => {
  const s = service();
  files.stallOnce();
  await signInTogether(s);
});

test("two windows that sign in at the same moment both succeed while Windows holds the state file", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  cleanups.push(() => void Object.defineProperty(process, "platform", platform));
  const s = service();
  let tries = 0;
  files.before = async (operation) => {
    if (operation === "rename" && ++tries <= 3) throw Object.assign(new Error("held"), { code: "EPERM" });
  };
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  await signInTogether(s);
  expect(tries).toBeGreaterThan(3);
});

test("a notice goes with its device, and one confirmed in another window goes at the next opening of the stream", async () => {
  const s = service();
  const dir = tempDir();
  const a = s.t.user("Person A");
  await storage(s, dir).set("device", a.key);
  s.t.clock.advance(60_000);
  const [x, y] = [s.t.secondDevice(a.user.id), s.t.secondDevice(a.user.id)];
  const w = await window(s, dir);
  const notices = async () => (await w.snapshot()).deviceNotices.map((d) => d.id);
  await advanceUntil(s, async () => (await notices()).length === 2);
  expect(await w.call("remove_device", { user_id: a.user.id, id: x.device.id })).toMatchObject({ ok: true });
  expect(await notices()).toEqual([y.device.id]);
  const other = await window(s, dir);
  await advanceUntil(s, async () => (await other.snapshot()).deviceNotices.length === 1);
  await other.call("ack_device_notices", {});
  expect(await notices()).toEqual([y.device.id]);
  const others: Array<{ close(): void }> = [];
  for (let i = 0; i < MAX_STREAMS_PER_DEVICE; i++) others.push(await openStream(s.t, a.key));
  cleanups.push(() => others.forEach((o) => o.close()));
  await advanceUntil(s, async () => (await notices()).length === 0);
});

test("a stored key that is no text counts as none and is replaced at the sign-in", async () => {
  const s = service();
  const dir = tempDir();
  await storage(s, dir).set("device", { damaged: true });
  const w = await window(s, dir);
  expect(await w.call("sign_in", { student_id: STUDENT_ID })).toMatchObject({ ok: true });
  expect(await storage(s, dir).get("device")).toStartWith("irld_");
  expect(devicesOf(s, s.c.id)).toBe(1);
});
