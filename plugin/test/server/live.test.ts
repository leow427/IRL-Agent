import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "@opencode/plugin";
import { removeDevice } from "../../../service/src/identity/devices";
import { MAX_STREAMS_PER_DEVICE } from "../../../service/src/scheduler/stream-hub";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { openStream } from "../../../service/test/support/sharing-harness";
import { flush, until } from "../../../service/test/support/wait";
import { z } from "zod";
import { IrlApiError } from "../../src/core/api";
import { STREAM_SILENCE_MS } from "../../src/core/live-status";
import { createFileStorage } from "../../src/core/file-storage";
import type { ClientState } from "../../src/core/store";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { callOp, type Ops } from "../../src/server/ops";
import { createServerSetup, SETUP_WAIT_MS } from "../../src/server/setup";
import { statusLine } from "../../src/view/status-line";
import { createFakeHost } from "../support/fake-host";
import { startTestService, TEST_CLIENT_VERSION } from "../support/service";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const OPTIONS = { service_url: "http://127.0.0.1:8787", client_version: TEST_CLIENT_VERSION };
const IRL_MODEL: Plugin.ModelInfo = { id: "irl", providerID: "irl", name: "IRL", enabled: true, limit: { context: 200_000, output: 32_000 } };
const OTHER_MODEL: Plugin.ModelInfo = { id: "other", providerID: "other", name: "Other", enabled: true, limit: { context: 100_000, output: 8000 } };

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "irl-plugin-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Runs the server setup on a fake host and registers its cleanup. With `hangMs`, it first waits until setup has armed
 * its wait for the service, then advances the clock by `hangMs`.
 */
async function runSetup(opts: {
  clock: FakeClock;
  fetch: (req: Request) => Promise<Response>;
  dataDir?: string;
  options?: Record<string, unknown>;
  hangMs?: number;
}) {
  const host = createFakeHost({ options: opts.options ?? OPTIONS });
  const setup = createServerSetup({
    clock: opts.clock,
    fetch: opts.fetch,
    env: opts.dataDir === undefined ? {} : { IRL_DATA_DIR: opts.dataDir },
    hostname: "laptop",
    platform: "darwin",
    rpc: IRL_RPC_CONTRACT,
  });
  const running = setup(host.ctx);
  if (opts.hangMs !== undefined) {
    await until(() => opts.clock.timerDelays().includes(SETUP_WAIT_MS));
    opts.clock.advance(opts.hangMs);
  }
  const cleanup = await running;
  cleanups.push(cleanup);
  return { host, cleanup, snapshot: () => host.rpcCall("irl", "snapshot", {}) as Promise<ClientState> };
}

/**
 * Advances the clock 100 ms at a time, letting real I/O such as a state file read finish between steps, until `cond`
 * holds. Fails after 200 steps (20 seconds on the clock).
 */
async function advanceUntil(clock: FakeClock, cond: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await cond()) return;
    clock.advance(100);
    await flush();
    await Bun.sleep(1);
  }
  throw new Error("the condition did not hold within 20 seconds on the clock");
}

/** The real service with Person A signed in on this laptop, and the requests it receives. */
async function signedIn(config?: Parameters<typeof startTestService>[0]) {
  const t = startTestService(config);
  cleanups.push(() => t.cleanup());
  const a = t.user("Person A");
  const dataDir = tempDir();
  await createFileStorage(dataDir, t.clock).set("device", a.key);
  const paths: string[] = [];
  const fetch = async (req: Request) => {
    paths.push(new URL(req.url).pathname);
    return t.app.fetch(req);
  };
  return { t, a, dataDir, fetch, paths };
}

