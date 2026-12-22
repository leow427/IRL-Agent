import { expect, spyOn } from "bun:test";
import type { Plugin } from "@opencode/plugin";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSetup, type SetupIo } from "../../../service/src/cli/setup";
import { startService } from "../../../service/src/main";
import { STREAM_PING_MS } from "../../../service/src/scheduler/stream-hub";
import type { EngineStatusReader } from "../../../service/src/telemetry/engine-status";
import { FakeClock } from "../../../service/test/support/fake-clock";
import { sseCompletion, startFakeEngine } from "../../../service/test/support/fake-engine";
import { createFakeProbe } from "../../../service/test/support/harness";
import { TEST_DB } from "../../../service/test/support/test-db";
import { flush, until } from "../../../service/test/support/wait";
import type { ClientState } from "../../src/core/store";
import { IRL_RPC_CONTRACT } from "../../src/rpc";
import { createServerSetup } from "../../src/server/setup";
import { createFakeHost } from "./fake-host";
import { CHAT, IRL } from "./plugin";
import { TEST_CLIENT_VERSION } from "./service";

const SEC = 1000;
type Cleanups = Array<() => Promise<void> | void>;

/** One laptop: the plugin's server part on a fake host, with its own data folder, reaching the service over loopback. */
async function startLaptop(cleanups: Cleanups, name: string, base: string, clock: FakeClock) {
  const dataDir = mkdtempSync(join(tmpdir(), "irl-e2e-laptop-"));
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
    if (kind === "instruction") await host.fireSession("prompt", { sessionID, messageID: "msg_1", prompt: { text }, delivery: "steer" });
    const context: Plugin.SessionContext = { sessionID, agent: "build", model: IRL, system: [], messages: [{ id: "msg_1", role: "user", content: [{ type: "text", text }] }], options: {}, tools: {} };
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
export type Laptop = Awaited<ReturnType<typeof startLaptop>>;

/**
 * The lab of the end-to-end tests: the service set up as the owner does it, with Person A as its admin and their one-time
 * code, over real HTTP with fake clocks and a fake engine. `readStatus` answers the engine's hardware readings.
 * `cleanups` collects what the tests' hook runs.
 */
export async function startLab(cleanups: Cleanups, o: { studentId: string; readStatus?: EngineStatusReader }) {
  const engine = await startFakeEngine(sseCompletion("hello from the fake"));
  cleanups.push(engine.stop);
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "irl-e2e-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const secrets = join(dir, "secrets");
  const data = join(dir, "data");
  const configPath = join(dir, "service.config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      listen: { host: "127.0.0.1", port: 0, health_port: 0 },
      data_dir: data,
      secrets_dir: secrets,
      lab_time_zone: "America/Chicago",
      engine: { base_url: engine.baseUrl, api_key_file: join(secrets, "engine-api-key"), upstream_model: "fake-upstream-model" },
      model: { public_name: "irl", context_tokens: 262144, max_output_tokens: 32768 },
    }),
  );
  const serviceClock = new FakeClock();
  const pluginClock = new FakeClock();
  let out = "";
  const io: SetupIo = { readLine: async () => o.studentId, write: (t) => void (out += t), isElevated: () => true, clock: serviceClock };
  expect(await runSetup(["init", "--config", configPath], io)).toBe(0);
  expect(await runSetup(["create-admin", "--config", configPath, "--name", "Person A"], io)).toBe(0);
  const code = /One-time code for account \d+: (\S+)/.exec(out)![1]!;

  const consoles = (["log", "warn", "error"] as const).map((m) => spyOn(console, m).mockImplementation(() => {}));
  cleanups.push(() => consoles.forEach((c) => c.mockRestore()));
  const svc = await startService(configPath, { clock: serviceClock, probe: createFakeProbe().probe, db: TEST_DB, readStatus: o.readStatus });
  cleanups.push(() => svc.stop());
  const base = `http://127.0.0.1:${svc.port}`;

  const laptops: Laptop[] = [];
  const laptop = async (name: string) => {
    const l = await startLaptop(cleanups, name, base, pluginClock);
    laptops.push(l);
    return l;
  };
  const startedAt = serviceClock.now();
  /**
   * Moves both clocks in steps of 5 seconds. At each, every ping due is read and every request has its answer. Every
   * laptop signs in before the first step, so the same pings are due at each.
   */
  const pass = async (ms: number) => {
    for (let done = 0; done < ms; done += 5 * SEC) {
      serviceClock.advance(5 * SEC);
      const due = Math.floor((serviceClock.now() - startedAt) / STREAM_PING_MS);
      await until(() => laptops.every((l) => l.pings() >= due));
      await flush();
      pluginClock.advance(5 * SEC);
      await flush();
      await until(() => laptops.every((l) => l.idle()));
    }
  };
  const logs = () => consoles.flatMap((c) => c.mock.calls.map((args) => args.map(String).join(" "))).join("\n");
  return { engine, base, data, code, laptop, pass, logs, now: () => serviceClock.now() };
}

/** Polls a laptop's state, which changes on real loopback I/O. */
export async function stateOf(l: Laptop, done: (s: ClientState) => boolean) {
  for (;;) {
    const s = await l.state();
    if (done(s)) return s;
    await Bun.sleep(1);
  }
}

/** Every file below `dir`, with its text. */
export const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => ({ name: f.name, text: readFileSync(join(f.parentPath, f.name), "utf8") }));
