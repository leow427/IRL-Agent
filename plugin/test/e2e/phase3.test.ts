import { afterEach, expect, spyOn, test } from "bun:test";
import { MACHINE_BUSY_STATUS, type StatusResponse } from "@irl/shared";
import type { Plugin } from "@opencode/plugin";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSetup, type SetupIo } from "../../../service/src/cli/setup";
import { startService } from "../../../service/src/main";
import { STREAM_PING_MS } from "../../../service/src/scheduler/stream-hub";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { sseCompletion, startFakeEngine } from "../../../service/test/support/fake-engine";
import { createFakeProbe } from "../../../service/test/support/harness";
import { TEST_DB } from "../../../service/test/support/test-db";
import { flush, until } from "../../../service/test/support/wait";
import type { ClientState } from "../../src/core/store";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "../support/fake-host";
import { CHAT, IRL } from "../support/plugin";
import { TEST_CLIENT_VERSION } from "../support/service";

const SEC = 1000;
const MIN = 60 * SEC;
const STUDENT_A = "0000000";
const STUDENT_B = "0000001";
const PROFILE = "Person A writes firmware for the greenhouse robot.";
const EDITED = "Person A now writes the web page.";
const NOTE = "Prefers short commits.";
/** Far above the time the test takes, for a slow Windows runner. */
const TIMEOUT_MS = 60_000;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