test("the published limits are applied to the IRL model, including on a later reload", async () => {
  const s = await signedIn({ config: { model: { public_name: "irl", context_tokens: 262_144, max_output_tokens: 32_768 } } });
  const { host } = await runSetup({ clock: s.t.clock, fetch: s.fetch, dataDir: s.dataDir });
  // The first run of the transform finds no IRL model (F-11).
  expect(host.applyModels()).toEqual([]);
  host.setModels([IRL_MODEL, OTHER_MODEL]);
  const models = host.applyModels();
  expect(models.find((m) => m.providerID === "irl")!.limit).toEqual({ context: 262_144, output: 32_768 });
  expect(models.find((m) => m.providerID === "other")!.limit).toEqual(OTHER_MODEL.limit);
  // A reload runs the transform again with the same limits.
  expect(host.applyModels().find((m) => m.providerID === "irl")!.limit).toEqual({ context: 262_144, output: 32_768 });
  expect(host.reloads()).toBe(0);
  expect(((await host.rpcCall("irl", "snapshot", {})) as ClientState).limits).toEqual({ context: 262_144, output: 32_768 });
});

test("limits that arrive after setup stopped waiting are applied with a reload", async () => {
  const s = await signedIn();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const fetch = async (req: Request) => {
    if (new URL(req.url).pathname === "/v1/models") await gate;
    return s.fetch(req);
  };
  const { host, snapshot } = await runSetup({ clock: s.t.clock, fetch, dataDir: s.dataDir, hangMs: SETUP_WAIT_MS });
  expect((await snapshot()).limits).toBeNull();
  release();
  // The limits come from the real service, which is real I/O.
  await until(() => host.reloads() > 0);
  expect(host.reloads()).toBe(1);
  host.setModels([IRL_MODEL]);
  expect(host.applyModels()[0]!.limit).toEqual({ context: 32_768, output: 4096 });
});

/** A second start on `dataDir`, whose service answers nothing until `answer` is called. */
async function startAway(s: Awaited<ReturnType<typeof signedIn>>, options = OPTIONS) {
  let answer: () => void = () => {};
  const gate = new Promise<void>((resolve) => (answer = resolve));
  // Without `hangMs` the clock stands still, so a setup that waited for the service would never end.
  const w = await runSetup({ clock: s.t.clock, fetch: async (req) => (await gate, s.fetch(req)), dataDir: s.dataDir, options });
  return { ...w, answer };
}
const LIMITS = { context: 32_768, output: 4096 };
const limitsOf = (host: ReturnType<typeof createFakeHost>) => (host.setModels([IRL_MODEL]), host.applyModels()[0]!.limit);

test("PA-440: a start with the limits of an earlier one does not wait for the service, and says that it is connecting", async () => {
  const s = await signedIn();
  const first = await runSetup({ clock: s.t.clock, fetch: s.fetch, dataDir: s.dataDir });
  await first.cleanup();
  expect(await createFileStorage(s.dataDir, s.t.clock).get("limits")).toEqual({ service: "http://127.0.0.1:8787", ...LIMITS });
  const { host, snapshot, answer } = await startAway(s);
  expect(await snapshot()).toMatchObject({ service: "connecting", limits: LIMITS });
  expect(limitsOf(host)).toEqual(LIMITS);
  // Silence is named after the same time as before.
  s.t.clock.advance(SETUP_WAIT_MS);
  while ((await snapshot()).service !== "unreachable") await Bun.sleep(1);
  answer();
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "ok");
  expect(host.reloads()).toBe(0);
});

test("PA-440: limits that the service changed meanwhile replace the kept ones, for the next start too", async () => {
  const s = await signedIn();
  const storage = createFileStorage(s.dataDir, s.t.clock);
  const old = { context: 999_999, output: 1 };
  await storage.set("limits", { service: "http://127.0.0.1:8787", ...old });
  const { host, answer } = await startAway(s);
  expect(limitsOf(host)).toEqual(old);
  answer();
  await until(() => host.reloads() === 1);
  expect(limitsOf(host)).toEqual(LIMITS);
  await advanceUntil(s.t.clock, async () => Bun.deepEquals(await storage.get("limits"), { service: "http://127.0.0.1:8787", ...LIMITS }));
});

test("PA-440: kept limits of another address, or that cannot be read, count as none, and the start waits as the first one does", async () => {
  const own = "http://127.0.0.1:8787";
  for (const kept of [{ service: "https://old.example.test", ...LIMITS }, { service: own, context: "x", output: 1 }, { service: own, context: 0, output: 1 }, { service: own, tokens: 5 }, "text", null, [1]]) {
    const s = await signedIn();
    await createFileStorage(s.dataDir, s.t.clock).set("limits", kept);
    const { snapshot } = await runSetup({ clock: s.t.clock, fetch: () => new Promise(() => {}), dataDir: s.dataDir, hangMs: SETUP_WAIT_MS });
    expect((await snapshot()).limits).toBeNull();
  }
});

test("PA-440: a key refused after a start with kept limits signs out, and a client too old says so", async () => {
  for (const how of ["account_disabled", "client_too_old"] as const) {
    const s = await signedIn(how === "client_too_old" ? { settings: { "client.min_version": "99.0.0" } } : undefined);
    await createFileStorage(s.dataDir, s.t.clock).set("limits", { service: "http://127.0.0.1:8787", ...LIMITS });
    if (how === "account_disabled") removeDevice(s.t.ctx, s.a.device.id, { kind: "setup" });
    const { snapshot, answer } = await startAway(s);
    answer();
    await advanceUntil(s.t.clock, async () => (await snapshot()).service === (how === "client_too_old" ? how : "signed_out"));
  }
});

test("PA-440: limits kept from a start without the service are refreshed at the first stream", async () => {
  const s = await signedIn();
  await createFileStorage(s.dataDir, s.t.clock).set("limits", { service: "http://127.0.0.1:8787", context: 999_999, output: 1 });
  let down = true;
  const fetch = async (req: Request) => {
    if (down) throw new TypeError("network down");
    return s.fetch(req);
  };
  const { host, snapshot } = await runSetup({ clock: s.t.clock, fetch, dataDir: s.dataDir });
  while ((await snapshot()).service !== "unreachable") await Bun.sleep(1);
  down = false;
  await advanceUntil(s.t.clock, async () => (await snapshot()).limits?.context === LIMITS.context);
  expect(limitsOf(host)).toEqual(LIMITS);
});

test("PA-440: a request for the limits that hangs does not hide a service that the stream has reached", async () => {
  const s = await signedIn();
  await createFileStorage(s.dataDir, s.t.clock).set("limits", { service: "http://127.0.0.1:8787", ...LIMITS });
  const { host, snapshot } = await runSetup({
    clock: s.t.clock,
    fetch: (req) => (new URL(req.url).pathname === "/v1/models" ? new Promise(() => {}) : s.fetch(req)),
    dataDir: s.dataDir,
  });
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "ok");
  const states = () => host.rpcEvents().filter((e) => e.name === "state").map((e) => (e.data as ClientState).service);
  const before = states().length;
  s.t.clock.advance(SETUP_WAIT_MS);
  await flush();
  await Bun.sleep(5);
  expect((await snapshot()).service).toBe("ok");
  expect(states().slice(before)).not.toContain("unreachable");
});

test("Review Focus 2: setup finishes within 3 seconds when the service hangs, with service unreachable", async () => {
  const clock = new FakeClock();
  const dataDir = tempDir();
  await createFileStorage(dataDir, clock).set("device", "irld_0000000000000000000000000000000000000000000");
  // The fetch never settles: setup resolves once 3 seconds pass on the clock.
  const { snapshot } = await runSetup({ clock, fetch: () => new Promise<Response>(() => {}), dataDir, hangMs: 3000 });
  expect((await snapshot()).service).toBe("unreachable");
});