/** One laptop: the plugin's server part on a fake host, with its own data folder, reaching the service over loopback. */
async function startLaptop(name: string, base: string, clock: FakeClock) {
  const dataDir = mkdtempSync(join(tmpdir(), "irl-e2e3-laptop-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const directory = `/work/${name}`;
  const host = createFakeHost({ options: { service_url: base, client_version: TEST_CLIENT_VERSION }, location: { directory, project: { id: name, directory, canonical: directory } } });
  const sent: Array<{ method: string; path: string; headers: Record<string, string>; status: number }> = [];
  let inFlight = 0;
  let streamed = "";
  const send = async (req: Request, init?: { timeout?: false }) => {
    const path = new URL(req.url).pathname;
    inFlight++;
    try {
      const res = await fetch(req, init);
      sent.push({ method: req.method, path, headers: Object.fromEntries(req.headers), status: res.status });
      if (path !== "/api/client/events") return res;
      const count = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          streamed += new TextDecoder().decode(chunk);
          out.enqueue(chunk);
        },
      });
      return new Response(res.body!.pipeThrough(count), res);
    } finally {
      inFlight--;
    }
  };
  cleanups.push(
    await createServerSetup({ clock, fetch: send, env: { IRL_DATA_DIR: dataDir }, hostname: `${name}-laptop`, platform: "darwin", rpc: IRL_RPC_CONTRACT })(host.ctx),
  );

  const state = () => host.rpcCall("irl", "snapshot", {}) as Promise<ClientState>;
  const call = async (op: string, input: unknown = {}) => {
    const r = (await host.rpcCall("irl", "call", { op, input })) as { ok: boolean; output?: any; message?: string };
    if (!r.ok) throw new Error(`${op}: ${r.message}`);
    return r.output;
  };
  /**
   * One model request as OpenCode makes it: the person's prompt, unless the request is automatic, then the `context`
   * hook, whose system parts go into the body, then the `http.request` hook with OpenCode's identifying headers.
   */
  const request = async (sessionID: string, text: string, kind: "instruction" | "automatic" = "instruction") => {
    host.addSession({ id: sessionID, location: { directory } });
    if (kind === "instruction") await host.fireSession("prompt", { sessionID, messageID: "msg_1", prompt: { text }, delivery: "queue" });
    const context: Plugin.SessionContext = { sessionID, agent: "build", model: IRL, system: [], messages: [], options: {}, tools: {} };
    await host.fireSession("context", context);
    const messages = [...context.system.map((p) => ({ role: "system", content: p.text })), { role: "user", content: text }];
    const event: Plugin.SessionHttpRequest = {
      sessionID,
      agent: "build",
      model: IRL,
      kind: "primary",
      request: new Request(`${base}${CHAT}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-opencode-session": sessionID, "x-opencode-project": name },
        body: JSON.stringify({ model: "irl", stream: true, messages }),
      }),
    };
    await host.fireSession("http.request", event);
    return { status: event.response!.status, text: await event.response!.text() };
  };
  const chats = () => sent.filter((s) => s.path === CHAT);
  const key = () => JSON.parse(readFileSync(join(dataDir, "state.json"), "utf8")).device as string;
  return { name, directory, dataDir, host, sent, chats, state, call, request, key, pings: () => streamed.split(": ping").length - 1, idle: () => inFlight === 0 };
}
type Laptop = Awaited<ReturnType<typeof startLaptop>>;

/** Every file below `dir`, with its text. */
const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => ({ name: f.name, text: readFileSync(join(f.parentPath, f.name), "utf8") }));

/** Section 19, Phase 3: two people take turns from their own clients, over real HTTP with fake clocks and a fake engine. */
test("Phase 3 end to end: sign-in, turns, hold, pause, Rejoin, profile, project, memory, no secrets", async () => {
  const engine = await startFakeEngine(sseCompletion("hello from the fake"));
  cleanups.push(engine.stop);
  const dir = mkdtempSync(join(tmpdir(), "irl-e2e3-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = join(dir, "secrets");
  const configPath = join(dir, "service.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      listen: { host: "127.0.0.1", port: 0 },
      data_dir: join(dir, "data"),
      secrets_dir: secrets,
      lab_time_zone: "America/Chicago",
      engine: { base_url: engine.baseUrl, api_key_file: join(secrets, "engine-api-key"), upstream_model: "fake-upstream-model" },
      model: { public_name: "irl", context_tokens: 262144, max_output_tokens: 32768 },
    }),
  );
  const serviceClock = new FakeClock();
  const pluginClock = new FakeClock();
  let out = "";
  const io: SetupIo = { readLine: async () => STUDENT_A, write: (t) => void (out += t), isElevated: () => true, clock: serviceClock };
  expect(await runSetup(["init", "--config", configPath], io)).toBe(0);
  expect(await runSetup(["create-admin", "--config", configPath, "--name", "Person A"], io)).toBe(0);
  const code = /One-time code for account \d+: (\S+)/.exec(out)![1]!;

  const consoles = (["log", "warn", "error"] as const).map((m) => spyOn(console, m).mockImplementation(() => {}));
  cleanups.push(() => consoles.forEach((c) => c.mockRestore()));
  const svc = await startService(configPath, { clock: serviceClock, probe: createFakeProbe().probe, db: TEST_DB });
  cleanups.push(() => svc.stop());
  const base = `http://127.0.0.1:${svc.port}`;
  const admin = async (method: string, path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${a.key()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(res.ok).toBe(true);
    return (await res.json()) as any;
  };

  const a = await startLaptop("a", base, pluginClock);
  const b = await startLaptop("b", base, pluginClock);
  const laptops = [a, b];
  /** Polls a laptop's state, which changes on real loopback I/O. */
  const stateOf = async (l: Laptop, done: (s: ClientState) => boolean) => {
    for (;;) {
      const s = await l.state();
      if (done(s)) return s;
      await Bun.sleep(1);
    }
  };
  /** Moves both clocks in steps of 5 seconds. At each, every ping due is read and every request has its answer. */
  const signedInAt = serviceClock.now();
  const pass = async (ms: number) => {
    for (let done = 0; done < ms; done += 5 * SEC) {
      serviceClock.advance(5 * SEC);
      const due = Math.floor((serviceClock.now() - signedInAt) / STREAM_PING_MS);
      await until(() => laptops.every((l) => l.pings() >= due));
      await flush();
      pluginClock.advance(5 * SEC);
      await flush();
      await until(() => laptops.every((l) => l.idle()));
    }
  };

  // 1. Both sign in through the RPC operation. A's is the account's first device.
  expect(await a.call("sign_in", { student_id: STUDENT_A, code })).toEqual({ display_name: "Person A", first_device: true });
  await admin("POST", "/api/admin/users", { display_name: "Person B", student_id: STUDENT_B, role: "staff" });
  expect(await b.call("sign_in", { student_id: STUDENT_B })).toMatchObject({ display_name: "Person B" });
  for (const l of laptops) await stateOf(l, (s) => s.service === "ok" && s.status !== null);
  const idA = (await a.state()).account!.userId;

  // A's own profile, accepted because A saved it here, and the project of A's folder.
  await a.call("save_profile", { body: PROFILE });
  const { project } = await a.call("admin_create_project", { user_id: idA, name: "Greenhouse" });
  await a.call("set_project", { directory: a.directory, project_id: project.id });

  // 2. A's instruction is answered, and A holds the machine.
  const first = await a.request("ses_a1", "A's first instruction");
  expect(first.status).toBe(200);
  expect(first.text).toContain("hello from the fake");
  await stateOf(a, (s) => s.status!.machine.held_by_you);

  // 3. B's instruction is refused, and B waits in the queue.
  let answerB: Awaited<ReturnType<Laptop["request"]>> | undefined;
  const heldB = b.request("ses_b1", "B's instruction").then((r) => (answerB = r));
  const waiting = await stateOf(b, (s) => s.hold !== null && s.status!.queue.your_position !== null);
  expect(waiting.hold).toEqual({ mode: "waiting", count: 1 });
  expect(waiting.status!.queue.your_position).toBe(1);
  expect(b.chats().map((c) => c.status)).toEqual([MACHINE_BUSY_STATUS]);

  // 4. A keeps working, so A's turn ends at the 15-minute limit (S-08) and not by the quiet lapse (S-11).
  await pass(8 * MIN);
  expect((await a.request("ses_a1", "A's second instruction")).status).toBe(200);
  await pass(7 * MIN - 5 * SEC);
  expect(answerB).toBeUndefined();
  await pass(5 * SEC);
  await heldB;
  expect(answerB).toMatchObject({ status: 200, text: expect.stringContaining("hello from the fake") });
  expect((await stateOf(b, (s) => s.status!.machine.held_by_you)).hold).toBeNull();
  // The same request was sent twice and reached the engine once.
  expect(b.chats().map((c) => c.status)).toEqual([MACHINE_BUSY_STATUS, 200]);

  // 5. A's agent goes on without A. Its request is refused and pauses, and A does not join the queue.
  const heldA = a.request("ses_a1", "A's automatic request", "automatic");
  expect((await stateOf(a, (s) => s.hold !== null)).hold).toEqual({ mode: "paused", count: 1 });
  await pass(10 * SEC);
  const queue = async () => ((await (await fetch(`${base}/api/client/status`, { headers: { authorization: `Bearer ${a.key()}` } })).json()) as StatusResponse).queue;
  expect(await queue()).toEqual({ entries: [], your_position: null });
  expect((await a.state()).hold).toEqual({ mode: "paused", count: 1 });

  // 6. Rejoin puts A in the queue.
  await a.call("rejoin");
  expect((await queue()).your_position).toBe(1);
  expect((await a.state()).hold).toEqual({ mode: "waiting", count: 1 });

  // 7. A's requests carried A's profile and project, B's carried nothing of A's, and none carried OpenCode's headers.
  const bodies = engine.received.map((r) => JSON.stringify(r.body));
  const bodiesA = bodies.filter((t) => t.includes("A's "));
  const bodiesB = bodies.filter((t) => t.includes("B's "));
  expect([bodiesA.length, bodiesB.length]).toEqual([2, 1]);
  for (const t of bodiesA) expect(t).toContain(PROFILE);
  expect(bodiesB[0]).not.toContain("Person A");
  expect(a.chats().length).toBe(3);
  for (const c of a.chats()) expect(c.headers).toMatchObject({ authorization: `Bearer ${a.key()}`, "x-irl-project": String(project.id) });
  for (const c of b.chats()) {
    expect(c.headers.authorization).toBe(`Bearer ${b.key()}`);
    expect(c.headers).not.toHaveProperty("x-irl-project");
  }
  for (const c of [...a.chats(), ...b.chats()]) expect(Object.keys(c.headers).filter((h) => h.startsWith("x-opencode-"))).toEqual([]);

  // B ends the turn, so A's paused request is sent and A holds the machine again.
  await b.call("release");
  await pass(MIN);
  expect((await heldA).status).toBe(200);

  // 8. An admin edits A's profile. A new session reads it, asks A, and still sends the accepted copy.
  await admin("PUT", `/api/admin/users/${idA}/profile`, { body: EDITED });
  expect((await a.request("ses_a2", "A's third instruction")).status).toBe(200);
  const third = JSON.stringify(engine.received.at(-1)!.body);
  expect(third).toContain("A's third instruction");
  expect(third).toContain(PROFILE);
  expect(third).not.toContain(EDITED);
  await until(() => a.host.rpcEvents().some((e) => e.name === "ask" && (e.data as { kind: string }).kind === "profile"));
  expect(await a.call("profile")).toMatchObject({ accepted: { body: PROFILE }, current: { body: EDITED, updated_by: "admin" } });

  // 9. A note the agent saves is in A's file and in the next session's request, as a session reads its notes once.
  const remember = a.host.tools().find((t) => t.name === "remember") as Plugin.ToolInfo;
  const saved = await remember.execute(
    { action: "save", section: "coding", note: NOTE },
    { sessionID: "ses_a2", agent: "build", messageID: "msg_2", id: "call_1", signal: new AbortController().signal, progress: async () => {} },
  );
  expect(saved.content).toBe(`Saved: ${NOTE}`);
  expect(readFileSync(join(a.dataDir, "memory", `account-${idA}.md`), "utf8")).toContain(`- ${NOTE}`);
  expect((await a.request("ses_a3", "A's fourth instruction")).status).toBe(200);
  expect(JSON.stringify(engine.received.at(-1)!.body)).toContain(NOTE);

  // Neither stream dropped, so every wake above came over the first stream.
  for (const l of laptops) expect(l.sent.filter((s) => s.path === "/api/client/events").length).toBe(1);

  // 10. No log line and nothing the client stores or shows holds a student ID, and the key is only under `device`.
  const logs = consoles.flatMap((c) => c.mock.calls.map((args) => args.map(String).join(" "))).join("\n");
  expect(logs).toContain("service.started");
  expect(logs).not.toContain('"level":"error"');
  const keys = laptops.map((l) => l.key());
  for (const key of keys) expect(key.length).toBeGreaterThan(20);
  for (const secret of [STUDENT_A, STUDENT_B, ...keys]) expect(logs).not.toContain(secret);
  for (const l of laptops) {
    const files = filesIn(l.dataDir);
    expect(files.map((f) => f.name)).toContain("state.json");
    for (const f of files) {
      for (const id of [STUDENT_A, STUDENT_B]) expect(f.text).not.toContain(id);
      const rest = f.name === "state.json" ? JSON.stringify({ ...JSON.parse(f.text), device: undefined }) : f.text;
      for (const key of keys) expect(rest).not.toContain(key);
    }
    const shown = JSON.stringify(l.host.rpcEvents());
    for (const secret of [STUDENT_A, STUDENT_B, ...keys]) expect(shown).not.toContain(secret);
  }
}, TIMEOUT_MS);