test("a certificate that is not accepted has its own state, from setup on and in the polls", async () => {
  const s = await signedIn();
  const down = { on: true };
  const polls: string[] = [];
  const fetch = (req: Request) => (new URL(req.url).pathname === "/api/client/status" && polls.push(req.url), down.on ? Promise.reject(Object.assign(new TypeError("expired"), { code: "CERT_HAS_EXPIRED" })) : s.fetch(req));
  const { snapshot } = await runSetup({ clock: s.t.clock, fetch, dataDir: s.dataDir });
  expect((await snapshot()).service).toBe("certificate");
  const { length } = polls;
  s.t.clock.advance(5000);
  await until(() => polls.length > length);
  await flush();
  expect((await snapshot()).service).toBe("certificate");
  down.on = false;
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "ok");
});

test("without a key, setup starts no stream and the state is signed_out", async () => {
  const s = await signedIn();
  const dataDir = tempDir();
  const { snapshot } = await runSetup({ clock: s.t.clock, fetch: s.fetch, dataDir });
  s.t.clock.advance(60_000);
  await flush();
  expect((await snapshot()).service).toBe("signed_out");
  expect(s.paths).toEqual([]);
});

test("without IRL_DATA_DIR the state is not_started and nothing reaches the service", async () => {
  const s = await signedIn();
  const { host, snapshot } = await runSetup({ clock: s.t.clock, fetch: s.fetch });
  expect((await snapshot()).service).toBe("not_started");
  expect(s.paths).toEqual([]);
  host.setModels([IRL_MODEL]);
  expect(host.applyModels()[0]!.limit).toEqual(IRL_MODEL.limit);
});

test("snapshot and state events carry ClientState and never the key", async () => {
  const s = await signedIn();
  const { host, snapshot, cleanup } = await runSetup({ clock: s.t.clock, fetch: s.fetch, dataDir: s.dataDir });
  // The key is read from the state file, which is real I/O, so the test waits for the first status to arrive.
  await advanceUntil(s.t.clock, async () => (await snapshot()).status !== null);
  const state = await snapshot();
  expect(state.service).toBe("ok");
  expect(state.status?.machine.phase).toBe("free");
  const states = host.rpcEvents().filter((e) => e.name === "state");
  expect(states.length).toBeGreaterThan(0);
  expect(states.at(-1)!.data).toEqual(state);
  expect(JSON.stringify(host.rpcEvents())).not.toContain(s.a.key);
  expect(JSON.stringify(state)).not.toContain(s.a.key);
  // The cleanup closes the stream.
  expect(s.t.sharing.hub.count()).toBe(1);
  await cleanup();
  await advanceUntil(s.t.clock, async () => s.t.sharing.hub.count() === 0);
  expect(s.t.sharing.hub.count()).toBe(0);
});

test("a client too old at setup reads as client_too_old and opens no stream", async () => {
  const s = await signedIn({ settings: { "client.min_version": "9.0.0" } });
  const { snapshot } = await runSetup({ clock: s.t.clock, fetch: s.fetch, dataDir: s.dataDir });
  expect((await snapshot()).service).toBe("client_too_old");
  s.t.clock.advance(60_000);
  await flush();
  expect(s.paths).toEqual(["/v1/models"]);
});

test("options without a valid service_url stop setup with a clear error", async () => {
  const clock = new FakeClock();
  const host = createFakeHost({ options: { client_version: "0.3.0" } });
  const deps = { clock, fetch: () => new Promise<Response>(() => {}), env: {}, hostname: "laptop", platform: "darwin" as const, rpc: IRL_RPC_CONTRACT };
  await expect(createServerSetup(deps)(host.ctx)).rejects.toThrow("The IRL plugin needs the option service_url.");
  const plain = createFakeHost({ options: { service_url: "http://agent.example.org", client_version: "0.3.0" } });
  await expect(createServerSetup(deps)(plain.ctx)).rejects.toThrow("The IRL service address must use https.");
  const badVersion = createFakeHost({ options: { service_url: "https://agent.example.org", client_version: "3" } });
  await expect(createServerSetup(deps)(badVersion.ctx)).rejects.toThrow("client_version");
});

test("call answers an unknown operation and never throws", async () => {
  const clock = new FakeClock();
  const { host } = await runSetup({ clock, fetch: () => new Promise<Response>(() => {}) });
  expect(await host.rpcCall("irl", "call", { op: "nothing", input: {} })).toEqual({ ok: false, code: "unknown_op", message: "This action is not available." });
});

test("call validates the input, and turns an IRL error into the service's code and message", async () => {
  const ops: Ops = {
    echo: { input: z.object({ text: z.string() }), run: async ({ text }) => ({ text }) },
    refused: { input: z.object({}), run: async () => Promise.reject(new IrlApiError("forbidden", "This action needs an admin account.", 403)) },
    broken: { input: z.object({}), run: async () => Promise.reject(new Error("private detail")) },
  };
  expect(await callOp(ops, "echo", { text: "hi" })).toEqual({ ok: true, output: { text: "hi" } });
  expect(await callOp(ops, "echo", { text: 1 })).toEqual({ ok: false, code: "invalid_request", message: "The action was sent with invalid values." });
  expect(await callOp(ops, "refused", {})).toEqual({ ok: false, code: "forbidden", message: "This action needs an admin account." });
  expect(await callOp(ops, "broken", {})).toEqual({ ok: false, code: "internal_error", message: "Something went wrong in the IRL plugin." });
  expect(await callOp(ops, "toString", {})).toEqual({ ok: false, code: "unknown_op", message: "This action is not available." });
});

test("PA-104: with a key the state is connecting until the first contact settles it", async () => {
  const clock = new FakeClock();
  const dataDir = tempDir();
  await createFileStorage(dataDir, clock).set("device", "irld_0000000000000000000000000000000000000000000");
  const host = createFakeHost({ options: OPTIONS });
  const setup = createServerSetup({ clock, fetch: () => new Promise<Response>(() => {}), env: { IRL_DATA_DIR: dataDir }, hostname: "laptop", platform: "darwin", rpc: IRL_RPC_CONTRACT });
  const running = setup(host.ctx);
  await until(() => clock.timerDelays().includes(SETUP_WAIT_MS));
  expect(((await host.rpcCall("irl", "snapshot", {})) as ClientState).service).toBe("connecting");
  clock.advance(SETUP_WAIT_MS);
  cleanups.push(await running);
  expect(((await host.rpcCall("irl", "snapshot", {})) as ClientState).service).toBe("unreachable");
});

test("new published limits are applied after the stream reconnects", async () => {
  const s = await signedIn();
  // The service reads its model limits once at start, so the new limits are answered here, as a restarted service would.
  let context = 32_768;
  const fetch = async (req: Request) =>
    new URL(req.url).pathname === "/v1/models" ? Response.json({ data: [{ id: "irl", limits: { context, output: 4096 } }] }) : s.fetch(req);
  const { host, snapshot } = await runSetup({ clock: s.t.clock, fetch, dataDir: s.dataDir });
  await until(() => s.t.sharing.hub.count() === 1);
  expect((await snapshot()).limits).toEqual({ context: 32_768, output: 4096 });
  context = 65_536;
  // As many newer streams of the same device as the service allows close the plugin's, the oldest (PA-403).
  const others: Array<{ close(): void }> = [];
  for (let i = 0; i < MAX_STREAMS_PER_DEVICE; i++) others.push(await openStream(s.t, s.a.key));
  cleanups.push(() => others.forEach((o) => o.close()));
  await advanceUntil(s.t.clock, async () => (await snapshot()).limits?.context === 65_536);
  expect((await snapshot()).limits).toEqual({ context: 65_536, output: 4096 });
  expect(host.reloads()).toBe(1);
  host.setModels([IRL_MODEL]);
  expect(host.applyModels()[0]!.limit).toEqual({ context: 65_536, output: 4096 });
});

test("a device removed during a session reads as signed out and its stream ends", async () => {
  const s = await signedIn();
  const { snapshot } = await runSetup({ clock: s.t.clock, fetch: s.fetch, dataDir: s.dataDir });
  await until(() => s.t.sharing.hub.count() === 1);
  expect((await snapshot()).service).toBe("ok");
  removeDevice(s.t.ctx, s.a.device.id, { kind: "setup" });
  s.t.sharing.hub.tick();
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "signed_out" && s.t.sharing.hub.count() === 0);
  const state = await snapshot();
  expect(state.service).toBe("signed_out");
  expect(state.status).toBeNull();
  expect(s.t.sharing.hub.count()).toBe(0);
});

test("PA-423: a status that cannot be read, from the stream or a poll, says that the versions do not match", async () => {
  const s = await signedIn();
  let answer: (path: string) => Response | undefined = () => undefined;
  const { snapshot } = await runSetup({ clock: s.t.clock, dataDir: s.dataDir, fetch: async (req) => answer(new URL(req.url).pathname) ?? s.fetch(req) });
  await advanceUntil(s.t.clock, async () => (await snapshot()).status !== null);
  const line = async () => statusLine(await snapshot(), { modelIsIrl: true, modelLabel: "IRL" }, s.t.clock.now());
  expect(await line()).toBe("IRL · free · nothing booked");

  const frame = (data: unknown) => new TextEncoder().encode(`event: status\ndata: ${JSON.stringify(data)}\n\n`);
  let push: (data: unknown) => void = () => {};
  const body = () => new ReadableStream<Uint8Array>({ start: (c) => void (push = (data) => c.enqueue(frame(data))) });
  let polls: Response | null = null;
  answer = (path) => (path === "/api/client/events" ? new Response(body(), { headers: { "content-type": "text/event-stream" } }) : path === "/api/client/status" ? polls?.clone() : undefined);
  s.t.sharing.hub.closeAll();
  s.t.clock.advance(40_000);
  await advanceUntil(s.t.clock, async () => (push({ type: "status", status: { machine: "of another shape" } }), (await snapshot()).service === "mismatch"));
  expect(await line()).toBe("IRL · client and service versions do not match · start irl again");

  // An event of an unknown type changes nothing, and a status that can be read ends it.
  const good = (await (await s.t.app.request("/api/client/status", { headers: { authorization: `Bearer ${s.a.key}` } })).json()) as object;
  push({ type: "of_a_later_release" });
  push({ type: "status", status: good });
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "ok");
  polls = Response.json({ error: { code: "of_a_later_release", message: "Not here." } }, { status: 403 });
  answer = (path) => (path === "/api/client/events" ? new Response(null, { status: 500 }) : path === "/api/client/status" ? polls!.clone() : undefined);
  s.t.clock.advance(40_000);
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "mismatch");
  // With a status of 500 and above the service itself failed.
  polls = Response.json({ error: { code: "of_a_later_release", message: "Not now." } }, { status: 503 });
  await advanceUntil(s.t.clock, async () => (await snapshot()).service === "unreachable");
});

test("PA-430: the state says how far the service's clock is ahead of this laptop's", async () => {
  const s = await signedIn();
  const laptop = new FakeClock(s.t.clock.now() - 3 * 60_000);
  let down = false;
  const fetch = (req: Request) => (down ? Promise.reject(new TypeError("down")) : s.fetch(req));
  const { snapshot } = await runSetup({ clock: laptop, fetch, dataDir: s.dataDir });
  await advanceUntil(laptop, async () => (await snapshot()).status !== null);
  // The laptop's clock moved on by up to a second while the test waited.
  const { clockOffset } = await snapshot();
  expect(clockOffset).toBeGreaterThan(3 * 60_000 - 1000);
  expect(clockOffset).toBeLessThanOrEqual(3 * 60_000);
  // A lost status takes nothing of it back.
  down = true;
  laptop.advance(STREAM_SILENCE_MS);
  await advanceUntil(laptop, async () => (await snapshot()).status === null);
  expect((await snapshot()).clockOffset).toBe(clockOffset);
});
